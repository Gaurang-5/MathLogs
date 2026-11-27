// A new process must read the committed acknowledgment without any pin resolver.
import assert from 'node:assert/strict';
import { createAssessmentDelivery } from '../../src/services/assessmentDeliveryService';
import { openAssessmentDeliveryFixture } from './assessmentDeliveryFixture';

async function main() {
    const [instituteId, learnerId, quizId, attemptId] = process.argv.slice(2);
    assert(instituteId && learnerId && quizId && attemptId);
    const { db } = await openAssessmentDeliveryFixture();
    try {
        const forbidden = async (): Promise<never> => { throw new Error('Receipt lookup accessed content'); };
        const result = await createAssessmentDelivery(db, { verify: forbidden, readVisual: forbidden })
            .receipt({ instituteId, learnerId }, quizId, attemptId);
        process.stdout.write(JSON.stringify(result));
    } finally { await db.$disconnect(); }
}

void main().catch(() => { process.exitCode = 1; });
