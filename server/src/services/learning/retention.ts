import { prisma } from '../../prisma';
import { purgeResourceAsset, serializable } from './library';
import { libraryStorage, type LearningStorage } from './storage';

const grace = 30 * 60 * 1000;
const interval = 15 * 60 * 1000;

export async function sweepLibrary(storage: LearningStorage, db = prisma, now = new Date()) {
    const abandonedBefore = new Date(now.getTime() - grace);
    await serializable(db, async tx => {
        const expired = await tx.learningResource.findMany({
            where: { retentionUntil: { lte: now }, withdrawnAt: null }, take: 100, select: { id: true, instituteId: true },
            orderBy: { retentionUntil: 'asc' },
        });
        for (const item of expired) {
            await tx.learningResource.update({ where: { id: item.id }, data: {
                withdrawnAt: now, publishedRevision: null, audience: 'STAFF', quizId: null, quizQuestionId: null,
            } });
            await tx.learningResourceGrant.deleteMany({ where: { instituteId: item.instituteId, resourceId: item.id } });
            await tx.learningRevision.deleteMany({ where: { instituteId: item.instituteId, resourceId: item.id } });
            await tx.learningAsset.updateMany({ where: { instituteId: item.instituteId, resourceId: item.id, state: 'STORED' }, data: { state: 'DELETING' } });
            await tx.systemLog.create({ data: { instituteId: item.instituteId, entityId: item.id, action: 'LEARNING_RESOURCE_EXPIRED' } });
        }
        const abandoned = await tx.learningAsset.findMany({
            where: { state: 'RESERVED', updatedAt: { lt: abandonedBefore } }, take: 100, select: { id: true, instituteId: true, resourceId: true },
        });
        for (const asset of abandoned) {
            const result = await tx.learningAsset.updateMany({ where: { id: asset.id, state: 'RESERVED', updatedAt: { lt: abandonedBefore } },
                data: { state: 'DELETING' } });
            if (result.count) await tx.learningRevision.updateMany({
                where: { instituteId: asset.instituteId, resourceId: asset.resourceId, processing: 'PENDING' },
                data: { processing: 'FAILED', warning: 'Upload did not complete. Upload the file again.' },
            });
        }
    });
    const pending = await db.learningAsset.findMany({ where: { state: 'DELETING' }, select: { instituteId: true, resourceId: true },
        take: 100, orderBy: { updatedAt: 'asc' } });
    let purged = 0, failed = 0;
    for (const item of pending) {
        try { if (await purgeResourceAsset(db, storage, item.instituteId, item.resourceId)) purged++; }
        catch { failed++; }
    }
    const detached = await db.learningStorageDeletion.findMany({ where: { queuedAt: { lt: abandonedBefore } }, take: 100,
        orderBy: { queuedAt: 'asc' } });
    for (const item of detached) {
        try {
            await storage.delete(item.objectKey);
            await db.learningStorageDeletion.deleteMany({ where: { objectKey: item.objectKey } });
            purged++;
        } catch { failed++; }
    }
    return { purged, failed };
}

export function startLibraryRetention() {
    if (process.env.LEARNING_RETENTION_WORKER !== 'true' || process.env.NODE_ENV === 'test') return;
    let running = false;
    const run = async () => {
        if (running) return;
        running = true;
        try {
            const result = await sweepLibrary(libraryStorage());
            if (result.failed) console.warn('[library] Some object deletions will be retried.');
        } catch {
            console.warn('[library] Retention sweep did not complete.');
        } finally { running = false; }
    };
    void run();
    setInterval(() => void run(), interval).unref();
}
