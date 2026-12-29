import { describe, expect, it } from 'vitest';
import {
  accessStatusFromStripe,
  gracePeriodEndsAt,
  isStaleEvent,
  subscriptionHasAccess,
} from '../../src/subscriptions/access.js';
import { subscriptionIdFromInvoice } from '../../src/stripe/ids.js';
import type Stripe from 'stripe';

describe('access rules', () => {
  const now = new Date('2026-01-08T00:00:00.000Z');

  it('grants access for active subscriptions', () => {
    expect(
      subscriptionHasAccess({ accessStatus: 'active', gracePeriodEndsAt: null }, now),
    ).toBe(true);
  });

  it('keeps access during the past_due grace period', () => {
    expect(
      subscriptionHasAccess(
        { accessStatus: 'past_due', gracePeriodEndsAt: new Date('2026-01-10T00:00:00.000Z') },
        now,
      ),
    ).toBe(true);
  });

  it('revokes access after the grace period ends', () => {
    expect(
      subscriptionHasAccess(
        { accessStatus: 'past_due', gracePeriodEndsAt: new Date('2026-01-07T00:00:00.000Z') },
        now,
      ),
    ).toBe(false);
  });

  it('revokes access for canceled subscriptions', () => {
    expect(
      subscriptionHasAccess({ accessStatus: 'canceled', gracePeriodEndsAt: null }, now),
    ).toBe(false);
  });

  it('maps Stripe subscription statuses onto access states', () => {
    expect(accessStatusFromStripe('trialing')).toBe('active');
    expect(accessStatusFromStripe('past_due')).toBe('past_due');
    expect(accessStatusFromStripe('unpaid')).toBe('canceled');
  });

  it('computes a grace deadline from the configured day count', () => {
    expect(gracePeriodEndsAt(new Date('2026-01-01T00:00:00.000Z'), 7).toISOString()).toBe(
      '2026-01-08T00:00:00.000Z',
    );
  });

  it('treats older Stripe timestamps as stale', () => {
    expect(isStaleEvent(100, 200)).toBe(true);
    expect(isStaleEvent(200, 200)).toBe(false);
    expect(isStaleEvent(200, undefined)).toBe(false);
  });
});

describe('invoice subscription lookup', () => {
  it('reads the Basil parent.subscription_details.subscription field', () => {
    const invoice = {
      parent: {
        type: 'subscription_details',
        subscription_details: { subscription: 'sub_basil' },
      },
    } as Stripe.Invoice;

    expect(subscriptionIdFromInvoice(invoice)).toBe('sub_basil');
  });

  it('falls back to the legacy invoice.subscription field', () => {
    const invoice = {
      parent: null,
      subscription: 'sub_legacy',
    } as unknown as Stripe.Invoice;

    expect(subscriptionIdFromInvoice(invoice)).toBe('sub_legacy');
  });
});
