import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Prisma } from '@prisma/client';
import { mockPrismaDelegate } from './helpers/mockPrismaDelegate';

process.env.NODE_ENV = 'test';

test('research capture context accepts only the documented categories', async () => {
  const { normalizeCaptureSource, normalizeClientPlatform } = await import('../src/services/stickerResearchService');
  assert.equal(normalizeCaptureSource('web_camera'), 'web_camera');
  assert.equal(normalizeCaptureSource('phone_camera'), 'phone_camera');
  assert.equal(normalizeCaptureSource('mobile_camera'), 'mobile_camera');
  assert.equal(normalizeCaptureSource('student-name'), 'unknown');
  assert.equal(normalizeClientPlatform('web'), 'web');
  assert.equal(normalizeClientPlatform('ios'), 'ios');
  assert.equal(normalizeClientPlatform('android'), 'android');
  assert.equal(normalizeClientPlatform('full-user-agent'), 'unknown');
});

const researchEnv = {
  STICKER_RESEARCH_COLLECTION_ENABLED: 'true',
  STICKER_RESEARCH_ALLOWED_INSTITUTE_IDS: 'institute-a, institute-b',
  STICKER_RESEARCH_CONSENT_REFERENCE: 'fixture-approval',
  STICKER_RESEARCH_RETENTION_DAYS: '12',
};

function useConfig(t: TestContext, overrides: Partial<Record<keyof typeof researchEnv, string | undefined>> = {}) {
  const prior = Object.keys(researchEnv).map(key => [key, process.env[key]] as const);
  t.after(() => {
    for (const [key, value] of prior) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const [key, value] of Object.entries({ ...researchEnv, ...overrides })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

const researchActor = { instituteId: 'institute-a', teacherId: 'teacher-a' };
const captureInput = {
  ...researchActor, teacherName: 'Fixture teacher', image: Buffer.from('fixture'), contentType: 'image/jpeg',
  captureSource: 'web_camera', clientPlatform: 'web', ocrResult: { status: 'read', score: '5' }, ocrElapsedMs: 5, cacheHit: false,
};

test('research capture rejects missing or invalid configuration before storage and is disabled for support', async t => {
  const { prisma } = await import('../src/prisma');
  const { recordStickerResearchCapture } = await import('../src/services/stickerResearchService');
  const lookup = mockPrismaDelegate(t, prisma.institute, 'findFirst', async () => assert.fail('Collection must stop before database access'));
  for (const overrides of [
    { STICKER_RESEARCH_COLLECTION_ENABLED: undefined },
    { STICKER_RESEARCH_COLLECTION_ENABLED: 'false' },
    { STICKER_RESEARCH_ALLOWED_INSTITUTE_IDS: undefined },
    { STICKER_RESEARCH_CONSENT_REFERENCE: undefined },
    { STICKER_RESEARCH_CONSENT_REFERENCE: ' ' },
    { STICKER_RESEARCH_ALLOWED_INSTITUTE_IDS: 'institute-a-other' },
    { STICKER_RESEARCH_RETENTION_DAYS: '0' },
    { STICKER_RESEARCH_RETENTION_DAYS: '1.5' },
    { STICKER_RESEARCH_RETENTION_DAYS: 'invalid' },
  ]) {
    await t.test(JSON.stringify(overrides, (_, value) => value ?? null), async child => {
      useConfig(child, overrides);
      assert.equal(await recordStickerResearchCapture(captureInput), undefined);
    });
  }
  useConfig(t);
  assert.equal(await recordStickerResearchCapture({ ...captureInput, supportSessionId: 'support-a' }), undefined);
  assert.equal(lookup.mock.callCount(), 0);
});

test('an explicitly approved fixture uses the configured consent reference and 30-day default', async t => {
  const { prisma } = await import('../src/prisma');
  const { recordStickerResearchCapture } = await import('../src/services/stickerResearchService');
  const { deleteStickerResearchImage } = await import('../src/utils/stickerResearchStorage');
  useConfig(t, { STICKER_RESEARCH_RETENTION_DAYS: undefined });
  mockPrismaDelegate(t, prisma.institute, 'findFirst', async ({ where }: Prisma.InstituteFindFirstArgs) => {
    assert.deepEqual(where, { id: researchActor.instituteId, admins: { some: { id: researchActor.teacherId } } });
    return { name: 'Fixture institute' };
  });
  const create = mockPrismaDelegate(t, prisma.stickerResearchCapture, 'create', async ({ data }: Prisma.StickerResearchCaptureCreateArgs) => {
    t.after(() => deleteStickerResearchImage(data.storageKey));
    return { id: 'capture-a' };
  });
  const started = Date.now();
  assert.equal(await recordStickerResearchCapture(captureInput), 'capture-a');
  const capture = create.mock.calls[0].arguments[0].data;
  assert.equal(capture.instituteId, researchActor.instituteId);
  assert.equal(capture.consentReference, 'fixture-approval');
  const expires = new Date(capture.retentionUntil).getTime();
  assert.ok(expires >= started + 30 * 86_400_000 && expires <= Date.now() + 30 * 86_400_000);
});

test('configured research collection refuses a caller whose institute membership was revoked', async t => {
  const { prisma } = await import('../src/prisma');
  const { recordStickerResearchCapture } = await import('../src/services/stickerResearchService');
  useConfig(t);
  mockPrismaDelegate(t, prisma.institute, 'findFirst', async () => null);
  const create = mockPrismaDelegate(t, prisma.stickerResearchCapture, 'create', async () => assert.fail('Revoked caller cannot create research captures'));
  assert.equal(await recordStickerResearchCapture(captureInput), undefined);
  assert.equal(create.mock.callCount(), 0);
});

test('research outcomes require the initiating institute and teacher, and skip expired rows', async t => {
  const { prisma } = await import('../src/prisma');
  const { finalizeStickerResearchCapture, markStickerResearchOutcome } = await import('../src/services/stickerResearchService');
  useConfig(t);
  const lookup = mockPrismaDelegate(t, prisma.stickerResearchCapture, 'findFirst', async (_args: Prisma.StickerResearchCaptureFindFirstArgs) => ({ ocrScore: '5' }));
  const update = mockPrismaDelegate(t, prisma.stickerResearchCapture, 'updateMany', async (_args: Prisma.StickerResearchCaptureUpdateManyArgs) => ({ count: 1 }));
  const id = 'capture-a';
  await finalizeStickerResearchCapture({
    ...researchActor, id,
    student: { id: 'fixture-student', name: 'Fixture', humanId: null },
    test: { id: 'fixture-test', name: 'Fixture test', maxMarks: 10, batchId: null },
    finalScore: 5, reviewDurationMs: 100, identitySource: 'qr', wasOverwrite: false,
  });
  await markStickerResearchOutcome({ ...researchActor, id, outcome: 'RETAKE' });
  const predicates = [lookup.mock.calls[0].arguments[0].where, ...update.mock.calls.map(call => call.arguments[0].where)];
  for (const where of predicates) {
    assert.equal(where?.id, id);
    assert.deepEqual({ instituteId: where?.instituteId, teacherId: where?.teacherId }, researchActor);
    assert.equal(where?.completedAt, null);
    assert.ok((where?.retentionUntil as Prisma.DateTimeFilter).gt instanceof Date);
  }
  await markStickerResearchOutcome({ ...researchActor, id, outcome: 'RETAKE', supportSessionId: 'support-a' });
  assert.equal(update.mock.callCount(), 2);
});

test('expired research rows are purged even when new collection is disabled', async t => {
  const { prisma } = await import('../src/prisma');
  const { purgeExpiredStickerResearchCaptures } = await import('../src/services/stickerResearchService');
  useConfig(t, { STICKER_RESEARCH_COLLECTION_ENABLED: 'false' });
  mockPrismaDelegate(t, prisma.stickerResearchCapture, 'findMany', async ({ where }: Prisma.StickerResearchCaptureFindManyArgs) => {
    assert.ok((where?.retentionUntil as Prisma.DateTimeFilter).lte instanceof Date);
    return [{ id: 'expired-fixture', storageKey: 'LOCAL:phase-05-previously-deleted-fixture.jpg' }];
  });
  const remove = mockPrismaDelegate(t, prisma.stickerResearchCapture, 'deleteMany', async (_args: Prisma.StickerResearchCaptureDeleteManyArgs) => ({ count: 1 }));
  await purgeExpiredStickerResearchCaptures();
  assert.deepEqual(remove.mock.calls[0].arguments[0].where, { id: 'expired-fixture' });
});
