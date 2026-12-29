import type { DbClient, DbPool } from '../db/pool.js';
import type { AccessStatus, SubscriptionRecord } from './types.js';

type SubscriptionRow = {
  stripe_subscription_id: string;
  stripe_customer_id: string;
  stripe_status: string;
  access_status: AccessStatus;
  price_id: string | null;
  current_period_end: Date | null;
  grace_period_ends_at: Date | null;
  cancel_at_period_end: boolean;
  canceled_at: Date | null;
  last_event_created: string | number;
  last_event_id: string;
};

function mapRow(row: SubscriptionRow): SubscriptionRecord {
  return {
    stripeSubscriptionId: row.stripe_subscription_id,
    stripeCustomerId: row.stripe_customer_id,
    stripeStatus: row.stripe_status,
    accessStatus: row.access_status,
    priceId: row.price_id,
    currentPeriodEnd: row.current_period_end,
    gracePeriodEndsAt: row.grace_period_ends_at,
    cancelAtPeriodEnd: row.cancel_at_period_end,
    canceledAt: row.canceled_at,
    lastEventCreated: Number(row.last_event_created),
    lastEventId: row.last_event_id,
  };
}

export async function findSubscriptionForUpdate(
  client: DbClient,
  stripeSubscriptionId: string,
): Promise<SubscriptionRecord | null> {
  const result = await client.query<SubscriptionRow>(
    `SELECT * FROM subscriptions WHERE stripe_subscription_id = $1 FOR UPDATE`,
    [stripeSubscriptionId],
  );
  const row = result.rows[0];
  return row ? mapRow(row) : null;
}

export async function upsertSubscription(
  client: DbClient,
  record: SubscriptionRecord,
): Promise<void> {
  await client.query(
    `
      INSERT INTO subscriptions (
        stripe_subscription_id,
        stripe_customer_id,
        stripe_status,
        access_status,
        price_id,
        current_period_end,
        grace_period_ends_at,
        cancel_at_period_end,
        canceled_at,
        last_event_created,
        last_event_id,
        updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
      ON CONFLICT (stripe_subscription_id) DO UPDATE SET
        stripe_customer_id = EXCLUDED.stripe_customer_id,
        stripe_status = EXCLUDED.stripe_status,
        access_status = EXCLUDED.access_status,
        price_id = EXCLUDED.price_id,
        current_period_end = EXCLUDED.current_period_end,
        grace_period_ends_at = EXCLUDED.grace_period_ends_at,
        cancel_at_period_end = EXCLUDED.cancel_at_period_end,
        canceled_at = EXCLUDED.canceled_at,
        last_event_created = EXCLUDED.last_event_created,
        last_event_id = EXCLUDED.last_event_id,
        updated_at = now()
    `,
    [
      record.stripeSubscriptionId,
      record.stripeCustomerId,
      record.stripeStatus,
      record.accessStatus,
      record.priceId,
      record.currentPeriodEnd,
      record.gracePeriodEndsAt,
      record.cancelAtPeriodEnd,
      record.canceledAt,
      record.lastEventCreated,
      record.lastEventId,
    ],
  );
}

export async function insertProcessedEvent(
  client: DbClient,
  eventId: string,
  eventType: string,
  eventCreated: number,
): Promise<boolean> {
  const result = await client.query(
    `
      INSERT INTO processed_events (event_id, event_type, event_created)
      VALUES ($1, $2, $3)
      ON CONFLICT (event_id) DO NOTHING
      RETURNING event_id
    `,
    [eventId, eventType, eventCreated],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function listSubscriptionsByCustomer(
  pool: DbPool,
  stripeCustomerId: string,
): Promise<SubscriptionRecord[]> {
  const result = await pool.query<SubscriptionRow>(
    `
      SELECT * FROM subscriptions
      WHERE stripe_customer_id = $1
      ORDER BY updated_at DESC
    `,
    [stripeCustomerId],
  );
  return result.rows.map(mapRow);
}
