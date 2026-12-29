import Fastify, { type FastifyInstance } from 'fastify';
import { systemClock, type Clock } from './clock.js';
import type { AppConfig } from './config.js';
import type { DbPool } from './db/pool.js';
import { customerRoutes } from './routes/customers.js';
import { healthRoutes } from './routes/health.js';
import { webhookRoutes } from './routes/webhooks.js';

export type BuildAppOptions = {
  config: AppConfig;
  pool: DbPool;
  clock?: Clock;
};

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const clock = options.clock ?? systemClock;
  const app = Fastify({
    logger: {
      level: options.config.logLevel,
    },
  });

  await app.register(healthRoutes, { pool: options.pool });
  await app.register(customerRoutes, { pool: options.pool, clock });
  await app.register(webhookRoutes, {
    config: options.config,
    pool: options.pool,
    clock,
  });

  return app;
}
