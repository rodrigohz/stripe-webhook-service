import type { AccessStatus, SubscriptionRecord } from './types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export function gracePeriodEndsAt(now: Date, gracePeriodDays: number): Date {
  return new Date(now.getTime() + gracePeriodDays * DAY_MS);
}

export function accessStatusFromStripe(status: string): AccessStatus {
  switch (status) {
    case 'active':
    case 'trialing':
      return 'active';
    case 'past_due':
      return 'past_due';
    default:
      return 'canceled';
  }
}

export function subscriptionHasAccess(
  subscription: Pick<SubscriptionRecord, 'accessStatus' | 'gracePeriodEndsAt'>,
  now: Date,
): boolean {
  if (subscription.accessStatus === 'active') {
    return true;
  }

  if (
    subscription.accessStatus === 'past_due' &&
    subscription.gracePeriodEndsAt !== null &&
    subscription.gracePeriodEndsAt.getTime() > now.getTime()
  ) {
    return true;
  }

  return false;
}

export function isStaleEvent(eventCreated: number, lastEventCreated: number | undefined): boolean {
  return lastEventCreated !== undefined && eventCreated < lastEventCreated;
}
