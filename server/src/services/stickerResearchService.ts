import crypto from 'crypto';
import { prisma } from '../prisma';
import { secureLogger } from '../utils/secureLogger';
import { deleteStickerResearchImage, storeStickerResearchImage } from '../utils/stickerResearchStorage';

type ResearchActor = { instituteId: string; teacherId: string; supportSessionId?: string };

function researchSettings(actor: ResearchActor) {
  if (process.env.STICKER_RESEARCH_COLLECTION_ENABLED !== 'true' || !actor.instituteId || !actor.teacherId || actor.supportSessionId) return;
  const institutes = (process.env.STICKER_RESEARCH_ALLOWED_INSTITUTE_IDS ?? '').split(',').map(id => id.trim());
  const consentReference = process.env.STICKER_RESEARCH_CONSENT_REFERENCE?.trim();
  const retentionDays = Number(process.env.STICKER_RESEARCH_RETENTION_DAYS ?? '30');
  if (!institutes.includes(actor.instituteId) || !consentReference || !Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) return;
  return { consentReference, retentionDays };
}

const cleanLabel = (value: unknown, fallback: string, max = 255) => {
  const label = typeof value === 'string' ? value.trim() : '';
  return (label || fallback).slice(0, max);
};

export function normalizeCaptureSource(value: unknown) {
  return ['web_camera', 'phone_camera', 'mobile_camera'].includes(String(value)) ? String(value) : 'unknown';
}

export function normalizeClientPlatform(value: unknown) {
  return ['web', 'ios', 'android'].includes(String(value)) ? String(value) : 'unknown';
}

export async function recordStickerResearchCapture(input: ResearchActor & {
  id?: string;
  teacherName: string;
  image: Buffer;
  contentType: string;
  captureSource: unknown;
  clientPlatform: unknown;
  ocrResult: any;
  ocrElapsedMs: number;
  cacheHit: boolean;
}) {
  const settings = researchSettings(input);
  if (!settings) return undefined;
  const id = typeof input.id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.id)
    ? input.id : crypto.randomUUID();
  let storageKey: string | undefined;
  try {
    const institute = await prisma.institute.findFirst({
      where: { id: input.instituteId, admins: { some: { id: input.teacherId } } },
      select: { name: true },
    });
    if (!institute) return undefined;
    storageKey = await storeStickerResearchImage({ body: input.image, contentType: input.contentType });
    const retentionUntil = new Date(Date.now() + settings.retentionDays * 24 * 60 * 60 * 1000);
    const row = await prisma.stickerResearchCapture.create({ data: {
      id,
      instituteId: input.instituteId,
      instituteName: cleanLabel(institute.name, 'Unknown institute'),
      teacherId: input.teacherId,
      teacherName: cleanLabel(input.teacherName, 'Unknown teacher'),
      storageKey,
      imageSha256: crypto.createHash('sha256').update(input.image).digest('hex'),
      contentType: input.contentType,
      sizeBytes: input.image.length,
      captureSource: normalizeCaptureSource(input.captureSource),
      clientPlatform: normalizeClientPlatform(input.clientPlatform),
      ocrScore: typeof input.ocrResult?.score === 'string' ? input.ocrResult.score.slice(0, 40) : null,
      ocrStatus: cleanLabel(input.ocrResult?.status, 'unknown', 40),
      ocrReason: input.ocrResult?.reason ? cleanLabel(input.ocrResult.reason, '', 120) : null,
      ocrElapsedMs: Math.max(0, Math.min(Math.round(input.ocrElapsedMs), 120000)),
      cacheHit: input.cacheHit,
      consentReference: settings.consentReference,
      retentionUntil,
    } });
    return row.id;
  } catch (error) {
    if (storageKey) await deleteStickerResearchImage(storageKey).catch(() => undefined);
    secureLogger.error('[Sticker research] Capture record failed.', { error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

export async function finalizeStickerResearchCapture(input: ResearchActor & {
  id: unknown;
  student: { id: string; humanId: string | null; name: string; enrollments?: Array<{ batchId: string; batch: { name: string } }> };
  test: { id: string; name: string; maxMarks: number; batchId: string | null; batches?: Array<{ id: string }> };
  finalScore: number;
  reviewDurationMs: unknown;
  identitySource: unknown;
  wasOverwrite: boolean;
}) {
  if (!researchSettings(input) || typeof input.id !== 'string') return;
  const where = { id: input.id, instituteId: input.instituteId, teacherId: input.teacherId, completedAt: null, retentionUntil: { gt: new Date() } };
  const capture = await prisma.stickerResearchCapture.findFirst({ where, select: { ocrScore: true } });
  if (!capture) return;
  const ocrNumeric = capture.ocrScore != null && /^\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?$/.test(capture.ocrScore)
    ? Number(capture.ocrScore.split('/')[0]) : null;
  const allowedBatchIds = new Set([...(input.test.batches?.map(batch => batch.id) ?? []), ...(input.test.batchId ? [input.test.batchId] : [])]);
  const enrollment = input.student.enrollments?.find(item => allowedBatchIds.size === 0 || allowedBatchIds.has(item.batchId)) ?? input.student.enrollments?.[0];
  const duration = Number(input.reviewDurationMs);
  await prisma.stickerResearchCapture.updateMany({ where, data: {
    studentId: input.student.id,
    studentHumanId: input.student.humanId,
    studentName: cleanLabel(input.student.name, 'Unknown student'),
    testId: input.test.id,
    testName: cleanLabel(input.test.name, 'Unknown test'),
    maxMarks: input.test.maxMarks,
    batchId: enrollment?.batchId ?? input.test.batchId,
    batchName: enrollment?.batch?.name ? cleanLabel(enrollment.batch.name, 'Unknown batch') : null,
    identitySource: ['qr', 'manual_picker'].includes(String(input.identitySource)) ? String(input.identitySource) : 'unknown',
    finalScore: input.finalScore,
    reviewDurationMs: Number.isFinite(duration) ? Math.max(0, Math.min(Math.round(duration), 30 * 60 * 1000)) : null,
    wasCorrected: ocrNumeric == null ? null : Math.abs(ocrNumeric - input.finalScore) > 1e-9,
    wasOverwrite: input.wasOverwrite,
    outcome: ocrNumeric == null ? 'MANUAL_AFTER_UNREADABLE' : Math.abs(ocrNumeric - input.finalScore) <= 1e-9 ? 'OCR_ACCEPTED' : 'OCR_CORRECTED',
    completedAt: new Date(),
  } });
}

export async function markStickerResearchOutcome(input: ResearchActor & { id: string; outcome: string }) {
  if (!researchSettings(input) || !['RETAKE', 'CANCELLED'].includes(input.outcome)) return;
  await prisma.stickerResearchCapture.updateMany({
    where: { id: input.id, instituteId: input.instituteId, teacherId: input.teacherId, completedAt: null, retentionUntil: { gt: new Date() } },
    data: { outcome: input.outcome, completedAt: new Date() },
  });
}

export async function purgeExpiredStickerResearchCaptures() {
  const expired = await prisma.stickerResearchCapture.findMany({ where: { retentionUntil: { lte: new Date() } }, select: { id: true, storageKey: true } });
  for (const row of expired) {
    try {
      await deleteStickerResearchImage(row.storageKey);
      await prisma.stickerResearchCapture.deleteMany({ where: { id: row.id } });
    } catch (error) {
      secureLogger.error('[Sticker research] Expired capture deletion failed.', { error: String(error) });
    }
  }
}

if (process.env.NODE_ENV !== 'test') {
  const timer = setInterval(() => void purgeExpiredStickerResearchCaptures().catch(error => secureLogger.error('[Sticker research] Retention cleanup failed.', { error: String(error) })), 24 * 60 * 60 * 1000);
  timer.unref();
}
