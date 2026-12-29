import type { FastifyPluginAsync } from 'fastify';
import type { DbPool } from '../db/pool.js';

export const healthRoutes: FastifyPluginAsync<{ pool: DbPool }> = async (app, opts) => {
  app.get('/health', async (_request, reply) => {
    await opts.pool.query('SELECT 1');
    return reply.send({ status: 'ok' });
  });
};
