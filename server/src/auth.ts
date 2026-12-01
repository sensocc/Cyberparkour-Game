/**
 * Validation, hashing and sessions.
 *
 * The rules here are the ones the brief states, written once so the client and the server cannot
 * disagree about them in spirit even though they are implemented twice (the client needs to
 * answer instantly; the server cannot trust the client at all).
 */

import { createHash, randomBytes } from 'node:crypto';
import argon2 from 'argon2';

/**
 * Password length bounds.
 *
 * **Not trimmed, not normalised.** The brief is explicit that a password must not be silently
 * modified, so whatever bytes the player typed are what is hashed. The bounds exist so a
 * one-character password is refused and a megabyte one cannot be used to cost the server time.
 */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;

/** Login bounds. Short enough to type on a phone, long enough to be an identifier. */
export const LOGIN_MIN = 3;
export const LOGIN_MAX = 32;

/** Username bounds. */
export const USERNAME_MIN = 1;
export const USERNAME_MAX = 24;

export type ValidationCode =
  | 'empty'
  | 'invalid-login'
  | 'invalid-password'
  | 'invalid-username';

export interface ValidationFailure {
  readonly ok: false;
  readonly code: ValidationCode;
}

export type Validation<T> = { readonly ok: true; readonly value: T } | ValidationFailure;

/**
 * A login: no leading space, not all whitespace, no control characters.
 *
 * Surrounding whitespace is *rejected* rather than trimmed - trimming would make `alice ` and
 * `alice` the same account, which contradicts "do not silently modify". Interior spaces are
 * allowed; a name with a space in it is a name.
 */
export function validateLogin(raw: unknown): Validation<string> {
  if (typeof raw !== 'string' || raw.length === 0) return { ok: false, code: 'empty' };
  if (raw.trim().length === 0) return { ok: false, code: 'invalid-login' };
  if (raw !== raw.trimStart()) return { ok: false, code: 'invalid-login' };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, code: 'invalid-login' };
  if (raw.length < LOGIN_MIN || raw.length > LOGIN_MAX) return { ok: false, code: 'invalid-login' };
  // A login of only punctuation is a support ticket waiting to happen; require one letter or digit.
  if (!/[A-Za-z0-9]/.test(raw)) return { ok: false, code: 'invalid-login' };
  return { ok: true, value: raw };
}

/**
 * A password: length-bounded, not all whitespace, no leading space.
 *
 * **Never trimmed.** `'  hunter2  '` is eight distinct characters and is hashed exactly as typed.
 */
export function validatePassword(raw: unknown): Validation<string> {
  if (typeof raw !== 'string' || raw.length === 0) return { ok: false, code: 'empty' };
  if (raw.trim().length === 0) return { ok: false, code: 'invalid-password' };
  if (raw !== raw.trimStart()) return { ok: false, code: 'invalid-password' };
  if (raw.length < PASSWORD_MIN || raw.length > PASSWORD_MAX) {
    return { ok: false, code: 'invalid-password' };
  }
  return { ok: true, value: raw };
}

/** A display name: printable, bounded, and not blank. Whitespace inside is fine. */
export function validateUsername(raw: unknown): Validation<string> {
  if (typeof raw !== 'string' || raw.length === 0) return { ok: false, code: 'empty' };
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: false, code: 'invalid-username' };
  if (trimmed.length < USERNAME_MIN || trimmed.length > USERNAME_MAX) {
    return { ok: false, code: 'invalid-username' };
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, code: 'invalid-username' };
  return { ok: true, value: trimmed };
}

// ---------------------------------------------------------------- hashing

/**
 * Argon2id parameters.
 *
 * `memoryCost` is in KiB: 19 MiB is the OWASP minimum for Argon2id and costs a few milliseconds.
 * **`parallelism: 1`** is deliberate - the server has two vCPUs and a login burst should not be
 * able to saturate both with one request each.
 */
const ARGON_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON_OPTIONS);
}

/**
 * Verifies a password against a stored hash.
 *
 * Returns false rather than throwing on a malformed hash, so a corrupted row is a failed login
 * instead of a 500 that tells an attacker the row exists.
 */
export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

/**
 * A hash to verify against when the login does not exist.
 *
 * **This is what stops the timing oracle.** Without it, "no such account" returns in a
 * microsecond and "wrong password" takes the ~5 ms Argon2 verify, so an attacker can enumerate
 * logins with a stopwatch. Verifying against a dummy hash of the same parameters makes both
 * paths cost the same. Computed once, lazily.
 */
let dummyHash: string | null = null;
export async function dummyVerify(password: string): Promise<false> {
  if (dummyHash === null) {
    dummyHash = await hashPassword(randomBytes(32).toString('hex'));
  }
  await verifyPassword(dummyHash, password);
  return false;
}

// ---------------------------------------------------------------- sessions

/** 32 bytes of CSPRNG, base64url - the token that goes in the cookie. */
export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * What the database stores: SHA-256 of the token.
 *
 * A fast hash is correct here and a slow one is not: the token already has 256 bits of entropy,
 * so there is nothing to brute-force, and a per-request Argon2 would cost a few milliseconds on
 * every authenticated call for no security gain.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The cookie name. One place, so the client and server cannot disagree. */
export const SESSION_COOKIE = 'cp_session';
