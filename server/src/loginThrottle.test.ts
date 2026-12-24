import { describe, expect, it } from 'vitest';

import { LoginThrottle, normalizeLogin, type LoginThrottleOptions } from './loginThrottle.js';

/** A hand-cranked clock: these tests never wait, and never read the wall clock. */
function clock(start = 1_000_000) {
  let now = start;
  return {
    now: (): number => now,
    advance: (ms: number): void => {
      now += ms;
    },
  };
}

function throttleWith(overrides: Partial<LoginThrottleOptions> = {}) {
  const time = clock();
  const throttle = new LoginThrottle({
    failureLimit: 3,
    lockoutMs: 60_000,
    now: time.now,
    ...overrides,
  });
  return { throttle, time };
}

describe('normalizeLogin', () => {
  it('lowercases', () => {
    expect(normalizeLogin('NiGhT_Runner')).toBe('night_runner');
  });

  it('does not trim', () => {
    // `lower(login)` is the database's comparison, and `alice ` is a different login there. Trimming
    // would let a trailing space spend the real account's failure budget.
    expect(normalizeLogin('alice ')).toBe('alice ');
    expect(normalizeLogin(' alice')).toBe(' alice');
  });
});

describe('LoginThrottle', () => {
  it('answers failures below the limit normally', () => {
    const { throttle } = throttleWith();
    throttle.recordFailure('alice');
    expect(throttle.check('alice')).toEqual({ locked: false, retryAfterSeconds: 0 });
    throttle.recordFailure('alice');
    expect(throttle.check('alice')).toEqual({ locked: false, retryAfterSeconds: 0 });
  });

  it('locks at the limit, for the whole lockout window', () => {
    const { throttle } = throttleWith({ failureLimit: 3, lockoutMs: 60_000 });
    throttle.recordFailure('alice');
    throttle.recordFailure('alice');
    throttle.recordFailure('alice');
    expect(throttle.check('alice')).toEqual({ locked: true, retryAfterSeconds: 60 });
  });

  it('folds case, so failures under ALICE lock alice', () => {
    const { throttle } = throttleWith({ failureLimit: 1 });
    throttle.recordFailure('ALICE');
    expect(throttle.check('alice').locked).toBe(true);
    expect(throttle.check('Alice').locked).toBe(true);
  });

  it('rounds retryAfterSeconds up and never reports zero while locked', () => {
    const { throttle, time } = throttleWith({ failureLimit: 1, lockoutMs: 1_500 });
    throttle.recordFailure('alice');
    // 1500 ms left: 1.5 s, rounded up.
    expect(throttle.check('alice').retryAfterSeconds).toBe(2);
    time.advance(1_000);
    // 500 ms left still asks for a second, not zero.
    expect(throttle.check('alice').retryAfterSeconds).toBe(1);
    time.advance(499);
    // One millisecond left, still a second: a zero would tell the client to retry too early.
    expect(throttle.check('alice')).toEqual({ locked: true, retryAfterSeconds: 1 });
  });

  it('unlocks after the lockout window', () => {
    const { throttle, time } = throttleWith({ failureLimit: 2, lockoutMs: 60_000 });
    throttle.recordFailure('alice');
    throttle.recordFailure('alice');
    expect(throttle.check('alice').locked).toBe(true);
    time.advance(60_000);
    expect(throttle.check('alice')).toEqual({ locked: false, retryAfterSeconds: 0 });
  });

  it('starts a fresh budget at the exact expiry millisecond, not a re-lock', () => {
    const { throttle, time } = throttleWith({ failureLimit: 3, lockoutMs: 60_000 });
    throttle.recordFailure('alice');
    throttle.recordFailure('alice');
    expect(throttle.check('alice').locked).toBe(false);
    time.advance(60_000);
    // At exactly `lastFailureMs + lockoutMs` the old budget has decayed. Had it not, this third
    // failure would be the limit of three and lock; instead it starts the new budget at one.
    throttle.recordFailure('alice');
    expect(throttle.check('alice').locked).toBe(false);
    // The new budget really is at one: two more failures reach three and lock.
    throttle.recordFailure('alice');
    expect(throttle.check('alice').locked).toBe(false);
    throttle.recordFailure('alice');
    expect(throttle.check('alice').locked).toBe(true);
  });

  it('starts a fresh budget after the window, so one late failure does not re-lock', () => {
    const { throttle, time } = throttleWith({ failureLimit: 3, lockoutMs: 60_000 });
    throttle.recordFailure('alice');
    throttle.recordFailure('alice');
    time.advance(60_001);
    throttle.recordFailure('alice');
    expect(throttle.check('alice').locked).toBe(false);
  });

  it('never locks when failures are spread wider than the window', () => {
    const { throttle, time } = throttleWith({ failureLimit: 3, lockoutMs: 60_000 });
    throttle.recordFailure('alice');
    time.advance(61_000);
    throttle.recordFailure('alice');
    time.advance(61_000);
    throttle.recordFailure('alice');
    expect(throttle.check('alice').locked).toBe(false);
  });

  it('check does not alter the budget or extend the lockout', () => {
    const { throttle, time } = throttleWith({ failureLimit: 2, lockoutMs: 60_000 });
    throttle.recordFailure('alice');
    throttle.recordFailure('alice');
    time.advance(30_000);
    expect(throttle.check('alice').retryAfterSeconds).toBe(30);
    expect(throttle.check('alice').retryAfterSeconds).toBe(30);
    time.advance(30_000);
    expect(throttle.check('alice').locked).toBe(false);
  });

  it('clears a login on success', () => {
    const { throttle } = throttleWith({ failureLimit: 2 });
    throttle.recordFailure('alice');
    throttle.recordFailure('alice');
    expect(throttle.check('alice').locked).toBe(true);
    throttle.clear('alice');
    expect(throttle.check('alice')).toEqual({ locked: false, retryAfterSeconds: 0 });
    // A cleared login really has a full budget again, not just an unlocked flag.
    throttle.recordFailure('alice');
    expect(throttle.check('alice').locked).toBe(false);
  });

  it('keeps logins independent', () => {
    const { throttle } = throttleWith({ failureLimit: 1 });
    throttle.recordFailure('alice');
    expect(throttle.check('alice').locked).toBe(true);
    expect(throttle.check('bob').locked).toBe(false);
  });

  it('ignores an empty login', () => {
    const { throttle } = throttleWith({ failureLimit: 1 });
    throttle.recordFailure('');
    expect(throttle.check('')).toEqual({ locked: false, retryAfterSeconds: 0 });
    expect(throttle.size).toBe(0);
  });

  it('stays bounded, forgetting the least recently failed login', () => {
    const { throttle } = throttleWith({ failureLimit: 5, maxEntries: 2 });
    throttle.recordFailure('alice');
    throttle.recordFailure('bob');
    throttle.recordFailure('carol');
    expect(throttle.size).toBe(2);
    // Alice was the oldest and is the one evicted; bob survived.
    expect(throttle.check('alice').locked).toBe(false);
    // Bob already had one failure; four more reach the limit of five and lock him.
    for (let attempt = 0; attempt < 4; attempt += 1) throttle.recordFailure('bob');
    expect(throttle.check('bob').locked).toBe(true);
  });

  it('rejects a failure limit or lockout that is not a positive integer', () => {
    for (const failureLimit of [0, -1, 2.5, Number.NaN]) {
      expect(() => new LoginThrottle({ failureLimit, lockoutMs: 1_000 })).toThrow(
        /failureLimit/,
      );
    }
    for (const lockoutMs of [0, -1, 1.5, Number.NaN]) {
      expect(() => new LoginThrottle({ failureLimit: 1, lockoutMs })).toThrow(/lockoutMs/);
    }
  });
});
