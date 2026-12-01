import { describe, expect, it } from 'vitest';

import {
  PASSWORD_MAX,
  PASSWORD_MIN,
  USERNAME_MAX,
  dummyVerify,
  hashPassword,
  hashToken,
  newSessionToken,
  validateLogin,
  validatePassword,
  validateUsername,
  verifyPassword,
} from './auth.js';

describe('validateLogin', () => {
  it('accepts a normal login', () => {
    expect(validateLogin('night_runner')).toEqual({ ok: true, value: 'night_runner' });
  });

  it('rejects empty and whitespace-only', () => {
    expect(validateLogin('')).toEqual({ ok: false, code: 'empty' });
    expect(validateLogin('   ')).toEqual({ ok: false, code: 'invalid-login' });
  });

  it('rejects a leading space rather than trimming it', () => {
    // Trimming would silently make ` alice` and `alice` the same account.
    expect(validateLogin(' alice')).toEqual({ ok: false, code: 'invalid-login' });
  });

  it('rejects strings with no letter or digit', () => {
    expect(validateLogin('...')).toEqual({ ok: false, code: 'invalid-login' });
  });

  it('rejects out-of-range lengths', () => {
    expect(validateLogin('ab')).toEqual({ ok: false, code: 'invalid-login' });
    expect(validateLogin('a'.repeat(33))).toEqual({ ok: false, code: 'invalid-login' });
  });

  it('rejects control characters', () => {
    expect(validateLogin('ali\u0000ce')).toEqual({ ok: false, code: 'invalid-login' });
  });
});

describe('validatePassword', () => {
  it('accepts a password at the minimum length', () => {
    const password = 'a'.repeat(PASSWORD_MIN);
    expect(validatePassword(password)).toEqual({ ok: true, value: password });
  });

  it('never trims a password', () => {
    // The whole point: spaces are characters. A leading space is *invalid*, not removed.
    expect(validatePassword(' hunter2')).toEqual({ ok: false, code: 'invalid-password' });
    expect(validatePassword('hunter2 ')).toEqual({ ok: true, value: 'hunter2 ' });
  });

  it('rejects too short and too long', () => {
    expect(validatePassword('a'.repeat(PASSWORD_MIN - 1))).toEqual({
      ok: false,
      code: 'invalid-password',
    });
    expect(validatePassword('a'.repeat(PASSWORD_MAX + 1))).toEqual({
      ok: false,
      code: 'invalid-password',
    });
  });

  it('rejects whitespace-only', () => {
    expect(validatePassword('          ')).toEqual({ ok: false, code: 'invalid-password' });
  });
});

describe('validateUsername', () => {
  it('trims and accepts', () => {
    expect(validateUsername('  night  ')).toEqual({ ok: true, value: 'night' });
  });

  it('rejects blank and overlong', () => {
    expect(validateUsername('   ')).toEqual({ ok: false, code: 'invalid-username' });
    expect(validateUsername('a'.repeat(USERNAME_MAX + 1))).toEqual({
      ok: false,
      code: 'invalid-username',
    });
  });
});

describe('password hashing', () => {
  it('round-trips an Argon2id hash', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    // The hash must not contain the password.
    expect(hash).not.toContain('correct horse battery');
    await expect(verifyPassword(hash, 'correct horse battery')).resolves.toBe(true);
    await expect(verifyPassword(hash, 'wrong')).resolves.toBe(false);
  });

  it('produces a different hash for the same password each time', async () => {
    const first = await hashPassword('same-password');
    const second = await hashPassword('same-password');
    expect(first).not.toBe(second);
  });

  it('fails closed on a malformed hash instead of throwing', async () => {
    await expect(verifyPassword('not-a-hash', 'anything')).resolves.toBe(false);
  });

  it('dummyVerify always returns false', async () => {
    await expect(dummyVerify('anything')).resolves.toBe(false);
  });
});

describe('session tokens', () => {
  it('are random and URL-safe', () => {
    const a = newSessionToken();
    const b = newSessionToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(a.length).toBeGreaterThanOrEqual(40);
  });

  it('hash to a stable SHA-256 hex digest', () => {
    const token = 'fixed-token';
    const hash = hashToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(token)).toBe(hash);
    expect(hash).not.toContain(token);
  });
});
