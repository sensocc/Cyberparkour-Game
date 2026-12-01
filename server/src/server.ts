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
import { registerAccountRoutes } from './routes.js';

export interface BuiltApp {
  readonly app: FastifyInstance;
  readonly pool: pg.Pool;
}

export async function buildApp(config: ServerConfig): Promise<BuiltApp> {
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
    max: 20,
    timeWindow: '1 minute',
    // Only the auth endpoints are sensitive; the constraint readout is public and cheap.
    allowList: [],
    errorResponseBuilder: () => ({
      error: { code: 'rate_limited', message: 'Too many attempts. Wait a moment and try again.' },
    }),
  });

  app.get('/health', async () => ({ ok: true, service: 'cyberparkour-api' }));

  await registerAccountRoutes(app, { pool, config });

  app.addHook('onClose', async () => {
    await pool.end();
  });

  return { app, pool };
}

/** The real entry point: read config, build, listen. */
export async function start(): Promise<void> {
  const config = readConfig();
  const { app, pool } = await buildApp(config);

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
