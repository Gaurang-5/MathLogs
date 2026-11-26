import assert from 'node:assert/strict';
import test from 'node:test';
import { understandEducationalQuery } from '../src/services/learning/intelligence/query';
import { educationalSearchInput } from '../src/services/learning/intelligence/service';

test('English, Hindi and Hinglish preserve hard identifiers and label inferred concepts separately', () => {
    const queries = [
        ['Exercise 13.2 Question 5', 'en'],
        ['Ex 13.2 Q5 ka solution batao', 'hinglish'],
        ['अभ्यास १३.२ का पाँचवाँ सवाल।', 'hi'],
    ] as const;
    for (const [raw, language] of queries) {
        const plan = understandEducationalQuery(raw);
        assert.equal(plan.language, language);
        assert.equal(plan.explicit.exercise, '13.2');
        assert.equal(plan.explicit.question, '5');
        assert.equal(plan.intent, 'question');
    }
    assert.equal(understandEducationalQuery('Exercise 13.10.').explicit.exercise, '13.10');
    assert.equal(understandEducationalQuery('Exercise 13.1.').explicit.exercise, '13.1');
    assert.equal(understandEducationalQuery('Give me practice questions on quadratic equations').intent, 'practice');
    const note = understandEducationalQuery("Find notes explaining Newton's second law");
    assert.equal(note.resourceType, 'notes');
    assert.equal(note.inferred.concept, "newton's second law");
    assert.equal(note.explicit.concept, undefined);
});

test('curriculum qualifiers and conflicting locations are explicit, and malformed queries are rejected', () => {
    const result = understandEducationalQuery('Textbook "Math Reader", edition 2024, board "Fixture Board", Class 10 Mathematics, Q5 (b) ex-13.10');
    assert.deepEqual(result.explicit, { textbook: 'math reader', edition: '2024', board: 'fixture board',
        grade: '10', subject: 'mathematics', question: '5(b)', exercise: '13.10' });
    assert.deepEqual(understandEducationalQuery('Find Ex 13.10 or Ex 13.1').conflicts, ['exercise']);
    for (const input of [{}, { query: '   ' }, { query: 'a'.repeat(281) }, { query: 'hi\u0000' },
        { query: 'hello', instituteId: 'wrong' }, { query: 'hello', contextId: 'bad' }, { query: 'hello', limit: 500 }]) {
        assert.equal(educationalSearchInput.safeParse(input).success, false);
    }
});
