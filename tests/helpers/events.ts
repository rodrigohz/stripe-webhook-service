import Stripe from 'stripe';

export const TEST_WEBHOOK_SECRET = 'whsec_test_secret';
export const CUSTOMER_ID = 'cus_demo_123';
export const SUBSCRIPTION_ID = 'sub_demo_123';
export const PRICE_ID = 'price_demo_monthly';

type EventOverrides = {
  id: string;
  created: number;
};

export function signPayload(payload: string, secret = TEST_WEBHOOK_SECRET): string {
  return Stripe.webhooks.generateTestHeaderString({ payload, secret });
}

export function subscriptionEvent(
  type: 'customer.subscription.created' | 'customer.subscription.updated' | 'customer.subscription.deleted',
  overrides: EventOverrides & { status: string; cancelAtPeriodEnd?: boolean },
): Record<string, unknown> {
  return {
    id: overrides.id,
    object: 'event',
    api_version: '2026-08-26.dahlia',
    created: overrides.created,
    livemode: false,
    pending_webhooks: 1,
    type,
    data: {
      object: {
        id: SUBSCRIPTION_ID,
        object: 'subscription',
        customer: CUSTOMER_ID,
        status: overrides.status,
        cancel_at_period_end: overrides.cancelAtPeriodEnd ?? false,
        canceled_at: overrides.status === 'canceled' ? overrides.created : null,
        items: {
          object: 'list',
          data: [
            {
              id: 'si_demo_123',
              object: 'subscription_item',
              current_period_end: overrides.created + 30 * 24 * 60 * 60,
              price: { id: PRICE_ID, object: 'price' },
            },
          ],
        },
      },
    },
  };
}

export function checkoutCompletedEvent(
  overrides: EventOverrides & { paymentStatus?: string },
): Record<string, unknown> {
  return {
    id: overrides.id,
    object: 'event',
    api_version: '2026-08-26.dahlia',
    created: overrides.created,
    livemode: false,
    pending_webhooks: 1,
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_demo_123',
        object: 'checkout.session',
        mode: 'subscription',
        customer: CUSTOMER_ID,
        subscription: SUBSCRIPTION_ID,
        payment_status: overrides.paymentStatus ?? 'paid',
      },
    },
  };
}

export function invoiceEvent(
  type: 'invoice.paid' | 'invoice.payment_failed',
  overrides: EventOverrides,
): Record<string, unknown> {
  return {
    id: overrides.id,
    object: 'event',
    api_version: '2026-08-26.dahlia',
    created: overrides.created,
    livemode: false,
    pending_webhooks: 1,
    type,
    data: {
      object: {
        id: `in_${overrides.id}`,
        object: 'invoice',
        customer: CUSTOMER_ID,
        status: type === 'invoice.paid' ? 'paid' : 'open',
        parent: {
          type: 'subscription_details',
          subscription_details: {
            subscription: SUBSCRIPTION_ID,
            metadata: null,
          },
        },
      },
    },
  };
}
