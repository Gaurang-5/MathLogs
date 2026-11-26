import { API_URL, api } from '../../utils/api';

export const educationalSearchEnabled = () => import.meta.env.VITE_LEARNING_RETRIEVAL_ENABLED === 'true';
export const youtubeLibraryEnabled = () => import.meta.env.VITE_LEARNING_YOUTUBE_ENABLED === 'true';
export const teacherLibrary = '/intelligence/v1';
const studentLibrary = '/student-portal/intelligence/v1';
export const kinds = ['PDF', 'IMAGE', 'TEXT', 'NOTE', 'QUIZ_QUESTION', 'VIDEO', 'TRANSCRIPT', 'ANNOTATION'] as const;
export type Kind = (typeof kinds)[number];
export type Audience = 'STAFF' | 'BATCH' | 'INSTITUTE';
export type Context = { id: string; board: string; grade: string; academicYear: string; subject: string; textbook: string; edition: string };
export const kindLabels: Record<Kind, string> = {
    PDF: 'PDF', IMAGE: 'Image', TEXT: 'Text file', NOTE: 'Note', QUIZ_QUESTION: 'Quiz question reference',
    VIDEO: 'YouTube reference', TRANSCRIPT: 'Teacher transcript', ANNOTATION: 'Lecture annotation',
};
export const audienceLabels: Record<Audience, string> = {
    STAFF: 'Staff only', BATCH: 'Selected batches', INSTITUTE: 'Enrolled students',
};
export const processingLabels = { PENDING: 'Processing', READY: 'Ready', REVIEW: 'Visual review needed', FAILED: 'Processing failed' };
export type Resource = Context & {
    contextId: string; kind: Kind; title: string; description: string; language: string; chapter: string; exercise: string;
    question: string; concept: string; audience: Audience; version: number; currentRevision: number; publishedRevision: number | null;
    playlistLabel?: string; videoManaged?: boolean; videoDisplayTitle?: string | null; videoDurationSeconds?: number | null; videoCanEmbed?: boolean;
    processing: keyof typeof processingLabels; warning: string | null; videoPlatformId: string | null; startSeconds: number | null; endSeconds: number | null;
};
export type Detail = Resource & {
    inlineText: string | null; hasFile: boolean; permissionRef?: string; source?: string; searchable?: boolean; publishable?: boolean;
    managedVideoId?: string | null;
    batchIds?: string[]; segments: Array<{ page: number | null; text?: string; needsReview: boolean }>;
    quizQuestion?: { questionText: string };
};
export type SearchResult = { items: Resource[]; nextCursor: string | null };
export type Options = {
    contexts: Context[]; batches: Array<{ id: string; name: string }>; canPublishInstitute: boolean;
    usedBytes: number; quotaBytes: number;
};
export type Revision = {
    contextId: string; title: string; description: string; language: string; chapter: string; exercise: string; question: string;
    concept: string; permissionRef: string; source: string; searchable: boolean; publishable: boolean;
    playlistLabel?: string; managedVideoId?: string; checkedTiming?: boolean;
    body?: string; videoPlatformId?: string; startSeconds?: number; endSeconds?: number;
};
export type Search = { q: string; contextId: string; grade: string; subject: string; chapter: string; exercise: string; question: string; concept: string; playlist: string };
export const emptySearch: Search = { q: '', contextId: '', grade: '', subject: '', chapter: '', exercise: '', question: '', concept: '', playlist: '' };
export const emptyRevision: Revision = {
    contextId: '', title: '', description: '', language: 'en', chapter: '', exercise: '', question: '', concept: '',
    permissionRef: '', source: 'INSTITUTE_CREATED', searchable: false, publishable: false,
};

export const versionHeader = (version: number) => ({ 'If-Match': `"${version}"` });

export function searchQuery(filters: Search, cursor?: string | null) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value.trim()) query.set(key, value.trim());
    if (cursor) query.set('cursor', cursor);
    return query.toString();
}

export function teacherSearch(filters: Search, cursor?: string | null) {
    return api.get<SearchResult>(`${teacherLibrary}/search?${searchQuery(filters, cursor)}`);
}

export function studentAuth(slug: string) {
    const token = localStorage.getItem(`student_token_${slug}`);
    return token ? `Bearer ${token}` : '';
}

export async function studentRequest<T>(path: string, slug: string, input?: { query: string; conversationId?: string; contextId?: string; location?: { chapter: string; exercise: string } }): Promise<T> {
    const response = await fetch(`${API_URL}${studentLibrary}${path}`, {
        headers: { Authorization: studentAuth(slug), ...(input ? { 'Content-Type': 'application/json' } : {}) }, cache: 'no-store',
        ...(input ? { method: 'POST', body: JSON.stringify(input) } : {}),
    });
    if (!response.ok) {
        if (response.status === 401) throw new Error('Sign in again to access resources.');
        if (response.status === 404) throw new Error('This library or resource is unavailable.');
        const details = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(details?.error ?? 'Could not load resources.');
    }
    return response.json() as Promise<T>;
}

export async function downloadLearningFile(id: string, kind: Kind, slug?: string) {
    const endpoint = slug ? studentLibrary : teacherLibrary;
    const authorization = slug ? studentAuth(slug) : `Bearer ${localStorage.getItem('token') ?? ''}`;
    const result = await fetch(`${API_URL}${endpoint}/resources/${encodeURIComponent(id)}/file`, {
        headers: { Authorization: authorization }, cache: 'no-store',
    });
    if (!result.ok) throw new Error('The file is unavailable.');
    const extension = kind === 'PDF' ? '.pdf' : kind === 'TEXT' ? '.txt'
        : result.headers.get('Content-Disposition')?.includes('.jpg') ? '.jpg' : '.png';
    const url = URL.createObjectURL(await result.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = `mathlogs-resource${extension}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
