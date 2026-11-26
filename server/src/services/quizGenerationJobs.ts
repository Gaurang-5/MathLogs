import { randomUUID } from 'node:crypto';

export const PENDING_QUIZ_JOB_TTL_MS = 15 * 60_000;
export const FINISHED_QUIZ_JOB_TTL_MS = 5 * 60_000;

type JobOwner = { id: string; instituteId: string; supportSessionId?: string };
type FinishedJob<Result> = { status: 'completed'; result: Result } | { status: 'error'; error: string };
type JobState<Result> = { status: 'pending' } | FinishedJob<Result>;
type Job<Result> = { owner: JobOwner; state: JobState<Result>; expiresAt: number; timer: NodeJS.Timeout };

export class QuizGenerationJobs<Result> {
    private readonly jobs = new Map<string, Job<Result>>();

    constructor(private readonly now = () => Date.now()) {}

    start(owner: JobOwner): string {
        const jobId = randomUUID();
        const { id, instituteId, supportSessionId } = owner;
        this.store(jobId, { id, instituteId, supportSessionId }, { status: 'pending' }, PENDING_QUIZ_JOB_TTL_MS);
        return jobId;
    }

    get(jobId: string, requester: JobOwner): JobState<Result> | undefined {
        const job = this.getUnexpired(jobId);
        if (!job || job.owner.id !== requester.id || job.owner.instituteId !== requester.instituteId
            || job.owner.supportSessionId !== requester.supportSessionId) return undefined;
        return job.state;
    }

    finish(jobId: string, state: FinishedJob<Result>): void {
        const job = this.getUnexpired(jobId);
        if (job?.state.status !== 'pending') return;
        clearTimeout(job.timer);
        this.store(jobId, job.owner, state, FINISHED_QUIZ_JOB_TTL_MS);
    }

    private store(jobId: string, owner: JobOwner, state: JobState<Result>, ttlMs: number): void {
        const timer = setTimeout(() => this.jobs.delete(jobId), ttlMs).unref();
        this.jobs.set(jobId, { owner, state, timer, expiresAt: this.now() + ttlMs });
    }

    private getUnexpired(jobId: string): Job<Result> | undefined {
        const job = this.jobs.get(jobId);
        if (!job || job.expiresAt > this.now()) return job;
        clearTimeout(job.timer);
        this.jobs.delete(jobId);
        return undefined;
    }
}
