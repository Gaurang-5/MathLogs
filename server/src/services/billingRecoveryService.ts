export type BillingRecoverySignalKind = 'CHECKOUT_DISMISSED' | 'CLIENT_PAYMENT_FAILED' | 'WEBHOOK_PAYMENT_FAILED';
export type BillingRecoveryAction = 'WAIT' | 'VERIFY_PAYMENT' | 'WHATSAPP' | 'STOP';

type SignalState = {
  kind: BillingRecoverySignalKind;
  occurredAt: Date;
  providerCheckedAt: Date | null;
  providerStatus: string | null;
  resolvedAt: Date | null;
};

type SignalStore = {
  billingRecoverySignal: {
    upsert(args: unknown): Promise<any>;
    updateMany(args: unknown): Promise<{ count: number }>;
  };
};

export type RecordBillingRecoverySignalInput = {
  instituteId: string;
  billingPaymentId?: string | null;
  providerOrderId: string;
  providerPaymentId?: string | null;
  kind: BillingRecoverySignalKind;
  dedupeKey: string;
  failureCode?: string | null;
  failureDescription?: string | null;
  occurredAt?: Date;
  providerCheckedAt?: Date | null;
  providerStatus?: string | null;
  metadata?: Record<string, unknown> | null;
};

function clock(date: Date) {
  let hour = date.getUTCHours();
  const suffix = hour >= 12 ? 'PM' : 'AM';
  hour %= 12;
  if (hour === 0) hour = 12;
  return `${hour}:${String(date.getUTCMinutes()).padStart(2, '0')} ${suffix}`;
}

export function decideBillingRecoveryAction(signal: SignalState, now = new Date()): { action: BillingRecoveryAction; allowed: boolean; reason: string } {
  if (signal.resolvedAt || ['paid', 'captured'].includes(String(signal.providerStatus).toLowerCase())) {
    return { action: 'STOP', allowed: false, reason: 'Payment is already resolved' };
  }
  if (['authorized', 'pending', 'partially_paid'].includes(String(signal.providerStatus).toLowerCase())) {
    return { action: 'WAIT', allowed: false, reason: 'Payment is processing or partially paid; reconcile before outreach' };
  }
  const graceEndsAt = new Date(signal.occurredAt.getTime() + 10 * 60_000);
  if (signal.kind !== 'WEBHOOK_PAYMENT_FAILED' && now < graceEndsAt) {
    return { action: 'WAIT', allowed: false, reason: `Checkout grace period ends at ${clock(graceEndsAt)}` };
  }
  if (!signal.providerCheckedAt || now.getTime() - signal.providerCheckedAt.getTime() > 60_000 || !['created', 'attempted', 'failed'].includes(String(signal.providerStatus))) {
    return { action: 'VERIFY_PAYMENT', allowed: false, reason: 'Verify the Razorpay order before contacting the customer' };
  }
  if (signal.kind === 'WEBHOOK_PAYMENT_FAILED') return { action: 'WHATSAPP', allowed: true, reason: 'Razorpay confirmed the payment failure' };
  return { action: 'WHATSAPP', allowed: true, reason: `Razorpay order remains ${signal.providerStatus || 'unpaid'}` };
}

export async function recordBillingRecoverySignal(input: RecordBillingRecoverySignalInput, db: SignalStore) {
  const occurredAt = input.occurredAt || new Date();
  return db.billingRecoverySignal.upsert({
    where: { dedupeKey: input.dedupeKey },
    update: {},
    create: {
      instituteId: input.instituteId,
      billingPaymentId: input.billingPaymentId || null,
      providerOrderId: input.providerOrderId,
      providerPaymentId: input.providerPaymentId || null,
      kind: input.kind,
      dedupeKey: input.dedupeKey,
      failureCode: input.failureCode || null,
      failureDescription: input.failureDescription || null,
      occurredAt,
      providerCheckedAt: input.providerCheckedAt || null,
      providerStatus: input.providerStatus || null,
      metadata: input.metadata || undefined
    }
  });
}

export async function resolveBillingRecoverySignals(input: { providerOrderId: string; resolution: string; resolvedAt?: Date }, db: SignalStore) {
  return db.billingRecoverySignal.updateMany({
    where: { providerOrderId: input.providerOrderId, resolvedAt: null },
    data: { resolvedAt: input.resolvedAt || new Date(), resolution: input.resolution, providerStatus: 'paid' }
  });
}
