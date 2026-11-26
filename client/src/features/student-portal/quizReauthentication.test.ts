import { describe, expect, it } from 'vitest';
import {
    learnerTokenExpired, matchesQuizLearner, quizReauthentication, readQuizReauthentication,
} from './quizReauthentication';

const subject = { role: 'STUDENT', sessionPurpose: 'STUDENT_PORTAL', studentId: 'A', instituteId: 'I', exp: 100 };
const token = (claims: unknown) => `header.${btoa(JSON.stringify(claims)).replace(/=+$/, '')}.signature`;

describe('quiz reauthentication routing', () => {
    it('prompts an open quiz at the access expiry boundary', () => {
        expect(learnerTokenExpired(token(subject), 99_999)).toBe(false);
        expect(learnerTokenExpired(token(subject), 100_000)).toBe(true);
        expect(learnerTokenExpired(token({ ...subject, exp: '100' }), 100_000)).toBe(false);
    });

    it('keeps the original learner, institute, and attempt across OTP sign-in', () => {
        const expected = quizReauthentication(token(subject), 'quiz-1', 'attempt-1')!;
        expect(readQuizReauthentication({ quizReauthentication: expected })).toEqual({
            quizId: 'quiz-1', attemptId: 'attempt-1', learnerId: 'A', instituteId: 'I',
        });
        expect(matchesQuizLearner(token({ ...subject, exp: 200 }), expected)).toBe(true);
        expect(matchesQuizLearner(token({ ...subject, studentId: 'sibling' }), expected)).toBe(false);
        expect(matchesQuizLearner(token({ ...subject, instituteId: 'II' }), expected)).toBe(false);
    });

    it('does not treat a guest or staff credential as a recoverable learner session', () => {
        const expected = quizReauthentication(token(subject), 'quiz-1', 'attempt-1')!;
        expect(quizReauthentication(token({ ...subject, sessionPurpose: undefined }), 'quiz-1', 'attempt-1')).toBeNull();
        expect(matchesQuizLearner(token({ ...subject, role: 'TEACHER' }), expected)).toBe(false);
        expect(matchesQuizLearner('malformed', expected)).toBe(false);
    });

    it('only permits an internal quiz identifier in the return route', () => {
        const expected = quizReauthentication(token(subject), 'quiz-1', 'attempt-1')!;
        expect(readQuizReauthentication({ quizReauthentication: { ...expected, quizId: '../dashboard' } })).toBeNull();
        expect(readQuizReauthentication({ quizReauthentication: { ...expected, attemptId: undefined } })).toBeNull();
    });
});
