import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRecoveryBootstrap, parseRecoverySignalRequest } from '../src/controllers/recoveryIntegrationController';

test('normalizes institute-scoped fee and engagement data', () => {
  const payload = buildRecoveryBootstrap({
    institute: { id: 'inst-1', name: 'Bright Maths', teacherName: 'Anita', timezone: 'Asia/Kolkata', coachingFeeMode: 'CURRENT_DUE_BASED' },
    students: [{
      id: 'student-1', humanId: 'ML-1', name: 'Riya', status: 'ACTIVE', parentName: 'Maya',
      parentWhatsapp: '9876543210', parentEmail: null, batch: { id: 'batch-1', name: 'Class 10', feeAmount: 2000 },
      balance: { totalFee: 2000, totalPaid: 1000, balance: 1000, lastPaymentDate: new Date('2026-09-01T00:00:00Z') },
      feePayments: [{ id: 'pay-1', amountPaid: 1000, date: new Date('2026-09-01T00:00:00Z') }],
      marks: [{ id: 'mark-1' }], quizSubmissions: []
    }],
    billingSignals: [], totalTests: 2, totalQuizzes: 2, now: new Date('2026-09-05T10:00:00Z')
  });
  assert.equal(payload.students[0].fees.outstanding, 1000);
  assert.equal(payload.students[0].engagement.participationPercent, null);
  assert.equal(payload.institute.id, 'inst-1');
});

test('includes a bounded decision for each payment recovery case', () => {
  const payload = buildRecoveryBootstrap({
    institute: { id: 'inst-1', name: 'Bright Maths', teacherName: null, timezone: 'Asia/Kolkata', coachingFeeMode: 'CURRENT_DUE_BASED' },
    students: [], totalTests: 0, totalQuizzes: 0, now: new Date('2026-09-05T10:00:00Z'),
    billingSignals: [{
      id: 'sig-1', billingPaymentId: 'bill-1', providerOrderId: 'order-1', providerPaymentId: 'pay-1',
      kind: 'WEBHOOK_PAYMENT_FAILED', failureCode: 'BAD_REQUEST_ERROR', failureDescription: 'Bank declined',
      occurredAt: new Date('2026-09-05T09:59:00Z'), providerCheckedAt: new Date('2026-09-05T09:59:00Z'),
      providerStatus: 'failed', resolvedAt: null, resolution: null,
      billingPayment: { amountPaise: 49900, plan: 'QUIZ', creditPackId: null, billingCycle: 'YEARLY', status: 'PAYMENT_FAILED' }
    }]
  });
  assert.deepEqual(payload.paymentRecoveryCases[0].decision, {
    action: 'WHATSAPP', allowed: true, reason: 'Razorpay confirmed the payment failure'
  });
  assert.equal(payload.paymentRecoveryCases[0].amountPaise, 49900);
});

test('accepts only known checkout signal kinds with an order identifier', () => {
  assert.deepEqual(parseRecoverySignalRequest({ kind: 'CHECKOUT_DISMISSED', billingPaymentId: 'bill-1', orderId: 'order-1' }), {
    kind: 'CHECKOUT_DISMISSED', billingPaymentId: 'bill-1', providerOrderId: 'order-1',
    providerPaymentId: null, failureCode: null, failureDescription: null
  });
  assert.throws(() => parseRecoverySignalRequest({ kind: 'WEBHOOK_PAYMENT_FAILED', orderId: 'order-1' }), /Unsupported client signal/);
  assert.throws(() => parseRecoverySignalRequest({ kind: 'CHECKOUT_DISMISSED' }), /orderId/);
});
