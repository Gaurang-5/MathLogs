// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LearningLibrary from './LearningLibrary';
import StudentResources from './StudentResources';
import { api } from '../utils/api';
import { studentRequest, teacherSearch } from '../features/learning-library/api';

vi.mock('../components/Layout', () => ({ default: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock('../utils/api', () => ({ api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() }, API_URL: '/api' }));
vi.mock('../features/learning-library/api', async importOriginal => ({
    ...await importOriginal<typeof import('../features/learning-library/api')>(),
    teacherSearch: vi.fn(), studentRequest: vi.fn(),
}));

const item = {
    id: 'resource', contextId: 'context', kind: 'NOTE', title: 'Fictional lesson',
    description: '', language: 'en', chapter: 'Functions', exercise: '2.1', question: '4', concept: 'Roots',
    audience: 'STAFF', version: 2, currentRevision: 1, publishedRevision: null, processing: 'READY',
    warning: null, videoPlatformId: null, startSeconds: null, endSeconds: null,
    grade: '10', board: 'Fictional board', subject: 'Mathematics', academicYear: '2026', textbook: 'Fictional text', edition: '1',
} as const;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubEnv('VITE_LEARNING_LIBRARY_ENABLED', 'true');
    vi.stubEnv('VITE_LEARNING_RETRIEVAL_ENABLED', 'false');
    vi.stubEnv('VITE_LEARNING_YOUTUBE_ENABLED', 'false');
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
});
afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetAllMocks();
});

const button = (label: string) => [...container.querySelectorAll('button')].find(el => el.textContent?.trim() === label)!;

it('teacher publication requires batch selection and explicit review, and supplies the current version', async () => {
    vi.mocked(teacherSearch).mockResolvedValue({ items: [item], nextCursor: null });
    vi.mocked(api.get).mockImplementation(async (endpoint: string) => endpoint.endsWith('/options')
        ? { contexts: [{ ...item, id: 'context' }], canPublishInstitute: false, batches: [{ id: 'batch', name: 'Fictional group' }], usedBytes: 0, quotaBytes: 100 }
        : { ...item, segments: [], inlineText: 'Fictional draft', batchIds: [], publishable: true });
    vi.mocked(api.post).mockResolvedValue({ id: item.id, version: 3 });
    await act(async () => root.render(<LearningLibrary />));
    const itemButton = [...container.querySelectorAll<HTMLButtonElement>('button')].find(el => el.textContent?.includes(item.title))!;
    await act(async () => itemButton.click());
    const select = container.querySelector('select')!;
    await act(async () => {
        select.value = 'BATCH';
        select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(button('Publish current revision').disabled).toBe(true);
    const checks = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    await act(async () => checks[0].click());
    await act(async () => button('Publish current revision').click());
    expect(api.post).not.toHaveBeenCalled();
    await act(async () => checks[1].click());
    await act(async () => button('Publish current revision').click());
    expect(api.post).toHaveBeenCalledWith('/intelligence/v1/resources/resource/publish',
        { audience: 'BATCH', batchIds: ['batch'], reviewed: true }, { headers: { 'If-Match': '"2"' } });
});

it('the student portal renders independently authorized content as literal text', async () => {
    vi.mocked(studentRequest).mockImplementation(async path => path.startsWith('/search')
        ? { items: [item], nextCursor: null }
        : { ...item, inlineText: '<img src=x onerror=alert(1)>', segments: [] });
    await act(async () => root.render(<MemoryRouter initialEntries={['/fixture/student/resources']}>
        <Routes><Route path="/:instituteSlug/student/resources" element={<StudentResources />} /></Routes>
    </MemoryRouter>));
    const itemButton = [...container.querySelectorAll<HTMLButtonElement>('button')].find(el => el.textContent?.includes(item.title))!;
    await act(async () => itemButton.click());
    expect(studentRequest).toHaveBeenCalledWith('/resources/resource', 'fixture');
    expect(container.querySelector('article')?.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(container.querySelector('article img')).toBeNull();
});

it('opens the synthetic imports workflow and starts a mapping draft without copying the provider title', async () => {
    vi.stubEnv('VITE_LEARNING_YOUTUBE_ENABLED', 'true');
    vi.mocked(teacherSearch).mockResolvedValue({ items: [], nextCursor: null });
    vi.mocked(api.get).mockImplementation(async (path: string) => {
        if (path.endsWith('/options')) return { contexts: [{ ...item, id: 'context' }], canPublishInstitute: true, batches: [], usedBytes: 0, quotaBytes: 100 };
        if (path.endsWith('/channels')) return [{ id: 'channel', label: 'Fictional institute channel', displayTitle: 'Display channel',
            authority: 'ADMIN_ATTESTED', state: 'CONNECTED', job: null }];
        return { videos: [{ id: 'import', label: 'Provider title only', description: 'Provider description only', available: true, durationSeconds: 120 }],
            playlists: [{ id: 'playlist', displayTitle: 'Provider playlist' }], nextOffset: null };
    });
    await act(async () => root.render(<LearningLibrary />));
    await act(async () => button('YouTube channels').click());
    expect(container.textContent).toContain('Register channel');
    const channel = [...container.querySelectorAll('select')].find(element => element.options[0].text === 'Select a channel')!;
    await act(async () => {
        channel.value = 'channel';
        channel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(container.textContent).toContain('Provider playlist');
    await act(async () => button('Preview').click());
    expect(container.textContent).toContain('Provider description only');
    expect(container.querySelector('iframe')).toBeNull();
    await act(async () => button('Map to syllabus').click());
    expect(container.textContent).toContain('Linked to the synchronized video');
    expect(container.textContent).not.toContain('Provider title only');
    expect(container.textContent).not.toContain('Provider description only');
    expect(api.post).not.toHaveBeenCalled();
});

it('student fixtures show separate display metadata and never create an outbound video link', async () => {
    vi.stubEnv('VITE_LEARNING_YOUTUBE_ENABLED', 'true');
    vi.mocked(studentRequest).mockImplementation(async path => {
        if (path === '/contexts') return [{ ...item, id: 'context' }];
        if (path.startsWith('/search')) return { items: [{ ...item, kind: 'VIDEO' }], nextCursor: null };
        return { ...item, kind: 'VIDEO', videoManaged: true, videoCanEmbed: false, videoDisplayTitle: 'Fixture display title',
            videoDurationSeconds: 170, startSeconds: 20, endSeconds: 40, segments: [] };
    });
    await act(async () => root.render(<MemoryRouter initialEntries={['/fixture/student/resources']}>
        <Routes><Route path="/:instituteSlug/student/resources" element={<StudentResources />} /></Routes>
    </MemoryRouter>));
    expect(container.textContent).toContain('Syllabus and edition');
    const lecture = [...container.querySelectorAll('button')].find(element => element.textContent?.includes(item.title))!;
    await act(async () => lecture.click());
    expect(container.textContent).toContain('Fixture display title');
    expect(container.textContent).toContain('Teacher-verified cue');
    expect(container.querySelector('iframe, a[href*="youtube"]')).toBeNull();
});

it('the approved player projection loads the official iframe only after explicit action', async () => {
    const { default: VideoPlayback } = await import('../features/learning-library/VideoPlayback');
    await act(async () => root.render(<VideoPlayback video={{ title: 'Approved example', videoManaged: true, videoCanEmbed: true,
        videoPlatformId: 'abcdefghijk', startSeconds: 15, endSeconds: 60 }} />));
    expect(container.querySelector('iframe')).toBeNull();
    await act(async () => button('Load YouTube player').click());
    const iframe = container.querySelector('iframe')!;
    expect(iframe.getAttribute('src')).toBe('https://www.youtube-nocookie.com/embed/abcdefghijk?start=15&end=60');
    expect(iframe.getAttribute('referrerpolicy')).toBe('strict-origin-when-cross-origin');
    await act(async () => root.render(<VideoPlayback video={{ title: 'Invalid ID', videoCanEmbed: true, videoPlatformId: 'not/a/video',
        startSeconds: null, endSeconds: null }} />));
    expect(container.querySelector('iframe, a[href*="youtube"]')).toBeNull();
});

it('student question search renders an ambiguity choice, then a scoped citation with its teacher-checked cue', async () => {
    vi.stubEnv('VITE_LEARNING_RETRIEVAL_ENABLED', 'true');
    const context = { ...item, id: 'context' };
    vi.mocked(studentRequest).mockImplementation(async (path, _slug, input) => {
        if (path.startsWith('/search')) return { items: [], nextCursor: null };
        if (path === '/educational-search' && !input?.contextId) {
            return { status: 'AMBIGUOUS', items: [], choices: [{ context, chapter: '8', exercise: '13.2' }] };
        }
        return { status: 'FOUND', choices: [], items: [{ ...item, kind: 'ANNOTATION', context, chapter: '8', exercise: '13.2', question: '5',
            evidence: { excerpt: '<img src=x onerror=alert(1)>', page: 7 }, media: { timing: { startSeconds: 0, endSeconds: 30 } } }] };
    });
    await act(async () => root.render(<MemoryRouter initialEntries={['/fixture/student/resources']}>
        <Routes><Route path="/:instituteSlug/student/resources" element={<StudentResources />} /></Routes>
    </MemoryRouter>));
    const input = container.querySelector<HTMLInputElement>('#learning-question')!;
    const question = 'Ex 13.2 Q5 ka solution batao';
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, question);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => input.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(studentRequest).toHaveBeenCalledWith('/educational-search', 'fixture', { query: question, contextId: undefined });
    expect(container.textContent).toContain('More than one match fits.');
    const choice = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Exercise 13.2'))!;
    await act(async () => choice.click());
    expect(studentRequest).toHaveBeenCalledWith('/educational-search', 'fixture', { query: question, contextId: 'context', location: { chapter: '8', exercise: '13.2' } });
    expect(container.textContent).toContain('Source page 7');
    expect(container.textContent).toContain('0:00–0:30');
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(container.querySelector('img, iframe')).toBeNull();
});

it('fixture Copilot clears evidence on a new request, renders literal sources and resets history', async () => {
    vi.stubEnv('VITE_LEARNING_RETRIEVAL_ENABLED', 'true');
    vi.stubEnv('VITE_COPILOT_FIXTURE_ENABLED', 'true');
    vi.mocked(studentRequest).mockImplementation(async (path, _slug, input) => {
        if (path.startsWith('/search')) return { items: [], nextCursor: null };
        if (input?.conversationId) throw new Error('Access ended');
        return { status: 'FOUND', conversationId: 'test-conversation', groups: [{ tool: 'searchVideos', status: 'FOUND',
            choices: [], items: [{ ...item, revisionId: 'revision', context: item, evidence: { excerpt: '<img src=x>', page: 3 },
                media: { timing: { startSeconds: 0, endSeconds: 24 } } }] }] };
    });
    await act(async () => root.render(<MemoryRouter initialEntries={['/fixture/student/resources']}>
        <Routes><Route path="/:instituteSlug/student/resources" element={<StudentResources />} /></Routes></MemoryRouter>));
    const field = container.querySelector<HTMLInputElement>('#copilot-query')!;
    async function send(query: string) {
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field,query);
            field.dispatchEvent(new Event('input',{bubbles:true}));
        });
        await act(async () => field.form?.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
    }
    await send('Show a lecture');
    expect(container.textContent).toContain('Teacher-verified cue · 0–24 seconds');
    expect(container.textContent).toContain('<img src=x>');
    expect(container.querySelector('img, iframe')).toBeNull();
    await send('Now question 5');
    expect(container.textContent).toContain('Check your session');
    expect(container.textContent).not.toContain('<img src=x>');
    expect(container.querySelector('[aria-label="Recent questions"]')).toBeNull();
    await act(async () => button('Reset conversation').click());
    expect(field.value).toBe('');
});
