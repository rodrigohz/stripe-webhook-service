import type Stripe from 'stripe';

export function stripeId(
  value: string | { id: string } | null | undefined,
): string | null {
  if (!value) {
    return null;
  }
  return typeof value === 'string' ? value : value.id;
}

export function subscriptionIdFromInvoice(invoice: Stripe.Invoice): string | null {
  const parent = invoice.parent;
  if (parent?.type === 'subscription_details') {
    return stripeId(parent.subscription_details?.subscription);
  }

  // Pre-Basil webhook endpoints still send invoice.subscription.
  const legacy = (invoice as Stripe.Invoice & {
    subscription?: string | { id: string } | null;
  }).subscription;
  return stripeId(legacy);
}

export function currentPeriodEndFromSubscription(
  subscription: Stripe.Subscription,
): Date | null {
  const itemEnd = subscription.items?.data[0]?.current_period_end;
  if (typeof itemEnd === 'number') {
    return new Date(itemEnd * 1000);
  }

  const legacy = (subscription as Stripe.Subscription & { current_period_end?: number })
    .current_period_end;
  if (typeof legacy === 'number') {
    return new Date(legacy * 1000);
  }

  return null;
}

export function priceIdFromSubscription(subscription: Stripe.Subscription): string | null {
  const price = subscription.items?.data[0]?.price;
  return price?.id ?? null;
}
