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

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable ${name}.`);
  }
  return value;
}

function optional(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

export interface ServerConfig {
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
}

export function readConfig(_env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const origins = optional(
    'ALLOWED_ORIGINS',
    'https://sensocc.github.io,http://localhost:5173',
  )
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  return {
    port: Number(optional('PORT', '3000')),
    host: optional('HOST', '127.0.0.1'),
    databaseUrl: required('DATABASE_URL'),
    allowedOrigins: origins,
    sessionTtlSeconds: Number(optional('SESSION_TTL_SECONDS', String(7 * 24 * 60 * 60))),
    secureCookies: optional('COOKIE_SECURE', 'true') !== 'false',
  };
}
