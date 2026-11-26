import jwt from 'jsonwebtoken';
import type { Request } from 'express';
import { getJwtSecret } from '../../utils/env';
import { prisma } from '../../prisma';
import { LibraryError } from './contract';

export type Teacher = { kind: 'teacher'; id: string; instituteId: string; admin: boolean };
export type Student = { kind: 'student'; id: string; instituteId: string };
export type Reader = Teacher | Student;

function checkEnabled(instituteId: string) {
    const allowed = (process.env.LEARNING_LIBRARY_ALLOWED_INSTITUTES ?? '').split(',').map(value => value.trim());
    if (process.env.LEARNING_LIBRARY_ENABLED !== 'true' || !allowed.includes(instituteId)) {
        throw new LibraryError(404, 'Library unavailable.');
    }
}

export async function learningTeacher(req: Request): Promise<Teacher> {
    const auth = req.user;
    if (!auth?.id || !auth.instituteId || auth.supportSessionId || auth.supportActorAdminId) {
        throw new LibraryError(403, 'A teacher account is required.');
    }
    checkEnabled(auth.instituteId);
    const member = await prisma.admin.findFirst({
        where: { id: auth.id, instituteId: auth.instituteId, role: { in: ['INSTITUTE_ADMIN', 'TEACHER'] },
            institute: { status: 'ACTIVE' } },
        select: { role: true },
    });
    if (!member) throw new LibraryError(403, 'A teacher account is required.');
    return { kind: 'teacher', id: auth.id, instituteId: auth.instituteId, admin: member.role === 'INSTITUTE_ADMIN' };
}

export function studentLearningToken(authorization?: string): Student {
    try {
        if (!authorization?.startsWith('Bearer ')) throw new Error('Missing session');
        const token = jwt.verify(authorization.slice(7), getJwtSecret(), { algorithms: ['HS256'] });
        if (typeof token !== 'object' || token.role !== 'STUDENT' || token.sessionPurpose !== 'STUDENT_PORTAL'
            || typeof token.studentId !== 'string' || !token.studentId || typeof token.instituteId !== 'string' || !token.instituteId) {
            throw new Error('Wrong session purpose');
        }
        return { kind: 'student', id: token.studentId, instituteId: token.instituteId };
    } catch {
        throw new LibraryError(401, 'Sign in to the student portal to use the library.');
    }
}

export async function learningStudent(req: Request): Promise<Student> {
    const student = studentLearningToken(req.headers.authorization);
    checkEnabled(student.instituteId);
    return student;
}
