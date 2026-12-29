# Stripe Webhook Service

A Node.js and TypeScript webhook service that keeps SaaS subscription access in sync with Stripe. It verifies signed webhook deliveries, writes subscription state to PostgreSQL, ignores duplicate and out-of-order events, and exposes a small read API that answers whether a customer currently has product access — including a configurable grace period after a failed payment.

This repository is a self-contained demo of the backend work I deliver for subscription products: signature verification on the raw body, idempotent event handling, and access rules a billing team can explain.

## Architecture

```mermaid
flowchart LR
  Stripe["Stripe"] -->|"POST /webhooks/stripe<br/>signed payload"| API["Fastify API"]
  API --> Verify["Verify Stripe-Signature<br/>on the raw body"]
  Verify --> Idempotency["Insert event ID<br/>processed_events"]
  Idempotency --> Ordering["Compare event.created<br/>with last_event_created"]
  Ordering --> Store["Upsert subscriptions"]
  Store --> DB[("PostgreSQL")]
  Client["SaaS app"] -->|"GET /customers/:id/access"| API
  API --> Access["Evaluate active / past_due grace / canceled"]
  Access --> DB
```

The service trusts verified webhook payloads and does not call the Stripe API. That keeps local replay and CI independent of live keys. A production deployment can add a subscription retrieve as a reconciliation step without changing the access model.

## Event-to-state table

| Stripe event | What the service stores | Access result |
| --- | --- | --- |
| `checkout.session.completed` | Links `customer` and `subscription`. Paid or `no_payment_required` sessions grant access. | `active` when Checkout collected payment or no payment was required |
| `customer.subscription.created` | Upserts status, price, and period end from the subscription object | `active` for `active`/`trialing`; `past_due` or `canceled` otherwise |
| `customer.subscription.updated` | Re-syncs status, cancel-at-period-end, and period end | Same mapping as created. `incomplete` does not revoke access already granted |
| `customer.subscription.deleted` | Marks the subscription canceled | `canceled`, access revoked |
| `invoice.paid` | Restores the subscription after a successful payment | `active`, grace period cleared |
| `invoice.payment_failed` | Marks the subscription `past_due` and starts the grace window on the first failure | Access continues until `GRACE_PERIOD_DAYS` elapse |

Invoice handlers read `invoice.parent.subscription_details.subscription` (Stripe API `2025-03-31.basil` and later) and fall back to the legacy `invoice.subscription` field.

## Quick start

Requirements: Node.js 20+, Docker, and npm.

```bash
cp .env.example .env
docker compose up -d
npm install
npm run migrate
npm run dev
```

The API listens on `http://localhost:3000`.

```bash
curl http://localhost:3000/health
curl http://localhost:3000/customers/cus_demo_123/access
```

`.env.example` uses test-mode placeholders only. Do not commit real Stripe secrets.

## Replay sample events locally

With the server running:

```bash
npm run replay
```

The script signs fixture events with `STRIPE_WEBHOOK_SECRET` and posts them to `/webhooks/stripe`. It covers checkout, subscription creation, payment failure, a duplicate delivery, an out-of-order update, and a successful invoice. Each run uses unique event IDs so you can replay more than once. Override the target with `WEBHOOK_URL` if needed.

## Test with the Stripe CLI

1. Install the [Stripe CLI](https://docs.stripe.com/stripe-cli) and sign in to a test-mode account.
2. Forward events to the local server:

```bash
stripe listen --forward-to localhost:3000/webhooks/stripe
```

3. Copy the CLI webhook signing secret (`whsec_...`) into `.env` as `STRIPE_WEBHOOK_SECRET` and restart the service.
4. Trigger events from another terminal:

```bash
stripe trigger checkout.session.completed
stripe trigger customer.subscription.updated
stripe trigger invoice.payment_failed
stripe trigger invoice.paid
stripe trigger customer.subscription.deleted
```

CLI fixtures use generated IDs, so `GET /customers/:id/access` should be called with the customer ID printed in the forwarded payload. `stripe listen` events are signed by Stripe; `npm run replay` is the deterministic path for the demo IDs in this repo.

## Tests

```bash
# Postgres must be reachable at DATABASE_URL.
# Local default for integration tests:
# postgres://stripe:stripe@localhost:5432/stripe_webhooks_test
npm test
npm run lint
npm run typecheck
```

The suite covers signature failure, duplicate event IDs, out-of-order subscription updates, and the payment-failure grace period. GitHub Actions runs lint, typecheck, migrations, and tests against Postgres 16.

## Design decisions

**Idempotency.** Stripe retries webhooks until it receives a 2xx. Each delivery inserts `event.id` into `processed_events` in the same transaction as the subscription write. A unique constraint turns a retry into a no-op, and the handler still returns 200 so Stripe stops retrying. A failed transaction rolls the insert back, so a later retry can succeed.

**Ordering.** Stripe does not guarantee delivery order. Each subscription row stores `last_event_created` from `event.created`. An event older than that timestamp is recorded as processed and skipped. Equal timestamps still apply, because several lifecycle events can share the same second.

**Grace period.** `invoice.payment_failed` sets `access_status` to `past_due` and, on the first failure, sets `grace_period_ends_at` to now plus `GRACE_PERIOD_DAYS`. Access is computed at read time, so expiry does not need a cron job. A later `invoice.paid` restores `active` and clears the grace window. Further failures do not extend the original deadline.

**Security.** The webhook route receives the raw request body and verifies `Stripe-Signature` with the endpoint secret before any database write. Invalid signatures return 400 and are not stored. Secrets come from environment variables. Logs include event IDs and types, not raw payloads or keys.

**Raw body.** Fastify parses JSON by default. The webhook plugin registers a buffer parser so `stripe.webhooks.constructEvent` sees the exact bytes Stripe signed.

## Project layout

```
src/
  app.ts                      Fastify app factory
  config.ts                   Environment parsing
  db/                         Pool, transactions, migrations
  routes/                     Health, webhooks, customer access
  stripe/                     Signature verification and ID helpers
  subscriptions/              Access rules, persistence, event processor
migrations/                   SQL schema
scripts/                      Migrate and signed-event replay
tests/                        Unit and Postgres integration tests
```

## About the author

Rodrigo Hernandez runs [Redglare Consulting](https://redglareconsulting.com) and builds Stripe and Node.js backends for SaaS products. This repository is a compact sample of that work: webhook verification, subscription state, and the operational details that keep billing reliable.

- Website: [https://redglareconsulting.com](https://redglareconsulting.com)
- LinkedIn: [https://www.linkedin.com/in/rodrigohz/](https://www.linkedin.com/in/rodrigohz/)

## License

MIT. See [LICENSE](LICENSE).
