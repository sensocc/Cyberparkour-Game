/**
 * Configuration, read once from the environment.
 *
 * **No secret is ever hardcoded, and nothing here reaches the client.** The game bundle is
 * static; only this server knows the database password and the session settings. A missing
 * required variable is a startup failure rather than a silent default, because a server that
 * boots with an empty database password is worse than one that refuses to boot.
 */

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Loads `server/.env` once, before anything reads `process.env`.
 *
 * **Without this the deployed server had a `.env` it never read** - `npm run migrate` failed with
 * "Missing required environment variable DATABASE_URL" while the file sat beside it, because Node
 * does not load one by itself. Real environment variables win, so a systemd `Environment=` line
 * or a shell export still overrides the file.
 *
 * Resolved from this module's own location rather than the working directory, so it works however
 * the process is started - `tsx`, `node`, or systemd with any `WorkingDirectory`.
 */
function loadEnvFile(): void {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [join(here, '..', '.env'), join(here, '..', '..', '.env')];
    for (const file of candidates) {
      if (!existsSync(file)) continue;
      // `process.loadEnvFile` (Node 20.12+) does not overwrite already-set variables.
      process.loadEnvFile?.(file);
      return;
    }
  } catch {
    // A missing or unreadable file is not fatal here: `required()` below reports the real
    // problem by naming the variable that is actually absent.
  }
}

loadEnvFile();

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable ${name}.`);
  }
  return value;
}

function optional(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const value = env[name];
  return value === undefined || value === '' ? fallback : value;
}

/**
 * A bounded integer from the environment.
 *
 * **Plain decimal digits only.** `Number` would read `'0x10'`, `' 5'`, `'5 '`, `'1e3'` and
 * `'+5'` as 16, 5, 5, 1000 and 5, but an operator who writes one of those means something this
 * config should not silently reinterpret, so the raw value must match `/^\d+$/` before the bounds
 * are applied.
 *
 * **Rejected loudly rather than coerced.** `Number('abc')` is `NaN`, `Number('5.5')` is not a
 * whole number, and a `max` of `NaN` makes the rate limiter fall back to a different ceiling than
 * the operator asked for. Empty means "use the default", the same as `optional`.
 */
function readInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  // A non-digit string becomes `NaN` and falls through to the same error as an out-of-range one:
  // one message shape for every way a value can be wrong, naming the variable and its bounds.
  const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(
      `Invalid environment variable ${name}: expected an integer between ${min} and ${max}, got "${raw}".`,
    );
  }
  return value;
}

/**
 * The deployment's git commit sha: full 40-character hex, or `unknown` when the
 * operator has not stamped one. Kept full internally so it can be matched
 * against the game build later.
 */
function readDeploymentSha(env: NodeJS.ProcessEnv): string {
  const raw = env['BUILD_SHA'];
  if (raw === undefined || raw === '') return 'unknown';
  if (!/^[0-9a-f]{40}$/i.test(raw)) {
    throw new Error(
      `Invalid environment variable BUILD_SHA: expected a 40-character hexadecimal git sha, got "${raw}".`,
    );
  }
  return raw.toLowerCase();
}

export interface ServerConfig {
  /** Git commit sha of this server deployment, or `unknown` when unset. */
  readonly sha: string;
  readonly port: number;
  readonly host: string;
  readonly databaseUrl: string;
  /**
   * Where the game is served from, for CORS.
   *
   * A comma-separated list. The deployed game is on GitHub Pages and the API on the VPS, so
   * these are different origins - and the session cookie has to be allowed across them.
   */
  readonly allowedOrigins: readonly string[];
  /** Session lifetime. Seven days: long enough to not nag, short enough to expire stale ones. */
  readonly sessionTtlSeconds: number;
  /**
   * Whether cookies carry `Secure`.
   *
   * Always true in production. The flag exists so a test can run the server over plain HTTP on
   * localhost, where a `Secure` cookie would silently never be sent.
   */
  readonly secureCookies: boolean;
  /** Wrong passwords allowed for one login before the next attempt is refused. */
  readonly authLoginFailureLimit: number;
  /** How long a login's failure budget and lockout last. Seconds; `server.ts` converts once. */
  readonly authLoginLockoutSeconds: number;
  /** Requests allowed from one IP in `rateLimitWindowSeconds`, across every route. */
  readonly rateLimitMax: number;
  /** The per-IP window. Seconds; `server.ts` converts once. */
  readonly rateLimitWindowSeconds: number;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const origins = optional(
    env,
    'ALLOWED_ORIGINS',
    'https://sensocc.github.io,http://localhost:5173',
  )
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  return {
    sha: readDeploymentSha(env),
    port: Number(optional(env, 'PORT', '3000')),
    host: optional(env, 'HOST', '127.0.0.1'),
    databaseUrl: required(env, 'DATABASE_URL'),
    allowedOrigins: origins,
    sessionTtlSeconds: Number(
      optional(env, 'SESSION_TTL_SECONDS', String(7 * 24 * 60 * 60)),
    ),
    secureCookies: optional(env, 'COOKIE_SECURE', 'true') !== 'false',
    // The per-IP ceiling is not new: 20 requests a minute is what this server already enforced.
    // The per-login budget is new: five wrong attempts lock that login for five minutes.
    authLoginFailureLimit: readInt(env, 'AUTH_LOGIN_FAILURE_LIMIT', 5, 1, 1000),
    authLoginLockoutSeconds: readInt(env, 'AUTH_LOGIN_LOCKOUT_SECONDS', 300, 1, 86_400),
    rateLimitMax: readInt(env, 'RATE_LIMIT_MAX', 20, 1, 100_000),
    rateLimitWindowSeconds: readInt(env, 'RATE_LIMIT_WINDOW_SECONDS', 60, 1, 86_400),
  };
}
