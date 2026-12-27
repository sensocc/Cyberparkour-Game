/**
 * Per-login failure budgets, independent of IP.
 *
 * The per-IP cap in `server.ts` is an outer bound: behind a shared NAT one household can spend a
 * neighbour's budget, and one account can still be tried as often as the cap allows. This file
 * adds the inner bound the cap cannot express - **failures counted against a login, not a
 * client** - so five wrong guesses lock that account's form for a while no matter how many
 * addresses the guesses come from.
 *
 * **In memory, per process.** One API instance, so a `Map` is enough; a second instance would
 * need shared state, which is deliberately out of scope.
 *
 * **Bounded, at a price.** Once `maxEntries` logins are tracked, the least recently failed entry
 * is evicted even if it is live - or locked - and that login starts again with a fresh budget.
 * Losing a few lockouts under an address spray is the accepted cost of a map that cannot grow
 * without bound.
 */

/**
 * The key a login is counted under.
 *
 * **Lowercased, never trimmed.** The database compares `lower(login) = lower($1)`, so casing is
 * not part of an account's identity - but a trailing space is: `alice ` is a different login, and
 * trimming here would let an attacker lock the real `alice` by failing on `alice ` while the
 * victim's own login never even reaches the lockout. Lowercase only.
 *
 * `toLowerCase()` is ASCII-equivalent to PostgreSQL's `lower()` for every ASCII login, but the two
 * are not guaranteed to agree for all Unicode. A divergence would key the lockout differently from
 * the account; that is tracked separately.
 */
export function normalizeLogin(login: string): string {
  return login.toLowerCase();
}

export interface LoginThrottleOptions {
  /** Failures that lock the login. The next attempt after those is refused. */
  readonly failureLimit: number;
  /** How long a failure budget (and a lockout) lives, in milliseconds. */
  readonly lockoutMs: number;
  /** Cap on tracked logins, so the map cannot grow without bound. Defaults to 10 000. */
  readonly maxEntries?: number;
  /** Clock seam for tests. Defaults to `Date.now`. */
  readonly now?: () => number;
}

export interface LockState {
  readonly locked: boolean;
  /** Whole seconds a client should wait; at least 1 when locked, 0 otherwise. */
  readonly retryAfterSeconds: number;
}

/** One login's budget. Times are epoch milliseconds from the injected clock. */
interface Entry {
  failures: number;
  lastFailureMs: number;
  lockedUntilMs: number;
}

const UNLOCKED: LockState = { locked: false, retryAfterSeconds: 0 };

export class LoginThrottle {
  private readonly failureLimit: number;
  private readonly lockoutMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  /** Insertion order is LRU order: a mutated key is deleted and re-set to move it to the end. */
  private readonly entries = new Map<string, Entry>();
  /** When the whole map was last swept for stale entries, so the sweep is not per-request. */
  private lastSweepMs: number;

  constructor(options: LoginThrottleOptions) {
    const { failureLimit, lockoutMs, maxEntries = 10_000, now = Date.now } = options;
    if (!Number.isInteger(failureLimit) || failureLimit < 1) {
      throw new Error(`failureLimit must be an integer >= 1, got ${failureLimit}.`);
    }
    if (!Number.isInteger(lockoutMs) || lockoutMs < 1) {
      throw new Error(`lockoutMs must be an integer >= 1, got ${lockoutMs}.`);
    }
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new Error(`maxEntries must be an integer >= 1, got ${maxEntries}.`);
    }
    this.failureLimit = failureLimit;
    this.lockoutMs = lockoutMs;
    this.maxEntries = maxEntries;
    this.now = now;
    this.lastSweepMs = now();
  }

  /**
   * Whether `login` is locked right now.
   *
   * **Never mutates.** A successful login has to be able to ask without spending or resetting
   * anything, and a peeking request must not refresh a victim's lockout.
   */
  check(login: string): LockState {
    if (login.length === 0) return UNLOCKED;
    const entry = this.entries.get(normalizeLogin(login));
    if (entry === undefined) return UNLOCKED;
    const now = this.now();
    if (entry.lockedUntilMs <= now) return UNLOCKED;
    return {
      locked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.lockedUntilMs - now) / 1000)),
    };
  }

  /**
   * Records one failed attempt.
   *
   * The failure budget decays over the same window as the lockout: a failure that arrives a full
   * `lockoutMs` or more after the last one starts again at one, so occasional typos never
   * accumulate into a lockout while a burst does. Reaching `failureLimit` sets a lockout; failures
   * before that are answered normally, so the threshold itself is not hidden.
   */
  recordFailure(login: string): void {
    // An empty login was rejected before it could be an account; counting it under one key would
    // let invalid traffic lock an account that no one tried to reach.
    if (login.length === 0) return;
    const key = normalizeLogin(login);
    const now = this.now();

    const existing = this.entries.get(key);
    if (existing === undefined) this.makeRoom(now);

    let entry = existing;
    if (entry === undefined) {
      entry = { failures: 0, lastFailureMs: 0, lockedUntilMs: 0 };
    } else if (entry.lockedUntilMs <= now && now - entry.lastFailureMs >= this.lockoutMs) {
      // The budget restarts only once it has fully decayed - `>=`, so a failure at the exact
      // expiry millisecond agrees with `check`'s `<=`. A failure while still locked would extend
      // the lockout instead, but neither route reaches that: both call `check()` first and refuse.
      // The extension is only a guard for a direct caller of this method.
      entry.failures = 0;
    }

    entry.failures += 1;
    entry.lastFailureMs = now;
    entry.lockedUntilMs = entry.failures >= this.failureLimit ? now + this.lockoutMs : 0;

    // Move the key to the end: `Map` iteration order is insertion order, and eviction drops the
    // first key it sees, so the entries that keep failing are the ones kept.
    this.entries.delete(key);
    this.entries.set(key, entry);
  }

  /** Forgets a login's failures. Called when a login succeeds, so a real player is not punished. */
  clear(login: string): void {
    if (login.length === 0) return;
    this.entries.delete(normalizeLogin(login));
  }

  /** How many logins are tracked. Exposed so eviction can be tested rather than assumed. */
  get size(): number {
    return this.entries.size;
  }

  /**
   * Keeps the map bounded.
   *
   * Fully stale entries (unlocked, and untouched for a whole window) are dropped first, because
   * forgetting those costs nothing. The map is only swept once per window unless it is at its cap,
   * so the common case - a handful of failures - never pays for a scan.
   *
   * At the cap the least recently failed entries are dropped **even if they are live**, a locked
   * one included: a bounded map is worth more than any single lockout.
   */
  private makeRoom(now: number): void {
    if (this.entries.size < this.maxEntries && now - this.lastSweepMs <= this.lockoutMs) return;
    this.lastSweepMs = now;

    for (const [key, entry] of this.entries) {
      if (entry.lockedUntilMs <= now && now - entry.lastFailureMs >= this.lockoutMs) {
        this.entries.delete(key);
      }
    }

    // Still full of live entries: drop the least recently failed ones. A full map must not stop
    // counting the login in front of it, and forgetting an old budget only means it starts again
    // from zero - the alternative is an unbounded map, which is a memory exhaustion path.
    for (const key of this.entries.keys()) {
      if (this.entries.size < this.maxEntries) break;
      this.entries.delete(key);
    }
  }
}
