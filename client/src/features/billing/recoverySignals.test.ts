import { describe, expect, it, vi } from 'vitest';
import { buildCheckoutRecoverySignal, reportCheckoutRecoverySignal } from './recoverySignals';

const orderSession = { success: true as const, mode: 'ORDER' as const, orderId: 'order_1', billingPaymentId: 'bill_1', keyId: 'rzp_test_1', amount: 24900, currency: 'INR' as const };

describe('billing checkout recovery signals', () => {
  it('builds a dismissal signal from the server-created order', () => {
    expect(buildCheckoutRecoverySignal(orderSession, 'CHECKOUT_DISMISSED')).toEqual({
      kind: 'CHECKOUT_DISMISSED', billingPaymentId: 'bill_1', orderId: 'order_1',
      paymentId: null, failureCode: null, failureDescription: null
    });
  });

  it('includes bounded Razorpay failure details', () => {
    expect(buildCheckoutRecoverySignal(orderSession, 'CLIENT_PAYMENT_FAILED', {
      error: { code: 'BAD_REQUEST_ERROR', description: 'Bank declined', metadata: { payment_id: 'pay_1' } }
    })).toMatchObject({ kind: 'CLIENT_PAYMENT_FAILED', orderId: 'order_1', paymentId: 'pay_1', failureCode: 'BAD_REQUEST_ERROR', failureDescription: 'Bank declined' });
  });

  it('ignores subscription sessions because they have no order binding', () => {
    expect(buildCheckoutRecoverySignal({ success: true, mode: 'SUBSCRIPTION', subscriptionId: 'sub_1', keyId: 'rzp_test_1', amount: 24900, currency: 'INR', plan: 'QUIZ', billingCycle: 'MONTHLY', trialEligible: false, firstChargeAt: '2026-09-05T00:00:00Z', totalCount: 120 }, 'CHECKOUT_DISMISSED')).toBeNull();
  });

  it('reports signals to the authenticated MathLogs endpoint', async () => {
    const post = vi.fn().mockResolvedValue({ success: true });
    await reportCheckoutRecoverySignal(orderSession, 'CHECKOUT_DISMISSED', undefined, { post });
    expect(post).toHaveBeenCalledWith('/integrations/recovery/signals', expect.objectContaining({ orderId: 'order_1' }));
  });
});
