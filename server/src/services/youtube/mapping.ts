const digitMap = '०१२३४५६७८९';
const markers = {
    grade: /(?:\bclass|कक्षा)\s*[-:#.]?\s*(\d{1,2})(?!\d)/giu,
    chapter: /(?:\bchapter|अध्याय)\s*[-:#.]?\s*(\d+(?:\.\d+)*)(?![\d.])/giu,
    exercise: /(?:\bexercise|\bex|अभ्यास)\s*[-:#.]?\s*(\d+(?:\.\d+)*)(?![\d.])/giu,
    question: /(?:\bquestion|\bq|प्रश्न)\s*[-:#.]?\s*(\d+(?:\([a-z]\))?)(?!\d)/giu,
} as const;

export function suggestCurriculum(text: string) {
    const source = normalizeExerciseKey(text);
    const values: Partial<Record<keyof typeof markers, string>> = {};
    const ambiguous: Array<keyof typeof markers> = [];
    for (const key of Object.keys(markers) as (keyof typeof markers)[]) {
        const matches = [...new Set([...source.matchAll(markers[key])].map(match => match[1].toLowerCase()))];
        if (matches.length === 1) values[key] = matches[0];
        else if (matches.length > 1) ambiguous.push(key);
    }
    return { values, ambiguous };
}

function normalizeExerciseKey(value: string) {
    return value.normalize('NFKC').replace(/[०-९]/g, digit => String(digitMap.indexOf(digit)));
}
