// Fixture-only Express adapter. Definitions come from the synthetic test runner.
const { isDeepStrictEqual } = require('node:util');

module.exports = function mountFixtureRecovery(app, db, jwt, signingKey, fixture) {
    const cases = new Map(fixture.cases.map(item => [item.attemptId, item]));
    app.get('/api/student-portal/quizzes/:quizId/attempts/:attemptId/recover', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            let learner;
            try {
                learner = jwt.verify(req.get('Authorization')?.match(/^Bearer (\S+)$/)?.[1] ?? '', signingKey,
                    { algorithms: ['HS256'] });
                if (learner.role !== 'STUDENT' || learner.sessionPurpose !== 'STUDENT_PORTAL' ||
                    typeof learner.studentId !== 'string' || typeof learner.instituteId !== 'string') throw new Error();
            } catch {
                return res.status(401).json({ code: 'UNAUTHORIZED' });
            }
            const config = cases.get(req.params.attemptId);
            if (!config || config.quizId !== req.params.quizId) return res.status(404).json({ code: 'ATTEMPT_UNAVAILABLE' });
            const attempt = await db.quizSubmission.findFirst({
                where: {
                    id: config.attemptId, quizId: config.quizId, studentId: learner.studentId,
                    student: { status: 'ACTIVE', instituteId: learner.instituteId, enrollments: {
                        some: { status: 'ACTIVE', instituteId: learner.instituteId, batchId: config.batchId,
                            startedAt: { lte: new Date() }, OR: [{ endedAt: null }, { endedAt: { gt: new Date() } }] },
                    } },
                    quiz: { instituteId: learner.instituteId, batchId: config.batchId, isPublic: false },
                },
                select: { id: true, startedAt: true, submittedAt: true, autoSavedAnswers: true,
                    shuffledQuestions: true, score: true, quiz: { select: { id: true, title: true,
                        totalMarks: true, timeLimitMins: true } }, _count: { select: { cheatingEvents: true } } },
            });
            if (!attempt) return res.status(404).json({ code: 'ATTEMPT_UNAVAILABLE' });
            const deadline = Date.parse(config.deadlineAt);
            if (attempt.submittedAt) return res.status(409).json({ code: 'ATTEMPT_RECEIPT_UNAVAILABLE' });
            if (!Number.isFinite(deadline) || Date.now() >= deadline) return res.status(409).json({ code: 'ATTEMPT_DEADLINE_ELAPSED' });
            const questions = attempt.shuffledQuestions;
            if (!Array.isArray(questions) || !isDeepStrictEqual(questions, config.questions)) {
                return res.status(409).json({ code: 'ATTEMPT_CONTENT_UNAVAILABLE' });
            }
            if (attempt._count.cheatingEvents >= 5) return res.status(403).json({ code: 'ATTEMPT_LOCKED' });
            return res.json({ quiz: { ...attempt.quiz,
                questions: questions.map(({ correctOption, ...question }) => ({ ...question, allowMultiple: false })) },
                submission: { id: attempt.id, startedAt: attempt.startedAt, submittedAt: attempt.submittedAt,
                    deadlineAt: config.deadlineAt, autoSavedAnswers: attempt.autoSavedAnswers, score: attempt.score,
                    cheatingWarnings: attempt._count.cheatingEvents } });
        } catch {
            return res.status(503).json({ code: 'ATTEMPT_RECOVERY_UNAVAILABLE' });
        }
    });
};
