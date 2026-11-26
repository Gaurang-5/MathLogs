import { describe, expect, it } from 'vitest';
import { editDistance, normalizeRegisterName, rankRegisterStudents } from './rosterMatching';

const roster = [
    { id: '1', name: 'Jón Bell', identifier: 'ML-001' },
    { id: '2', name: 'Jon Bell', identifier: 'ML-002' },
    { id: '3', name: 'Amina Vale', identifier: 'ML-003' },
    { id: '4', name: 'Amira Vale', identifier: 'ML-004' },
    { id: '5', name: 'मीरा सेन', identifier: 'ML-005' },
];

describe('roster suggestions', () => {
    it('normalizes accents, width, punctuation, Unicode script marks and case', () => {
        expect(normalizeRegisterName('  ＪÓN—BELL ')).toBe('jon bell');
        expect(normalizeRegisterName('मीरा सेन')).toBe('मीरा सेन');
        expect(editDistance('amira', 'amra')).toBe(1);
    });

    it('leaves duplicate names unresolved and supports a unique verified identifier', () => {
        expect(rankRegisterStudents('Jon Bell', '', roster)).toMatchObject({ suggested: null, ambiguous: true });
        expect(rankRegisterStudents('Jon Bell', 'ｍｌ００２', roster).suggested?.id).toBe('2');
        expect(rankRegisterStudents('Amira Vale', 'ML-003', roster)).toMatchObject({ suggested: null, ambiguous: true });
    });

    it('ranks spellings and initials for review without treating a fuzzy match as exact', () => {
        expect(rankRegisterStudents('Amna Vale', '', roster).candidates[0].student.id).toBe('3');
        expect(rankRegisterStudents('A. Vale', '', roster)).toMatchObject({ suggested: null, ambiguous: true });
        expect(rankRegisterStudents('Missing Person', '', roster).suggested).toBeNull();
        expect(rankRegisterStudents('मीरा सेन', '', roster).suggested?.id).toBe('5');
    });
});
