import type Stripe from 'stripe';
import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../clock.js';
import type { AppConfig } from '../config.js';
import { withTransaction, type DbPool } from '../db/pool.js';
import {
  currentPeriodEndFromSubscription,
  priceIdFromSubscription,
  stripeId,
  subscriptionIdFromInvoice,
} from '../stripe/ids.js';
import {
  accessStatusFromStripe,
  gracePeriodEndsAt,
  isStaleEvent,
} from './access.js';
import {
  findSubscriptionForUpdate,
  insertProcessedEvent,
  upsertSubscription,
} from './repository.js';
import type { AccessStatus, SubscriptionRecord } from './types.js';

export type ProcessResult =
  | { outcome: 'duplicate' }
  | { outcome: 'ignored'; reason: string }
  | { outcome: 'stale' }
  | { outcome: 'applied' };

type ProcessorDeps = {
  pool: DbPool;
  config: AppConfig;
  clock: Clock;
  log: FastifyBaseLogger;
};

const HANDLED_EVENTS = new Set([
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.paid',
  'invoice.payment_failed',
]);

export async function processStripeEvent(
  event: Stripe.Event,
  deps: ProcessorDeps,
): Promise<ProcessResult> {
  return withTransaction(deps.pool, async (client) => {
    const inserted = await insertProcessedEvent(client, event.id, event.type, event.created);
    if (!inserted) {
      deps.log.info({ eventId: event.id, eventType: event.type }, 'duplicate Stripe event ignored');
      return { outcome: 'duplicate' };
    }

    if (!HANDLED_EVENTS.has(event.type)) {
      deps.log.info({ eventId: event.id, eventType: event.type }, 'unhandled Stripe event acknowledged');
      return { outcome: 'ignored', reason: 'unhandled_event_type' };
    }

    const applied = await applyEvent(event, client, deps);
    return applied;
  });
}

async function applyEvent(
  event: Stripe.Event,
  client: Parameters<typeof findSubscriptionForUpdate>[0],
  deps: ProcessorDeps,
): Promise<ProcessResult> {
  switch (event.type) {
    case 'checkout.session.completed':
      return applyCheckoutCompleted(event, event.data.object, client, deps);
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return applySubscriptionEvent(event, event.data.object, client, deps);
    case 'invoice.paid':
      return applyInvoicePaid(event, event.data.object, client, deps);
    case 'invoice.payment_failed':
      return applyInvoicePaymentFailed(event, event.data.object, client, deps);
    default:
      return { outcome: 'ignored', reason: 'unhandled_event_type' };
  }
}

async function applyCheckoutCompleted(
  event: Stripe.Event,
  session: Stripe.Checkout.Session,
  client: Parameters<typeof findSubscriptionForUpdate>[0],
  deps: ProcessorDeps,
): Promise<ProcessResult> {
  if (session.mode !== 'subscription') {
    return { outcome: 'ignored', reason: 'not_a_subscription_checkout' };
  }

  const subscriptionId = stripeId(session.subscription);
  const customerId = stripeId(session.customer);
  if (!subscriptionId || !customerId) {
    deps.log.warn({ eventId: event.id }, 'checkout session missing customer or subscription');
    return { outcome: 'ignored', reason: 'missing_checkout_ids' };
  }

  const existing = await findSubscriptionForUpdate(client, subscriptionId);
  if (isStaleEvent(event.created, existing?.lastEventCreated)) {
    deps.log.info({ eventId: event.id, subscriptionId }, 'stale checkout event skipped');
    return { outcome: 'stale' };
  }

  const paid = session.payment_status === 'paid' || session.payment_status === 'no_payment_required';
  const next = mergeRecord(existing, {
    stripeSubscriptionId: subscriptionId,
    stripeCustomerId: customerId,
    stripeStatus: existing?.stripeStatus ?? (paid ? 'active' : 'incomplete'),
    accessStatus: paid ? 'active' : (existing?.accessStatus ?? 'canceled'),
    priceId: existing?.priceId ?? null,
    currentPeriodEnd: existing?.currentPeriodEnd ?? null,
    gracePeriodEndsAt: paid ? null : (existing?.gracePeriodEndsAt ?? null),
    cancelAtPeriodEnd: existing?.cancelAtPeriodEnd ?? false,
    canceledAt: existing?.canceledAt ?? null,
    lastEventCreated: event.created,
    lastEventId: event.id,
  });

  // A later subscription event is the source of truth for status. Checkout only
  // fills gaps and links the customer when it is the newest event we have seen.
  if (existing && existing.lastEventCreated === event.created && existing.stripeStatus !== 'incomplete') {
    next.stripeStatus = existing.stripeStatus;
    next.accessStatus = existing.accessStatus;
    next.gracePeriodEndsAt = existing.gracePeriodEndsAt;
  }

  await upsertSubscription(client, next);
  deps.log.info(
    { eventId: event.id, subscriptionId, customerId, accessStatus: next.accessStatus },
    'checkout session applied',
  );
  return { outcome: 'applied' };
}

async function applySubscriptionEvent(
  event: Stripe.Event,
  subscription: Stripe.Subscription,
  client: Parameters<typeof findSubscriptionForUpdate>[0],
  deps: ProcessorDeps,
): Promise<ProcessResult> {
  const customerId = stripeId(subscription.customer);
  if (!customerId) {
    return { outcome: 'ignored', reason: 'missing_customer_id' };
  }

  const existing = await findSubscriptionForUpdate(client, subscription.id);
  if (isStaleEvent(event.created, existing?.lastEventCreated)) {
    deps.log.info(
      { eventId: event.id, subscriptionId: subscription.id },
      'stale subscription event skipped',
    );
    return { outcome: 'stale' };
  }

  const deleted = event.type === 'customer.subscription.deleted';
  const stripeStatus = deleted ? 'canceled' : subscription.status;
  let accessStatus = deleted ? 'canceled' : accessStatusFromStripe(stripeStatus);

  // `incomplete` is a short-lived Checkout state. Do not revoke access that a
  // paid checkout or invoice already granted while Stripe finishes settling.
  if (
    !deleted &&
    stripeStatus === 'incomplete' &&
    existing &&
    (existing.accessStatus === 'active' || existing.accessStatus === 'past_due')
  ) {
    accessStatus = existing.accessStatus;
  }

  const now = deps.clock.now();
  const next: SubscriptionRecord = {
    stripeSubscriptionId: subscription.id,
    stripeCustomerId: customerId,
    stripeStatus,
    accessStatus,
    priceId: priceIdFromSubscription(subscription) ?? existing?.priceId ?? null,
    currentPeriodEnd: currentPeriodEndFromSubscription(subscription) ?? existing?.currentPeriodEnd ?? null,
    gracePeriodEndsAt: nextGracePeriod(accessStatus, existing, now, deps.config.gracePeriodDays),
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
    canceledAt: subscription.canceled_at
      ? new Date(subscription.canceled_at * 1000)
      : deleted
        ? now
        : null,
    lastEventCreated: event.created,
    lastEventId: event.id,
  };

  await upsertSubscription(client, next);
  deps.log.info(
    {
      eventId: event.id,
      subscriptionId: subscription.id,
      stripeStatus,
      accessStatus,
    },
    'subscription event applied',
  );
  return { outcome: 'applied' };
}

async function applyInvoicePaid(
  event: Stripe.Event,
  invoice: Stripe.Invoice,
  client: Parameters<typeof findSubscriptionForUpdate>[0],
  deps: ProcessorDeps,
): Promise<ProcessResult> {
  return applyInvoiceAccessChange(event, invoice, client, deps, 'active');
}

async function applyInvoicePaymentFailed(
  event: Stripe.Event,
  invoice: Stripe.Invoice,
  client: Parameters<typeof findSubscriptionForUpdate>[0],
  deps: ProcessorDeps,
): Promise<ProcessResult> {
  return applyInvoiceAccessChange(event, invoice, client, deps, 'past_due');
}

async function applyInvoiceAccessChange(
  event: Stripe.Event,
  invoice: Stripe.Invoice,
  client: Parameters<typeof findSubscriptionForUpdate>[0],
  deps: ProcessorDeps,
  target: Extract<AccessStatus, 'active' | 'past_due'>,
): Promise<ProcessResult> {
  const subscriptionId = subscriptionIdFromInvoice(invoice);
  const customerId = stripeId(invoice.customer);
  if (!subscriptionId || !customerId) {
    deps.log.info({ eventId: event.id }, 'invoice is not tied to a subscription');
    return { outcome: 'ignored', reason: 'invoice_without_subscription' };
  }

  const existing = await findSubscriptionForUpdate(client, subscriptionId);
  if (isStaleEvent(event.created, existing?.lastEventCreated)) {
    deps.log.info({ eventId: event.id, subscriptionId }, 'stale invoice event skipped');
    return { outcome: 'stale' };
  }

  if (existing?.accessStatus === 'canceled' && existing.stripeStatus === 'canceled') {
    deps.log.info({ eventId: event.id, subscriptionId }, 'invoice ignored for canceled subscription');
    await upsertSubscription(client, {
      ...existing,
      lastEventCreated: event.created,
      lastEventId: event.id,
    });
    return { outcome: 'ignored', reason: 'subscription_canceled' };
  }

  const now = deps.clock.now();
  const accessStatus: AccessStatus = target;
  const next: SubscriptionRecord = {
    stripeSubscriptionId: subscriptionId,
    stripeCustomerId: customerId,
    stripeStatus: target === 'active' ? 'active' : 'past_due',
    accessStatus,
    priceId: existing?.priceId ?? null,
    currentPeriodEnd: existing?.currentPeriodEnd ?? null,
    gracePeriodEndsAt: nextGracePeriod(accessStatus, existing, now, deps.config.gracePeriodDays),
    cancelAtPeriodEnd: existing?.cancelAtPeriodEnd ?? false,
    canceledAt: null,
    lastEventCreated: event.created,
    lastEventId: event.id,
  };

  await upsertSubscription(client, next);
  deps.log.info(
    { eventId: event.id, subscriptionId, accessStatus, gracePeriodEndsAt: next.gracePeriodEndsAt },
    'invoice event applied',
  );
  return { outcome: 'applied' };
}

function nextGracePeriod(
  accessStatus: AccessStatus,
  existing: SubscriptionRecord | null,
  now: Date,
  gracePeriodDays: number,
): Date | null {
  if (accessStatus !== 'past_due') {
    return null;
  }
  return existing?.gracePeriodEndsAt ?? gracePeriodEndsAt(now, gracePeriodDays);
}

function mergeRecord(
  existing: SubscriptionRecord | null,
  incoming: SubscriptionRecord,
): SubscriptionRecord {
  if (!existing) {
    return incoming;
  }
  return {
    ...existing,
    ...incoming,
    priceId: incoming.priceId ?? existing.priceId,
    currentPeriodEnd: incoming.currentPeriodEnd ?? existing.currentPeriodEnd,
  };
}
