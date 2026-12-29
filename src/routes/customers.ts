import type { FastifyPluginAsync } from 'fastify';
import type { Clock } from '../clock.js';
import type { DbPool } from '../db/pool.js';
import { subscriptionHasAccess } from '../subscriptions/access.js';
import { listSubscriptionsByCustomer } from '../subscriptions/repository.js';

type CustomerRouteOpts = {
  pool: DbPool;
  clock: Clock;
};

export const customerRoutes: FastifyPluginAsync<CustomerRouteOpts> = async (app, opts) => {
  app.get<{ Params: { id: string } }>('/customers/:id/access', async (request, reply) => {
    const customerId = request.params.id;
    const subscriptions = await listSubscriptionsByCustomer(opts.pool, customerId);
    const now = opts.clock.now();

    const items = subscriptions.map((subscription) => ({
      subscriptionId: subscription.stripeSubscriptionId,
      stripeStatus: subscription.stripeStatus,
      accessStatus: subscription.accessStatus,
      hasAccess: subscriptionHasAccess(subscription, now),
      gracePeriodEndsAt: subscription.gracePeriodEndsAt?.toISOString() ?? null,
      currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    }));

    return reply.send({
      customerId,
      hasAccess: items.some((item) => item.hasAccess),
      subscriptions: items,
    });
  });
};
