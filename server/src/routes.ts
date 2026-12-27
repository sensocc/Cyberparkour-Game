/**
 * The accounts API.
 *
 * Five routes, each doing one thing. The shape of every response is deliberately flat and
 * boring: `{ account: { uid, login, username } }` or `{ error: { code, message } }`, because the
 * client has to render it and a control flow built on HTTP status alone is a control flow that
 * breaks the first time a proxy rewrites one.
 *
 * **No route ever returns a password, a hash, or anything derived from one.** The account object
 * this file serialises has three fields and none of them is secret.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import {
  findAccountByLogin,
  findSessionAccount,
  loginExists,
  createAccount,
  createSession,
  deleteSession,
  pruneExpiredSessions,
  updateUsername,
} from './db.js';
import {
  SESSION_COOKIE,
  dummyVerify,
  hashPassword,
  hashToken,
  newSessionToken,
  validateLogin,
  validatePassword,
  validateUsername,
  verifyPassword,
  PASSWORD_MAX,
  PASSWORD_MIN,
  LOGIN_MAX,
  LOGIN_MIN,
  USERNAME_MAX,
  USERNAME_MIN,
} from './auth.js';
import type { ServerConfig } from './config.js';
import type { LoginThrottle } from './loginThrottle.js';

/** What a client is ever told about an account. */
interface PublicAccount {
  readonly uid: string;
  readonly uidFormatted: string;
  readonly login: string;
  readonly username: string;
}

function publicAccount(row: { uid: string; login: string; username: string }): PublicAccount {
  return {
    uid: row.uid,
    uidFormatted: row.uid.padStart(9, '0'),
    login: row.login,
    username: row.username,
  };
}

/**
 * Error codes the client switches on.
 *
 * Stable strings rather than numbers, because the client already has to own the messages for
 * each, and a code is readable in a network tab where `400` is not.
 */
type ErrorCode =
  | 'empty_fields'
  | 'invalid_login'
  | 'invalid_password'
  | 'invalid_username'
  | 'passwords_differ'
  | 'login_taken'
  | 'bad_credentials'
  | 'not_authenticated'
  | 'rate_limited'
  | 'server_error';

/**
 * The one message a rate-limited client is shown.
 *
 * Exported because the per-IP cap in `server.ts` answers with the same body: two limits, one
 * explanation, so the client cannot tell (or care) which one it hit.
 */
export const RATE_LIMITED_MESSAGE = 'Too many attempts. Wait a moment and try again.';

const ERROR_MESSAGES: Readonly<Record<ErrorCode, string>> = {
  empty_fields: 'Please fill in all login/password fields.',
  invalid_login: 'Invalid login/password.',
  invalid_password: 'Invalid login/password.',
  invalid_username: 'Invalid username.',
  passwords_differ: 'Passwords have to match.',
  login_taken: 'This login is already taken.',
  bad_credentials: 'Incorrect login or password.',
  not_authenticated: 'You are not logged in.',
  rate_limited: RATE_LIMITED_MESSAGE,
  server_error: 'Something went wrong. Try again.',
};

function fail(reply: FastifyReply, status: number, code: ErrorCode): void {
  void reply.status(status).send({ error: { code, message: ERROR_MESSAGES[code] } });
}

/**
 * Refuses a request that hit a login's lockout.
 *
 * `Retry-After` is whole seconds. **Nothing reads it yet** - `src/online/account.ts` never looks
 * at response headers, and cross-origin the header is not readable without an
 * `Access-Control-Expose-Headers` entry - so it is there so a future client can show the actual
 * wait. The missing expose header is tracked separately.
 */
function rateLimited(reply: FastifyReply, retryAfterSeconds: number): void {
  reply.header('retry-after', String(retryAfterSeconds));
  fail(reply, 429, 'rate_limited');
}

/** Bodies are `unknown` on purpose: nothing from a client is trusted to have a shape. */
type Body = Record<string, unknown>;

function stringField(body: Body, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(body, key) ? body[key] : undefined;
}

/**
 * Sets (or clears) the session cookie.
 *
 * `httpOnly` so script cannot read it - an XSS bug then cannot steal a session, which for a game
 * with no XSS surface is defence in depth rather than a fix. `sameSite: 'none'` is required
 * because the game is on GitHub Pages and the API on another origin; with `'lax'` the browser
 * would not send the cookie on the fetch. `secure` is mandatory when `sameSite` is `'none'`.
 */
function setSessionCookie(reply: FastifyReply, token: string, config: ServerConfig): void {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'none',
    secure: config.secureCookies,
    maxAge: config.sessionTtlSeconds,
  });
}

function clearSessionCookie(reply: FastifyReply, config: ServerConfig): void {
  reply.clearCookie(SESSION_COOKIE, {
    path: '/',
    httpOnly: true,
    sameSite: 'none',
    secure: config.secureCookies,
  });
}

/** The session token from the request cookie, if there is one. */
function sessionToken(request: FastifyRequest): string | null {
  const value = request.cookies[SESSION_COOKIE];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Starts a session for `uid` and sets the cookie. */
async function beginSession(
  pool: pg.Pool,
  config: ServerConfig,
  reply: FastifyReply,
  uid: string,
): Promise<void> {
  const token = newSessionToken();
  await createSession(pool, hashToken(token), uid, config.sessionTtlSeconds);
  setSessionCookie(reply, token, config);
}

export interface RouteDeps {
  readonly pool: pg.Pool;
  readonly config: ServerConfig;
  readonly throttle: LoginThrottle;
}

export async function registerAccountRoutes(
  app: FastifyInstance,
  deps: RouteDeps,
): Promise<void> {
  const { pool, config, throttle } = deps;

  // ---------------------------------------------------------------- register
  app.post('/api/auth/register', async (request, reply) => {
    const body = (request.body ?? {}) as Body;
    const rawLogin = stringField(body, 'login');
    const rawPassword = stringField(body, 'password');
    const rawConfirm = stringField(body, 'confirmPassword');

    // "Please fill in all login/password fields." - the all-empty case first, so a form left
    // blank gets one message rather than three.
    if (
      (typeof rawLogin !== 'string' || rawLogin.length === 0) ||
      (typeof rawPassword !== 'string' || rawPassword.length === 0) ||
      (typeof rawConfirm !== 'string' || rawConfirm.length === 0)
    ) {
      return fail(reply, 400, 'empty_fields');
    }

    // **Compare before validating.** A mismatched pair is the more useful message even if the
    // password is also too short, because it is the error the player is most likely to have made.
    if (rawPassword !== rawConfirm) {
      return fail(reply, 400, 'passwords_differ');
    }

    const login = validateLogin(rawLogin);
    if (!login.ok) return fail(reply, 400, 'invalid_login');

    // `409 login_taken` is the cheapest account-existence oracle on the server: one request, no
    // password work. Bounding it is the point of counting these failures - the first `limit` 409s
    // are answered normally and the attempt after them gets the 429. A *successful* register
    // proves nothing to an enumerator - the account is theirs either way - so success clears the
    // budget; and spending a victim's budget this way is no worse than the five bad logins the
    // login route already allows.
    //
    // **The budget is shared with failed logins, deliberately**: one counter per normalized login,
    // so probing login names and guessing passwords pay the same toll. Two counters would let an
    // attacker spend each separately; do not "fix" this into a split.
    //
    // The check sits after `validateLogin` but before `validatePassword`, so a locked login answers
    // 429 whatever password shape arrives. On the login route it waits for the absurd-length guard
    // instead - that guard is a length comparison that refuses an oversized body before the
    // lockout is even consulted.
    const lock = throttle.check(login.value);
    if (lock.locked) return rateLimited(reply, lock.retryAfterSeconds);

    const password = validatePassword(rawPassword);
    if (!password.ok) return fail(reply, 400, 'invalid_password');

    if (await loginExists(pool, login.value)) {
      throttle.recordFailure(login.value);
      return fail(reply, 409, 'login_taken');
    }

    const passwordHash = await hashPassword(password.value);
    try {
      const account = await createAccount(pool, login.value, passwordHash);
      throttle.clear(login.value);
      await beginSession(pool, config, reply, account.uid);
      return reply.send({ account: publicAccount(account) });
    } catch (error) {
      // The unique index is the authority. Two requests that both passed `loginExists` land
      // here, and the second gets the honest answer rather than a 500.
      if (isUniqueViolation(error)) {
        throttle.recordFailure(login.value);
        return fail(reply, 409, 'login_taken');
      }
      throw error;
    }
  });

  // ---------------------------------------------------------------- login
  app.post('/api/auth/login', async (request, reply) => {
    const body = (request.body ?? {}) as Body;
    const rawLogin = stringField(body, 'login');
    const rawPassword = stringField(body, 'password');

    if (typeof rawLogin !== 'string' || rawLogin.length === 0) {
      return fail(reply, 400, 'empty_fields');
    }
    if (typeof rawPassword !== 'string' || rawPassword.length === 0) {
      return fail(reply, 400, 'empty_fields');
    }

    // **Login accepts anything the password field might contain, but rejects an absurd length
    // before hashing.** A 10 MB password would otherwise cost the server a verify cycle.
    if (rawPassword.length > PASSWORD_MAX || rawLogin.length > LOGIN_MAX) {
      return fail(reply, 400, 'bad_credentials');
    }

    // **Before the lookup and the verify, not after.** A locked login must not cost an Argon2
    // cycle, and the check must be the first thing that happens so no branch below can be timed to
    // learn whether the account exists. The first `limit` failures get their 401; the attempt
    // after those gets the 429.
    const lock = throttle.check(rawLogin);
    if (lock.locked) return rateLimited(reply, lock.retryAfterSeconds);

    const account = await findAccountByLogin(pool, rawLogin);
    // **Same work either way.** A missing account verifies against a dummy hash, so the response
    // time does not reveal whether the login exists.
    const ok = account
      ? await verifyPassword(account.passwordHash, rawPassword)
      : await dummyVerify(rawPassword);

    if (!account || !ok) {
      // An unknown login takes the same path and the same budget as a known one, so a 429 says
      // "this login is being attacked", never "this login exists".
      throttle.recordFailure(rawLogin);
      return fail(reply, 401, 'bad_credentials');
    }

    throttle.clear(rawLogin);
    await beginSession(pool, config, reply, account.uid);
    // Opportunistic hygiene rather than a cron: a login is a natural moment to clear the table.
    void pruneExpiredSessions(pool).catch(() => {});

    return reply.send({ account: publicAccount(account) });
  });

  // ---------------------------------------------------------------- logout
  app.post('/api/auth/logout', async (request, reply) => {
    const token = sessionToken(request);
    if (token) await deleteSession(pool, hashToken(token));
    clearSessionCookie(reply, config);
    // **Idempotent.** Logging out when not logged in is success, not an error: the client's goal
    // state (no session) is already true.
    return reply.send({ ok: true });
  });

  // ---------------------------------------------------------------- me
  app.get('/api/account/me', async (request, reply) => {
    const token = sessionToken(request);
    if (!token) return fail(reply, 401, 'not_authenticated');
    const account = await findSessionAccount(pool, hashToken(token));
    if (!account) {
      // A dead session leaves a cookie behind. Clear it so the client stops sending a token that
      // will never work again.
      clearSessionCookie(reply, config);
      return fail(reply, 401, 'not_authenticated');
    }
    return reply.send({ account: publicAccount(account) });
  });

  // ---------------------------------------------------------------- username
  app.patch('/api/account/username', async (request, reply) => {
    const token = sessionToken(request);
    if (!token) return fail(reply, 401, 'not_authenticated');
    const account = await findSessionAccount(pool, hashToken(token));
    if (!account) {
      clearSessionCookie(reply, config);
      return fail(reply, 401, 'not_authenticated');
    }

    const body = (request.body ?? {}) as Body;
    const rawUsername = stringField(body, 'username');
    const username = validateUsername(rawUsername);
    if (!username.ok) {
      return fail(reply, 400, username.code === 'empty' ? 'empty_fields' : 'invalid_username');
    }

    // **Usernames need not be unique** - the UID is the identity - so there is no taken check.
    const updated = await updateUsername(pool, account.uid, username.value);
    if (!updated) return fail(reply, 401, 'not_authenticated');

    return reply.send({ account: publicAccount(updated) });
  });

  // ---------------------------------------------------------------- meta
  // What the client needs to render its forms without hardcoding the server's rules.
  app.get('/api/auth/constraints', async (_request, reply) =>
    reply.send({
      login: { min: LOGIN_MIN, max: LOGIN_MAX },
      password: { min: PASSWORD_MIN, max: PASSWORD_MAX },
      username: { min: USERNAME_MIN, max: USERNAME_MAX },
    }),
  );
}

/** PostgreSQL's unique-violation SQLSTATE. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}
