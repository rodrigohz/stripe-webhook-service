import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AppConfig } from '../../src/config.js';
import { migrate } from '../../src/db/migrate.js';
import { createPool, type DbPool } from '../../src/db/pool.js';
import {
  checkoutCompletedEvent,
  CUSTOMER_ID,
  invoiceEvent,
  signPayload,
  SUBSCRIPTION_ID,
  subscriptionEvent,
  TEST_WEBHOOK_SECRET,
} from '../helpers/events.js';

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://stripe:stripe@localhost:5432/stripe_webhooks_test';

const config: AppConfig = {
  nodeEnv: 'test',
  host: '127.0.0.1',
  port: 3000,
  logLevel: 'silent',
  databaseUrl,
  stripeSecretKey: 'sk_test_placeholder',
  stripeWebhookSecret: TEST_WEBHOOK_SECRET,
  gracePeriodDays: 7,
};

describe('Stripe webhook integration', () => {
  let pool: DbPool;
  let app: FastifyInstance;
  let now = new Date('2026-01-01T00:00:00.000Z');

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await migrate(pool);
    app = await buildApp({
      config,
      pool,
      clock: { now: () => now },
    });
  });

  beforeEach(async () => {
    now = new Date('2026-01-01T00:00:00.000Z');
    await pool.query('TRUNCATE processed_events, subscriptions');
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  async function postEvent(event: Record<string, unknown>, secret = TEST_WEBHOOK_SECRET) {
    const payload = JSON.stringify(event);
    return app.inject({
      method: 'POST',
      url: '/webhooks/stripe',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signPayload(payload, secret),
      },
      payload,
    });
  }

  async function getAccess() {
    const response = await app.inject({
      method: 'GET',
      url: `/customers/${CUSTOMER_ID}/access`,
    });
    return response.json() as {
      hasAccess: boolean;
      subscriptions: Array<{ accessStatus: string; hasAccess: boolean; gracePeriodEndsAt: string | null }>;
    };
  }

  it('rejects requests with an invalid signature and writes nothing', async () => {
    const response = await postEvent(
      subscriptionEvent('customer.subscription.created', {
        id: 'evt_bad_sig',
        created: 1_700_000_000,
        status: 'active',
      }),
      'whsec_wrong_secret',
    );

    expect(response.statusCode).toBe(400);
    const events = await pool.query('SELECT event_id FROM processed_events');
    const subscriptions = await pool.query('SELECT stripe_subscription_id FROM subscriptions');
    expect(events.rowCount).toBe(0);
    expect(subscriptions.rowCount).toBe(0);
  });

  it('creates an active subscription from checkout and subscription events', async () => {
    const checkout = await postEvent(
      checkoutCompletedEvent({ id: 'evt_checkout', created: 1_700_000_000 }),
    );
    const created = await postEvent(
      subscriptionEvent('customer.subscription.created', {
        id: 'evt_sub_created',
        created: 1_700_000_010,
        status: 'active',
      }),
    );

    expect(checkout.statusCode).toBe(200);
    expect(created.json()).toMatchObject({ received: true, outcome: 'applied' });

    const access = await getAccess();
    expect(access.hasAccess).toBe(true);
    expect(access.subscriptions[0]?.accessStatus).toBe('active');
  });

  it('treats duplicate deliveries as no-ops', async () => {
    const event = subscriptionEvent('customer.subscription.updated', {
      id: 'evt_duplicate',
      created: 1_700_000_100,
      status: 'active',
    });

    const first = await postEvent(event);
    const second = await postEvent(event);

    expect(first.json()).toMatchObject({ outcome: 'applied' });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ outcome: 'duplicate' });

    const processed = await pool.query('SELECT event_id FROM processed_events');
    expect(processed.rowCount).toBe(1);
  });

  it('ignores out-of-order updates that are older than the stored event', async () => {
    await postEvent(
      subscriptionEvent('customer.subscription.updated', {
        id: 'evt_canceled',
        created: 1_700_000_200,
        status: 'canceled',
      }),
    );

    const stale = await postEvent(
      subscriptionEvent('customer.subscription.updated', {
        id: 'evt_stale_active',
        created: 1_700_000_100,
        status: 'active',
      }),
    );

    expect(stale.json()).toMatchObject({ outcome: 'stale' });

    const row = await pool.query<{ access_status: string; last_event_id: string }>(
      'SELECT access_status, last_event_id FROM subscriptions WHERE stripe_subscription_id = $1',
      [SUBSCRIPTION_ID],
    );
    expect(row.rows[0]?.access_status).toBe('canceled');
    expect(row.rows[0]?.last_event_id).toBe('evt_canceled');

    const access = await getAccess();
    expect(access.hasAccess).toBe(false);
  });

  it('keeps access during the payment-failure grace period and revokes it afterwards', async () => {
    await postEvent(
      subscriptionEvent('customer.subscription.created', {
        id: 'evt_active',
        created: 1_700_000_000,
        status: 'active',
      }),
    );

    const failed = await postEvent(
      invoiceEvent('invoice.payment_failed', {
        id: 'evt_payment_failed',
        created: 1_700_000_300,
      }),
    );
    expect(failed.json()).toMatchObject({ outcome: 'applied' });

    const duringGrace = await getAccess();
    expect(duringGrace.hasAccess).toBe(true);
    expect(duringGrace.subscriptions[0]?.accessStatus).toBe('past_due');
    expect(duringGrace.subscriptions[0]?.gracePeriodEndsAt).toBe('2026-01-08T00:00:00.000Z');

    now = new Date('2026-01-09T00:00:00.000Z');
    const afterGrace = await getAccess();
    expect(afterGrace.hasAccess).toBe(false);
    expect(afterGrace.subscriptions[0]?.accessStatus).toBe('past_due');

    now = new Date('2026-01-09T01:00:00.000Z');
    const paid = await postEvent(
      invoiceEvent('invoice.paid', {
        id: 'evt_invoice_paid',
        created: 1_700_000_400,
      }),
    );
    expect(paid.json()).toMatchObject({ outcome: 'applied' });

    const restored = await getAccess();
    expect(restored.hasAccess).toBe(true);
    expect(restored.subscriptions[0]?.accessStatus).toBe('active');
  });

  it('revokes access when the subscription is deleted', async () => {
    await postEvent(
      subscriptionEvent('customer.subscription.created', {
        id: 'evt_active_before_delete',
        created: 1_700_000_000,
        status: 'active',
      }),
    );
    await postEvent(
      subscriptionEvent('customer.subscription.deleted', {
        id: 'evt_deleted',
        created: 1_700_000_500,
        status: 'canceled',
      }),
    );

    const access = await getAccess();
    expect(access.hasAccess).toBe(false);
    expect(access.subscriptions[0]?.accessStatus).toBe('canceled');
  });
});
