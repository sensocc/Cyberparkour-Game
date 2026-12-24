/**
 * The account API, as the client sees it.
 *
 * One small module that owns the fetch calls, the cookie journey and the error codes, so the UI
 * never touches `fetch` and never parses a server message. The messages the player reads are
 * chosen here from stable codes rather than relayed from the server, which means the wording can
 * be changed without a deploy on both sides - and means a hostile server cannot inject copy.
 *
 * **Nothing here stores a password, a hash or a token.** The session lives in an HttpOnly cookie
 * that script cannot read by design; this module's job is to let the browser carry it.
 */

/** The shape of an account, as the server is willing to describe it. */
export interface Account {
  /** Storage id, decimal. */
  readonly uid: string;
  /** The same id padded to nine digits, for display. */
  readonly uidFormatted: string;
  readonly login: string;
  readonly username: string;
}

/**
 * The server's stable error codes, mapped to what a player reads.
 *
 * A `Record` with every code listed, so adding one server-side without adding it here is a
 * type error rather than a blank dialog.
 */
export type AccountErrorCode =
  | 'empty_fields'
  | 'invalid_login'
  | 'invalid_password'
  | 'invalid_username'
  | 'passwords_differ'
  | 'login_taken'
  | 'bad_credentials'
  | 'not_authenticated'
  | 'rate_limited'
  | 'server_error'
  | 'timeout'
  | 'network';

const MESSAGES: Readonly<Record<AccountErrorCode, string>> = {
  empty_fields: 'Please fill in all login/password fields.',
  invalid_login: 'Invalid login/password.',
  invalid_password: 'Invalid login/password.',
  invalid_username: 'Invalid username.',
  passwords_differ: 'Passwords have to match.',
  login_taken: 'This login is already taken.',
  bad_credentials: 'Incorrect login or password.',
  not_authenticated: 'You are not logged in.',
  rate_limited: 'Too many attempts. Wait a moment and try again.',
  server_error: 'Something went wrong. Try again.',
  timeout: 'The request timed out or was cancelled. Check your connection and try again.',
  network: 'Cannot reach the server. Check your connection and try again.',
};

/** A failure the UI can render without knowing anything about HTTP. */
export class AccountError extends Error {
  readonly code: AccountErrorCode;

  constructor(code: AccountErrorCode, message?: string, cause?: unknown) {
    super(message ?? MESSAGES[code], cause === undefined ? undefined : { cause });
    this.name = 'AccountError';
    this.code = code;
  }
}

/** The base URL of the API. Configured at build time; see `.env` / `VITE_API_URL`. */
/**
 * The deployed API.
 *
 * **A public URL, not a secret** - it is in every browser's network tab the moment a player
 * registers. Hardcoding it as the fallback is what lets the GitHub Pages build work with no CI
 * configuration; `VITE_API_URL` overrides it for a local server, a staging box or a future domain.
 *
 * The hostname is a wildcard-DNS name that resolves to the VPS address, which is why it encodes
 * an IP. Moving to a real domain is one DNS record and one environment variable - see the board.
 */
export const PRODUCTION_API = 'https://178-128-198-125.sslip.io';

export function defaultApiBase(): string {
  const fromEnv =
    typeof import.meta !== 'undefined'
      ? (import.meta as { env?: Record<string, string | undefined> }).env?.['VITE_API_URL']
      : undefined;
  if (typeof fromEnv === 'string' && fromEnv.length > 0) return fromEnv.replace(/\/+$/, '');
  return PRODUCTION_API;
}

export interface AccountClientOptions {
  /** Where the API lives, e.g. `https://example.com`. Empty means same origin. */
  readonly baseUrl?: string;
  /** Injectable for tests. */
  readonly fetchImpl?: typeof fetch;
  /** How long a single request may take before it is abandoned. */
  readonly timeoutMs?: number;
}

/**
 * How long a request may hang before the client gives up.
 *
 * **Without this, a stalled connection disabled the form for the rest of the session.** The
 * panel sets `busy` before the request and clears it in `.finally`; a `fetch` that never settles
 * (a captive portal, a dropped Wi-Fi handshake, a proxy holding the socket) never reaches
 * `.finally`, so every submit stayed disabled with no error and no way out but a reload. Fifteen
 * seconds is longer than a slow mobile round trip and far shorter than a player's patience.
 */
export const REQUEST_TIMEOUT_MS = 15_000;

/**
 * The client.
 *
 * Every call resolves to data or throws an `AccountError`. Nothing returns `null` to mean
 * "failed", because `null` is what "logged out" means and the two must not be confused.
 */
export class AccountClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: AccountClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? defaultApiBase()).replace(/\/+$/, '');
    // **`window.fetch` must not be stored and called as a method.**
    //
    // A captured `fetch` invoked as `this.fetchImpl(...)` is a method call, and the browser
    // rejects it with `TypeError: Illegal invocation` because `this` is no longer the `Window`.
    // The rejection was caught by `request()` and reported as "Cannot reach the server", so
    // registration failed in every browser while curl against the same endpoint returned 200.
    // The arrow keeps the call a plain function call, which is what `fetch` expects.
    const underlying = options.fetchImpl ?? (globalThis.fetch as typeof fetch);
    this.fetchImpl = (input, init) => underlying(input, init);
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  /**
   * The one place a request is made.
   *
   * `credentials: 'include'` is what carries the session cookie across origins; without it the
   * login would succeed and the very next request would be logged out.
   */
  private async request<T>(path: string, init: RequestInit): Promise<T> {
    let response: Response;
    let text: string;
    try {
      // **`content-type` only when there is actually a body.** Sending it on a bodyless POST
      // makes Fastify reject the request outright: `FST_ERR_CTP_EMPTY_JSON_BODY`,
      // "Body cannot be empty when content-type is set to 'application/json'". Logout is a
      // bodyless POST, so the player appeared to log out locally while the server session and
      // its cookie lived on - the opposite of what "log out" means.
      const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) };
      if (init.body !== undefined && init.body !== null) headers['content-type'] = 'application/json';

      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        credentials: 'include',
        headers,
        // A request that never settles would leave the form disabled for ever; see
        // `REQUEST_TIMEOUT_MS`. `AbortSignal.timeout` is a plain DOM API, available wherever the
        // game runs, and its TimeoutError/AbortError is classified separately from a transport
        // failure below. The same signal also covers consuming the response body, so `text()`
        // belongs inside this try/catch rather than after it.
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      text = await response.text();
    } catch (error) {
      // A timeout or abort is a different player-facing problem from a transport failure (wrong
      // host, no connection, DNS, TLS, CORS). Classify TimeoutError/AbortError separately while
      // keeping every other rejection on `network`, and preserve the original error as `cause`
      // for logs without exposing any server-provided text.
      const code: AccountErrorCode = isTimeoutOrAbort(error) ? 'timeout' : 'network';
      throw new AccountError(code, undefined, error);
    }

    // 204 and other empty successes.
    const payload: unknown = text.length > 0 ? safeJson(text) : null;

    if (!response.ok) {
      const code = errorCodeOf(payload);
      throw new AccountError(code);
    }
    return payload as T;
  }

  async register(login: string, password: string, confirmPassword: string): Promise<Account> {
    const body = await this.request<{ account: Account }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ login, password, confirmPassword }),
    });
    return body.account;
  }

  async login(login: string, password: string): Promise<Account> {
    const body = await this.request<{ account: Account }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ login, password }),
    });
    return body.account;
  }

  /**
   * Ends the session.
   *
   * Deliberately tolerant: a logout that fails on the network still clears local state, because a
   * player who asked to be logged out must not be left looking logged in. The server session
   * expires on its own if it was never actually deleted.
   */
  async logout(): Promise<void> {
    try {
      await this.request<{ ok: true }>('/api/auth/logout', { method: 'POST' });
    } catch {
      // Swallowed on purpose. See above.
    }
  }

  /** The account behind the current session, or null when there is none. */
  async me(): Promise<Account | null> {
    try {
      const body = await this.request<{ account: Account }>('/api/account/me', { method: 'GET' });
      return body.account;
    } catch (error) {
      if (error instanceof AccountError && error.code === 'not_authenticated') return null;
      throw error;
    }
  }

  async setUsername(username: string): Promise<Account> {
    const body = await this.request<{ account: Account }>('/api/account/username', {
      method: 'PATCH',
      body: JSON.stringify({ username }),
    });
    return body.account;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Whether a fetch rejection is an abort or an `AbortSignal.timeout` expiry. */
function isTimeoutOrAbort(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}

/** Pulls `error.code` out of a payload, defaulting to a generic server error. */
function errorCodeOf(payload: unknown): AccountErrorCode {
  if (typeof payload === 'object' && payload !== null && 'error' in payload) {
    const error = (payload as { error?: unknown }).error;
    if (typeof error === 'object' && error !== null && 'code' in error) {
      const code = (error as { code?: unknown }).code;
      if (typeof code === 'string' && code in MESSAGES) return code as AccountErrorCode;
    }
  }
  return 'server_error';
}

/** The message for a code, for a screen that holds only the error. */
export function messageFor(error: unknown): string {
  if (error instanceof AccountError) return error.message;
  return MESSAGES.server_error;
}
