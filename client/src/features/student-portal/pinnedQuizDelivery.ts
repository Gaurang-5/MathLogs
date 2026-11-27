export const pinnedQuizDeliveryEnabled = import.meta.env.VITE_PINNED_QUIZ_DELIVERY === 'true';

export type PinnedReceipt = {
    id: string;
    attemptId: string;
    outcome: 'MANUAL' | 'DEADLINE';
    answerRevision: number;
    finalizedAt: string;
};

export type PinnedWriteVersion = { answerRevision: number; writerGeneration: number };
