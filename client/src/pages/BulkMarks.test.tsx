// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import BulkMarks from './BulkMarks';
import { api } from '../utils/api';

vi.mock('../components/Layout', () => ({ default: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock('../utils/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
const testReview = {
    exam: { id: 'exam', name: 'Fixture exam', className: '10', maxMarks: 20 },
    review: 'fixture-review',
    scoreOcrEnabled: false,
    roster: [{ id: 'student', name: 'Fixture Student', identifier: 'FIX-1', batches: ['Fixture Batch'], priorScore: 0, snapshot: 'fixture-snapshot' }],
};
let container: HTMLDivElement;
let root: Root;

async function mount() {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubEnv('VITE_BULK_MARKS_ENABLED', 'true');
    vi.mocked(api.get).mockResolvedValue(testReview);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root.render(<MemoryRouter initialEntries={['/tests/exam/bulk-marks']}>
        <Routes><Route path="/tests/:id/bulk-marks" element={<BulkMarks />} /></Routes>
    </MemoryRouter>));
}

afterEach(async () => {
    if (root) await act(async () => root.unmount());
    container?.remove();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
});

const button = (label: string) => [...container.querySelectorAll('button')].find(element => element.textContent === label)!;

it('requires a roster selection, an explicit zero-score overwrite and final approval before POST', async () => {
    await mount();
    const [student] = container.querySelectorAll('select');
    const inputs = container.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]');
    expect(student.value).toBe('');
    expect(button('Review import').disabled).toBe(true);
    await act(async () => {
        student.value = 'student';
        student.dispatchEvent(new Event('change', { bubbles: true }));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(inputs[0], '7.5');
        inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
    });
    const checkboxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes[1].disabled).toBe(true);
    await act(async () => checkboxes[0].click());
    await act(async () => checkboxes[1].click());
    expect(api.post).not.toHaveBeenCalled();
    await act(async () => button('Review import').click());
    expect(api.post).not.toHaveBeenCalled();

    vi.mocked(api.post).mockResolvedValue({ results: [{ row: 1, status: 'saved' }] });
    await act(async () => button('Confirm and import 1 row').click());
    expect(api.post).toHaveBeenCalledWith('/tests/exam/bulk-marks/commit', {
        review: 'fixture-review', confirmed: true,
        rows: [{ row: 1, studentId: 'student', score: 7.5, snapshot: 'fixture-snapshot', overwrite: true }],
    }, { timeoutMs: 28_000 });
    expect(container.textContent).toContain('1 of 1 selected marks saved.');
});
