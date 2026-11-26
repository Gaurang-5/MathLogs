import { prisma } from '../prisma';
import { sendTestMarksWhatsApp, sendQuizScheduleWhatsApp } from './whatsapp';
import { sendStudentAlertForStudent } from '../services/studentAlertRecipientService';

function formatDateTime(value?: Date | null) {
    if (!value) return 'Not scheduled';
    return new Intl.DateTimeFormat('en-IN', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Kolkata'
    }).format(value);
}

export async function sendQuizScheduleBroadcast(quizId: string, instituteId: string) {
    const quiz = await prisma.onlineQuiz.findFirst({
        where: { id: quizId, instituteId },
        include: {
            institute: { select: { id: true, name: true } },
            batch: {
                select: {
                    id: true,
                    instituteId: true,
                    enrollments: {
                        where: { status: 'ACTIVE', instituteId, student: { instituteId } },
                        select: { student: { select: { id: true, name: true, parentWhatsapp: true } } }
                    }
                }
            },
            batches: {
                where: { instituteId },
                select: {
                    id: true,
                    enrollments: {
                        where: { status: 'ACTIVE', instituteId, student: { instituteId } },
                        select: { student: { select: { id: true, name: true, parentWhatsapp: true } } }
                    }
                }
            }
        }
    });

    if (!quiz) return { sent: 0, failed: 0 };

    // Union all students from the single batch and multiple batches
    const studentMap = new Map<string, { id: string; name: string; parentWhatsapp: string }>();
    if (quiz.batch?.instituteId === instituteId) {
        for (const { student: s } of quiz.batch.enrollments) {
            if (s.parentWhatsapp) {
                studentMap.set(s.id, s as any);
            }
        }
    }
    if (quiz.batches) {
        for (const b of quiz.batches) {
            for (const { student: s } of b.enrollments) {
                if (s.parentWhatsapp) {
                    studentMap.set(s.id, s as any);
                }
            }
        }
    }
    const uniqueStudents = Array.from(studentMap.values());

    let sent = 0;
    let failed = 0;
    const jobs = uniqueStudents.map(async (student) => {
        const delivery = await sendStudentAlertForStudent(student.id, phone => sendQuizScheduleWhatsApp(phone, {
            studentName: student.name,
            instituteName: quiz.institute.name,
            quizTitle: quiz.title,
            topic: quiz.topic || quiz.difficulty || 'Online quiz',
            availableFrom: formatDateTime(quiz.availableFrom),
            availableUntil: formatDateTime(quiz.availableUntil),
            durationMins: String(quiz.timeLimitMins),
            instituteId: quiz.institute.id
        }), undefined, instituteId);
        sent += delivery.delivered;
        failed += delivery.failed;
    });

    await Promise.allSettled(jobs);
    return { sent, failed };
}

export async function sendQuizMarksBroadcast(quizId: string, instituteId: string) {
    const quiz = await prisma.onlineQuiz.findFirst({
        where: { id: quizId, instituteId },
        include: {
            institute: { select: { id: true, name: true } },
            batch: { select: { id: true, instituteId: true } },
            batches: { where: { instituteId }, select: { id: true } },
            submissions: {
                where: { submittedAt: { not: null }, student: { instituteId } },
                select: { studentId: true, score: true }
            }
        }
    });

    if (!quiz) return { sent: 0, failed: 0 };

    const batchIds = quiz.batches.map(b => b.id);
    if (quiz.batch?.instituteId === instituteId && !batchIds.includes(quiz.batch.id)) {
        batchIds.push(quiz.batch.id);
    }

    if (batchIds.length === 0) return { sent: 0, failed: 0 };

    const students = await prisma.student.findMany({
        where: {
            instituteId,
            enrollments: { some: { instituteId, batch: { instituteId }, batchId: { in: batchIds }, status: 'ACTIVE' } },
        },
        select: {
            id: true,
            name: true,
            parentWhatsapp: true
        }
    });

    let sent = 0;
    let failed = 0;

    const submissionMap = new Map(quiz.submissions.map(s => [s.studentId, s.score]));

    const jobs = students.map(async (student) => {
        if (!student.parentWhatsapp) return;
        const score = submissionMap.has(student.id) 
            ? String(Number(submissionMap.get(student.id) || 0)) 
            : "ABSENT";

        const delivery = await sendStudentAlertForStudent(student.id, phone => sendTestMarksWhatsApp(phone, {
            studentName: student.name,
            instituteName: quiz.institute.name,
            testName: quiz.title,
            marksObtained: score,
            totalMarks: String(quiz.totalMarks),
            instituteId: quiz.institute.id
        }), undefined, instituteId);
        sent += delivery.delivered;
        failed += delivery.failed;
    });

    await Promise.allSettled(jobs);
    return { sent, failed };
}
