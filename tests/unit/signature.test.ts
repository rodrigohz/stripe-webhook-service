import { describe, expect, it } from 'vitest';
import { SignatureVerificationError, verifyStripeEvent } from '../../src/stripe/verify.js';
import { signPayload, TEST_WEBHOOK_SECRET } from '../helpers/events.js';

describe('Stripe signature verification', () => {
  const payload = JSON.stringify({ id: 'evt_test', object: 'event', type: 'ping' });

  it('accepts a payload signed with the webhook secret', () => {
    const event = verifyStripeEvent(
      Buffer.from(payload),
      signPayload(payload),
      TEST_WEBHOOK_SECRET,
    );
    expect(event.id).toBe('evt_test');
  });

  it('rejects a payload signed with the wrong secret', () => {
    expect(() =>
      verifyStripeEvent(Buffer.from(payload), signPayload(payload, 'whsec_other'), TEST_WEBHOOK_SECRET),
    ).toThrow(SignatureVerificationError);
  });

  it('rejects a tampered body', () => {
    const signature = signPayload(payload);
    expect(() =>
      verifyStripeEvent(Buffer.from(payload.replace('evt_test', 'evt_hack')), signature, TEST_WEBHOOK_SECRET),
    ).toThrow(SignatureVerificationError);
  });
});
