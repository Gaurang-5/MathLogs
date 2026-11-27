import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decideBillingRecoveryAction,
  recordBillingRecoverySignal,
  resolveBillingRecoverySignals
} from '../src/services/billingRecoveryService';

const now = new Date('2026-09-05T10:00:00.000Z');

test('holds a dismissed checkout for a ten minute grace period', () => {
  assert.deepEqual(decideBillingRecoveryAction({
    kind: 'CHECKOUT_DISMISSED', occurredAt: new Date('2026-09-05T09:55:00.000Z'),
    providerCheckedAt: null, providerStatus: null, resolvedAt: null
  }, now), { action: 'WAIT', allowed: false, reason: 'Checkout grace period ends at 10:05 AM' });
});

test('requires provider verification after the dismissal grace period', () => {
  assert.equal(decideBillingRecoveryAction({
    kind: 'CHECKOUT_DISMISSED', occurredAt: new Date('2026-09-05T09:40:00.000Z'),
    providerCheckedAt: null, providerStatus: null, resolvedAt: null
  }, now).action, 'VERIFY_PAYMENT');
});

test('allows WhatsApp for a webhook-verified failure', () => {
  assert.equal(decideBillingRecoveryAction({
    kind: 'WEBHOOK_PAYMENT_FAILED', occurredAt: now,
    providerCheckedAt: now, providerStatus: 'failed', resolvedAt: null
  }, now).action, 'WHATSAPP');
});

test('stops a resolved recovery signal', () => {
  assert.equal(decideBillingRecoveryAction({
    kind: 'WEBHOOK_PAYMENT_FAILED', occurredAt: now,
    providerCheckedAt: now, providerStatus: 'failed', resolvedAt: now
  }, now).action, 'STOP');
});

test('an old failure notification cannot authorize outreach', () => {
  assert.equal(decideBillingRecoveryAction({ kind: 'WEBHOOK_PAYMENT_FAILED', occurredAt: new Date('2026-09-05T09:40:00Z'), providerCheckedAt: new Date('2026-09-05T09:40:00Z'), providerStatus: 'failed', resolvedAt: null }, now).action, 'VERIFY_PAYMENT');
});

test('authorization is pending money, not a recovered payment', () => {
  assert.equal(decideBillingRecoveryAction({ kind: 'WEBHOOK_PAYMENT_FAILED', occurredAt: now, providerCheckedAt: now, providerStatus: 'authorized', resolvedAt: null }, now).action, 'WAIT');
});

test('an unknown provider status never permits outreach', () => {
  assert.equal(decideBillingRecoveryAction({ kind: 'WEBHOOK_PAYMENT_FAILED', occurredAt: now, providerCheckedAt: now, providerStatus: 'mystery', resolvedAt: null }, now).action, 'VERIFY_PAYMENT');
});

test('records duplicate signals idempotently', async () => {
  const calls: unknown[] = [];
  const db = { billingRecoverySignal: { upsert: async (args: unknown) => { calls.push(args); return { id: 'signal-1' }; } } };
  const result = await recordBillingRecoverySignal({
    instituteId: 'inst-1', billingPaymentId: 'bill-1', providerOrderId: 'order-1',
    kind: 'CHECKOUT_DISMISSED', dedupeKey: 'dismiss:bill-1'
  }, db as never);
  assert.equal(result.id, 'signal-1');
  assert.equal(calls.length, 1);
  assert.deepEqual((calls[0] as any).where, { dedupeKey: 'dismiss:bill-1' });
});

test('resolves every open signal for a paid order', async () => {
  let update: any;
  const db = { billingRecoverySignal: { updateMany: async (args: unknown) => { update = args; return { count: 2 }; } } };
  const result = await resolveBillingRecoverySignals({ providerOrderId: 'order-1', resolution: 'PAYMENT_CONFIRMED', resolvedAt: now }, db as never);
  assert.equal(result.count, 2);
  assert.deepEqual(update.where, { providerOrderId: 'order-1', resolvedAt: null });
});
