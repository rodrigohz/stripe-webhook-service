import type { FastifyPluginAsync } from 'fastify';
import type { Clock } from '../clock.js';
import type { AppConfig } from '../config.js';
import type { DbPool } from '../db/pool.js';
import { SignatureVerificationError, verifyStripeEvent } from '../stripe/verify.js';
import { processStripeEvent } from '../subscriptions/processor.js';

type WebhookRouteOpts = {
  config: AppConfig;
  pool: DbPool;
  clock: Clock;
};

export const webhookRoutes: FastifyPluginAsync<WebhookRouteOpts> = async (app, opts) => {
  // Scope the raw-body parser to this plugin so the rest of the API still gets JSON.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body);
  });

  app.post('/webhooks/stripe', async (request, reply) => {
    const signature = request.headers['stripe-signature'];
    if (typeof signature !== 'string' || signature.length === 0) {
      return reply.code(400).send({ error: 'Missing Stripe-Signature header' });
    }

    if (!Buffer.isBuffer(request.body)) {
      return reply.code(400).send({ error: 'Expected a raw JSON request body' });
    }

    let event;
    try {
      event = verifyStripeEvent(request.body, signature, opts.config.stripeWebhookSecret);
    } catch (error) {
      if (error instanceof SignatureVerificationError) {
        request.log.warn({ err: error.message }, 'Stripe signature verification failed');
        return reply.code(400).send({ error: 'Invalid Stripe signature' });
      }
      throw error;
    }

    const result = await processStripeEvent(event, {
      pool: opts.pool,
      config: opts.config,
      clock: opts.clock,
      log: request.log,
    });

    return reply.code(200).send({ received: true, outcome: result.outcome });
  });
};
