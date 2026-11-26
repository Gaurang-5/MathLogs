import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../prisma';
import { quizCache } from '../utils/redis';
// const PDFDocument = require('pdfkit');
import { addMathLogsHeader } from '../utils/pdfUtils';
import { generateTest, generateSingleQuestion, generateTestWithVariants, generateVariantQuestion, type GeneratedTest } from '../utils/ai/test-generator';
import { sendQuizMarksBroadcast, sendQuizScheduleBroadcast } from '../utils/quizBroadcasts';
import { secureLogger } from '../utils/secureLogger';
import { QuizCreditWalletError, consumeQuizCreditsInTransaction } from '../services/quizCreditWalletService';
import { sendStudentAlert, type AlertRegistrationField } from '../services/studentAlertRecipientService';
import { finalizeStickerResearchCapture } from '../services/stickerResearchService';
import { authorizeMarkWrite, examInstituteScope, MarkWriteError, markRosterWhere, markTestAccess, markTestWhere, writeMark } from '../services/markWriteService';
import { QuizGenerationJobs } from '../services/quizGenerationJobs';

function normalizeCorrectAnswer(value: unknown): string | string[] {
    if (Array.isArray(value)) {
        return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    }

    if (typeof value === 'string') {
        try {
            const parsed = JSON.parse(value);
            if (Array.isArray(parsed)) {
                return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
            }
        } catch {
            // Existing quizzes store a single plain string.
        }
    }

    return typeof value === 'string' ? value : '';
}

function formatCorrectAnswer(value: unknown): string {
    const normalized = normalizeCorrectAnswer(value);
    return Array.isArray(normalized) ? normalized.join(', ') : normalized;
}

function isMissingRelation(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2025' || error.code === 'P2018');
}

function visiblePrimaryBatch(batch: { instituteId: string | null; name: string; className: string | null } | null, instituteId: string) {
    return batch?.instituteId === instituteId ? { name: batch.name, className: batch.className } : null;
}

export const createTest = async (req: Request, res: Response) => {
    const { name, subject, date, maxMarks, className, batchId, batchIds } = req.body;
    const teacherId = req.user?.id;
    const user = req.user;

    if (!teacherId) return res.status(401).json({ error: 'Unauthorized' });
    if (!user.instituteId) return res.status(401).json({ error: 'No institute assigned' });

    try {
        const primaryBatchId = batchId || batchIds?.[0];
        const linkedBatchIds: string[] = batchIds?.length ? batchIds : batchId ? [batchId] : [];
        const scopedBatch = (id: string) => ({ id, instituteId: user.instituteId });
        const test = await prisma.test.create({
            data: {
                name,
                subject,
                className,
                date: new Date(date),
                maxMarks: parseFloat(maxMarks),
                teacher: { connect: { id: teacherId, instituteId: user.instituteId } },
                institute: { connect: { id: user.instituteId } },
                ...(primaryBatchId ? { batch: { connect: scopedBatch(primaryBatchId) } } : {}),
                ...(linkedBatchIds.length ? { batches: { connect: linkedBatchIds.map(scopedBatch) } } : {}),
            }
        });
        res.json(test);
    } catch (e) {
        if (isMissingRelation(e)) return res.status(404).json({ error: 'Test institute, teacher or batch not found' });
        console.error("Error creating test/quiz:", e);
        res.status(500).json({ error: 'Failed to create test' });
    }
};

export const getTests = async (req: Request, res: Response) => {
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const tests = await prisma.test.findMany({
            where: {
                teacherId: actor.id,
                ...examInstituteScope(actor),
            },
            orderBy: { date: 'desc' },
            include: {
                _count: {
                    select: { marks: { where: { student: { instituteId: actor.instituteId } } } }
                },
                batch: {
                    select: { instituteId: true, name: true, className: true }
                },
                batches: {
                    where: { instituteId: actor.instituteId },
                    select: { id: true, name: true, className: true }
                }
            }
        });
        res.json(tests.map(test => ({ ...test, batch: visiblePrimaryBatch(test.batch, actor.instituteId) })));
    } catch (e) {
        res.status(500).json({ error: 'Failed to fetch tests' });
    }
}

export async function authorizeMarkReplay(req: Request, res: Response): Promise<boolean> {
    const { testId, studentId, score } = req.body;
    try {
        await authorizeMarkWrite(prisma, req.user, { testId, studentId, score: Number(score) });
        return true;
    } catch (error) {
        if (!(error instanceof MarkWriteError)) throw error;
        res.status(error.status).json({ error: error.message });
        return false;
    }
}

export const submitMark = async (req: Request, res: Response) => {
    const { testId, studentId, score } = req.body;
    const actor = req.user;
    try {
        const { mark, priorMark, student, test } = await writeMark(actor, { testId, studentId, score: Number(score) });
        await finalizeStickerResearchCapture({
            id: req.body.researchCaptureId,
            instituteId: actor.instituteId,
            teacherId: actor.id,
            supportSessionId: actor.supportSessionId,
            student,
            test,
            finalScore: mark.score,
            reviewDurationMs: req.body.researchReviewDurationMs,
            identitySource: req.body.researchIdentitySource,
            wasOverwrite: !!priorMark,
        }).catch(error => secureLogger.error('[Sticker research] Finalization failed.', { error: error instanceof Error ? error.message : String(error) }));
        res.json(mark);
    } catch (error) {
        if (error instanceof MarkWriteError) return res.status(error.status).json({ error: error.message });
        console.error(error);
        res.status(500).json({ error: 'Failed to save mark' });
    }
};

export const getStudentByHumanId = async (req: Request, res: Response) => {
    const { humanId } = req.params;
    const { testId } = req.query;
    const teacherId = req.user?.id;
    const user = req.user;

    if (!teacherId || !user?.instituteId) return res.status(401).json({ error: 'Unauthorized' });

    try {
        const selectedTestId = typeof testId === 'string' ? testId : undefined;
        const member = await prisma.admin.findFirst({
            where: { id: teacherId, instituteId: user.instituteId }, select: { role: true },
        });
        if (!member) return res.status(403).json({ error: 'Unauthorized' });
        const roster = markRosterWhere({ ...user, role: member.role }, { batchId: null, batches: [], className: null });
        const [student, selectedTest] = await Promise.all([prisma.student.findFirst({
            where: {
                humanId: String(humanId).trim(),
                instituteId: user.instituteId,
                institute: { admins: { some: { id: teacherId } } },
            },
            include: {
                enrollments: { where: roster, include: { batch: true } },
                marks: { where: { test: selectedTestId ? markTestWhere(user, selectedTestId) : markTestAccess(user) } }
            }
        }), selectedTestId ? prisma.test.findFirst({
            where: markTestWhere(user, selectedTestId),
            select: { batchId: true, className: true, batches: { select: { id: true } } }
        }) : null]);

        if (selectedTestId && !selectedTest) return res.status(404).json({ error: 'Test not found' });

        if (!student) {
            res.status(404).json({ error: 'Student not found' });
            return;
        }
        const accessible = student.enrollments;
        // Match the same enrollment rules as the test's eligible-student list.
        // A student's first enrollment (or a test's legacy className) may be unrelated.
        const batchIds = selectedTest
            ? [...selectedTest.batches.map(batch => batch.id), ...(selectedTest.batchId ? [selectedTest.batchId] : [])] : [];
        const enrollment = accessible.find(enrollment => !selectedTest || (batchIds.length > 0
            ? batchIds.includes(enrollment.batchId)
            : !selectedTest.className || enrollment.batch.className === selectedTest.className));
        const hasHistoricalMark = Boolean(selectedTest && student.marks.length > 0);
        if (!enrollment && !hasHistoricalMark) {
            if (accessible.length === 0) return res.status(403).json({ error: 'Unauthorized' });
            return res.status(409).json({ error: 'Student is not enrolled in a batch for this test. Select the correct test or student.' });
        }
        res.json({ ...student, batch: enrollment?.batch ?? null, testEligible: !!selectedTest });
    } catch (e) {
        console.error('Student lookup error:', e);
        res.status(500).json({ error: 'Lookup failed' });
    }
};

export const getTestDetails = async (req: Request, res: Response) => {
    const { id } = req.params;
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const test = await prisma.test.findFirst({
            where: markTestWhere(actor, String(id)),
            include: {
                marks: {
                    where: { student: { instituteId: actor.instituteId } },
                    include: { student: true }
                },
                batch: {
                    select: { instituteId: true, name: true, className: true }
                },
                batches: {
                    where: { instituteId: actor.instituteId },
                    select: { id: true, name: true, className: true }
                }
            }
        });
        if (!test) return res.status(404).json({ error: 'Test not found' });
        res.json({ ...test, batch: visiblePrimaryBatch(test.batch, actor.instituteId) });
    } catch (e) {
        res.status(500).json({ error: 'Failed to fetch test details' });
    }
};

export const updateTest = async (req: Request, res: Response) => {
    const { id } = req.params;
    const { name, date, maxMarks } = req.body;
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).json({ error: 'Unauthorized' });

    try {
        const updated = await prisma.test.update({
            where: markTestWhere(actor, String(id)),
            data: {
                name,
                date: date ? new Date(date) : undefined,
                maxMarks: maxMarks ? parseFloat(maxMarks) : undefined
            }
        });
        res.json(updated);
    } catch (e) {
        if (isMissingRelation(e)) return res.status(404).json({ error: 'Test not found' });
        console.error('Error updating test:', e);
        res.status(500).json({ error: 'Failed to update test' });
    }
};

export const deleteTest = async (req: Request, res: Response) => {
    const { id } = req.params;
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).json({ error: 'Unauthorized' });

    try {
        await prisma.test.delete({
            where: markTestWhere(actor, String(id))
        });
        res.json({ success: true });
    } catch (e) {
        if (isMissingRelation(e)) return res.status(404).json({ error: 'Test not found' });
        res.status(500).json({ error: 'Failed to delete test' });
    }
};

export const downloadTestReport = async (req: Request, res: Response) => {
    const { id } = req.params;
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).send('Unauthorized');
    try {
        const test = await prisma.test.findFirst({
            where: markTestWhere(actor, String(id)),
            include: {
                marks: {
                    where: { student: { instituteId: actor.instituteId } },
                    include: { student: { select: { name: true } } },
                    orderBy: { score: 'desc' }
                }
            }
        });

        if (!test) {
            res.status(404).send('Test not found');
            return;
        }

        const PDFDocument = require('pdfkit');
        const doc = new PDFDocument({ margin: 50 });

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename=${test.name}_Report.pdf`);
        doc.pipe(res);

        // Add MathLogs branding
        addMathLogsHeader(doc, 30);
        doc.moveDown(2);

        // Header
        doc.fontSize(20).text(`Test: ${test.name}`, { align: 'center' });
        doc.moveDown(0.5);
        doc.fontSize(12).text(`Subject: ${test.subject}    Class: ${test.className || 'N/A'}`, { align: 'center' });
        doc.text(`Date: ${new Date(test.date).toLocaleDateString()}    Max Marks: ${test.maxMarks}`, { align: 'center' });
        doc.moveDown(2);

        // Table Header
        const startX = 50;
        let y = doc.y;

        doc.font('Helvetica-Bold');
        doc.text('Rank', startX, y);
        doc.text('Student Name', startX + 50, y);
        doc.text('Score', startX + 300, y, { width: 50, align: 'right' });
        doc.text('Percentage', startX + 400, y, { width: 80, align: 'right' });

        doc.moveTo(startX, y + 15).lineTo(550, y + 15).stroke();
        y += 25;
        doc.font('Helvetica');

        // Rows
        test.marks.forEach((mark: any, index: number) => {
            if (y > 700) {
                doc.addPage();
                y = 50;
            }

            doc.text((index + 1).toString(), startX, y);
            doc.text(mark.student?.name || 'Unknown', startX + 50, y);
            doc.text(mark.score.toString(), startX + 300, y, { width: 50, align: 'right' });

            const per = ((mark.score / test.maxMarks) * 100).toFixed(1) + '%';
            doc.text(per, startX + 400, y, { width: 80, align: 'right' });

            y += 20;
        });

        doc.end();

    } catch (e) {
        console.error(e);
        res.status(500).send('Error generating report');
    }
};

export const getTestEligibleStudents = async (req: Request, res: Response) => {
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const test = await prisma.test.findFirst({
            where: markTestWhere(actor, String(req.params.id)),
            select: { id: true, batchId: true, className: true, batches: { select: { id: true } } },
        });
        if (!test) return res.status(404).json({ error: 'Test not found' });

        const member = await prisma.admin.findFirst({
            where: { id: actor.id, instituteId: actor.instituteId }, select: { role: true },
        });
        if (!member) return res.status(404).json({ error: 'Test not found' });
        const roster = markRosterWhere({ ...actor, role: member.role }, test);
        const students = await prisma.student.findMany({
            where: {
                instituteId: actor.instituteId,
                enrollments: { some: roster },
                marks: { none: { testId: test.id } },
            },
            select: {
                id: true, name: true, humanId: true, parentWhatsapp: true,
                enrollments: { where: roster, select: { batch: { select: { name: true } } } },
            },
            orderBy: { name: 'asc' },
        });
        res.json(students.map(({ enrollments, ...student }) => ({
            ...student,
            batchName: enrollments.map(enrollment => enrollment.batch.name).join(', '),
        })));
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to fetch eligible students' });
    }
};

export const sendTestResultsEmail = async (req: Request, res: Response) => {
    const { id } = req.params;
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).json({ error: 'Unauthorized' });

    try {
        const test = await prisma.test.findFirst({
            where: markTestWhere(actor, String(id)),
            select: {
                id: true,
                name: true,
                subject: true,
                date: true,
                maxMarks: true,
                className: true,
                instituteId: true,
                batchId: true,
                batches: { select: { id: true } },
                institute: { select: { name: true, config: true } }
            }
        });

        if (!test) return res.status(404).json({ error: 'Test not found' });
        const member = await prisma.admin.findFirst({
            where: { id: actor.id, instituteId: actor.instituteId }, select: { role: true },
        });
        if (!member) return res.status(404).json({ error: 'Test not found' });
        let roster = markRosterWhere({ ...actor, role: member.role }, test);

        if (!test.batchId && !test.batches.length) {
            // Legacy exams infer batches from scored students, including past enrollments.
            const historicalRoster = { ...roster, status: undefined };
            const testMarks = await prisma.mark.findMany({
                where: { test: markTestWhere(actor, test.id), student: { instituteId: actor.instituteId } },
                select: { student: { select: { enrollments: { where: historicalRoster, select: { batchId: true } } } } }
            });

            const fallbackBatchIds = [...new Set(testMarks.flatMap(mark => mark.student.enrollments.map(enrollment => enrollment.batchId)))];

            if (fallbackBatchIds.length === 0) {
                return res.status(400).json({ error: 'No marks found for this legacy test. Cannot determine batches to message.' });
            }
            roster = { ...roster, batchId: { in: fallbackBatchIds } };
        }

        const students = await prisma.student.findMany({
            where: { instituteId: actor.instituteId, enrollments: { some: roster } },
            select: {
                id: true, name: true, parentEmail: true, parentWhatsapp: true, additionalData: true,
                marks: { where: { testId: test.id }, select: { score: true } },
            },
        });

        if (students.length === 0) {
            return res.status(400).json({ error: 'No students found for this test.' });
        }

        // 3. Prepare Email Jobs
        const emailJobs = students
            .filter(student => student.parentEmail) // Only those with email
            .map(student => {
                const mark = student.marks[0]; // Can be undefined if absent
                const isAbsent = !mark;

                const subjectLine = `Test Result: ${test.name} (${test.subject})`;

                let body = `Dear Parent,\n\n`;
                body += `Here is the result for the test conducted on ${new Date(test.date).toLocaleDateString()}.\n\n`;
                body += `Test Name: ${test.name}\n`;
                body += `Subject: ${test.subject}\n`;
                body += `Student Name: ${student.name}\n`;

                if (isAbsent) {
                    body += `Status: ABSENT\n\n`;
                    body += `Your child was marked absent for this test. Please contact the teacher if this is an error.\n`;
                } else {
                    body += `Status: PRESENT\n`;
                    body += `Score: ${mark.score} / ${test.maxMarks}\n`;
                    const percentage = ((mark.score / test.maxMarks) * 100).toFixed(1);
                    body += `Percentage: ${percentage}%\n\n`;
                    body += `Great effort! Encourage them to keep improving.\n`;
                }

                body += `\nRegards,\nMathLogs Team`;

                return {
                    recipient: student.parentEmail!,
                    subject: subjectLine,
                    body: body,
                    status: 'PENDING',
                    instituteId: test.instituteId,
                    options: {
                        senderType: 'NOREPLY' // Use Notification sender
                    }
                };
            });

        // 4. Batch Insert Jobs
        // Prisma createMany is only supported for some DBs, but Postgres supports it.
        // However, Prisma schema might have issues if options is Json. Let's check.
        // 'options' is Json? so it should be fine.

        // Note: createMany with 'any' cast to bypass strict typing if needed, 
        // but let's try to match the type.
        // JobStatus is an enum 'PENDING'.



        // WhatsApp Integration (Meta Graph API via DB Queue)
        // Enqueueing to DB happens rapidly without blocking or rate-limit concerns.
        const { sendTestMarksWhatsApp } = await import('../utils/whatsapp');
        const config = test.institute?.config as { registrationForm?: { fields?: AlertRegistrationField[] } } | null;
        let whatsappSent = 0;
        let whatsappFailed = 0;

        for (const student of students) {
            if (!student.parentWhatsapp) continue;

            const mark = student.marks[0];
            const scoreValue = mark ? String(mark.score) : "ABSENT";

            try {
                const delivery = await sendStudentAlert({
                    parentWhatsapp: student.parentWhatsapp,
                    additionalData: student.additionalData as Record<string, unknown> | null,
                    registrationFields: config?.registrationForm?.fields,
                }, phone => sendTestMarksWhatsApp(phone, {
                    studentName: student.name,
                    instituteName: test.institute?.name || "our institute",
                    testName: test.name,
                    totalMarks: String(test.maxMarks),
                    marksObtained: scoreValue
                }));
                whatsappSent += delivery.delivered;
                whatsappFailed += delivery.failed;
            } catch (err) {
                whatsappFailed++;
                console.error(`WhatsApp failed for student ${student.id}:`, err);
            }

        }

        if (whatsappFailed > 0) {
            secureLogger.warn(`[Test Results WA] ${whatsappSent} sent, ${whatsappFailed} failed for test ${test.id}`);
        }

        if (emailJobs.length > 0) {
            await prisma.emailJob.createMany({
                data: emailJobs.map(job => ({
                    ...job,
                    status: 'PENDING'
                })) as any
            });
        }

        res.json({
            success: true,
            message: `Queued ${emailJobs.length} emails and ${whatsappSent} WhatsApp message${whatsappSent === 1 ? '' : 's'} for sending.`,
            emailQueued: emailJobs.length,
            whatsappQueued: whatsappSent,
            whatsappFailed
        });

    } catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Failed to send results' });
    }
};

const aiJobs = new QuizGenerationJobs<GeneratedTest & { warnings: string[] }>();

export const generateAITest = async (req: Request, res: Response) => {
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).json({ error: 'Unauthorized' });
    res.setHeader('Cache-Control', 'no-store');

    const { topic, grade, difficulty, questionCount, comments, withVariants } = req.body;
    const parsedQuestionCount = Number.parseInt(String(questionCount), 10);
    
    if (!topic || !grade || !difficulty || !Number.isFinite(parsedQuestionCount) || parsedQuestionCount < 1 || parsedQuestionCount > 50) {
        return res.status(400).json({ error: "Missing required fields: topic, grade, difficulty, questionCount" });
    }
    
    try {
        const member = await prisma.admin.findFirst({
            where: { id: actor.id, instituteId: actor.instituteId }, select: { id: true },
        });
        if (!member) return res.status(403).json({ error: 'Unauthorized' });
        const warnings: string[] = [];
        const validFiles: Array<{ buffer: Buffer; mimetype: string }> = [];

        if (req.files && Array.isArray(req.files)) {
            const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'text/plain'];
            for (const file of req.files as any[]) {
                if (file.size > 10 * 1024 * 1024) {
                    warnings.push(`File "${file.originalname}" was ignored because it exceeds the 10MB limit.`);
                    continue;
                }
                if (!allowedTypes.includes(file.mimetype)) {
                    warnings.push(`File "${file.originalname}" was ignored because its file type (${file.mimetype}) is not supported.`);
                    continue;
                }
                validFiles.push({ buffer: file.buffer, mimetype: file.mimetype });
            }
        } else if (req.file) {
            const file = req.file as any;
            if (file.size > 10 * 1024 * 1024) {
                warnings.push(`File "${file.originalname}" was ignored because it exceeds the 10MB limit.`);
            } else {
                validFiles.push({ buffer: file.buffer, mimetype: file.mimetype });
            }
        }

        const filesArg = validFiles.length > 0 ? validFiles : undefined;

        const jobId = aiJobs.start(actor);

        // Return immediately to avoid Heroku 30s timeout
        res.json({ jobId });

        // Run background task
        (async () => {
            try {
                let testData;
                if (withVariants === true || withVariants === 'true') {
                    testData = await generateTestWithVariants(topic, grade, difficulty, parsedQuestionCount, filesArg, comments);
                } else {
                    // If a PDF/file is provided, do not force the AI to hallucinate double the questions.
                    const targetAICount = filesArg ? parsedQuestionCount : parsedQuestionCount * 2;
                    testData = await generateTest(topic, grade, difficulty, targetAICount, filesArg, comments);
                }
                aiJobs.finish(jobId, { status: 'completed', result: { ...testData, warnings } });
            } catch {
                secureLogger.error('AI quiz generation failed', { jobId });
                aiJobs.finish(jobId, { status: 'error', error: 'Failed to generate quiz. Try again.' });
            }
        })();

    } catch (e: any) {
        console.error("AI Test Gen Init Error:", e);
        res.status(500).json({ error: "Failed to initialize test generation", details: e.message });
    }
};

export const getAITestJobStatus = async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).json({ error: 'Unauthorized' });

    try {
        const id = String(req.params.jobId);
        if (aiJobs.get(id, actor)) {
            const member = await prisma.admin.findFirst({
                where: { id: actor.id, instituteId: actor.instituteId }, select: { id: true },
            });
            const job = member && aiJobs.get(id, actor);
            if (job) return res.json(job);
        }
        return res.status(404).json({ error: 'Job not found or expired' });
    } catch {
        return res.status(500).json({ error: 'Could not check quiz job status' });
    }
};

export const generateSingleQuestionRoute = async (req: Request, res: Response) => {
    const { topic, grade, difficulty, excludeQuestions, comments } = req.body;
    
    if (!topic || !grade || !difficulty) {
        return res.status(400).json({ error: "Missing required fields: topic, grade, difficulty" });
    }
    
    try {
        const question = await generateSingleQuestion(
            topic,
            grade,
            difficulty,
            Array.isArray(excludeQuestions) ? excludeQuestions.map(String) : [],
            undefined,
            comments
        );
        res.json(question);
    } catch (e: any) {
        console.error("Single Question AI Gen Error:", e);
        res.status(500).json({ error: "Failed to generate question", details: e.message });
    }
};

export const generateVariantQuestionRoute = async (req: Request, res: Response) => {
    const { topic, grade, difficulty, originalQuestion, comments } = req.body;
    
    if (!topic || !grade || !difficulty || !originalQuestion) {
        return res.status(400).json({ error: "Missing required fields: topic, grade, difficulty, originalQuestion" });
    }
    
    try {
        const question = await generateVariantQuestion(
            String(originalQuestion),
            topic,
            grade,
            difficulty,
            comments
        );
        res.json(question);
    } catch (e: any) {
        console.error("Variant Question AI Gen Error:", e);
        res.status(500).json({ error: "Failed to generate variant question", details: e.message });
    }
};

export const saveOnlineQuiz = async (req: Request, res: Response) => {
    try {
        const { title, topic, difficulty, timeLimitMins, totalMarks, batchId, batchIds, studentQuestionCount, questions, availableFrom, availableUntil, isPublic, isDraft } = req.body;
        const teacherId = req.user?.id;
        const instituteId = req.user?.instituteId;

        // Support either batchId or batchIds
        const finalBatchIds: string[] = Array.isArray(batchIds) ? batchIds : (batchId ? [batchId] : []);

        const institute = await prisma.institute.findUnique({ where: { id: instituteId } });
        if (!institute) return res.status(404).json({ error: 'Institute not found' });
        
        // Draft: only requires a title (everything else can be empty/incomplete)
        if (isDraft === true) {
            if (!title) {
                return res.status(400).json({ error: 'Please provide a quiz title to save as draft' });
            }
        } else {
            if (!title || (!isPublic && finalBatchIds.length === 0) || !Array.isArray(questions) || questions.length === 0 || !instituteId || !availableFrom || !availableUntil) {
                return res.status(400).json({ error: 'Missing required fields' });
            }
        }

        // Validate teacher ownership of any selected batches; drafts just do not require one.
        let batches: { id: string }[] = [];
        if (finalBatchIds.length > 0) {
            const batchRecords = await prisma.batch.findMany({
                where: {
                    id: { in: finalBatchIds },
                    teacherId,
                    instituteId
                },
                select: { id: true }
            });

            if (batchRecords.length !== finalBatchIds.length) {
                return res.status(404).json({ error: 'One or more batches not found or unauthorized' });
            }
            batches = batchRecords;
        }
        let availableFromDate: Date | null = null;
        let availableUntilDate: Date | null = null;

        if (!isDraft) {
            availableFromDate = new Date(availableFrom);
            availableUntilDate = new Date(availableUntil);

            if (Number.isNaN(availableFromDate.getTime()) || Number.isNaN((availableUntilDate as Date).getTime())) {
                return res.status(400).json({ error: 'Invalid quiz schedule' });
            }

            if ((availableUntilDate as Date) <= availableFromDate) {
                return res.status(400).json({ error: 'Quiz end time must be after start time' });
            }
        }

        const normalizedQuestions = isDraft && (!Array.isArray(questions) || questions.length === 0)
            ? []
            : (questions as any[]).map((q: any, index: number) => {
            const options = Array.isArray(q.options) ? q.options.filter((option: unknown) => typeof option === 'string' && option.trim()) : [];
            const correctOption = normalizeCorrectAnswer(q.correctAnswer || q.correctOption);

            const correctOptions = Array.isArray(correctOption) ? correctOption : [correctOption];
            if (!q.questionText || options.length < 2 || correctOptions.length === 0 || correctOptions.some(option => !options.includes(option))) {
                throw new Error(`Question ${index + 1} is missing text, options, or answer`);
            }

            const imageUrl = q.imageUrl || q.figureUrl || q.image || null;

            return {
                questionText: String(q.questionText),
                orderIndex: index,
                options,
                correctOption: Array.isArray(correctOption) ? JSON.stringify(correctOption) : correctOption,
                marks: Number(q.marks) > 0 ? Number(q.marks) : 1,
                ...(imageUrl ? { imageUrl: String(imageUrl) } : {}),
                ...(q.variantGroup ? { variantGroup: String(q.variantGroup) } : {})
            };
        });

        const computedTotalMarks = normalizedQuestions.reduce((sum, q) => sum + q.marks, 0);
        const sqCount = Number.isInteger(studentQuestionCount) ? studentQuestionCount : null;
        let finalTotalMarks = Number(totalMarks) > 0 ? Number(totalMarks) : computedTotalMarks;
        if (sqCount && sqCount < normalizedQuestions.length) {
            const avgMarks = computedTotalMarks / normalizedQuestions.length;
            finalTotalMarks = avgMarks * sqCount;
        }

        const quiz = await prisma.$transaction(async (tx) => {
            const createdQuiz = await tx.onlineQuiz.create({
                data: {
                    title,
                    topic,
                    difficulty,
                    timeLimitMins: Math.max(1, Number(timeLimitMins) || 30),
                    totalMarks: finalTotalMarks,
                    availableFrom: availableFromDate,
                    availableUntil: availableUntilDate,
                    isFinalized: isDraft !== true,
                    batchId: finalBatchIds.length > 0 ? finalBatchIds[0] : null, // Backwards compatibility field
                    teacherId,
                    instituteId,
                    isPublic: isPublic === true,
                    studentQuestionCount: sqCount,
                    batches: finalBatchIds.length > 0 ? {
                        connect: finalBatchIds.map(id => ({ id }))
                    } : undefined,
                    questions: {
                        create: normalizedQuestions
                    }
                },
                include: {
                    batch: { select: { id: true, name: true, className: true } },
                    batches: { select: { id: true, name: true, className: true } },
                    questions: true,
                    _count: { select: { submissions: true } }
                }
            });

            if (!isDraft) await consumeQuizCreditsInTransaction(tx, instituteId!, 1);

            return createdQuiz;
        });

        if (!isDraft && process.env.NODE_ENV !== 'test') {
            void sendQuizScheduleBroadcast(quiz.id, quiz.instituteId).catch((error) => {
                console.error(`[Quiz Schedule Broadcast] Failed for quiz ${quiz.id}:`, error);
            });
        }

        res.json(quiz);
    } catch (e: any) {
        console.error("Save Online Quiz Error:", e);
        if (e instanceof QuizCreditWalletError) {
            const errorMessages: Record<string, string> = {
                QUIZ_PLAN_INACTIVE: 'Quiz access is inactive. Start or renew a Quiz or Enterprise plan to publish quizzes.',
                INSUFFICIENT_QUIZ_CREDITS: 'Insufficient quiz credits. Purchase extra credits or wait for your next monthly refresh.'
            };
            return res.status(403).json({ error: errorMessages[e.message] ?? e.message });
        }
        if (e.message?.startsWith('Question ')) {
            return res.status(400).json({ error: e.message });
        }
        res.status(500).json({ error: 'Failed to save online quiz', details: e.message });
    }
};

export const getOnlineQuizzes = async (req: Request, res: Response) => {
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const { instituteId } = actor;
        const enrollments = { where: { status: 'ACTIVE' as const, instituteId, student: { instituteId } },
            select: { student: { select: { id: true, name: true, humanId: true } } } };
        const quizzes = await prisma.onlineQuiz.findMany({
            where: { teacherId: actor.id, ...examInstituteScope(actor) },
            orderBy: { createdAt: 'desc' },
            include: {
                batch: {
                    select: {
                        id: true,
                        name: true,
                        className: true,
                        instituteId: true,
                        enrollments,
                    }
                },
                batches: {
                    where: { instituteId },
                    select: {
                        id: true,
                        name: true,
                        className: true,
                        enrollments,
                    }
                },
                questions: {
                    select: {
                        id: true,
                        questionText: true,
                        orderIndex: true,
                        options: true,
                        correctOption: true,
                        marks: true,
                        variantGroup: true
                    }
                },
                submissions: {
                    where: { student: { instituteId } },
                    select: {
                        id: true,
                        studentId: true,
                        startedAt: true,
                        submittedAt: true,
                        score: true,
                        shuffledQuestions: true,
                        student: {
                            select: {
                                id: true,
                                name: true,
                                humanId: true
                            }
                        },
                        answers: {
                            select: {
                                questionId: true,
                                selectedOption: true,
                                isCorrect: true,
                                marksObtained: true
                            }
                        }
                    }
                },
                _count: { select: { submissions: { where: { student: { instituteId } } } } }
            }
        });
        res.json(quizzes.map(quiz => ({
            ...quiz,
            batch: quiz.batch?.instituteId === instituteId ? {
                id: quiz.batch.id, name: quiz.batch.name, className: quiz.batch.className,
                students: quiz.batch.enrollments.map(enrollment => enrollment.student),
            } : null,
            batches: quiz.batches.map(batch => ({
                ...batch,
                students: batch.enrollments.map(enrollment => enrollment.student),
                enrollments: undefined,
            })),
        })));
    } catch (e: any) {
        console.error("Fetch quizzes error:", e);
        res.status(500).json({ error: 'Failed to fetch online quizzes' });
    }
};

export const updateOnlineQuiz = async (req: Request, res: Response) => {
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const quizId = String(req.params.id);
        const { instituteId } = actor;
        const scope = { id: quizId, teacherId: actor.id, ...examInstituteScope(actor) };
        const { title, topic, difficulty, timeLimitMins, totalMarks, batchIds, studentQuestionCount, questions, availableFrom, availableUntil, isPublic, isDraft } = req.body;
        let normalizedQuestions: any[] | undefined = undefined;

        const quiz = await prisma.onlineQuiz.findFirst({
            where: scope,
            include: {
                questions: true,
                _count: { select: { submissions: true } }
            }
        });

        if (!quiz) {
            return res.status(404).json({ error: 'Quiz not found' });
        }

        const now = new Date();
        const tenMinutesFromNow = new Date(now.getTime() + 10 * 60 * 1000);
        if (quiz.availableFrom && quiz.availableFrom <= tenMinutesFromNow) {
            return res.status(400).json({ error: 'Cannot edit quiz within 10 minutes of its schedule time or after it has started' });
        }

        if (quiz._count.submissions > 0) {
            return res.status(400).json({ error: 'Cannot edit quiz after students have already started/submitted attempts' });
        }

        if (isDraft === true && !title) {
            return res.status(400).json({ error: 'Please provide a quiz title to save as draft' });
        }

        let availableFromDate: Date | null = null;
        let availableUntilDate: Date | null = null;

        if (!isDraft) {
            availableFromDate = new Date(availableFrom);
            availableUntilDate = new Date(availableUntil);

            if (Number.isNaN(availableFromDate.getTime()) || Number.isNaN(availableUntilDate.getTime())) {
                return res.status(400).json({ error: 'Invalid quiz schedule' });
            }

            // New start time must be at least 10 minutes from now
            const nowCheck = new Date();
            const tenMinsFromNow = new Date(nowCheck.getTime() + 10 * 60 * 1000);
            if (availableFromDate <= tenMinsFromNow) {
                return res.status(400).json({ error: 'New start time must be at least 10 minutes from now' });
            }

            if (availableUntilDate <= availableFromDate) {
                return res.status(400).json({ error: 'Quiz end time must be after start time' });
            }
        }

        let connectBatches: { id: string }[] = [];
        let finalBatchId = quiz.batchId;
        if (Array.isArray(batchIds) && batchIds.length > 0) {
            const targetBatches = await prisma.batch.findMany({
                where: {
                    id: { in: batchIds },
                    teacherId: actor.id,
                    instituteId
                },
                select: { id: true }
            });
            if (targetBatches.length !== batchIds.length) {
                return res.status(404).json({ error: 'One or more selected batches were not found or unauthorized' });
            }
            connectBatches = batchIds.map(id => ({ id }));
            finalBatchId = batchIds[0];
        }

        if (Array.isArray(questions)) {
            normalizedQuestions = questions.map((q: any, index: number) => {
                const options = Array.isArray(q.options) ? q.options.filter((option: unknown) => typeof option === 'string' && option.trim()) : [];
                const correctOption = normalizeCorrectAnswer(q.correctAnswer || q.correctOption);

                const correctOptions = Array.isArray(correctOption) ? correctOption : [correctOption];
                if (!q.questionText || options.length < 2 || correctOptions.length === 0 || correctOptions.some(option => !options.includes(option))) {
                    throw new Error(`Question ${index + 1} is missing text, options, or answer`);
                }

                return {
                    questionText: String(q.questionText),
                    orderIndex: index,
                    options,
                    correctOption: Array.isArray(correctOption) ? JSON.stringify(correctOption) : correctOption,
                    marks: Number(q.marks) > 0 ? Number(q.marks) : 1,
                    ...(q.imageUrl ? { imageUrl: String(q.imageUrl) } : {}),
                    ...(q.variantGroup ? { variantGroup: String(q.variantGroup) } : {})
                };
            });
        }

        const sqCount = Number.isInteger(studentQuestionCount) ? studentQuestionCount : (studentQuestionCount === null ? null : quiz.studentQuestionCount);
        const activeQuestions = normalizedQuestions || quiz.questions;
        const computedTotalMarksPool = activeQuestions.reduce((sum: number, q: any) => sum + q.marks, 0);

        let finalTotalMarks = Number(totalMarks) > 0 ? Number(totalMarks) : (normalizedQuestions ? computedTotalMarksPool : quiz.totalMarks);
        if (sqCount && sqCount < activeQuestions.length) {
            const avgMarks = computedTotalMarksPool / activeQuestions.length;
            finalTotalMarks = avgMarks * sqCount;
        }

        const shouldConsumeCredit = !quiz.isFinalized && isDraft !== true;
        let updatedQuiz;
        if (normalizedQuestions) {
            updatedQuiz = await prisma.$transaction(async (tx) => {
                if (shouldConsumeCredit) {
                    const claimed = await tx.onlineQuiz.updateMany({ where: { ...scope, isFinalized: false }, data: { isFinalized: true } });
                    if (claimed.count === 1) await consumeQuizCreditsInTransaction(tx, instituteId!, 1);
                }
                await tx.quizQuestion.deleteMany({ where: { quiz: scope } });
                return await tx.onlineQuiz.update({
                    where: scope,
                    data: {
                        title,
                        topic,
                        difficulty,
                        timeLimitMins: Math.max(1, Number(timeLimitMins) || 30),
                        totalMarks: finalTotalMarks,
                        availableFrom: availableFromDate,
                        availableUntil: availableUntilDate,
                        isFinalized: isDraft !== true,
                        isPublic: typeof isPublic === 'boolean' ? isPublic : quiz.isPublic,
                        batchId: finalBatchId,
                        studentQuestionCount: sqCount,
                        ...(connectBatches.length > 0 ? {
                            batches: {
                                set: connectBatches
                            }
                        } : {}),
                        questions: {
                            create: normalizedQuestions
                        }
                    },
                    include: {
                        batch: { select: { id: true, name: true, className: true } },
                        batches: { select: { id: true, name: true, className: true } },
                        questions: true,
                        _count: { select: { submissions: true } }
                    }
                });
            }, { maxWait: 15000, timeout: 35000 });
        } else {
            updatedQuiz = await prisma.$transaction(async (tx) => {
                if (shouldConsumeCredit) {
                    const claimed = await tx.onlineQuiz.updateMany({ where: { ...scope, isFinalized: false }, data: { isFinalized: true } });
                    if (claimed.count === 1) await consumeQuizCreditsInTransaction(tx, instituteId!, 1);
                }
                return tx.onlineQuiz.update({ where: scope, data: {
                    title,
                    topic,
                    difficulty,
                    timeLimitMins: Math.max(1, Number(timeLimitMins) || 30),
                    totalMarks: finalTotalMarks,
                    availableFrom: availableFromDate,
                    availableUntil: availableUntilDate,
                    isFinalized: isDraft !== true,
                    isPublic: typeof isPublic === 'boolean' ? isPublic : quiz.isPublic,
                    batchId: finalBatchId,
                    studentQuestionCount: sqCount,
                    ...(connectBatches.length > 0 ? {
                        batches: {
                            set: connectBatches
                        }
                    } : {})
                },
                include: {
                    batch: { select: { id: true, name: true, className: true } },
                    batches: { select: { id: true, name: true, className: true } },
                    questions: true,
                    _count: { select: { submissions: true } }
                } });
            });
        }

        await quizCache.invalidate(quizId);
        res.json(updatedQuiz);
    } catch (e: any) {
        if (isMissingRelation(e)) return res.status(404).json({ error: 'Quiz not found' });

        console.error("Update Online Quiz Error:", e);
        if (e instanceof QuizCreditWalletError) {
            return res.status(e.message === 'INSUFFICIENT_QUIZ_CREDITS' ? 402 : 403).json({ error: e.message });
        }
        if (e.message?.startsWith('Question ')) {
            return res.status(400).json({ error: e.message });
        }
        res.status(500).json({ error: 'Failed to update online quiz', details: e.message });
    }
};

export const deleteOnlineQuiz = async (req: Request, res: Response) => {
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const quizId = String(req.params.id);
        const scope = { id: quizId, teacherId: actor.id, ...examInstituteScope(actor) };

        const quiz = await prisma.onlineQuiz.findFirst({
            where: scope,
            include: { _count: { select: { submissions: true } } }
        });

        if (!quiz) {
            return res.status(404).json({ error: 'Quiz not found' });
        }

        const now = new Date();
        const tenMinutesFromNow = new Date(now.getTime() + 10 * 60 * 1000);
        if (quiz.availableFrom && quiz.availableFrom <= tenMinutesFromNow) {
            return res.status(400).json({ error: 'Cannot delete quiz within 10 minutes of its schedule time or after it has started' });
        }

        if (quiz._count.submissions > 0) {
            return res.status(400).json({ error: 'Cannot delete quiz after students have already started/submitted attempts' });
        }

        await prisma.onlineQuiz.delete({
            where: { ...scope, submissions: { none: {} } }
        });

        await quizCache.invalidate(quizId);
        res.json({ success: true, message: 'Quiz deleted successfully' });
    } catch (e: any) {
        if (isMissingRelation(e)) return res.status(404).json({ error: 'Quiz not found' });
        console.error("Delete Online Quiz Error:", e);
        res.status(500).json({ error: 'Failed to delete online quiz', details: e.message });
    }
};

export const finalizeOnlineQuiz = async (req: Request, res: Response) => {
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).json({ error: 'Unauthorized' });
    const teacherId = actor.id;
    const instituteId = actor.instituteId;
    try {
        const quizId = String(req.params.id);

        const result = await prisma.$transaction(async (tx) => {
            const scope = { id: quizId, teacherId, ...examInstituteScope(actor) };
            const quiz = await tx.onlineQuiz.findFirst({
                where: scope,
                include: {
                    batch: {
                        select: {
                            id: true,
                            className: true,
                            instituteId: true,
                        }
                    },
                    batches: {
                        where: { instituteId },
                        select: {
                            id: true
                        }
                    },
                    submissions: {
                        where: {
                            submittedAt: { not: null },
                            score: { not: null },
                            student: { instituteId },
                        },
                        select: {
                            studentId: true,
                            score: true
                        }
                    }
                }
            });

            if (!quiz) {
                throw new Error("QUIZ_NOT_FOUND");
            }

            if (quiz.isFinalized) {
                return { success: true, isFinalized: true, message: 'Quiz was already finalized.' };
            }

            const updated = await tx.onlineQuiz.updateMany({
                where: { ...scope, isFinalized: false },
                data: { isFinalized: true },
            });
            if (!updated.count) {
                const current = await tx.onlineQuiz.findFirst({ where: scope, select: { isFinalized: true } });
                if (!current?.isFinalized) throw new Error('QUIZ_NOT_FOUND');
                return { success: true, isFinalized: true, message: 'Quiz was already finalized.' };
            }

            const primaryBatch = quiz.batch?.instituteId === instituteId ? quiz.batch : null;
            const linkedBatches = quiz.batches.length ? quiz.batches : primaryBatch ? [primaryBatch] : [];

            // Create mirrored manual Test record
            const mirroredTest = await tx.test.create({
                data: {
                    name: quiz.title,
                    subject: quiz.topic || "Quiz",
                    className: primaryBatch?.className || null,
                    date: quiz.availableFrom || quiz.createdAt,
                    maxMarks: quiz.totalMarks,
                    teacher: { connect: { id: teacherId, instituteId } },
                    institute: { connect: { id: instituteId } },
                    ...(primaryBatch ? { batch: { connect: { id: primaryBatch.id, instituteId } } } : {}),
                    isQuiz: true,
                    batches: { connect: linkedBatches.map(batch => ({ id: batch.id, instituteId })) },
                }
            });

            // Mirror completed scores as Marks
            for (const sub of quiz.submissions) {
                await tx.mark.upsert({
                    where: {
                        studentId_testId: {
                            studentId: sub.studentId,
                            testId: mirroredTest.id
                        }
                    },
                    update: {
                        score: sub.score ?? 0
                    },
                    create: {
                        testId: mirroredTest.id,
                        studentId: sub.studentId,
                        score: sub.score ?? 0
                    }
                });
            }

            return { success: true, id: quizId, isFinalized: true };
        }, { maxWait: 20000, timeout: 60000 });

        if (process.env.NODE_ENV !== 'test') {
            void sendQuizMarksBroadcast(quizId, instituteId).catch((error) => {
                console.error(`[Quiz Marks Broadcast] Failed for quiz ${quizId}:`, error);
            });
        }

        res.json(result);
    } catch (e: any) {
        console.error('Finalize Online Quiz Error:', e);
        if (e.message === "QUIZ_NOT_FOUND") {
            return res.status(404).json({ error: 'Quiz not found' });
        }
        res.status(500).json({ error: 'Failed to finalize quiz', details: e.message });
    }
};

function escapeCsv(value: unknown) {
    if (value === null || value === undefined) return '';
    const text = String(value);
    if (/[",\n\r]/.test(text)) {
        return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
}

function formatCsvDate(value?: Date | null) {
    return value ? value.toISOString() : '';
}

export const downloadOnlineQuizReport = async (req: Request, res: Response) => {
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const quizId = String(req.params.id);

        const quiz = await prisma.onlineQuiz.findFirst({
            where: { id: quizId, teacherId: actor.id, ...examInstituteScope(actor) },
            include: {
                submissions: {
                    where: { student: { instituteId: actor.instituteId } },
                    include: {
                        student: {
                            select: { name: true, humanId: true, parentWhatsapp: true, parentEmail: true }
                        },
                        cheatingEvents: {
                            select: { eventType: true }
                        }
                    },
                    orderBy: { score: 'desc' }
                }
            }
        });

        if (!quiz) {
            return res.status(404).json({ error: 'Quiz not found' });
        }

        const headers = [
            'Rank',
            'Student Name',
            'Student ID',
            'Parent WhatsApp',
            'Parent Email',
            'Score',
            'Total Marks',
            'Percentage',
            'Started At',
            'Submitted At',
            'Status',
            'Integrity Flags',
            'Event Breakdown'
        ];

        const rows = quiz.submissions.map((submission, index) => {
            const score = Number(submission.score || 0);
            const percentage = quiz.totalMarks > 0 ? ((score / quiz.totalMarks) * 100).toFixed(1) : '0.0';
            const eventBreakdown = submission.cheatingEvents.reduce<Record<string, number>>((acc, event) => {
                acc[event.eventType] = (acc[event.eventType] || 0) + 1;
                return acc;
            }, {});

            return [
                index + 1,
                submission.student.name,
                submission.student.humanId,
                submission.student.parentWhatsapp,
                submission.student.parentEmail,
                score,
                quiz.totalMarks,
                `${percentage}%`,
                formatCsvDate(submission.startedAt),
                formatCsvDate(submission.submittedAt),
                submission.submittedAt ? 'Submitted' : 'Started',
                submission.cheatingEvents.length,
                Object.entries(eventBreakdown).map(([type, count]) => `${type}:${count}`).join('; ')
            ];
        });

        const csv = [headers, ...rows]
            .map((row) => row.map(escapeCsv).join(','))
            .join('\n');

        const fileSafeTitle = quiz.title.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '') || 'online_quiz';
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${fileSafeTitle}_report.csv"`);
        res.send(csv);
    } catch (e: any) {
        console.error('Download Online Quiz Report Error:', e);
        res.status(500).json({ error: 'Failed to generate online quiz report' });
    }
};

export const downloadOnlineQuizQuestionsPdf = async (req: Request, res: Response) => {
    const { id } = req.params;
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).send('Unauthorized');

    try {
        const quiz = await prisma.onlineQuiz.findFirst({
            where: { id: String(id), teacherId: actor.id, ...examInstituteScope(actor) },
            include: {
                questions: {
                    orderBy: { orderIndex: 'asc' }
                }
            }
        });

        if (!quiz) {
            return res.status(404).send('Quiz not found');
        }

        const PDFDocument = require('pdfkit');
        const doc = new PDFDocument({ margin: 50, size: 'A4' });

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${quiz.title.replace(/[^a-zA-Z0-9-_]/g, '_')}_Questions.pdf"`);
        doc.pipe(res);

        // Add MathLogs branding
        addMathLogsHeader(doc, 30);
        doc.moveDown(1.5);

        // Title Block
        doc.font('Helvetica-Bold').fontSize(22).fillColor('#000000').text(quiz.title, { align: 'left' });
        doc.moveDown(0.2);

        // Sub-bar
        doc.moveTo(50, doc.y).lineTo(545, doc.y).lineWidth(1.5).strokeColor('#000000').stroke();
        doc.moveDown(0.8);

        // Metadata grid (2 columns)
        const currentY = doc.y;
        doc.font('Helvetica-Bold').fontSize(10).fillColor('#333333');
        doc.text('Topic:', 50, currentY);
        doc.font('Helvetica').text(quiz.topic || 'N/A', 130, currentY);

        doc.font('Helvetica-Bold').text('Difficulty:', 300, currentY);
        doc.font('Helvetica').text(quiz.difficulty || 'N/A', 380, currentY);

        doc.moveDown(0.5);
        const currentY2 = doc.y;
        doc.font('Helvetica-Bold').text('Time Limit:', 50, currentY2);
        doc.font('Helvetica').text(`${quiz.timeLimitMins} mins`, 130, currentY2);

        doc.font('Helvetica-Bold').text('Total Marks:', 300, currentY2);
        doc.font('Helvetica').text(`${quiz.totalMarks}`, 380, currentY2);

        doc.moveDown(0.5);
        const currentY3 = doc.y;
        doc.font('Helvetica-Bold').text('Student Question Limit:', 50, currentY3);
        doc.font('Helvetica').text(quiz.studentQuestionCount ? `${quiz.studentQuestionCount} of ${quiz.questions.length}` : `All (${quiz.questions.length})`, 180, currentY3);

        const fromStr = quiz.availableFrom ? new Date(quiz.availableFrom).toLocaleString() : 'N/A';
        const untilStr = quiz.availableUntil ? new Date(quiz.availableUntil).toLocaleString() : 'N/A';
        doc.font('Helvetica-Bold').text('Schedule:', 300, currentY3);
        doc.font('Helvetica').fontSize(9).text(`${fromStr} to ${untilStr}`, 380, currentY3);

        doc.moveDown(1.5);
        doc.moveTo(50, doc.y).lineTo(545, doc.y).lineWidth(0.5).strokeColor('#cccccc').stroke();
        doc.moveDown(1.5);

        // Questions header
        doc.font('Helvetica-Bold').fontSize(14).fillColor('#000000').text('Question Pool List');
        doc.moveDown(1);

        // Loop questions
        quiz.questions.forEach((q, index) => {
            if (doc.y > 650) {
                doc.addPage();
                addMathLogsHeader(doc, 30);
                doc.moveDown(1.5);
            }

            // Question number & Marks
            doc.font('Helvetica-Bold').fontSize(11).fillColor('#000000');
            doc.text(`Q${index + 1}.`, 50, doc.y, { continued: true });
            doc.font('Helvetica').text(` (${q.marks} Mark${q.marks > 1 ? 's' : ''})`, { continued: true });
            doc.text(' - ', { continued: true });
            doc.font('Helvetica-Bold').text(q.questionText);
            doc.moveDown(0.5);

            // Options
            const options = Array.isArray(q.options) ? (q.options as any[]) : [];
            options.forEach((opt: any, optIndex: number) => {
                const prefix = String.fromCharCode(65 + optIndex) + ') ';
                doc.font('Helvetica').fontSize(10).fillColor('#444444').text(`      ${prefix}${opt}`);
                doc.moveDown(0.2);
            });

            doc.moveDown(0.4);

            const boxY = doc.y;
            doc.rect(50, boxY, 495, 22).fillColor('#f5f5f5').fill();
            doc.fillColor('#000000').font('Helvetica-Bold').fontSize(9.5).text(`Correct Answer: ${formatCorrectAnswer(q.correctOption)}`, 65, boxY + 6);
            doc.moveDown(1.5);
        });

        doc.end();

    } catch (error: any) {
        console.error("PDF generation error:", error);
        res.status(500).send("Failed to generate PDF");
    }
};

export const downloadOnlineQuizReportPdf = async (req: Request, res: Response) => {
    const { id } = req.params;
    const actor = req.user;
    if (!actor?.id || !actor.instituteId) return res.status(401).send('Unauthorized');

    try {
        const quiz = await prisma.onlineQuiz.findFirst({
            where: { id: String(id), ...markTestAccess(actor) },
            include: {
                questions: {
                    select: {
                        id: true,
                        marks: true
                    }
                },
                submissions: {
                    where: { student: { instituteId: actor.instituteId } },
                    include: {
                        student: {
                            select: {
                                name: true,
                                humanId: true
                            }
                        },
                        cheatingEvents: {
                            select: {
                                id: true
                            }
                        }
                    },
                    orderBy: [
                        { score: 'desc' },
                        { submittedAt: 'desc' }
                    ]
                }
            }
        });

        if (!quiz) {
            return res.status(404).send('Quiz not found');
        }

        const completedSubmissions = quiz.submissions.filter(s => s.submittedAt !== null);
        const totalSubmissions = quiz.submissions.length;
        const completedCount = completedSubmissions.length;

        let avgScore = 0;
        let highScore = 0;
        let passCount = 0;
        let flaggedCount = 0;

        if (completedCount > 0) {
            const scores = completedSubmissions.map(s => s.score || 0);
            avgScore = scores.reduce((sum, s) => sum + s, 0) / completedCount;
            highScore = Math.max(...scores);

            const passingScore = quiz.totalMarks * 0.5;
            passCount = completedSubmissions.filter(s => (s.score || 0) >= passingScore).length;
        }

        flaggedCount = quiz.submissions.filter(s => s.cheatingEvents.length > 0).length;

        const passRate = completedCount > 0 ? (passCount / completedCount) : 0;
        const flagRate = totalSubmissions > 0 ? (flaggedCount / totalSubmissions) : 0;

        const PDFDocument = require('pdfkit');
        const doc = new PDFDocument({ margin: 50, size: 'A4' });

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${quiz.title.replace(/[^a-zA-Z0-9-_]/g, '_')}_Report.pdf"`);
        doc.pipe(res);

        // Add MathLogs branding
        addMathLogsHeader(doc, 30);
        doc.moveDown(1.5);

        // Header
        doc.font('Helvetica-Bold').fontSize(20).fillColor('#000000').text('Quiz Submission Report', { align: 'left' });
        doc.font('Helvetica').fontSize(11).fillColor('#4b5563').text(`Quiz: ${quiz.title}  |  Topic: ${quiz.topic || 'N/A'}`);
        doc.moveDown(0.5);

        doc.moveTo(50, doc.y).lineTo(545, doc.y).lineWidth(1.5).strokeColor('#111827').stroke();
        doc.moveDown(1);

        // KPI Cards Y position
        const cardsY = doc.y;
        const cardWidth = 113;
        const cardHeight = 45;
        const spacing = 14;

        const kpis = [
            { label: 'Total Attempts', val: totalSubmissions.toString() },
            { label: 'Average Score', val: `${avgScore.toFixed(1)} / ${quiz.totalMarks}` },
            { label: 'Highest Score', val: `${highScore} / ${quiz.totalMarks}` },
            { label: 'Pass Rate', val: `${(passRate * 100).toFixed(1)}%` }
        ];

        kpis.forEach((kpi, idx) => {
            const cardX = 50 + idx * (cardWidth + spacing);
            doc.roundedRect(cardX, cardsY, cardWidth, cardHeight, 4).fillColor('#f9fafb').fill();
            doc.roundedRect(cardX, cardsY, cardWidth, cardHeight, 4).lineWidth(1).strokeColor('#e5e7eb').stroke();

            // Text
            doc.font('Helvetica-Bold').fontSize(8).fillColor('#6b7280').text(kpi.label.toUpperCase(), cardX + 10, cardsY + 10);
            doc.font('Helvetica-Bold').fontSize(12).fillColor('#111827').text(kpi.val, cardX + 10, cardsY + 23);
        });

        doc.y = cardsY + cardHeight + 15;

        // Performance & Integrity section
        doc.font('Helvetica-Bold').fontSize(11).fillColor('#111827').text('Performance & Integrity Summary');
        doc.moveDown(0.5);

        // Pass Rate Bar
        const passBarY = doc.y;
        doc.font('Helvetica').fontSize(9).fillColor('#4b5563').text(`Pass Rate: ${(passRate * 100).toFixed(1)}% (Passing Score: >= ${(quiz.totalMarks * 0.5).toFixed(1)})`, 50, passBarY);

        const trackX = 50;
        const trackWidth = 495;
        const trackHeight = 10;
        const trackY = passBarY + 14;

        // Draw track
        doc.roundedRect(trackX, trackY, trackWidth, trackHeight, 3).fillColor('#e5e7eb').fill();
        if (passRate > 0) {
            const fillWidth = trackWidth * passRate;
            doc.roundedRect(trackX, trackY, fillWidth, trackHeight, 3).fillColor('#111827').fill();
        }

        // Integrity Flag Rate Bar
        const integrityY = trackY + 22;
        doc.font('Helvetica').fontSize(9).fillColor('#4b5563').text(`Integrity Flag Rate: ${(flagRate * 100).toFixed(1)}% (${flaggedCount} of ${totalSubmissions} flagged for cheating warnings)`, 50, integrityY);

        const integrityTrackY = integrityY + 14;
        doc.roundedRect(trackX, integrityTrackY, trackWidth, trackHeight, 3).fillColor('#e5e7eb').fill();
        if (flagRate > 0) {
            const fillWidth = trackWidth * flagRate;
            doc.roundedRect(trackX, integrityTrackY, fillWidth, trackHeight, 3).fillColor('#6b7280').fill();
        }

        doc.y = integrityTrackY + 25;
        doc.moveTo(50, doc.y).lineTo(545, doc.y).lineWidth(0.5).strokeColor('#e5e7eb').stroke();
        doc.moveDown(1.2);

        // Submissions Title
        doc.font('Helvetica-Bold').fontSize(12).fillColor('#111827').text('Student Submissions');
        doc.moveDown(0.8);

        // Submissions Table
        const drawTableHeader = (y: number) => {
            doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#1f2937');
            doc.text('Rank', 50, y);
            doc.text('Student Name', 90, y);
            doc.text('Student ID', 265, y);
            doc.text('Score', 335, y, { width: 65, align: 'right' });
            doc.text('%', 405, y, { width: 50, align: 'right' });
            doc.text('Warnings', 460, y, { width: 85, align: 'center' });

            // Bottom border
            doc.moveTo(50, y + 14).lineTo(545, y + 14).lineWidth(1).strokeColor('#374151').stroke();
            return y + 22;
        };

        let currentY = doc.y;
        currentY = drawTableHeader(currentY);

        quiz.submissions.forEach((submission: any, index: number) => {
            if (currentY > 730) {
                doc.addPage();
                addMathLogsHeader(doc, 30);
                doc.moveDown(1.5);
                currentY = doc.y;
                currentY = drawTableHeader(currentY);
            }

            const isLocked = submission.cheatingEvents.length >= 5;
            const statusStr = isLocked 
                ? 'LOCKED' 
                : (submission.submittedAt ? 'Done' : 'Active');

            const name = submission.student?.name || 'Unknown';
            const humanId = submission.student?.humanId || 'N/A';
            const scoreVal = submission.score !== null ? `${submission.score} / ${quiz.totalMarks}` : 'In Progress';
            const percentageStr = submission.score !== null 
                ? `${((submission.score / quiz.totalMarks) * 100).toFixed(1)}%` 
                : 'N/A';
            const warningsCount = submission.cheatingEvents.length;

            if (index % 2 === 0) {
                doc.rect(50, currentY - 2, 495, 20).fillColor('#f9fafb').fill();
            }

            doc.font('Helvetica').fontSize(9).fillColor('#374151');
            doc.text((index + 1).toString(), 50, currentY);
            doc.text(name, 90, currentY, { width: 165, height: 12, ellipsis: true });
            doc.text(humanId, 265, currentY, { width: 65, height: 12, ellipsis: true });
            doc.text(scoreVal, 335, currentY, { width: 65, align: 'right' });
            doc.text(percentageStr, 405, currentY, { width: 50, align: 'right' });

            if (warningsCount > 0) {
                const color = warningsCount >= 5 ? '#dc2626' : '#d97706';
                doc.font('Helvetica-Bold').fillColor(color).text(`${warningsCount} flagged (${statusStr})`, 460, currentY, { width: 85, align: 'center' });
            } else {
                doc.fillColor('#9ca3af').text('0', 460, currentY, { width: 85, align: 'center' });
            }

            currentY += 20;
        });

        doc.end();

    } catch (error: any) {
        console.error("PDF generation error:", error);
        res.status(500).send("Failed to generate PDF");
    }
};
