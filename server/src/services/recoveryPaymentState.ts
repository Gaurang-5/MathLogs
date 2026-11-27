// Only provider-bound captures count as money. Authorization and ambiguous
// order-level status suppress outreach until the next reconciliation.
export function inspectRecoveryPayment(expected: { providerOrderId: string; amountPaise: number }, order: any, payments: any[]) {
  if (!Number.isSafeInteger(expected.amountPaise) || expected.amountPaise <= 0 || order.id !== expected.providerOrderId || Number(order.amount) !== expected.amountPaise || order.currency !== 'INR') throw new Error('Payment binding mismatch');
  const unique = [...new Map(payments.map(item => [item.id, item])).values()];
  for (const item of unique) {
    if (!item.id || item.order_id !== expected.providerOrderId || item.currency !== 'INR' || !Number.isSafeInteger(Number(item.amount)) || Number(item.amount) <= 0) throw new Error('Payment binding mismatch');
  }
  const captures = unique.filter(item => item.status === 'captured');
  const capturedPaise = captures.reduce((sum, item) => sum + Number(item.amount), 0);
  if (capturedPaise > expected.amountPaise) throw new Error('Payment binding mismatch: excess capture');
  const pending = unique.some(item => ['authorized', 'created', 'pending'].includes(item.status));
  const status = capturedPaise === expected.amountPaise ? 'paid' : pending ? 'authorized' : capturedPaise > 0 ? 'partially_paid' : order.status === 'paid' || Number(order.amount_paid) > 0 ? 'pending' : ['created', 'attempted'].includes(order.status) ? order.status : 'unknown';
  return { status, capturedPaise, captures: captures.map(item => ({ id: String(item.id), amountPaise: Number(item.amount) })) };
}
