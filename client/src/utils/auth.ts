export interface TokenPayload {
    role?: string;
    studentId?: string;
    instituteId?: string;
    sessionPurpose?: string;
    sid?: string;
    exp?: number;
}

export function readTokenPayload(token: string | null): TokenPayload | null {
    if (!token) return null;

    const parts = token.split('.');
    if (parts.length < 2) return null;

    try {
        return JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as TokenPayload;
    } catch {
        return null;
    }
}
