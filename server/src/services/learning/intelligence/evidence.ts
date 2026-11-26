import { Prisma } from '@prisma/client';
import { prisma } from '../../../prisma';
import type { Student } from '../access';
import { audienceScope, sourceScope, visibleJoin } from '../retrieval';
import { normalizeQuery, type EducationalQuery } from './query';

const kinds = {
    video: ['VIDEO', 'TRANSCRIPT', 'ANNOTATION'],
    pdf: ['PDF'],
    notes: ['NOTE', 'TEXT'],
    practice: ['NOTE', 'TEXT', 'PDF'],
};

export type SearchScope = {
    contextIds: string[];
    dimensions: Pick<EducationalQuery['explicit'], 'chapter' | 'question' | 'exercise'>;
    resourceType: EducationalQuery['resourceType'];
    related?: boolean;
};

export type ExactLocation = { contextId: string; chapter: string; exercise: string };

export type EvidenceRow = {
    id: string;
    revisionId: string;
    contextId: string;
    kind: 'VIDEO' | 'TRANSCRIPT' | 'ANNOTATION' | 'PDF' | 'NOTE' | 'TEXT' | 'IMAGE';
    title: string;
    chapter: string;
    exercise: string;
    question: string;
    concept: string;
    source: 'LICENSED' | 'INSTITUTE_CREATED' | 'TEACHER_REFERENCE';
    videoId: string | null;
    hasVideo: boolean;
    startSeconds: number | null;
    endSeconds: number | null;
    page: number | null;
    excerpt: string | null;
    strength: number;
};

function independentRights(reader: Student, revisionIds?: string[]) {
    let approved = Prisma.empty;
    if (revisionIds) {
        approved = revisionIds.length ? Prisma.sql`AND rev.id IN (${Prisma.join(revisionIds)})
            AND r."quizId" IS NULL AND r."quizQuestionId" IS NULL
            AND (video.id IS NULL OR video.source = 'TEACHER_REFERENCE')` : Prisma.sql`AND FALSE`;
    }
    return Prisma.sql`${audienceScope(reader)} AND ${sourceScope(reader)} AND rev.searchable
        AND rev.source IN ('INSTITUTE_CREATED', 'LICENSED', 'TEACHER_REFERENCE')
        ${approved}
        AND length(trim(rev."permissionRef")) >= 3`;
}

function conditions(reader: Student, scope: SearchScope, revisionIds?: string[]) {
    const filters = [independentRights(reader, revisionIds), Prisma.sql`rev."contextId" IN (${Prisma.join(scope.contextIds)})`];
    const { chapter, exercise, question } = scope.dimensions;
    // locationKey was stored as a normalized JSON tuple by the existing publisher.
    const location = Prisma.sql`translate(rev."locationKey", '०१२३४५६७८९', '0123456789')::jsonb`;
    if (chapter) filters.push(Prisma.sql`(${location} ->> 0) = ${chapter}`);
    if (scope.related) filters.push(Prisma.sql`rev.exercise = ''`);
    else {
        if (exercise) filters.push(Prisma.sql`(${location} ->> 1) = ${exercise}`);
        if (question) filters.push(Prisma.sql`(${location} ->> 2) = ${question}`);
    }
    if (scope.resourceType) {
        filters.push(Prisma.sql`r.kind::text IN (${Prisma.join(kinds[scope.resourceType])})`);
        if (scope.resourceType === 'practice') {
            filters.push(Prisma.sql`to_tsvector('simple', rev.title) @@ websearch_to_tsquery('simple', 'practice OR worksheet OR अभ्यास')`);
        }
    }
    return Prisma.join(filters, ' AND ');
}

export function authorizedEvidenceStore(db: Pick<typeof prisma, '$queryRaw'> = prisma, revisionIds?: string[]) {
    return {
        async locations(reader: Student, scope: SearchScope) {
            if (!scope.contextIds.length) return [];
            return db.$queryRaw<ExactLocation[]>`
                SELECT DISTINCT rev."contextId", rev.chapter, rev.exercise ${visibleJoin(reader)}
                WHERE ${conditions(reader, scope, revisionIds)}
                ORDER BY rev."contextId", rev.chapter, rev.exercise LIMIT 21
            `;
        },

        async candidates(reader: Student, scope: SearchScope, input: { terms: string[]; concept?: string; exact: boolean }) {
            if (!scope.contextIds.length || (!input.exact && !input.terms.length)) return [];
            const validTerms = [...new Set(input.terms)].filter(term => /^[\p{L}\p{M}\p{N}]+$/u.test(term)).slice(0, 32);
            const tsquery = validTerms.join(' OR ');
            return db.$queryRaw<EvidenceRow[]>`
                WITH allowed AS MATERIALIZED (
                    SELECT r.id, rev.id AS "revisionId", rev."instituteId", rev."contextId", r.kind::text AS kind,
                        rev.title, rev.description, rev."inlineText", rev.chapter, rev.exercise, rev.question, rev.concept, rev.source,
                        CASE WHEN video.source = 'TEACHER_REFERENCE' THEN video."platformId" END AS "videoId",
                        video.id IS NOT NULL AS "hasVideo", rev."startSeconds", rev."endSeconds",
                        rev."searchVector" AS search_vector
                    ${visibleJoin(reader)}
                    WHERE ${conditions(reader, scope, revisionIds)}
                ), search_terms AS (
                    SELECT websearch_to_tsquery('simple', ${tsquery}) AS terms
                )
                SELECT allowed.id, allowed."revisionId", allowed."contextId", allowed.kind,
                    allowed.title, allowed.chapter, allowed.exercise, allowed.question, allowed.concept, allowed.source,
                    allowed."videoId", allowed."hasVideo", allowed."startSeconds", allowed."endSeconds", seg.page,
                    left(coalesce(nullif(seg.text, ''), nullif(allowed."inlineText", ''), nullif(allowed.description, ''), allowed.title), 380) AS excerpt,
                    (CASE WHEN ${input.exact} THEN 1 ELSE ts_rank(allowed.search_vector, search_terms.terms, 32) +
                        coalesce(seg.rank, 0) + CASE WHEN lower(allowed.concept) = ${input.concept ?? ''} AND allowed.concept <> '' THEN 0.12 ELSE 0 END
                        END)::double precision AS strength
                FROM allowed CROSS JOIN search_terms
                LEFT JOIN LATERAL (
                    SELECT CASE WHEN s."needsReview" THEN NULL ELSE s.text END AS text, s.page, ts_rank(s."searchVector", search_terms.terms, 32) AS rank
                    FROM "LearningSegment" s
                    WHERE s."instituteId" = allowed."instituteId" AND s."revisionId" = allowed."revisionId"
                        AND s.text <> '' AND (s."searchVector" @@ search_terms.terms OR ${input.exact})
                    ORDER BY rank DESC, s.ordinal LIMIT 1
                ) seg ON true
                WHERE ${input.exact} OR allowed.search_vector @@ search_terms.terms OR seg.rank > 0
                ORDER BY strength DESC, (allowed."startSeconds" IS NOT NULL) DESC, allowed.id LIMIT 35
            `;
        },

        async confirm(reader: Student, proposed: EvidenceRow[]) {
            if (!proposed.length) return [];
            const pairs = proposed.map(row => Prisma.sql`(r.id = ${row.id} AND rev.id = ${row.revisionId})`);
            const rows = await db.$queryRaw<Array<{ id: string }>>`
                SELECT r.id ${visibleJoin(reader)}
                WHERE ${independentRights(reader, revisionIds)} AND (${Prisma.join(pairs, ' OR ')})
            `;
            const current = new Set(rows.map(row => row.id));
            return proposed.filter(row => current.has(row.id));
        },
    };
}

export function exactLocationKey(row: ExactLocation) {
    return [row.contextId, normalizeQuery(row.chapter), normalizeQuery(row.exercise)].join('\0');
}
