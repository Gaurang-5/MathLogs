import { readTokenPayload } from '../../utils/auth';

export const learnerQuizRecoveryEnabled = import.meta.env.VITE_LEARNER_QUIZ_RECOVERY === 'true' ||
    import.meta.env.VITE_PINNED_QUIZ_DELIVERY === 'true';

export interface QuizReauthentication {
    quizId: string;
    attemptId: string;
    learnerId: string;
    instituteId: string;
}

function portalSubject(token: string | null) {
    const payload = readTokenPayload(token);
    if (payload?.role !== 'STUDENT' || payload.sessionPurpose !== 'STUDENT_PORTAL' ||
        typeof payload.studentId !== 'string' || !payload.studentId ||
        typeof payload.instituteId !== 'string' || !payload.instituteId) return null;
    return { learnerId: payload.studentId, instituteId: payload.instituteId, expiresAt: payload.exp };
}

export function quizReauthentication(token: string, quizId: string, attemptId: string): QuizReauthentication | null {
    const subject = portalSubject(token);
    return subject && { quizId, attemptId, learnerId: subject.learnerId, instituteId: subject.instituteId };
}

export function readQuizReauthentication(state: unknown): QuizReauthentication | null {
    if (!state || typeof state !== 'object' || !('quizReauthentication' in state)) return null;
    const value = state.quizReauthentication;
    if (!value || typeof value !== 'object' || !('quizId' in value) || !('attemptId' in value) ||
        !('learnerId' in value) || !('instituteId' in value)) return null;
    const { quizId, attemptId, learnerId, instituteId } = value;
    if (typeof quizId !== 'string' || !/^[\w-]{1,128}$/.test(quizId) ||
        typeof attemptId !== 'string' || !attemptId ||
        typeof learnerId !== 'string' || !learnerId || typeof instituteId !== 'string' || !instituteId) return null;
    return { quizId, attemptId, learnerId, instituteId };
}

// Claims only choose the return screen. Express remains responsible for
// authenticating and authorizing every attempt request.
export function matchesQuizLearner(token: string | null, expected: QuizReauthentication): boolean {
    const subject = portalSubject(token);
    return subject?.learnerId === expected.learnerId && subject.instituteId === expected.instituteId;
}

export function learnerTokenExpired(token: string, now: number): boolean {
    const expiry = portalSubject(token)?.expiresAt;
    return typeof expiry === 'number' && Number.isFinite(expiry) && now >= expiry * 1000;
}
