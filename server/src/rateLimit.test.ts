/**
 * The rate limits, through a real app.
 *
 * Focused on what issue #12 changed: config parsing, the per-login lockout and the per-IP cap, all
 * driven through `app.inject` so the plugin, the routes and the error handler are exercised
 * together. The database and the Argon2 calls are mocked: what matters here is which responses
 * come back and in what order, not Postgres.
 */

import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PASSWORD_MAX, dummyVerify, hashPassword, hashToken, verifyPassword } from './auth.js';
import { readConfig } from './config.js';
import { RATE_LIMITED_MESSAGE } from './routes.js';
import { buildApp } from './server.js';

// The logger is the only thing that still reads `process.env`; keep the test output readable.
process.env['LOG_LEVEL'] = 'silent';

const mocks = vi.hoisted(() => {
  const pool = { query: vi.fn(), end: vi.fn() };
  return {
    pool,
    createPool: vi.fn(() => pool),
    findAccountByLogin: vi.fn(),
    findSessionAccount: vi.fn(),
    loginExists: vi.fn(),
    createAccount: vi.fn(),
    createSession: vi.fn(),
    deleteSession: vi.fn(),
    pruneExpiredSessions: vi.fn(),
    updateUsername: vi.fn(),
  };
});

vi.mock('./db.js', () => ({
  createPool: mocks.createPool,
  findAccountByLogin: mocks.findAccountByLogin,
  findSessionAccount: mocks.findSessionAccount,
  loginExists: mocks.loginExists,
  createAccount: mocks.createAccount,
  createSession: mocks.createSession,
  deleteSession: mocks.deleteSession,
  pruneExpiredSessions: mocks.pruneExpiredSessions,
  updateUsername: mocks.updateUsername,
}));

// Only the three slow auth calls are replaced. Everything else - the validation bounds, the cookie
// name, the token hashing - stays the real module, so a route cannot pass against a fake rule.
vi.mock('./auth.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./auth.js')>();
  return {
    ...actual,
    hashPassword: vi.fn(async () => 'hashed-password'),
    verifyPassword: vi.fn(async () => true),
    dummyVerify: vi.fn(async () => false as const),
  };
});

const CORRECT_PASSWORD = 'correct horse battery';
const ALICE = {
  uid: '42',
  uidRaw: '42',
  login: 'alice',
  username: 'alice',
  passwordHash: 'stored-hash',
};

/** A fresh environment per app: `readConfig` reads only the object it is handed. */
function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { DATABASE_URL: 'postgres://test/db', ...overrides };
}

const openApps: FastifyInstance[] = [];

async function makeApp(
  overrides: NodeJS.ProcessEnv = {},
  now?: () => number,
): Promise<FastifyInstance> {
  const config = { ...readConfig(env(overrides)), secureCookies: false };
  const { app } = await buildApp(config, now === undefined ? {} : { now });
  openApps.push(app);
  return app;
}

function untrack(app: FastifyInstance): void {
  const index = openApps.indexOf(app);
  if (index >= 0) openApps.splice(index, 1);
}

beforeEach(() => {
  // Reset, not just clear: a `mockResolvedValue` set by one test must not survive into the next.
  // Every implementation the routes rely on is re-established immediately below.
  vi.resetAllMocks();
  mocks.createPool.mockReturnValue(mocks.pool);
  mocks.findAccountByLogin.mockResolvedValue(ALICE);
  mocks.loginExists.mockResolvedValue(false);
  mocks.createAccount.mockResolvedValue({ uid: '77', login: 'newcomer', username: 'newcomer' });
  mocks.findSessionAccount.mockResolvedValue(null);
  mocks.createSession.mockResolvedValue(undefined);
  mocks.deleteSession.mockResolvedValue(undefined);
  mocks.pruneExpiredSessions.mockResolvedValue(undefined);
  mocks.updateUsername.mockResolvedValue(null);
  vi.mocked(hashPassword).mockResolvedValue('hashed-password');
  vi.mocked(verifyPassword).mockImplementation(
    async (_hash, password) => password === CORRECT_PASSWORD,
  );
  vi.mocked(dummyVerify).mockResolvedValue(false);
});

afterEach(async () => {
  vi.useRealTimers();
  for (const app of openApps.splice(0)) await app.close();
});

// **Isolation is a fresh app per test**, not a fresh address: `buildApp` creates a new
// rate-limit store and a new `LoginThrottle`, so no budget can leak between tests. These two
// constants just name "this client" and "somebody else" inside a test.
const CLIENT = '203.0.113.10';
const OTHER_CLIENT = '203.0.113.11';

function login(
  app: FastifyInstance,
  loginValue: string,
  password: string,
  ip = CLIENT,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { login: loginValue, password },
    remoteAddress: ip,
  });
}

function register(
  app: FastifyInstance,
  loginValue: string,
  ip = CLIENT,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { login: loginValue, password: CORRECT_PASSWORD, confirmPassword: CORRECT_PASSWORD },
    remoteAddress: ip,
  });
}

const RATE_LIMITED_BODY = {
  error: { code: 'rate_limited', message: RATE_LIMITED_MESSAGE },
};

describe('config', () => {
  it('defaults to the deployed per-IP ceiling and the new per-login budget', () => {
    const config = readConfig(env());
    expect(config.authLoginFailureLimit).toBe(5);
    expect(config.authLoginLockoutSeconds).toBe(300);
    expect(config.rateLimitMax).toBe(20);
    expect(config.rateLimitWindowSeconds).toBe(60);
  });

  it('honours values from the environment it is given', () => {
    const config = readConfig(
      env({
        AUTH_LOGIN_FAILURE_LIMIT: '2',
        AUTH_LOGIN_LOCKOUT_SECONDS: '10',
        RATE_LIMIT_MAX: '3',
        RATE_LIMIT_WINDOW_SECONDS: '5',
      }),
    );
    expect(config.authLoginFailureLimit).toBe(2);
    expect(config.authLoginLockoutSeconds).toBe(10);
    expect(config.rateLimitMax).toBe(3);
    expect(config.rateLimitWindowSeconds).toBe(5);
  });

  it('treats an empty value as unset', () => {
    const config = readConfig(env({ RATE_LIMIT_MAX: '' }));
    expect(config.rateLimitMax).toBe(20);
  });

  it('records the deployment BUILD_SHA (full 40-char hex) and defaults to unknown', () => {
    expect(readConfig(env()).sha).toBe('unknown');
    const sha = '0123456789abcdef0123456789abcdef01234567';
    expect(readConfig(env({ BUILD_SHA: sha.toUpperCase() })).sha).toBe(sha);
  });

  it('rejects a malformed BUILD_SHA, naming the variable', () => {
    for (const bad of ['abc123', 'g'.repeat(40), `${'a'.repeat(40)}0`]) {
      expect(() => readConfig(env({ BUILD_SHA: bad }))).toThrow(/Invalid environment variable BUILD_SHA:/);
    }
  });

  it('exposes the deployment sha on /health', async () => {
    const sha = '0123456789abcdef0123456789abcdef01234567';
    const app = await makeApp({ BUILD_SHA: sha });
    const res = await app.inject({ method: 'GET', url: '/health', remoteAddress: CLIENT });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, service: 'cyberparkour-api', sha });
  });

  it.each(['0', '-1', 'abc', '5.5', '0x10', ' 5', '5 ', '1e3', '+5'])(
    'rejects %s, naming the variable',
    (bad) => {
      for (const name of [
        'AUTH_LOGIN_FAILURE_LIMIT',
        'AUTH_LOGIN_LOCKOUT_SECONDS',
        'RATE_LIMIT_MAX',
        'RATE_LIMIT_WINDOW_SECONDS',
      ]) {
        expect(() => readConfig(env({ [name]: bad }))).toThrow(
          new RegExp(`Invalid environment variable ${name}:`),
        );
      }
    },
  );

  it('rejects a value above each variable ceiling', () => {
    expect(() => readConfig(env({ RATE_LIMIT_MAX: '100001' }))).toThrow(/RATE_LIMIT_MAX/);
    expect(() => readConfig(env({ AUTH_LOGIN_FAILURE_LIMIT: '1001' }))).toThrow(
      /AUTH_LOGIN_FAILURE_LIMIT/,
    );
    expect(() => readConfig(env({ AUTH_LOGIN_LOCKOUT_SECONDS: '86401' }))).toThrow(
      /AUTH_LOGIN_LOCKOUT_SECONDS/,
    );
    expect(() => readConfig(env({ RATE_LIMIT_WINDOW_SECONDS: '86401' }))).toThrow(
      /RATE_LIMIT_WINDOW_SECONDS/,
    );
  });

  it('uses RATE_LIMIT_WINDOW_SECONDS for the cap', async () => {
    const app = await makeApp({ RATE_LIMIT_MAX: '2', RATE_LIMIT_WINDOW_SECONDS: '30' });
    const health = (): Promise<LightMyRequestResponse> =>
      app.inject({ method: 'GET', url: '/health', remoteAddress: CLIENT });
    expect((await health()).statusCode).toBe(200);
    expect((await health()).statusCode).toBe(200);
    const capped = await health();
    expect(capped.statusCode).toBe(429);
    expect(capped.headers['retry-after']).toBe('30');
  });
});

describe('the mocks keep the real rules', () => {
  it('leaves the auth constants and hashing real', () => {
    // Tripwire: if the mock ever swallows the whole module, these stop being the real values.
    expect(PASSWORD_MAX).toBe(200);
    expect(hashToken('fixed-token')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('per-login lockout', () => {
  it('answers the threshold failures normally, then a 429 before any password work', async () => {
    const app = await makeApp({ AUTH_LOGIN_FAILURE_LIMIT: '3' });

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const res = await login(app, 'alice', 'wrong password');
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({
        error: { code: 'bad_credentials', message: 'Incorrect login or password.' },
      });
    }

    vi.mocked(verifyPassword).mockClear();
    vi.mocked(dummyVerify).mockClear();
    mocks.findAccountByLogin.mockClear();
    const blocked = await login(app, 'alice', 'wrong password');
    expect(blocked.statusCode).toBe(429);
    // The literal, once: every other test may build this body from the exported constant, but one
    // has to pin the string a client actually shows.
    expect(blocked.json()).toEqual({
      error: { code: 'rate_limited', message: 'Too many attempts. Wait a moment and try again.' },
    });
    const retryAfter = Number(blocked.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    // The lockout is checked before the lookup and the verify, so none of them ran.
    expect(verifyPassword).not.toHaveBeenCalled();
    expect(dummyVerify).not.toHaveBeenCalled();
    expect(mocks.findAccountByLogin).not.toHaveBeenCalled();
  });

  it('folds case: failures under ALICE lock alice', async () => {
    const app = await makeApp({ AUTH_LOGIN_FAILURE_LIMIT: '1' });
    expect((await login(app, 'ALICE', 'wrong password')).statusCode).toBe(401);
    const blocked = await login(app, 'alice', CORRECT_PASSWORD);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual(RATE_LIMITED_BODY);
  });

  it('does not trim: failures under "alice " do not lock alice', async () => {
    const app = await makeApp({ AUTH_LOGIN_FAILURE_LIMIT: '1' });
    expect((await login(app, 'alice ', 'wrong password')).statusCode).toBe(401);
    // 'alice ' is a different login in the database, so the real account keeps its budget.
    expect((await login(app, 'alice', CORRECT_PASSWORD)).statusCode).toBe(200);
  });

  it('is fair behind a shared NAT: a locked login does not block another', async () => {
    const app = await makeApp({ AUTH_LOGIN_FAILURE_LIMIT: '1' });
    expect((await login(app, 'alice', 'wrong password')).statusCode).toBe(401);
    expect((await login(app, 'alice', CORRECT_PASSWORD)).statusCode).toBe(429);

    mocks.findAccountByLogin.mockResolvedValue({
      ...ALICE,
      uid: '43',
      uidRaw: '43',
      login: 'bob',
      username: 'bob',
    });
    expect((await login(app, 'bob', CORRECT_PASSWORD)).statusCode).toBe(200);
  });

  it('reports the remaining time, not the whole window, on Retry-After', async () => {
    let now = 1_000_000;
    const app = await makeApp(
      { AUTH_LOGIN_FAILURE_LIMIT: '1', AUTH_LOGIN_LOCKOUT_SECONDS: '300' },
      () => now,
    );
    expect((await login(app, 'alice', 'wrong password')).statusCode).toBe(401);

    const immediately = await login(app, 'alice', CORRECT_PASSWORD);
    expect(immediately.headers['retry-after']).toBe('300');

    // 120 s into the 300 s lockout leaves 180 s.
    now += 120_000;
    const later = await login(app, 'alice', CORRECT_PASSWORD);
    expect(later.statusCode).toBe(429);
    expect(later.headers['retry-after']).toBe('180');
  });

  it('expires after the lockout window, through the app', async () => {
    let now = 1_000_000;
    const app = await makeApp(
      { AUTH_LOGIN_FAILURE_LIMIT: '1', AUTH_LOGIN_LOCKOUT_SECONDS: '300' },
      () => now,
    );
    expect((await login(app, 'alice', 'wrong password')).statusCode).toBe(401);
    expect((await login(app, 'alice', CORRECT_PASSWORD)).statusCode).toBe(429);

    now += 300_000;
    expect((await login(app, 'alice', CORRECT_PASSWORD)).statusCode).toBe(200);
  });

  it('resets the budget on a successful login', async () => {
    const app = await makeApp({ AUTH_LOGIN_FAILURE_LIMIT: '2' });
    expect((await login(app, 'alice', 'wrong password')).statusCode).toBe(401);
    expect((await login(app, 'alice', CORRECT_PASSWORD)).statusCode).toBe(200);

    // Two more failures after the success: the second one is the limit, not a lockout yet.
    expect((await login(app, 'alice', 'wrong password')).statusCode).toBe(401);
    expect((await login(app, 'alice', 'wrong password')).statusCode).toBe(401);
    // Without the clear on success the budget would already have been spent here.
    expect((await login(app, 'alice', CORRECT_PASSWORD)).statusCode).toBe(429);
  });

  it('gives an unknown login the same budget and body, without an existence leak', async () => {
    const app = await makeApp({ AUTH_LOGIN_FAILURE_LIMIT: '2' });
    mocks.findAccountByLogin.mockResolvedValue(null);

    expect((await login(app, 'nobody', 'wrong password')).statusCode).toBe(401);
    expect(dummyVerify).toHaveBeenCalledTimes(1);
    expect(verifyPassword).not.toHaveBeenCalled();

    expect((await login(app, 'nobody', 'wrong password')).statusCode).toBe(401);
    const blocked = await login(app, 'nobody', 'wrong password');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual(RATE_LIMITED_BODY);
  });

  it('leaves the constraint readout and health alone while a login is locked', async () => {
    const app = await makeApp({ AUTH_LOGIN_FAILURE_LIMIT: '1' });
    expect((await login(app, 'alice', 'wrong password')).statusCode).toBe(401);
    expect((await login(app, 'alice', CORRECT_PASSWORD)).statusCode).toBe(429);

    const constraints = await app.inject({
      method: 'GET',
      url: '/api/auth/constraints',
      remoteAddress: CLIENT,
    });
    expect(constraints.statusCode).toBe(200);
    const health = await app.inject({ method: 'GET', url: '/health', remoteAddress: CLIENT });
    expect(health.statusCode).toBe(200);
  });
});

describe('register is covered too', () => {
  it('bounds the login_taken oracle, then still lets a fresh login through', async () => {
    const app = await makeApp({ AUTH_LOGIN_FAILURE_LIMIT: '2' });
    mocks.loginExists.mockResolvedValue(true);

    expect((await register(app, 'alice')).statusCode).toBe(409);
    expect((await register(app, 'alice')).statusCode).toBe(409);

    mocks.loginExists.mockClear();
    const blocked = await register(app, 'alice');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual(RATE_LIMITED_BODY);
    // The default five-minute lockout, in seconds.
    expect(blocked.headers['retry-after']).toBe('300');
    // The locked attempt did not even ask the database whether the login exists.
    expect(mocks.loginExists).not.toHaveBeenCalled();

    mocks.loginExists.mockResolvedValue(false);
    expect((await register(app, 'bob')).statusCode).toBe(200);
  });

  it('clears the budget when the registration succeeds', async () => {
    const app = await makeApp({ AUTH_LOGIN_FAILURE_LIMIT: '2' });

    mocks.loginExists.mockResolvedValueOnce(true);
    expect((await register(app, 'alice')).statusCode).toBe(409);

    mocks.loginExists.mockResolvedValueOnce(false);
    mocks.createAccount.mockResolvedValueOnce({ uid: '88', login: 'alice', username: 'alice' });
    expect((await register(app, 'alice')).statusCode).toBe(200);

    mocks.loginExists.mockResolvedValue(true);
    expect((await register(app, 'alice')).statusCode).toBe(409);
    // The second failure after the success is still a 409; without the clear it would be a 429.
    expect((await register(app, 'alice')).statusCode).toBe(409);
    expect((await register(app, 'alice')).statusCode).toBe(429);
  });

  it('turns a unique violation into login_taken and spends the budget', async () => {
    const app = await makeApp({ AUTH_LOGIN_FAILURE_LIMIT: '1' });
    // The unique index is the authority: `loginExists` said no, the INSERT disagrees. That is a
    // 409, not a 500, and it counts like any other login_taken answer.
    mocks.createAccount.mockRejectedValue(
      Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' }),
    );

    const conflict = await register(app, 'alice');
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({
      error: { code: 'login_taken', message: 'This login is already taken.' },
    });

    mocks.loginExists.mockClear();
    const blocked = await register(app, 'alice');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual(RATE_LIMITED_BODY);
    expect(mocks.loginExists).not.toHaveBeenCalled();
  });
});

describe('per-IP cap', () => {
  it('refuses the request after the cap with the same body and a Retry-After', async () => {
    const app = await makeApp();
    for (let request = 1; request <= 20; request += 1) {
      const res = await app.inject({ method: 'GET', url: '/health', remoteAddress: CLIENT });
      expect(res.statusCode).toBe(200);
    }

    const capped = await app.inject({ method: 'GET', url: '/health', remoteAddress: CLIENT });
    expect(capped.statusCode).toBe(429);
    expect(capped.json()).toEqual(RATE_LIMITED_BODY);
    const retryAfter = Number(capped.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);

    // Another address has its own budget.
    expect(
      (await app.inject({ method: 'GET', url: '/health', remoteAddress: OTHER_CLIENT })).statusCode,
    ).toBe(200);
  });

  it('composes with the login lockout on the login route', async () => {
    // Two requests per IP, one failure per login, so each 429 is attributable. The first 429 is
    // per-login (its Retry-After is the five-minute lockout); the second is the IP cap (its
    // Retry-After is the one-minute window) and never reaches the route.
    const app = await makeApp({ RATE_LIMIT_MAX: '2', AUTH_LOGIN_FAILURE_LIMIT: '1' });

    // 1 of 2 for this IP: allowed, and it spends alice's only failure.
    expect((await login(app, 'alice', 'wrong password')).statusCode).toBe(401);

    // 2 of 2: still inside the IP cap, and alice is now locked, so this is the per-login 429.
    const perLogin = await login(app, 'alice', CORRECT_PASSWORD);
    expect(perLogin.statusCode).toBe(429);
    expect(perLogin.json()).toEqual(RATE_LIMITED_BODY);
    expect(perLogin.headers['retry-after']).toBe('300');

    // 3 of 2: bob is not locked, so a route-level refusal would be a 200. This is the IP cap,
    // which runs before the handler and never calls the route's lookup.
    mocks.findAccountByLogin.mockClear();
    const perIp = await login(app, 'bob', CORRECT_PASSWORD);
    expect(perIp.statusCode).toBe(429);
    expect(perIp.json()).toEqual(RATE_LIMITED_BODY);
    expect(perIp.headers['retry-after']).toBe('60');
    expect(mocks.findAccountByLogin).not.toHaveBeenCalled();

    // Another address gets bob through: the 429 was the IP's, not the login's.
    expect((await login(app, 'bob', CORRECT_PASSWORD, OTHER_CLIENT)).statusCode).toBe(200);
  });

  it('starts a new window when the per-IP window expires', async () => {
    // `@fastify/rate-limit`'s LocalStore reads the real `Date.now`, so the only clock seam is
    // faking `Date` itself. Only `Date` is faked: Fastify still needs real timers.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const app = await makeApp({ RATE_LIMIT_MAX: '1', RATE_LIMIT_WINDOW_SECONDS: '60' });
    const health = (): Promise<LightMyRequestResponse> =>
      app.inject({ method: 'GET', url: '/health', remoteAddress: CLIENT });

    expect((await health()).statusCode).toBe(200);
    const capped = await health();
    expect(capped.statusCode).toBe(429);
    expect(capped.headers['retry-after']).toBe('60');

    vi.setSystemTime(1_000_000 + 60_000);
    expect((await health()).statusCode).toBe(200);
  });
});

describe('shutdown', () => {
  it('ends the pool when the app closes', async () => {
    const app = await makeApp();
    untrack(app);
    expect(mocks.pool.end).not.toHaveBeenCalled();
    await app.close();
    expect(mocks.pool.end).toHaveBeenCalledTimes(1);
  });
});

describe('the error handler', () => {
  it('leaves every other error to Fastify', async () => {
    // The handler exists to map one class, not to become a catch-all: an ordinary failure must
    // still reach Fastify's default 500.
    const app = await makeApp();
    mocks.loginExists.mockRejectedValue(new Error('database is down'));
    const res = await register(app, 'alice');
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ statusCode: 500, error: 'Internal Server Error' });
  });
});
