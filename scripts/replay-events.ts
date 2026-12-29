import 'dotenv/config';
import Stripe from 'stripe';

const webhookUrl = process.env.WEBHOOK_URL ?? 'http://127.0.0.1:3000/webhooks/stripe';
const accessUrl = process.env.ACCESS_URL ?? 'http://127.0.0.1:3000/customers/cus_demo_123/access';
const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET ?? 'whsec_placeholder';

const customerId = 'cus_demo_123';
const subscriptionId = 'sub_demo_123';

function sign(payload: string): string {
  return Stripe.webhooks.generateTestHeaderString({ payload, secret: webhookSecret });
}

async function postEvent(label: string, event: Record<string, unknown>): Promise<void> {
  const payload = JSON.stringify(event);
  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'stripe-signature': sign(payload),
    },
    body: payload,
  });
  const body = await response.text();
  console.log(`${label}: ${response.status} ${body}`);
}

async function printAccess(): Promise<void> {
  const response = await fetch(accessUrl);
  console.log(`access: ${response.status} ${await response.text()}`);
}

function subscriptionEvent(
  id: string,
  created: number,
  type: string,
  status: string,
): Record<string, unknown> {
  return {
    id,
    object: 'event',
    created,
    type,
    data: {
      object: {
        id: subscriptionId,
        object: 'subscription',
        customer: customerId,
        status,
        cancel_at_period_end: false,
        canceled_at: status === 'canceled' ? created : null,
        items: {
          data: [
            {
              id: 'si_demo_123',
              current_period_end: created + 2_592_000,
              price: { id: 'price_demo_monthly' },
            },
          ],
        },
      },
    },
  };
}

async function main(): Promise<void> {
  const t0 = Math.floor(Date.now() / 1000);
  const runId = String(t0);

  await postEvent('checkout.session.completed', {
    id: `evt_replay_checkout_${runId}`,
    object: 'event',
    created: t0,
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_demo_123',
        object: 'checkout.session',
        mode: 'subscription',
        customer: customerId,
        subscription: subscriptionId,
        payment_status: 'paid',
      },
    },
  });

  await postEvent(
    'customer.subscription.created',
    subscriptionEvent(`evt_replay_sub_created_${runId}`, t0 + 1, 'customer.subscription.created', 'active'),
  );
  await printAccess();

  await postEvent('invoice.payment_failed', {
    id: `evt_replay_payment_failed_${runId}`,
    object: 'event',
    created: t0 + 2,
    type: 'invoice.payment_failed',
    data: {
      object: {
        id: 'in_demo_failed',
        object: 'invoice',
        customer: customerId,
        parent: {
          type: 'subscription_details',
          subscription_details: { subscription: subscriptionId },
        },
      },
    },
  });
  await printAccess();

  await postEvent(
    'duplicate customer.subscription.created',
    subscriptionEvent(`evt_replay_sub_created_${runId}`, t0 + 1, 'customer.subscription.created', 'active'),
  );

  await postEvent(
    'out-of-order active update',
    subscriptionEvent(`evt_replay_stale_active_${runId}`, t0, 'customer.subscription.updated', 'active'),
  );
  await printAccess();

  await postEvent('invoice.paid', {
    id: `evt_replay_invoice_paid_${runId}`,
    object: 'event',
    created: t0 + 3,
    type: 'invoice.paid',
    data: {
      object: {
        id: 'in_demo_paid',
        object: 'invoice',
        customer: customerId,
        parent: {
          type: 'subscription_details',
          subscription_details: { subscription: subscriptionId },
        },
      },
    },
  });
  await printAccess();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
