CREATE TABLE "BillingRecoverySignal" (
    "id" TEXT NOT NULL,
    "instituteId" TEXT NOT NULL,
    "billingPaymentId" TEXT,
    "providerOrderId" TEXT NOT NULL,
    "providerPaymentId" TEXT,
    "kind" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "failureCode" TEXT,
    "failureDescription" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "providerCheckedAt" TIMESTAMP(3),
    "providerStatus" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolution" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BillingRecoverySignal_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BillingRecoverySignal_dedupeKey_key" ON "BillingRecoverySignal"("dedupeKey");
CREATE INDEX "BillingRecoverySignal_instituteId_occurredAt_idx" ON "BillingRecoverySignal"("instituteId", "occurredAt");
CREATE INDEX "BillingRecoverySignal_providerOrderId_resolvedAt_idx" ON "BillingRecoverySignal"("providerOrderId", "resolvedAt");
CREATE INDEX "BillingRecoverySignal_billingPaymentId_idx" ON "BillingRecoverySignal"("billingPaymentId");

ALTER TABLE "BillingRecoverySignal" ADD CONSTRAINT "BillingRecoverySignal_instituteId_fkey"
FOREIGN KEY ("instituteId") REFERENCES "Institute"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BillingRecoverySignal" ADD CONSTRAINT "BillingRecoverySignal_billingPaymentId_fkey"
FOREIGN KEY ("billingPaymentId") REFERENCES "BillingPayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
