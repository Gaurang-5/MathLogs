import { api } from '../../utils/api';
import type { CheckoutSession } from './checkout';

export type CheckoutRecoveryKind = 'CHECKOUT_DISMISSED' | 'CLIENT_PAYMENT_FAILED';
export type RazorpayFailure = { error?: { code?: string; description?: string; metadata?: { payment_id?: string; order_id?: string } } };

export function buildCheckoutRecoverySignal(session: CheckoutSession, kind: CheckoutRecoveryKind, failure?: RazorpayFailure) {
  if (session.mode !== 'ORDER') return null;
  return {
    kind,
    billingPaymentId: session.billingPaymentId || null,
    orderId: session.orderId,
    paymentId: failure?.error?.metadata?.payment_id || null,
    failureCode: failure?.error?.code?.slice(0, 120) || null,
    failureDescription: failure?.error?.description?.slice(0, 500) || null
  };
}

export async function reportCheckoutRecoverySignal(
  session: CheckoutSession,
  kind: CheckoutRecoveryKind,
  failure?: RazorpayFailure,
  client: Pick<typeof api, 'post'> = api
) {
  const signal = buildCheckoutRecoverySignal(session, kind, failure);
  if (!signal) return false;
  try {
    await client.post('/integrations/recovery/signals', signal);
    return true;
  } catch {
    return false;
  }
}
