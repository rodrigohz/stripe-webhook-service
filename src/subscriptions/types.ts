export type AccessStatus = 'active' | 'past_due' | 'canceled';

export type SubscriptionRecord = {
  stripeSubscriptionId: string;
  stripeCustomerId: string;
  stripeStatus: string;
  accessStatus: AccessStatus;
  priceId: string | null;
  currentPeriodEnd: Date | null;
  gracePeriodEndsAt: Date | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: Date | null;
  lastEventCreated: number;
  lastEventId: string;
};

export type SubscriptionWrite = Omit<SubscriptionRecord, never>;
