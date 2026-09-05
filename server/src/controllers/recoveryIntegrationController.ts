import type { Request, Response } from 'express';
import Razorpay from 'razorpay';
import { prisma } from '../prisma';
import { getRazorpayConfig } from '../utils/env';
import {
  decideBillingRecoveryAction,
  recordBillingRecoverySignal,
  resolveBillingRecoverySignals,
  type BillingRecoverySignalKind
} from '../services/billingRecoveryService';

type BootstrapInput = {
  institute: { id: string; name: string; teacherName: string | null; phoneNumber?: string | null; email?: string | null; timezone: string; coachingFeeMode: string };
  students: any[];
  billingSignals: any[];
  totalTests: number;
  totalQuizzes: number;
  now: Date;
};

export function parseRecoverySignalRequest(body: any): {
  kind: Extract<BillingRecoverySignalKind, 'CHECKOUT_DISMISSED' | 'CLIENT_PAYMENT_FAILED'>;
  billingPaymentId: string | null;
  providerOrderId: string;
  providerPaymentId: string | null;
  failureCode: string | null;
  failureDescription: string | null;
} {
  if (!['CHECKOUT_DISMISSED', 'CLIENT_PAYMENT_FAILED'].includes(body?.kind)) throw new Error('Unsupported client signal');
  if (!body?.orderId || typeof body.orderId !== 'string') throw new Error('orderId is required');
  return {
    kind: body.kind,
    billingPaymentId: typeof body.billingPaymentId === 'string' ? body.billingPaymentId : null,
    providerOrderId: body.orderId,
    providerPaymentId: typeof body.paymentId === 'string' ? body.paymentId : null,
    failureCode: typeof body.failureCode === 'string' ? body.failureCode.slice(0, 120) : null,
    failureDescription: typeof body.failureDescription === 'string' ? body.failureDescription.slice(0, 500) : null
  };
}

export function buildRecoveryBootstrap(input: BootstrapInput) {
  const assessmentTotal = input.totalTests + input.totalQuizzes;
  return {
    generatedAt: input.now.toISOString(),
    institute: input.institute,
    students: input.students.map(student => {
      const completed = student.marks.length + student.quizSubmissions.filter((item: any) => item.submittedAt).length;
      const balance = student.balance || { totalFee: 0, totalPaid: 0, balance: 0, lastPaymentDate: null };
      return {
        id: student.id,
        humanId: student.humanId,
        name: student.name,
        status: student.status,
        parent: { name: student.parentName, whatsapp: student.parentWhatsapp, email: student.parentEmail },
        batch: student.batch,
        fees: {
          totalFee: Number(balance.totalFee || 0),
          totalPaid: Number(balance.totalPaid || 0),
          outstanding: Math.max(0, Number(balance.balance || 0)),
          lastPaymentAt: balance.lastPaymentDate,
          recentPayments: student.feePayments
        },
        engagement: {
          testsTaken: student.marks.length,
          quizzesSubmitted: student.quizSubmissions.filter((item: any) => item.submittedAt).length,
          totalAssessments: assessmentTotal,
          participationPercent: assessmentTotal ? Math.min(100, Math.round(completed * 100 / assessmentTotal)) : 100
        }
      };
    }),
    paymentRecoveryCases: input.billingSignals.map(signal => ({
      id: signal.id,
      billingPaymentId: signal.billingPaymentId,
      providerOrderId: signal.providerOrderId,
      providerPaymentId: signal.providerPaymentId,
      kind: signal.kind,
      amountPaise: signal.billingPayment?.amountPaise || 0,
      product: signal.billingPayment?.plan || signal.billingPayment?.creditPackId || 'MathLogs payment',
      billingCycle: signal.billingPayment?.billingCycle,
      paymentStatus: signal.billingPayment?.status,
      failureCode: signal.failureCode,
      failureDescription: signal.failureDescription,
      occurredAt: signal.occurredAt,
      providerCheckedAt: signal.providerCheckedAt,
      providerStatus: signal.providerStatus,
      resolvedAt: signal.resolvedAt,
      resolution: signal.resolution,
      decision: decideBillingRecoveryAction(signal, input.now)
    }))
  };
}

export async function recordRecoverySignal(req: Request, res: Response) {
  try {
    const instituteId = req.user?.instituteId;
    if (!instituteId) return res.status(403).json({ success: false, error: 'Institute account required' });
    const signal = parseRecoverySignalRequest(req.body);
    const payment = await prisma.billingPayment.findFirst({
      where: { instituteId, providerOrderId: signal.providerOrderId, ...(signal.billingPaymentId ? { id: signal.billingPaymentId } : {}) }
    });
    if (!payment) return res.status(404).json({ success: false, error: 'Billing payment not found' });
    const dedupeIdentity = signal.providerPaymentId || payment.id;
    const stored = await recordBillingRecoverySignal({
      instituteId,
      billingPaymentId: payment.id,
      providerOrderId: payment.providerOrderId,
      providerPaymentId: signal.providerPaymentId,
      kind: signal.kind,
      dedupeKey: `${signal.kind.toLowerCase()}:${dedupeIdentity}`,
      failureCode: signal.failureCode,
      failureDescription: signal.failureDescription
    }, prisma as any);
    return res.status(202).json({ success: true, signalId: stored.id });
  } catch (error) {
    return res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Invalid recovery signal' });
  }
}

export async function getRecoveryBootstrap(req: Request, res: Response) {
  const instituteId = req.user?.instituteId;
  if (!instituteId) return res.status(403).json({ success: false, error: 'Institute account required' });
  const now = new Date();
  const [institute, students, billingSignals, totalTests, totalQuizzes] = await Promise.all([
    prisma.institute.findUnique({ where: { id: instituteId }, select: { id: true, name: true, teacherName: true, phoneNumber: true, email: true, timezone: true, coachingFeeMode: true } }),
    prisma.student.findMany({
      where: { instituteId, status: 'ACTIVE' },
      select: {
        id: true, humanId: true, name: true, status: true, parentName: true, parentWhatsapp: true, parentEmail: true,
        batch: { select: { id: true, name: true, feeAmount: true } },
        balance: { select: { totalFee: true, totalPaid: true, balance: true, lastPaymentDate: true } },
        feePayments: { orderBy: { date: 'desc' }, take: 12, select: { id: true, amountPaid: true, date: true } },
        marks: { where: { test: { instituteId } }, select: { id: true } },
        quizSubmissions: { where: { quiz: { instituteId } }, select: { id: true, submittedAt: true } }
      }, orderBy: { name: 'asc' }
    }),
    prisma.billingRecoverySignal.findMany({
      where: { instituteId }, include: { billingPayment: { select: { amountPaise: true, plan: true, creditPackId: true, billingCycle: true, status: true } } },
      orderBy: { occurredAt: 'desc' }, take: 100
    }),
    prisma.test.count({ where: { instituteId, date: { gte: new Date(now.getTime() - 90 * 86_400_000) } } }),
    prisma.onlineQuiz.count({ where: { instituteId, createdAt: { gte: new Date(now.getTime() - 90 * 86_400_000) } } })
  ]);
  if (!institute) return res.status(404).json({ success: false, error: 'Institute not found' });
  return res.json({ success: true, ...buildRecoveryBootstrap({ institute: { ...institute, coachingFeeMode: String(institute.coachingFeeMode) }, students, billingSignals, totalTests, totalQuizzes, now }) });
}

export async function verifyRecoveryCase(req: Request, res: Response) {
  const instituteId = req.user?.instituteId;
  if (!instituteId) return res.status(403).json({ success: false, error: 'Institute account required' });
  const signalId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const signal = await prisma.billingRecoverySignal.findFirst({ where: { id: signalId, instituteId }, include: { billingPayment: true } });
  if (!signal) return res.status(404).json({ success: false, error: 'Recovery case not found' });
  if (signal.resolvedAt) return res.json({ success: true, resolved: true, decision: decideBillingRecoveryAction(signal as any) });
  const config = getRazorpayConfig();
  const provider = new Razorpay({ key_id: config.keyId, key_secret: config.keySecret });
  const order = await provider.orders.fetch(signal.providerOrderId) as any;
  const paid = String(order.status).toLowerCase() === 'paid' || Number(order.amount_paid) >= Number(order.amount);
  if (paid) {
    await resolveBillingRecoverySignals({ providerOrderId: signal.providerOrderId, resolution: 'PAYMENT_CONFIRMED' }, prisma as any);
    return res.json({ success: true, resolved: true, decision: { action: 'STOP', allowed: false, reason: 'Payment is already resolved' } });
  }
  const checked = await prisma.billingRecoverySignal.update({ where: { id: signal.id }, data: { providerCheckedAt: new Date(), providerStatus: String(order.status || 'unpaid').toLowerCase() } });
  return res.json({ success: true, resolved: false, decision: decideBillingRecoveryAction(checked as any) });
}
