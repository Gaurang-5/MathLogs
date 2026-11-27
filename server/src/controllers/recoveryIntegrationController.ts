import { timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import Razorpay from 'razorpay';
import { prisma } from '../prisma';
import { getRazorpayConfig } from '../utils/env';
import { inspectRecoveryPayment } from '../services/recoveryPaymentState';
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
      const balance = (input.institute.coachingFeeMode === 'MONTH_COVERAGE' ? null : student.balance) || { totalFee: 0, totalPaid: 0, balance: 0, lastPaymentDate: null };
      return {
        id: student.id,
        humanId: student.humanId,
        name: student.name,
        status: student.status,
        parent: { name: student.parentName, whatsapp: student.parentWhatsapp, email: student.parentEmail },
        batch: student.batch,
        fees: {
          requiresReview: true,
          balanceAvailable: input.institute.coachingFeeMode !== 'MONTH_COVERAGE',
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
          participationPercent: null,
          note: 'Recent activity counts only; assigned assessment denominator is unavailable'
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
      failureReason: signal.metadata?.errorReason || null,
      failureSource: signal.metadata?.errorSource || null,
      paymentMethod: signal.metadata?.method || null,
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
    (req.user as any)?.entitlements?.enterprise ? prisma.student.findMany({
      where: { instituteId, status: 'ACTIVE' },
      select: {
        id: true, humanId: true, name: true, status: true, parentName: true, parentWhatsapp: true, parentEmail: true,
        batch: { select: { id: true, name: true, feeAmount: true } },
        balance: { select: { totalFee: true, totalPaid: true, balance: true, lastPaymentDate: true } },
        feePayments: { orderBy: { date: 'desc' }, take: 12, select: { id: true, amountPaid: true, date: true } },
        marks: { where: { test: { instituteId, date: { gte: new Date(now.getTime() - 90 * 86_400_000) } } }, select: { id: true } },
        quizSubmissions: { where: { quiz: { instituteId, createdAt: { gte: new Date(now.getTime() - 90 * 86_400_000) } } }, select: { id: true, submittedAt: true } }
      }, orderBy: { name: 'asc' }
    }) : Promise.resolve([]),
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

async function verifyScopedCase(instituteId: string, signalId: string) {
  const signal = await prisma.billingRecoverySignal.findFirst({ where: { id: signalId, instituteId }, include: { billingPayment: true } });
  if (!signal) throw Object.assign(new Error('Recovery case not found'), { status: 404 });
  if (!signal.billingPayment) throw Object.assign(new Error('Payment binding is missing'), { status: 409 });
  const config = getRazorpayConfig();
  const provider = new Razorpay({ key_id: config.keyId, key_secret: config.keySecret });
  const [order, payments] = await Promise.all([provider.orders.fetch(signal.providerOrderId), provider.orders.fetchPayments(signal.providerOrderId)]);
  const state = inspectRecoveryPayment(signal.billingPayment, order, payments.items);
  const checkedAt = new Date();
  if (state.status === 'paid') await resolveBillingRecoverySignals({ providerOrderId: signal.providerOrderId, resolution: 'PAYMENT_CONFIRMED' }, prisma as any);
  else await prisma.billingRecoverySignal.updateMany({ where: { instituteId, providerOrderId: signal.providerOrderId, resolvedAt: null }, data: { providerCheckedAt: checkedAt, providerStatus: state.status } });
  const resolved = Boolean(signal.resolvedAt || state.status === 'paid' || ['COMPLETED', 'CREDITED'].includes(signal.billingPayment.status));
  const decision = resolved ? { action: 'STOP', allowed: false, reason: 'Payment is already resolved' } : decideBillingRecoveryAction({ ...signal, providerCheckedAt: checkedAt, providerStatus: state.status } as any);
  return { signal, config, result: { success: true, resolved, ...state, checkedAt, decision } };
}

export async function verifyRecoveryCase(req: Request, res: Response) {
  const instituteId = req.user?.instituteId;
  if (!instituteId) return res.status(403).json({ success: false, error: 'Institute account required' });
  try {
    const { result } = await verifyScopedCase(instituteId, String(req.params.id));
    return res.json(result);
  } catch (error: any) { return res.status(error.status || 503).json({ success: false, error: error.message || 'Provider verification unavailable' }); }
}

export async function resumeRecoveryCheckout(req: Request, res: Response) {
  const instituteId = req.user?.instituteId;
  if (!instituteId) return res.status(403).json({ success: false, error: 'Institute account required' });
  try {
    const { signal, config, result } = await verifyScopedCase(instituteId, String(req.params.id));
    if (!result.decision.allowed) return res.status(409).json({ success: false, error: result.decision.reason });
    if (!['PENDING', 'PAYMENT_FAILED'].includes(signal.billingPayment!.status)) return res.status(409).json({ success: false, error: 'Payment requires review before retry' });
    // Reuse the original order: fulfillment and capture deduplication keep the same identity.
    return res.json({ success: true, mode: 'ORDER', keyId: config.keyId, orderId: signal.providerOrderId, billingPaymentId: signal.billingPaymentId, amount: signal.billingPayment!.amountPaise, currency: 'INR' });
  } catch (error: any) { return res.status(error.status || 503).json({ success: false, error: error.message || 'Provider verification unavailable' }); }
}

// Scoped transport for explicitly approved recovery reminders. Never accepts recipient or amount from the browser.
export async function sendRecoveryReminder(req: Request, res: Response) {
  const expected=process.env.MATHLOGS_RECOVERY_TRANSPORT_SECRET||'';
  const received=String(req.headers['x-recovery-transport-secret']||'');
  if(!expected||Buffer.byteLength(expected)!==Buffer.byteLength(received)||!timingSafeEqual(Buffer.from(expected),Buffer.from(received)))return res.status(403).json({success:false,error:'Recovery bridge authorization required'});
  const instituteId=req.user?.instituteId;
  if(!instituteId)return res.status(403).json({success:false,error:'Institute account required'});
  try {
    if(req.body?.confirm!==true)return res.status(400).json({success:false,error:'Confirm this reminder first'});
    const template=process.env.WHATSAPP_TEMPLATE_RECOVERY?.trim();
    const base=process.env.RECOVERY_PUBLIC_URL?.trim();
    if(!template||!base||!base.startsWith('https://'))return res.status(503).json({success:false,error:'Configure an approved recovery template and public HTTPS checkout URL'});
    const {signal,result}=await verifyScopedCase(instituteId,String(req.params.id));
    if(!result.decision.allowed)return res.status(409).json({success:false,error:result.decision.reason});
    const institute=await prisma.institute.findUnique({where:{id:instituteId},include:{communicationPreference:true}});
    if(!institute?.phoneNumber||!institute.communicationPreference?.whatsappOperational)return res.status(409).json({success:false,error:'Operational WhatsApp permission or account phone is missing'});
    const eventKey=`recovery:${instituteId}:${signal.providerOrderId}`;
    const existing=await prisma.whatsappJob.findUnique({where:{eventKey}});
    if(existing)return res.json({success:true,jobId:existing.id,status:existing.status,messageId:existing.messageId,duplicate:true});
    const link=new URL('/billing',base);link.searchParams.set('recovery',signal.id);
    const values=[institute.teacherName||institute.name,institute.name,signal.billingPayment!.plan||signal.billingPayment!.creditPackId||'MathLogs purchase',signal.billingPayment!.billingCycle||'One-time',String(signal.billingPayment!.amountPaise/100),new Date().toISOString().slice(0,10),link.toString(),process.env.SUPPORT_CONTACT||'support@mathlogs.app'];
    const job=await prisma.whatsappJob.upsert({where:{eventKey},update:{},create:{eventKey,instituteId,recipient:institute.phoneNumber.replace(/\D/g,''),templateId:template,data:values,status:'PROCESSING',maxAttempts:1}});
    const claimed=await prisma.whatsappJob.updateMany({where:{id:job.id,status:'PROCESSING',attempts:0},data:{status:'PROCESSING',attempts:3}});
    if(claimed.count===1){const {processWhatsappJob}=await import('../utils/whatsappWorker');await processWhatsappJob({...job,attempts:3});}
    const final=await prisma.whatsappJob.findUnique({where:{id:job.id}});
    return res.json({success:true,jobId:job.id,status:final?.status,messageId:final?.messageId});
  }catch(error:any){return res.status(error.status||503).json({success:false,error:'Reminder outcome could not be confirmed. Review before retrying.'})}
}
