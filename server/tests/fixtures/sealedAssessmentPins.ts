import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Prisma } from '@prisma/client';
import { jsonSha, sealedManifest, type DeliveredForm, type VisualPin } from '../../src/services/assessmentDeliveryContract';
import type { AssessmentDeliveryPins } from '../../src/services/assessmentDeliveryService';

const READER_SHA = 'fef2a9897e243d8aebd334fa5fac84c7d319acc5ea72bcf24c5875bdd50884bf';
const hashBytes = (data: Buffer) => createHash('sha256').update(data).digest('hex');
type Binding = Parameters<AssessmentDeliveryPins['verify']>[1];
type Fault = 'none' | 'missing-question' | 'corrupt-question' | 'missing-visual-metadata' | 'corrupt-visual-metadata' |
    'missing-visual-bytes' | 'corrupt-visual-bytes';

export function formFor(id: string, instituteId: string) {
    const data = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>Fixture ${id}</title></svg>`);
    const metadata = { mime: 'image/svg+xml' as const, byteLength: data.length, alt: `Synthetic diagram ${id}` };
    const visual = { id: `${id}-visual`, revision: 'visual-r1', sha256: hashBytes(data), metadataSha256: jsonSha(metadata), alt: metadata.alt };
    const privateRule = { responseSchema: { kind: 'single' }, correctOptionId: 'option-b' };
    const grading = { revision: 'grading-r1', sha256: jsonSha(privateRule), responseSchemaSha256: jsonSha(privateRule.responseSchema) };
    const content = { prompt: `Synthetic question ${id}`, markUnits: 1250, response: 'single' as const,
        options: [{ id: 'option-a', label: 'A' }, { id: 'option-b', label: 'B' }], visuals: [visual], grading };
    const base = id === 'form-a' ? content : { ...content, prompt: 'Synthetic base variant' };
    const revision = 'q-r1';
    const variant = id === 'form-a' ? revision : 'variant-r1';
    const questionId = `${id}-question`;
    const question = { ...content, id: questionId, revision, revisionSha256: jsonSha(base), variant,
        variantSha256: jsonSha(content), options: [...content.options].reverse() };
    const asset = { ...visual, instituteId, metadata, data };
    return { form: { id, questions: [question] }, asset, revisions: {
        question: { instituteId, questionId, revision, content: base },
        variant: variant === revision ? undefined : { instituteId, questionId, revision: variant, sourceQuestionRevision: revision, content },
        grading: { instituteId, questionId, revision: grading.revision, content: privateRule },
        visuals: [asset],
    } };
}

export function fixtureReads(binding: Binding, publicationId: string, forms: ReturnType<typeof formFor>[]) {
    const exact = new WeakSet<Prisma.TransactionClient>();
    const calls = { publications: 0, revisions: 0, blobs: 0 };
    let fault: Fault = 'none';
    return { calls, inject: (next: Fault) => { fault = next; }, store: {
        async readPublication(tx: Prisma.TransactionClient, context: Binding) {
            calls.publications++;
            assert.deepEqual(context, binding);
            const row = await tx.assessmentDeliveryPublication.findUnique({ where: {
                instituteId_quizId_revision: { instituteId: context.instituteId, quizId: context.quizId, revision: context.publicationVersion },
            } });
            if (!row || row.id !== publicationId || row.sourceDraftVersion !== context.sourceDraftVersion ||
                row.manifestSha !== context.manifestDigest) return null;
            exact.add(tx);
            return { ...context, manifest: row.manifest };
        },
        async readFormRevisions(tx: Prisma.TransactionClient, context: Binding, selected: DeliveredForm) {
            calls.revisions++;
            assert(exact.has(tx));
            assert.deepEqual(context, binding);
            const record = forms.find(item => item.form.id === selected.id);
            if (!record) return null;
            assert.deepEqual(selected, record.form);
            if (fault === 'missing-question') return [null];
            const { question, variant, grading, visuals } = record.revisions;
            return [{
                question: fault === 'corrupt-question' ? { ...question, content: { ...question.content, prompt: 'changed' } } : question,
                variant, grading,
                // Recovery has access to metadata only. Bytes stay behind readVisualRevision.
                visuals: fault === 'missing-visual-metadata' ? [null] : visuals.map(({ data: _data, ...visual }) =>
                    fault === 'corrupt-visual-metadata' ? { ...visual, metadata: { ...visual.metadata, alt: 'changed' } } : visual),
            }];
        },
        async readVisualRevision(tx: Prisma.TransactionClient, context: Binding, pin: VisualPin) {
            calls.blobs++;
            assert(exact.has(tx));
            assert.deepEqual(context, binding);
            if (fault === 'missing-visual-bytes') return null;
            const asset = forms.find(item => item.asset.id === pin.id && item.asset.revision === pin.revision)?.asset;
            if (!asset) return null;
            if (fault !== 'corrupt-visual-bytes') return asset;
            const data = Buffer.from(asset.data);
            data[data.length - 1] ^= 1;
            return { ...asset, data };
        },
    } };
}

type ReaderModule = {
    createSealedPublicationPins(input: { enabled: boolean; store: ReturnType<typeof fixtureReads>['store'];
        sealedManifest: typeof sealedManifest; jsonSha: typeof jsonSha }): AssessmentDeliveryPins;
};

export async function loadSealedReader() {
    const source = process.env.ASSESSMENT_SEALED_READER_SOURCE ?? '';
    assert(isAbsolute(source) && realpathSync(source) === source);
    assert.equal(hashBytes(readFileSync(source)), READER_SHA);
    return (await import(pathToFileURL(source).href) as ReaderModule).createSealedPublicationPins;
}
