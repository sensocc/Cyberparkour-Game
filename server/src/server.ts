/**
 * The HTTP server.
 *
 * Fastify with three plugins and the account routes. Everything security-relevant is configured
 * here rather than at the route, so there is one place to read when asking "is this safe".
 */

import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import pg from 'pg';
import { readConfig, type ServerConfig } from './config.js';
import { createPool } from './db.js';
import { LoginThrottle } from './loginThrottle.js';
import { RATE_LIMITED_MESSAGE, registerAccountRoutes } from './routes.js';

export interface BuiltApp {
  readonly app: FastifyInstance;
  readonly pool: pg.Pool;
}

/** Seams a test needs and production must not care about. */
export interface BuildOptions {
  /** Clock for the login lockout, so expiry can be tested without waiting. Defaults to `Date.now`. */
  readonly now?: () => number;
}

/**
 * What `@fastify/rate-limit` throws when one IP exceeds the cap.
 *
 * The plugin throws whatever `errorResponseBuilder` returns. A plain object there is not an error
 * Fastify recognises, so it used to be answered as a 500 with the right-looking body. An `Error`
 * with a status code keeps the 429 the plugin meant, and a class of its own lets the error handler
 * below recognise it without matching on strings.
 */
class RateLimitExceededError extends Error {
  readonly statusCode = 429;
  readonly code = 'rate_limited';

  constructor() {
    super('rate limit exceeded');
    this.name = 'RateLimitExceededError';
  }
}

export async function buildApp(
  config: ServerConfig,
  options: BuildOptions = {},
): Promise<BuiltApp> {
  const now = options.now ?? Date.now;

  const app = Fastify({
    logger: {
      level: process.env['LOG_LEVEL'] ?? 'info',
      // **Never log a request body.** A body on /auth/login contains a plaintext password, and
      // a log is a file that outlives the session. The default serialiser does not include it,
      // and this makes that explicit rather than assumed.
      serializers: {
        req(request) {
          return {
            method: request.method,
            url: request.url,
            remoteAddress: request.ip,
          };
        },
      },
    },
    // The API is behind nginx, which sets X-Forwarded-For. Trusting the loopback proxy means
    // rate limiting sees the real client rather than 127.0.0.1 for everyone.
    trustProxy: '127.0.0.1',
    bodyLimit: 16 * 1024,
  });

  const pool = createPool(config.databaseUrl);

  await app.register(cookie);

  await app.register(cors, {
    // **An explicit allow-list, with credentials.** `origin: true` would reflect any origin and
    // hand the session cookie to whoever asked.
    origin: (origin, callback) => {
      if (origin === undefined || config.allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error('origin not allowed'), false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
  });

  await app.register(rateLimit, {
    // A ceiling that stops credential stuffing without being felt by a human who mistypes twice.
    max: config.rateLimitMax,
    // Milliseconds, not `'1 minute'`: the config is a number of seconds and this conversion
    // happens exactly once, here.
    timeWindow: config.rateLimitWindowSeconds * 1000,
    // **The IP ceiling is deliberately global, `/health` included.** That is what "outer bound"
    // means: there is no per-route exception to reason about. The per-login lockout in `routes.ts`
    // is the separate, fairer limit, and it cannot be added as a route `config.rateLimit`: that
    // would REPLACE the global hook for the route rather than add to it, so the IP budget would
    // quietly stop applying to the login route.
    errorResponseBuilder: () => new RateLimitExceededError(),
  });

  // The plugin's builder throws a `RateLimitExceededError`; its own recommended shape is a
  // status-coded Error, which Fastify's default handler would answer with its own JSON. Send the
  // API's error body instead, and let every other error fall through untouched - throwing from an
  // error handler hands the error to Fastify's default one.
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof RateLimitExceededError) {
      return reply
        .status(429)
        .send({ error: { code: 'rate_limited', message: RATE_LIMITED_MESSAGE } });
    }
    throw error;
  });

  app.get('/health', async () => ({ ok: true, service: 'cyberparkour-api', sha: config.sha }));

  // One throttle per app, at the composition point: it is state, and a module global would let two
  // apps in one process share lockouts.
  const throttle = new LoginThrottle({
    failureLimit: config.authLoginFailureLimit,
    lockoutMs: config.authLoginLockoutSeconds * 1000,
    now,
  });

  await registerAccountRoutes(app, { pool, config, throttle });

  app.addHook('onClose', async () => {
    await pool.end();
  });

  return { app, pool };
}

/** The real entry point: read config, build, listen. */
export async function start(): Promise<void> {
  const config = readConfig();
  const { app, pool } = await buildApp(config);
  app.log.info({ sha: config.sha }, 'starting cyberparkour-api');

  // Fail loudly at boot rather than on the first request.
  const probe = await pool.query('SELECT 1 AS ok');
  if (probe.rows.length === 0) throw new Error('database probe returned no rows');

  await app.listen({ port: config.port, host: config.host });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

// Only listen when run directly; importing this module (a test, a script) must not bind a port.
if (process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`) {
  await start();
}
