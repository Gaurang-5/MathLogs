import crypto from 'crypto';
import { Request, Response } from 'express';
import { prisma } from '../prisma';
import jwt from 'jsonwebtoken';
import { quizCache, heartbeatManager, brandingCache } from '../utils/redis';
import { secureLogger } from '../utils/secureLogger';
import { getJwtSecret } from '../utils/env';
import { sendOtpWhatsApp } from '../utils/whatsapp';
import { sendStudentAlertForStudent } from '../services/studentAlertRecipientService';
import { examInstituteScope } from '../services/markWriteService';
import { assessmentDeliveryAdmissionEnabled, isPinnedDelivery, MAX_QUIZ_INTEGRITY_WARNINGS } from '../services/assessmentDeliveryContract';


const JWT_SECRET = getJwtSecret();
const AUTOSAVE_MIN_INTERVAL_MS = 10_000;
const MAX_CHEATING_WARNINGS = MAX_QUIZ_INTEGRITY_WARNINGS;
const autosaveWriteTimes = new Map<string, number>();
const OTP_EXPIRY_MS = 5 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 30 * 1000;
const ACCOUNT_SELECTION_EXPIRY = '5m';

function pinnedRouteRequired(res: Response): void {
    res.status(409).json({ code: 'PINNED_ATTEMPT_REQUIRED', error: 'Reopen this attempt from the learner portal.' });
}



type QuizAnswerValue = string | string[];

function isPlainAnswerMap(value: unknown): value is Record<string, QuizAnswerValue> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }

    return Object.values(value).every((answer) =>
        typeof answer === 'string' ||
        (Array.isArray(answer) && answer.every((item) => typeof item === 'string'))
    );
}

function parseAnswerList(value: unknown): string[] {
    if (Array.isArray(value)) {
        return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
    }

    if (typeof value !== 'string' || !value.trim()) {
        return [];
    }

    try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) {
            return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
        }
    } catch {
        // Existing single-answer quizzes store plain strings.
    }

    return [value];
}

function serializeAnswerValue(value: unknown): string | null {
    const answers = parseAnswerList(value);
    if (answers.length === 0) return null;
    return answers.length === 1 ? answers[0] : JSON.stringify(answers);
}

function areAnswerListsEqual(selected: unknown, correct: unknown): boolean {
    const selectedAnswers = parseAnswerList(selected).sort();
    const correctAnswers = parseAnswerList(correct).sort();

    return selectedAnswers.length > 0 &&
        selectedAnswers.length === correctAnswers.length &&
        selectedAnswers.every((answer, index) => answer === correctAnswers[index]);
}

function getRouteParam(value: string | string[] | undefined): string | undefined {
    return Array.isArray(value) ? value[0] : value;
}

function normalizeMobile(value: string): string {
    const digits = value.replace(/\D/g, '');
    if (digits.startsWith('91') && digits.length === 12) {
        return digits.slice(2);
    }
    return digits;
}

function getMobileVariants(cleanMobile: string): string[] {
    return [cleanMobile, `+91${cleanMobile}`, `91${cleanMobile}`];
}

function getStudentOtpIdentifier(instituteId: string, cleanMobile: string): string {
    return `student:${instituteId}:${cleanMobile}`;
}

function createStudentToken(studentId: string, instituteId: string): string {
    return jwt.sign(
        {
            studentId,
            instituteId,
            role: 'STUDENT',
            sessionPurpose: 'STUDENT_PORTAL'
        },
        JWT_SECRET,
        { expiresIn: '30d' }
    );
}

type StudentAccountSelectionClaims = {
    purpose: 'STUDENT_ACCOUNT_SELECTION';
    instituteId: string;
    normalizedPhone: string;
    studentIds: string[];
};

function createStudentSelectionToken(instituteId: string, normalizedPhone: string, studentIds: string[]): string {
    return jwt.sign({
        purpose: 'STUDENT_ACCOUNT_SELECTION',
        instituteId,
        normalizedPhone,
        studentIds,
    } satisfies StudentAccountSelectionClaims, JWT_SECRET, { expiresIn: ACCOUNT_SELECTION_EXPIRY });
}

function safeStudentAccount(student: {
    id: string;
    humanId: string | null;
    name: string;
    enrollments: Array<{ batch: { name: string } }>;
}) {
    return {
        id: student.id,
        humanId: student.humanId,
        name: student.name,
        activeBatchNames: student.enrollments.map(enrollment => enrollment.batch.name),
    };
}

function getStudentIdFromRequest(req: Request, res: Response): string | null {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
        res.status(401).json({ error: 'Unauthorized' });
        return null;
    }

    const token = authHeader.split(' ')[1];
    try {
        const decoded = jwt.verify(token, JWT_SECRET) as { studentId?: string };
        if (!decoded.studentId) {
            res.status(401).json({ error: 'Invalid token' });
            return null;
        }
        return decoded.studentId;
    } catch {
        res.status(401).json({ error: 'Invalid token' });
        return null;
    }
}

/** Fisher-Yates shuffle — returns a new shuffled array */
function shuffleArray<T>(array: T[]): T[] {
    const arr = [...array];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

// GET /api/student-portal/branding/:slug — public, no auth
export const getInstituteBranding = async (req: Request, res: Response): Promise<void> => {
    try {
        const slug = req.params.slug as string;
        
        // 1. Check Redis Cache First (PERF: <2ms response)
        const cached = await brandingCache.get(slug);
        if (cached) {
            res.json(cached);
            return;
        }

        // 2. Fallback to DB
        const institute = await prisma.institute.findUnique({
            where: { slug: slug.toLowerCase() },
            select: { name: true, config: true, websiteConfig: true }
        });

        if (!institute) {
            res.status(404).json({ error: 'Institute not found' });
            return;
        }

        const config = institute.config as any;
        const wc = institute.websiteConfig as any;

        const branding = {
            name: institute.name,
            logoUrl: config?.logo || null,
            primaryColor: wc?.theme?.primaryColor || config?.primaryColor || null,
        };

        // 3. Set Cache for future requests (Expires in 1 hour)
        await brandingCache.set(slug, branding);

        // 4. Set Browser Cache (1 hour)
        res.setHeader('Cache-Control', 'public, max-age=3600');

        res.json(branding);
    } catch (error) {
        console.error('Error fetching branding:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

// POST /api/student-portal/login
// Body: { instituteSlug: string, mobileNumber: string }
export const loginStudent = async (req: Request, res: Response): Promise<void> => {
    try {
        const { instituteSlug, mobileNumber: rawMobile } = req.body;

        if (!instituteSlug || !rawMobile) {
            res.status(400).json({ error: 'Institute slug and mobile number are required' });
            return;
        }

        const institute = await prisma.institute.findUnique({
            where: { slug: instituteSlug.toLowerCase() }
        });

        if (!institute) {
            res.status(404).json({ error: 'Institute not found' });
            return;
        }

        // Normalize mobile number: Keep only digits
        const cleanMobile = normalizeMobile(rawMobile);
        if (cleanMobile.length < 10) {
            res.status(400).json({ error: 'Please enter a valid 10-digit mobile number' });
            return;
        }

        const variants = getMobileVariants(cleanMobile);

        // Find student(s) with matching mobile number in this institute
        const students = await prisma.student.findMany({
            where: {
                instituteId: institute.id,
                parentWhatsapp: { in: variants }
            },
            include: {
                batch: { select: { id: true, name: true } }
            }
        });

        if (students.length === 0) {
            secureLogger.warn(`[STUDENT_LOGIN_FAILED] No match for ${cleanMobile} in institute ${instituteSlug}`);
            res.status(404).json({ error: 'This mobile number is not registered. Please contact your teacher.' });
            return;
        }

        // Generate token for the first student found
        const student = students[0];
        const otpIdentifier = getStudentOtpIdentifier(institute.id, cleanMobile);

        // Enforce 30-second cooldown on OTP resends
        const existingOtp = await prisma.otpToken.findUnique({
            where: { identifier: otpIdentifier }
        });

        if (existingOtp) {
            const timeSinceCreated = Date.now() - new Date(existingOtp.createdAt).getTime();
            if (timeSinceCreated < OTP_RESEND_COOLDOWN_MS) {
                const remainingSecs = Math.ceil((OTP_RESEND_COOLDOWN_MS - timeSinceCreated) / 1000);
                res.status(429).json({ error: `Please wait ${remainingSecs} seconds before requesting a new OTP.` });
                return;
            }
        }

        // Generate a fresh 6-digit cryptographic OTP code
        const otpCode = crypto.randomInt(100000, 1000000).toString();

        await prisma.otpToken.upsert({
            where: { identifier: otpIdentifier },
            update: {
                otp: otpCode,
                createdAt: new Date(),
                expiresAt: new Date(Date.now() + OTP_EXPIRY_MS),
                verified: false
            },
            create: {
                identifier: otpIdentifier,
                otp: otpCode,
                createdAt: new Date(),
                expiresAt: new Date(Date.now() + OTP_EXPIRY_MS)
            }
        });

        const whatsappNumber = student.parentWhatsapp || cleanMobile;
        await sendOtpWhatsApp(whatsappNumber, otpCode);

        if (process.env.NODE_ENV !== 'production') {
            secureLogger.info(`[STUDENT_OTP] Sent OTP for ${otpIdentifier}: ${otpCode}`);
        } else {
            secureLogger.info(`[STUDENT_OTP] Dispatched WhatsApp OTP for student login: ${otpIdentifier}`);
        }

        res.json({
            success: true,
            requiresOtp: true,
            message: 'OTP sent on WhatsApp.',
            student: {
                id: student.id,
                name: student.name,
                batchName: student.batch?.name || 'N/A',
                instituteName: institute.name
            }
        });
    } catch (error) {
        console.error('[STUDENT_LOGIN_ERROR]', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

// POST /api/student-portal/verify-login-otp
// Body: { instituteSlug: string, mobileNumber: string, otp: string }
export const verifyStudentLoginOtp = async (req: Request, res: Response): Promise<void> => {
    try {
        const { instituteSlug, mobileNumber: rawMobile, otp } = req.body;

        if (!instituteSlug || !rawMobile || !otp) {
            res.status(400).json({ error: 'Institute slug, mobile number, and OTP are required' });
            return;
        }

        const institute = await prisma.institute.findUnique({
            where: { slug: instituteSlug.toLowerCase() }
        });

        if (!institute) {
            res.status(404).json({ error: 'Institute not found' });
            return;
        }

        const cleanMobile = normalizeMobile(rawMobile);
        if (cleanMobile.length < 10) {
            res.status(400).json({ error: 'Please enter a valid 10-digit mobile number' });
            return;
        }

        const otpIdentifier = getStudentOtpIdentifier(institute.id, cleanMobile);
        const storedOtp = await prisma.otpToken.findUnique({
            where: { identifier: otpIdentifier }
        });

        if (!storedOtp) {
            res.status(400).json({ error: 'OTP expired or not requested' });
            return;
        }

        if (storedOtp.expiresAt < new Date()) {
            await prisma.otpToken.delete({ where: { identifier: otpIdentifier } }).catch(() => {});
            res.status(400).json({ error: 'OTP has expired' });
            return;
        }

        if (storedOtp.verified) {
            res.status(400).json({ error: 'OTP has already been used' });
            return;
        }

        const isDevBypass = process.env.NODE_ENV !== 'production' && otp === '000000';
        if (storedOtp.otp !== otp && !isDevBypass) {
            res.status(400).json({ error: 'Invalid OTP code' });
            return;
        }

        const variants = getMobileVariants(cleanMobile);
        const students = await prisma.student.findMany({
            where: {
                instituteId: institute.id,
                parentWhatsapp: { in: variants }
            },
            select: {
                id: true,
                humanId: true,
                name: true,
                enrollments: {
                    where: { status: 'ACTIVE' },
                    select: { batch: { select: { name: true } } },
                    orderBy: { startedAt: 'asc' },
                },
            },
            orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
        });

        if (students.length === 0) {
            res.status(404).json({ error: 'This mobile number is not registered. Please contact your teacher.' });
            return;
        }

        await prisma.otpToken.delete({ where: { identifier: otpIdentifier } });
        if (students.length > 1) {
            res.json({
                success: true,
                selectionToken: createStudentSelectionToken(institute.id, cleanMobile, students.map(student => student.id)),
                students: students.map(safeStudentAccount),
            });
            return;
        }

        const student = students[0];
        const token = createStudentToken(student.id, institute.id);

        res.json({
            success: true,
            token,
            student: {
                id: student.id,
                name: student.name,
                batchName: student.enrollments[0]?.batch.name || 'N/A',
                instituteName: institute.name
            }
        });
    } catch (error) {
        console.error('[STUDENT_OTP_VERIFY_ERROR]', error);
        res.status(500).json({ error: 'Failed to verify OTP' });
    }
};

// POST /api/student-portal/select-account
// Body: { selectionToken: string, studentId: string }
export const selectStudentAccount = async (req: Request, res: Response): Promise<void> => {
    const { selectionToken, studentId } = req.body || {};
    if (typeof selectionToken !== 'string' || typeof studentId !== 'string') {
        res.status(400).json({ error: 'Selection token and student are required' });
        return;
    }

    try {
        const claims = jwt.verify(selectionToken, JWT_SECRET) as Partial<StudentAccountSelectionClaims>;
        const validClaims = claims.purpose === 'STUDENT_ACCOUNT_SELECTION' &&
            typeof claims.instituteId === 'string' &&
            typeof claims.normalizedPhone === 'string' &&
            Array.isArray(claims.studentIds) &&
            claims.studentIds.every(id => typeof id === 'string');
        if (!validClaims) {
            res.status(401).json({ error: 'Invalid or expired account selection' });
            return;
        }
        if (!claims.studentIds!.includes(studentId)) {
            res.status(403).json({ error: 'Student is not available for this login' });
            return;
        }

        const student = await prisma.student.findFirst({
            where: {
                id: studentId,
                instituteId: claims.instituteId,
                parentWhatsapp: { in: getMobileVariants(claims.normalizedPhone!) },
            },
            select: {
                id: true,
                humanId: true,
                name: true,
                enrollments: {
                    where: { status: 'ACTIVE' },
                    select: { batch: { select: { name: true } } },
                    orderBy: { startedAt: 'asc' },
                },
            },
        });
        if (!student) {
            res.status(403).json({ error: 'Student is not available for this login' });
            return;
        }

        res.json({
            success: true,
            token: createStudentToken(student.id, claims.instituteId!),
            student: {
                ...safeStudentAccount(student),
                batchName: student.enrollments[0]?.batch.name || 'N/A',
            },
        });
    } catch {
        res.status(401).json({ error: 'Invalid or expired account selection' });
    }
};

// Look up an existing student by phone number for a public quiz
export const lookupPublicStudent = async (req: Request, res: Response): Promise<void> => {
    try {
        const id = getRouteParam(req.params.id);
        if (!id) {
            res.status(400).json({ error: 'Quiz id is required' });
            return;
        }
        const { phone } = req.body;

        if (!phone || phone.replace(/\D/g, '').length < 10) {
            res.status(400).json({ error: 'Please enter a valid phone number' });
            return;
        }

        const quiz = await prisma.onlineQuiz.findUnique({
            where: { id },
            select: { id: true, isPublic: true, instituteId: true }
        });

        if (!quiz || !quiz.isPublic) {
            res.status(404).json({ error: 'Public quiz not found' });
            return;
        }

        const cleanPhone = phone.replace(/\D/g, '');
        const variants = [cleanPhone, `+91${cleanPhone}`, `91${cleanPhone}`];

        const student = await prisma.student.findFirst({
            where: {
                instituteId: quiz.instituteId,
                parentWhatsapp: { in: variants }
            },
            select: { id: true, name: true }
        });

        if (student) {
            res.json({ found: true, studentId: student.id, name: student.name });
        } else {
            res.json({ found: false });
        }
    } catch (error) {
        console.error('[LOOKUP_PUBLIC_STUDENT_ERROR]', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

export const registerPublicQuiz = async (req: Request, res: Response): Promise<void> => {
    try {
        const id = getRouteParam(req.params.id);
        if (!id) {
            res.status(400).json({ error: 'Quiz id is required' });
            return;
        }
        const { name, phone, studentId } = req.body;

        const quiz = await prisma.onlineQuiz.findUnique({
            where: { id },
            include: { institute: true }
        });

        if (!quiz || !quiz.isPublic) {
            res.status(404).json({ error: 'Public quiz not found' });
            return;
        }

        let student;

        // If studentId is provided, reuse the existing student (phone lookup confirmed)
        if (studentId) {
            student = await prisma.student.findUnique({ where: { id: studentId } });
            if (!student || student.instituteId !== quiz.instituteId) {
                res.status(404).json({ error: 'Student not found' });
                return;
            }
        } else {
            // New guest — require name
            if (!name || name.trim().length < 2) {
                res.status(400).json({ error: 'Please enter a valid name' });
                return;
            }

            const cleanPhone = phone ? phone.replace(/\D/g, '') : '';
            const guestWhatsapp = cleanPhone.length >= 10 ? cleanPhone : `guest_${Date.now()}_${Math.random().toString(36).substring(7)}`;
            
            student = await prisma.student.create({
                data: {
                    name: name.trim(),
                    parentName: 'Guest',
                    parentWhatsapp: guestWhatsapp,
                    status: 'ACTIVE',
                    instituteId: quiz.instituteId,
                    batchId: null
                }
            });
        }

        const isEnrolled = await prisma.enrollment.count({ where: { studentId: student.id, status: 'ACTIVE' } }) > 0;
        const token = jwt.sign(
            {
                studentId: student.id,
                instituteId: quiz.instituteId,
                role: 'STUDENT'
            },
            JWT_SECRET,
            { expiresIn: '30d' }
        );

        res.json({
            token,
            student: {
                id: student.id,
                name: student.name,
                batchName: isEnrolled ? 'Enrolled' : 'Guest',
                instituteName: (quiz as { institute?: { name?: string | null } }).institute?.name || 'N/A'
            }
        });
    } catch (error) {
        console.error('[GUEST_REGISTER_ERROR]', error);
        res.status(500).json({ error: 'Failed to register for quiz' });
    }
};

export const getPublicQuizInfo = async (req: Request, res: Response): Promise<void> => {
    try {
        const id = getRouteParam(req.params.id);
        if (!id) {
            res.status(400).json({ error: 'Quiz id is required' });
            return;
        }
        const quiz = await prisma.onlineQuiz.findUnique({
            where: { id },
            select: { title: true, isPublic: true, timeLimitMins: true, totalMarks: true, availableFrom: true, availableUntil: true }
        });

        if (!quiz) {
            res.status(404).json({ error: 'Quiz not found' });
            return;
        }

        res.json(quiz);
    } catch (error) {
        console.error('[GET_PUBLIC_QUIZ_ERROR]', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

// GET /api/student-portal/dashboard
export const getStudentDashboard = async (req: Request, res: Response): Promise<void> => {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader?.startsWith('Bearer ')) {
            res.status(401).json({ error: 'Unauthorized' });
            return;
        }

        const token = authHeader.split(' ')[1];
        let decoded;
        try {
            decoded = jwt.verify(token, JWT_SECRET) as any;
        } catch (e) {
            res.status(401).json({ error: 'Invalid token' });
            return;
        }

        const { studentId, instituteId } = decoded ?? {};
        if (decoded?.role !== 'STUDENT' || typeof studentId !== 'string' || !studentId ||
            typeof instituteId !== 'string' || !instituteId) {
            res.status(401).json({ error: 'Unauthorized' });
            return;
        }

        const [student, batchInstallments] = await Promise.all([
            prisma.student.findFirst({
                where: { id: studentId, instituteId },
                include: {
                    enrollments: { where: { status: 'ACTIVE', instituteId, batch: { instituteId } }, include: { batch: true } },
                    balance: true,
                    institute: { select: { isQuizOnly: true } },
                    feePayments: {
                        include: { installment: true },
                        orderBy: { date: 'desc' }
                    },
                    feeAssignments: {
                        select: { installmentId: true }
                    },
                    marks: {
                        where: { test: { instituteId } },
                        include: { test: true }
                    }
                }
            }),
            prisma.feeInstallment.findMany({
                where: {
                    OR: [
                        { studentId },
                        { batch: { enrollments: { some: { studentId, status: 'ACTIVE' } } } }
                    ]
                },
                include: {
                    payments: { where: { studentId } }
                }
            }),
        ]);

        if (!student) {
            res.status(404).json({ error: 'Student not found' });
            return;
        }

        const batchIds = student.enrollments.map(enrollment => enrollment.batchId);
        const batchTests = await prisma.test.findMany({
            where: {
                instituteId,
                OR: [
                    { batchId: { in: batchIds } },
                    { batches: { some: { id: { in: batchIds } } } },
                    { marks: { some: { studentId } } },
                ],
            },
            orderBy: { date: 'asc' },
        });
        const assignedIds = new Set((student.feeAssignments || []).map((a: any) => a.installmentId));
        
        const eligibleInstallments = batchInstallments.filter((inst: any) => {
            if (inst.studentId && inst.studentId !== studentId) return false;
            if (inst.studentId === studentId) return true;
            const enrollment = student.enrollments.find((item: any) => item.batchId === inst.batchId);
            return !!enrollment && ((enrollment.feeDecision === 'LEGACY' && new Date(inst.createdAt) >= new Date(enrollment.startedAt)) || inst.payments.length > 0 || assignedIds.has(inst.id));
        });

        // Build a map of testId -> mark for fast lookup
        const markMap = new Map<string, any>();
        for (const mark of student.marks) {
            markMap.set(mark.test.id, mark);
        }

        // Only include tests that happened on or after the student joined, OR if the student has a mark for it
        const joinDate = new Date(student.createdAt);
        joinDate.setHours(0, 0, 0, 0);

        const eligibleTests = batchTests.filter((test: any) => {
            if (markMap.has(test.id)) return true;

            const testDate = new Date(test.date);
            testDate.setHours(0, 0, 0, 0);
            return testDate >= joinDate;
        });

        // Build the performance array: scored or absent
        const performance = eligibleTests.map((test: any) => {
            const mark = markMap.get(test.id);
            if (mark) {
                return {
                    testId: test.id,
                    testName: test.name,
                    subject: test.subject,
                    date: test.date,
                    status: 'SCORED' as const,
                    score: mark.score,
                    maxMarks: test.maxMarks,
                    percentage: (mark.score / test.maxMarks) * 100,
                    isQuiz: test.isQuiz
                };
            }
            return {
                testId: test.id,
                testName: test.name,
                subject: test.subject,
                date: test.date,
                status: 'ABSENT' as const,
                score: null,
                maxMarks: test.maxMarks,
                percentage: null,
                isQuiz: test.isQuiz
            };
        });

        res.json({
            student: {
                name: student.name,
                parentName: student.parentName,
                parentWhatsapp: student.parentWhatsapp,
                parentEmail: student.parentEmail || null,
                batchName: student.enrollments.map((item: any) => item.batch.name).join(', ') || 'N/A',
                schoolName: student.schoolName || null,
                humanId: student.humanId || null,
                status: student.status,
                isQuizOnly: student.institute?.isQuizOnly || false,
            },
            fees: {
                balance: student.balance?.balance || 0,
                totalFees: (student.balance as { totalFees?: number } | null)?.totalFees || 0,
                totalPaid: student.balance?.totalPaid || 0,
                transactions: student.feePayments.map((payment: any) => ({
                    id: payment.id,
                    amount: payment.amountPaid,
                    date: payment.date,
                    type: 'PAYMENT',
                    label: payment.installment?.name || 'Fee Payment',
                    status: 'PAID'
                })),
                installmentBreakdown: eligibleInstallments.map((inst: any) => {
                    const paid = inst.payments.reduce((sum: number, p: any) => sum + p.amountPaid, 0);
                    const pending = Math.max(0, inst.amount - paid);
                    return {
                        id: inst.id,
                        name: inst.name,
                        totalAmount: inst.amount,
                        paid,
                        pending,
                        status: pending <= 0 ? 'PAID' : paid > 0 ? 'PARTIAL' : 'UNPAID'
                    };
                }).filter((inst: any) => inst.pending > 0) // Only show unpaid/partial
            },
            performance
        });
    } catch (error) {
        console.error('Error fetching student dashboard:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

export const getStudentQuizzes = async (req: Request, res: Response): Promise<void> => {
    try {
        const studentId = getStudentIdFromRequest(req, res);
        if (!studentId) return;

        // PERF: Combined student and quiz lookup via batch link
        const student = await prisma.student.findUnique({
            where: { id: studentId },
            select: { 
                enrollments: { where: { status: 'ACTIVE' }, select: { batchId: true, instituteId: true, batch: { select: { instituteId: true } } } },
                createdAt: true,
                instituteId: true
            }
        });

        if (!student) {
            res.json([]);
            return;
        }

        if (!student.instituteId) {
            res.json([]);
            return;
        }

        let quizzes: any[];
        const { instituteId } = student;

        const activeBatchIds = student.enrollments
            .filter(enrollment => enrollment.instituteId === instituteId && enrollment.batch.instituteId === instituteId)
            .map(enrollment => enrollment.batchId);
        if (activeBatchIds.length > 0) {
            // Normal student with a batch — existing logic
            // Auto-finalize any expired submissions for assigned quizzes in parallel
            const candidateQuizzes = await prisma.onlineQuiz.findMany({
                where: {
                    instituteId,
                    OR: [
                        { batchId: { in: activeBatchIds } },
                        { batches: { some: { id: { in: activeBatchIds } } } },
                        { submissions: { some: { studentId } } }
                    ]
                },
                select: { id: true }
            });
            await Promise.all(candidateQuizzes.map(q => autoFinalizeExpiredSubmissions(q.id, { instituteId, studentId })));

            quizzes = await prisma.onlineQuiz.findMany({
                where: {
                    instituteId,
                    OR: [
                        { batchId: { in: activeBatchIds } },
                        { batches: { some: { id: { in: activeBatchIds } } } },
                        { submissions: { some: { studentId } } }
                    ]
                },
                include: {
                    _count: { select: { questions: true } },
                    submissions: {
                        where: { studentId },
                        select: {
                            id: true,
                            score: true,
                            startedAt: true,
                            submittedAt: true,
                            cheatingEvents: { select: { id: true } }
                        }
                    }
                },
                orderBy: { createdAt: 'desc' }
            });
        } else {
            // Guest / quiz-only student — show public quizzes they have submissions for
            quizzes = await prisma.onlineQuiz.findMany({
                where: {
                    instituteId: student.instituteId,
                    OR: [
                        { isPublic: true },
                        { submissions: { some: { studentId } } }
                    ]
                },
                include: {
                    _count: { select: { questions: true } },
                    submissions: {
                        where: { studentId },
                        select: {
                            id: true,
                            score: true,
                            startedAt: true,
                            submittedAt: true,
                            cheatingEvents: { select: { id: true } }
                        }
                    }
                },
                orderBy: { createdAt: 'desc' }
            });
        }

        const now = new Date();
        res.json(quizzes.map((quiz) => {
            const submission = quiz.submissions[0] || null;
            const expired = Boolean(quiz.availableUntil && quiz.availableUntil < now);
            const scheduled = Boolean(quiz.availableFrom && quiz.availableFrom > now);
            const cheatingCount = submission?.cheatingEvents?.length || 0;
            const isLocked = cheatingCount >= MAX_CHEATING_WARNINGS;

            const availabilityStatus = submission?.submittedAt
                ? 'SUBMITTED'
                : isLocked
                    ? 'LOCKED'
                    : expired
                        ? 'MISSED'
                        : scheduled
                            ? 'SCHEDULED'
                            : 'AVAILABLE';
            return {
                id: quiz.id,
                title: quiz.title,
                topic: quiz.topic,
                difficulty: quiz.difficulty,
                timeLimitMins: quiz.timeLimitMins,
                totalMarks: quiz.totalMarks,
                availableFrom: quiz.availableFrom,
                availableUntil: quiz.availableUntil,
                isFinalized: quiz.isFinalized,
                createdAt: quiz.createdAt,
                questionCount: quiz._count.questions,
                studentQuestionCount: quiz.studentQuestionCount,
                availabilityStatus,
                canStart: availabilityStatus === 'AVAILABLE',
                submission: submission ? {
                    id: submission.id,
                    score: submission.score,
                    startedAt: submission.startedAt,
                    submittedAt: submission.submittedAt,
                    cheatingWarnings: cheatingCount
                } : null,
                submissions: undefined,
                _count: undefined
            };
        }));
    } catch (error) {
        console.error('Error fetching student quizzes:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

export const startOnlineQuiz = async (req: Request, res: Response): Promise<void> => {
    try {
        const studentId = getStudentIdFromRequest(req, res);
        if (!studentId) return;

        const quizId = getRouteParam(req.params.id);
        if (!quizId) {
            res.status(400).json({ error: 'Quiz id is required' });
            return;
        }

        // PERF: Combined student and submission lookup to save one DB roundtrip
        const student = await prisma.student.findUnique({
            where: { id: studentId },
            include: {
                enrollments: { where: { status: 'ACTIVE' }, select: { batchId: true, instituteId: true, batch: { select: { instituteId: true } } } },
                quizSubmissions: {
                    where: { quizId },
                    include: { cheatingEvents: { select: { id: true } } }
                }
            }
        });

        // PERF: Use Redis cache for Quiz data (questions, settings)
        let quiz = await quizCache.get(quizId);
        if (!quiz) {
            quiz = await prisma.onlineQuiz.findFirst({
                where: { id: quizId },
                include: {
                    questions: {
                        select: { id: true, questionText: true, options: true, marks: true, correctOption: true, orderIndex: true, variantGroup: true },
                        orderBy: { orderIndex: 'asc' }
                    },
                    batches: { select: { id: true } }
                }
            });

            if (quiz) {
                await quizCache.set(quizId, quiz);
            }
        }

        if (!quiz) {
            res.status(404).json({ error: 'Quiz not found' });
            return;
        }

        if (!student) {
            res.status(404).json({ error: 'Student not found' });
            return;
        }

        const activeBatchIds = student.enrollments
            .filter(enrollment => enrollment.instituteId === student.instituteId && enrollment.batch.instituteId === student.instituteId)
            .map(enrollment => enrollment.batchId);
        if (activeBatchIds.length === 0 && !quiz.isPublic) {
            res.status(404).json({ error: 'Student batch not found' });
            return;
        }

        // Security: Check if student has access to this quiz (multi-batch aware)
        const quizBatches = Array.isArray((quiz as any).batches) ? (quiz as any).batches : [];
        const hasAccess = quiz.isPublic || (student.instituteId === quiz.instituteId &&
            (activeBatchIds.includes(quiz.batchId) || quizBatches.some((batch: any) => activeBatchIds.includes(batch.id))));

        if (!hasAccess) {
            res.status(404).json({ error: 'Quiz not found or no access' });
            return;
        }

        if (isPinnedDelivery(student.quizSubmissions[0]?.shuffledQuestions)) {
            pinnedRouteRequired(res);
            return;
        }
        await autoFinalizeExpiredSubmissions(quizId, { instituteId: quiz.instituteId, studentId });

        const preview = Boolean(req.body?.preview);
        const now = new Date();
        const availableFrom = quiz.availableFrom ? new Date(quiz.availableFrom) : null;
        const availableUntil = quiz.availableUntil ? new Date(quiz.availableUntil) : null;

        if (!preview && availableFrom && now < availableFrom) {
            res.status(403).json({ error: 'This quiz is not available yet.' });
            return;
        }

        if (!preview && availableUntil && now > availableUntil) {
            res.status(403).json({ error: 'This quiz window has expired.' });
            return;
        }

        // Get or Create submission (using upsert to avoid P2002 race conditions)
        let submission = await prisma.quizSubmission.findUnique({
            where: { quizId_studentId: { quizId, studentId } },
            include: { cheatingEvents: { select: { id: true } } }
        });

        if (preview && !submission) {
            // Student is just viewing instructions for a quiz they have not started yet.
            // Return quiz metadata only, submission remains null (starts timer later).
            res.json({
                quiz: {
                    id: quiz.id,
                    title: quiz.title,
                    topic: quiz.topic,
                    difficulty: quiz.difficulty,
                    timeLimitMins: quiz.timeLimitMins,
                    totalMarks: quiz.totalMarks,
                    availableFrom: quiz.availableFrom,
                    availableUntil: quiz.availableUntil,
                    questions: (quiz.questions as any[]).map((q: any) => ({
                        id: q.id,
                        questionText: '',
                        options: [],
                        marks: q.marks
                    }))
                },
                submission: null
            });
            return;
        }

        if (!submission) {
            if (assessmentDeliveryAdmissionEnabled() && !quiz.isPublic && await prisma.assessmentDeliveryCurrentPublication.findFirst({
                where: { quizId, instituteId: quiz.instituteId }, select: { quizId: true },
            })) {
                pinnedRouteRequired(res);
                return;
            }
            try {
                submission = await prisma.quizSubmission.upsert({
                    where: { quizId_studentId: { quizId, studentId } },
                    create: { quizId, studentId },
                    update: {},
                    include: { cheatingEvents: { select: { id: true } } }
                });
            } catch (err: any) {
                if (err.code === 'P2002') {
                    submission = await prisma.quizSubmission.findUnique({
                        where: { quizId_studentId: { quizId, studentId } },
                        include: { cheatingEvents: { select: { id: true } } }
                    });
                    if (!submission) {
                        throw err;
                    }
                } else {
                    throw err;
                }
            }
        }

        if (isPinnedDelivery(submission.shuffledQuestions)) {
            pinnedRouteRequired(res);
            return;
        }
        if (submission.submittedAt) {
            res.status(400).json({ error: 'You have already submitted this quiz.' });
            return;
        }

        const cheatingCount = submission.cheatingEvents?.length || 0;
        if (cheatingCount >= MAX_CHEATING_WARNINGS) {
            res.status(403).json({ error: 'Your quiz attempt has been locked due to integrity violations. Please contact your teacher.' });
            return;
        }

        // Determine the student's personalized question set
        let shuffledQuestionsData: any[] = Array.isArray(submission.shuffledQuestions)
            ? (submission.shuffledQuestions as any[])
            : [];

        if (shuffledQuestionsData.length === 0) {
            const allQuestions = quiz.questions;
            let candidateQuestions: typeof allQuestions;

            // ── Variant-aware sampling ──────────────────────────────────────
            const variantGrouped = new Map<string, typeof allQuestions>();
            const standalone: typeof allQuestions = [];

            for (const q of allQuestions) {
                if (q.variantGroup) {
                    const group = variantGrouped.get(q.variantGroup) || [];
                    group.push(q);
                    variantGrouped.set(q.variantGroup, group);
                } else {
                    standalone.push(q);
                }
            }

            if (variantGrouped.size > 0) {
                const pickedFromGroups = Array.from(variantGrouped.values()).map(siblings => {
                    return siblings[Math.floor(Math.random() * siblings.length)];
                });
                candidateQuestions = shuffleArray([...pickedFromGroups, ...standalone]);
            } else {
                candidateQuestions = shuffleArray(allQuestions);
            }

            const targetCount = quiz.studentQuestionCount && quiz.studentQuestionCount < candidateQuestions.length
                ? quiz.studentQuestionCount
                : candidateQuestions.length;

            const sampledQuestions = candidateQuestions.slice(0, targetCount);

            shuffledQuestionsData = sampledQuestions.map((q: any) => {
                const rawOptions = Array.isArray(q.options) ? (q.options as string[]) : [];
                return {
                    id: q.id,
                    questionText: q.questionText,
                    options: shuffleArray(rawOptions),
                    marks: q.marks,
                    correctOption: q.correctOption 
                };
            });

            await prisma.quizSubmission.update({
                where: { id: submission.id },
                data: { shuffledQuestions: shuffledQuestionsData }
            });
        }

        const clientQuestions = shuffledQuestionsData.map(({ correctOption, ...rest }) => ({
            ...rest,
            allowMultiple: parseAnswerList(correctOption).length > 1
        }));
        const autoSavedAnswers = submission.autoSavedAnswers as Record<string, QuizAnswerValue> | null;

        res.json({
            quiz: {
                id: quiz.id,
                title: quiz.title,
                topic: quiz.topic,
                difficulty: quiz.difficulty,
                timeLimitMins: quiz.timeLimitMins,
                totalMarks: quiz.totalMarks,
                availableFrom: quiz.availableFrom,
                availableUntil: quiz.availableUntil,
                questions: clientQuestions
            },
            submission: {
                id: submission.id,
                score: submission.score,
                autoSavedAnswers: autoSavedAnswers || {},
                startedAt: submission.startedAt,
                submittedAt: submission.submittedAt,
                cheatingWarnings: cheatingCount
            },
            student: {
                name: student.name,
                phone: student.parentWhatsapp
            }
        });
    } catch (error) {
        console.error('Error starting quiz:', error);
        res.status(500).json({ error: 'Failed to start quiz' });
    }
};

export const autosaveOnlineQuiz = async (req: Request, res: Response): Promise<void> => {
    try {
        const studentId = getStudentIdFromRequest(req, res);
        if (!studentId) return;

        const quizId = getRouteParam(req.params.id);
        if (!quizId) {
            res.status(400).json({ error: 'Quiz id is required' });
            return;
        }
        const answers = req.body?.answers;

        if (!isPlainAnswerMap(answers)) {
            res.status(400).json({ error: 'Answers are required' });
            return;
        }

        const submission = await prisma.quizSubmission.findUnique({
            where: { quizId_studentId: { quizId, studentId } },
            include: {
                cheatingEvents: { select: { id: true } }
            }
        });

        if (!submission) {
            res.status(404).json({ error: 'Quiz attempt not started' });
            return;
        }

        if (isPinnedDelivery(submission.shuffledQuestions)) {
            pinnedRouteRequired(res);
            return;
        }
        if (submission.submittedAt) {
            res.status(400).json({ error: 'You have already submitted this quiz.' });
            return;
        }

        const cheatingCount = submission.cheatingEvents?.length || 0;
        if (cheatingCount >= MAX_CHEATING_WARNINGS) {
            res.status(403).json({ error: 'Quiz attempt locked due to integrity violations.' });
            return;
        }

        const now = Date.now();
        const lastWrite = autosaveWriteTimes.get(submission.id) || 0;
        if (now - lastWrite < AUTOSAVE_MIN_INTERVAL_MS) {
            res.json({ success: true, throttled: true });
            return;
        }

        await prisma.quizSubmission.update({
            where: { id: submission.id },
            data: { autoSavedAnswers: answers }
        });
        autosaveWriteTimes.set(submission.id, now);
        await heartbeatManager.set(submission.id);

        res.json({ success: true, savedAt: new Date(now).toISOString() });
    } catch (error) {
        console.error('Error autosaving quiz:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

export const sendQuizHeartbeat = async (req: Request, res: Response): Promise<void> => {
    try {
        const studentId = getStudentIdFromRequest(req, res);
        if (!studentId) return;

        const quizId = req.params.id as string;

        const submission = await prisma.quizSubmission.findUnique({
            where: { quizId_studentId: { quizId, studentId } },
            select: { id: true, submittedAt: true }
        });

        if (!submission) {
            res.status(404).json({ error: 'Quiz attempt not started' });
            return;
        }

        if (submission.submittedAt) {
            res.status(400).json({ error: 'You have already submitted this quiz.' });
            return;
        }

        await heartbeatManager.set(submission.id);
        res.json({ success: true });
    } catch (error) {
        console.error('Error handling quiz heartbeat:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};


export const logQuizCheatingEvent = async (req: Request, res: Response): Promise<void> => {
    try {
        const studentId = getStudentIdFromRequest(req, res);
        if (!studentId) return;

        const quizId = req.params.id as string;
        const eventType = typeof req.body?.eventType === 'string' ? req.body.eventType.trim() : '';
        const metadata = req.body?.metadata && typeof req.body.metadata === 'object' && !Array.isArray(req.body.metadata)
            ? req.body.metadata
            : undefined;

        if (!eventType) {
            res.status(400).json({ error: 'eventType is required' });
            return;
        }

        const submission = await prisma.quizSubmission.findFirst({
            where: {
                quizId,
                studentId,
                submittedAt: null
            },
            include: {
                cheatingEvents: { select: { id: true } }
            }
        });

        if (!submission) {
            res.status(404).json({ error: 'Active quiz attempt not found' });
            return;
        }

        if (isPinnedDelivery(submission.shuffledQuestions)) {
            pinnedRouteRequired(res);
            return;
        }

        await prisma.cheatingEvent.create({
            data: {
                submissionId: submission.id,
                eventType,
                metadata
            }
        });

        const newCount = (submission.cheatingEvents?.length || 0) + 1;
        const isLocked = newCount >= MAX_CHEATING_WARNINGS;

        res.status(201).json({
            success: true,
            warningCount: newCount,
            maxWarnings: MAX_CHEATING_WARNINGS,
            isLocked
        });
    } catch (error) {
        console.error('Error logging cheating event:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

export const submitOnlineQuiz = async (req: Request, res: Response): Promise<void> => {
    try {
        const studentId = getStudentIdFromRequest(req, res);
        if (!studentId) return;

        const quizId = req.params.id as string;
        const answers = req.body?.answers;

        if (!isPlainAnswerMap(answers)) {
            res.status(400).json({ error: 'Answers are required' });
            return;
        }

        const submittedAt = new Date();

        const result = await prisma.$transaction(async (tx) => {
            const existingSubmission = await tx.quizSubmission.findUnique({
                where: { quizId_studentId: { quizId, studentId } },
                include: {
                    cheatingEvents: { select: { id: true } },
                    quiz: { select: { timeLimitMins: true, totalMarks: true, title: true, institute: { select: { name: true } } } }
                }
            });

            if (!existingSubmission) {
                throw new Error('QUIZ_NOT_STARTED');
            }

            if (isPinnedDelivery(existingSubmission.shuffledQuestions)) throw new Error('PINNED_ATTEMPT_REQUIRED');
            if (existingSubmission.submittedAt) {
                throw new Error('QUIZ_ALREADY_SUBMITTED');
            }

            const cheatingCount = existingSubmission.cheatingEvents?.length || 0;
            if (cheatingCount >= MAX_CHEATING_WARNINGS) {
                throw new Error('QUIZ_LOCKED');
            }

            const quiz = existingSubmission.quiz;
            if (!quiz) {
                throw new Error('QUIZ_NOT_FOUND');
            }

            const startedAt = existingSubmission?.startedAt || submittedAt;
            const elapsedMs = submittedAt.getTime() - startedAt.getTime();
            const allowedMs = (quiz.timeLimitMins + 1) * 60 * 1000;

            // Gracefully accept late submissions, capping submittedAt to startedAt + timeLimitMins
            const finalSubmittedAt = elapsedMs > allowedMs
                ? new Date(startedAt.getTime() + quiz.timeLimitMins * 60 * 1000)
                : submittedAt;

            // Grade using persisted shuffledQuestions (server-side correctOption)
            const shuffledQuestionsData = Array.isArray(existingSubmission?.shuffledQuestions)
                ? (existingSubmission.shuffledQuestions as any[])
                : [];
            let totalScore = 0;
            const answerRecords: { questionId: string; selectedOption: string | null; isCorrect: boolean; marksObtained: number }[] = [];

            for (const q of shuffledQuestionsData) {
                const selected = answers[q.id] ?? null;
                const isCorrect = areAnswerListsEqual(selected, q.correctOption);
                const marksObtained = isCorrect ? (q.marks || 1) : 0;
                totalScore += marksObtained;
                answerRecords.push({
                    questionId: q.id,
                    selectedOption: serializeAnswerValue(selected),
                    isCorrect,
                    marksObtained
                });
            }

            let submissionId: string;
            if (existingSubmission) {
                const updateResult = await tx.quizSubmission.updateMany({
                    where: { id: existingSubmission.id, submittedAt: null },
                    data: { score: totalScore, submittedAt: finalSubmittedAt, autoSavedAnswers: answers }
                });

                if (updateResult.count !== 1) {
                    throw new Error('QUIZ_ALREADY_SUBMITTED');
                }

                submissionId = existingSubmission.id;
            } else {
                const submission = await tx.quizSubmission.create({
                    data: { quizId, studentId, score: totalScore, startedAt, submittedAt: finalSubmittedAt, autoSavedAnswers: answers }
                });
                submissionId = submission.id;
            }

            await tx.quizAnswer.deleteMany({ where: { submissionId } });
            await tx.quizAnswer.createMany({
                data: answerRecords.map((answer) => ({
                    submissionId,
                    ...answer
                }))
            });

            return { totalScore, totalMarks: quiz.totalMarks, quizTitle: quiz.title, instituteName: quiz.institute?.name };
        });

        // Recalculate score for the response
        const finalSubmission = await prisma.quizSubmission.findUnique({
            where: { quizId_studentId: { quizId, studentId } },
            select: { score: true, student: { select: { name: true, parentWhatsapp: true } } }
        });

        const finalScore = finalSubmission?.score ?? 0;
        res.json({ success: true, score: finalScore, totalMarks: result.totalMarks });

        // Fire and forget WhatsApp
        if (finalSubmission?.student?.parentWhatsapp) {
            import('../utils/whatsapp').then(({ sendTestMarksWhatsApp }) => {
                sendStudentAlertForStudent(studentId, phone => sendTestMarksWhatsApp(phone, {
                    studentName: finalSubmission.student.name,
                    instituteName: result.instituteName || "our institute",
                    testName: result.quizTitle,
                    totalMarks: String(result.totalMarks),
                    marksObtained: String(finalScore)
                })).catch(err => console.error('Online Quiz WhatsApp Error:', err));
            }).catch(err => console.error('Failed to import whatsapp utils:', err));
        }
    } catch (error: any) {
        if (error?.message === 'PINNED_ATTEMPT_REQUIRED') {
            pinnedRouteRequired(res);
            return;
        }
        if (error?.message === 'QUIZ_NOT_STARTED') {
            res.status(400).json({ error: 'Quiz not started.' });
            return;
        }

        if (error?.message === 'QUIZ_ALREADY_SUBMITTED') {
            res.status(400).json({ error: 'You have already submitted this quiz.' });
            return;
        }

        if (error?.message === 'QUIZ_TIME_EXPIRED') {
            res.status(400).json({ error: 'The quiz time limit has expired.' });
            return;
        }

        if (error?.message === 'QUIZ_LOCKED') {
            res.status(403).json({ error: 'Your quiz attempt has been locked due to integrity violations.' });
            return;
        }

        console.error('Error submitting quiz:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

export const getOnlineQuizResult = async (req: Request, res: Response): Promise<void> => {
    try {
        const studentId = getStudentIdFromRequest(req, res);
        if (!studentId) return;

        const quizId = req.params.id as string;
        const submission = await prisma.quizSubmission.findUnique({
            where: { quizId_studentId: { quizId, studentId } },
            include: {
                quiz: {
                    select: { title: true, totalMarks: true, timeLimitMins: true }
                },
                answers: {
                    include: {
                        question: {
                            select: { questionText: true, options: true, correctOption: true, marks: true }
                        }
                    },
                    orderBy: { question: { orderIndex: 'asc' } }
                }
            }
        });

        if (isPinnedDelivery(submission?.shuffledQuestions)) {
            pinnedRouteRequired(res);
            return;
        }
        if (!submission?.submittedAt) {
            res.status(404).json({ error: 'Quiz result not found' });
            return;
        }

        res.json(submission);
    } catch (error) {
        console.error('Error fetching quiz result:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

export const autoFinalizeExpiredSubmissions = async (
    quizId: string, scope: { instituteId: string; teacherId?: string; studentId?: string },
): Promise<void> => {
    try {
        const quizScope = scope.teacherId
            ? { id: quizId, teacherId: scope.teacherId, ...examInstituteScope({ id: scope.teacherId, instituteId: scope.instituteId }) }
            : { id: quizId, instituteId: scope.instituteId };
        const quiz = await prisma.onlineQuiz.findFirst({
            where: quizScope,
            select: { timeLimitMins: true }
        });
        if (!quiz || !quiz.timeLimitMins) return;

        const now = new Date();
        // Allow a 2 minute grace period for submissions to fly in safely
        const expirationCutoff = new Date(now.getTime() - (quiz.timeLimitMins + 2) * 60 * 1000);

        const submissionScope = {
            quiz: quizScope, student: { instituteId: scope.instituteId },
            ...(scope.studentId ? { studentId: scope.studentId } : {}),
            submittedAt: null,
            startedAt: { lt: expirationCutoff },
        };
        const expiredSubmissions = await prisma.quizSubmission.findMany({
            where: submissionScope,
            include: {
                cheatingEvents: { select: { id: true } }
            }
        });

        if (expiredSubmissions.length === 0) return;

        for (const sub of expiredSubmissions) {
            if (isPinnedDelivery(sub.shuffledQuestions)) continue;
            const answers = (sub.autoSavedAnswers as Record<string, QuizAnswerValue>) || {};
            const shuffledQuestionsData = Array.isArray(sub.shuffledQuestions)
                ? (sub.shuffledQuestions as any[])
                : [];

            let totalScore = 0;
            const answerRecords: { questionId: string; selectedOption: string | null; isCorrect: boolean; marksObtained: number }[] = [];

            for (const q of shuffledQuestionsData) {
                const selected = answers[q.id] ?? null;
                const isCorrect = areAnswerListsEqual(selected, q.correctOption);
                const marksObtained = isCorrect ? (q.marks || 1) : 0;
                totalScore += marksObtained;
                answerRecords.push({
                    questionId: q.id,
                    selectedOption: serializeAnswerValue(selected),
                    isCorrect,
                    marksObtained
                });
            }

            await prisma.$transaction(async (tx) => {
                // Set submittedAt to startedAt + timeLimitMins (so it matches their actual elapsed time)
                const submittedAt = new Date(sub.startedAt.getTime() + quiz.timeLimitMins * 60 * 1000);

                const updated = await tx.quizSubmission.updateMany({
                    where: { id: sub.id, ...submissionScope },
                    data: {
                        score: totalScore,
                        submittedAt
                    }
                });
                if (!updated.count) return;

                await tx.quizAnswer.deleteMany({ where: { submissionId: sub.id } });
                await tx.quizAnswer.createMany({
                    data: answerRecords.map((answer) => ({
                        submissionId: sub.id,
                        ...answer
                    }))
                });
            });
        }
    } catch (err) {
        console.error('Error auto-finalizing expired submissions:', err);
    }
};
