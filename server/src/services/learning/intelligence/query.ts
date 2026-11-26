const hindiDigits = '०१२३४५६७८९';
const hindiOrdinals: Record<string, string> = {
    पहला: '1', प्रथम: '1', दूसरा: '2', तीसरा: '3', चौथा: '4', पाँचवाँ: '5', पांचवां: '5', पाँचवां: '5', पांचवाँ: '5',
    छठा: '6', सातवाँ: '7', आठवाँ: '8', नौवाँ: '9', दसवाँ: '10',
};

export function normalizeQuery(value: string) {
    return value.normalize('NFKC').replace(/[०-९]/gu, digit => String(hindiDigits.indexOf(digit)))
        .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu, '')
        .toLowerCase().trim().replace(/\s+/gu, ' ');
}

const aliases = {
    Mathematics: ['mathematics', 'maths', 'math', 'गणित', 'ganit'],
    Physics: ['physics', 'भौतिकी', 'bhautiki'],
    Chemistry: ['chemistry', 'रसायन', 'rasayan'],
    Biology: ['biology', 'जीवविज्ञान', 'jeev vigyan'],
    English: ['english', 'अंग्रेज़ी', 'angrezi'],
};
const concepts: Record<string, string[]> = {
    'integration by parts': ['integration by parts', 'parts method', 'खंडशः समाकलन', 'khandshah samakalan', 'product rule in reverse'],
    'quadratic equations': ['quadratic equations', 'quadratic equation', 'द्विघात समीकरण', 'dvighat samikaran', 'discriminent', 'discriminant'],
    "newton's second law": ["newton's second law", 'newton second law', 'न्यूटन का दूसरा नियम', 'newton ka dusra niyam'],
    'differentiation': ['differentiation', 'derivative', 'अवकलन', 'avkalan'],
    'linear equations': ['linear equations', 'linear equation', 'रैखिक समीकरण', 'raikhik samikaran'],
    'buoyancy': ['buoyancy', 'उत्प्लावन', 'utplavan', 'buoyant force'],
    'convex lenses': ['convex lenses', 'convex lens', 'convax lens', 'उत्तल लेंस', 'uttal lens'],
    'molar concentration': ['molarity', 'molar concentration', 'मोलर सांद्रता'],
};
const textSymbol = /[\p{L}\p{M}\p{N}]/u;
function hasPhrase(text: string, phrase: string) {
    let index = text.indexOf(phrase);
    while (index >= 0) {
        if (!textSymbol.test(text[index - 1] ?? '') && !textSymbol.test(text[index + phrase.length] ?? '')) return true;
        index = text.indexOf(phrase, index + 1);
    }
    return false;
}

const stop = new Set(('show find give tell about explain why how can could would where when which what does do did that this these those one ' +
    'the from into through under very to of in on for i me my a an and or is are was were can be has have it here with need help same ' +
    'if will should without after before there between its get then make takes take part practice question questions solution exercise notes chapter class grade edition version answer video lecture pdf file document timestamp point seconds ' +
    'batao bata dikhao chahiye karo karu karna mein me pe ko ka ki ke hai hain nahi hua ho se kya kyu kaise par wala wali ek aur wala wale itna ' +
    'क्या कौन किस कैसे क्यों में पर का की के से को और या है हैं हुआ हो पहले बाद एक दो लिए हो रहा रहे कौनसा कौनसी तो यह वह उस इससे मैंने दिखाओ बताओ प्रश्न सवाल अध्याय अभ्यास संस्करण वीडियो नोट्स उदाहरण बिना मुझे कृपया').split(/\s+/u));

function words(text: string) {
    return [...new Set((text.match(/\p{L}[\p{L}\p{M}\p{N}]*/gu) ?? []).filter(word => word.length >= 2 && !stop.has(word)))];
}

type ResourceType = 'video' | 'pdf' | 'notes' | 'practice';
type Intent = 'question' | 'exercise' | 'practice' | 'explain' | 'browse';
type Language = 'en' | 'hi' | 'hinglish';
type Entities = Partial<Record<'subject' | 'grade' | 'board' | 'textbook' | 'edition' | 'chapter' | 'exercise' | 'question' | 'concept', string>>;

export type EducationalQuery = {
    text: string; language: Language; intent: Intent; resourceType?: ResourceType;
    explicit: Entities; inferred: Pick<Entities, 'concept'>; conflicts: (keyof Entities)[];
    terms: string[]; expansionTerms: string[]; numbered: boolean;
};

const rules: Partial<Record<keyof Entities, RegExp>> = {
    grade: /(?:\bclass|\bgrade|कक्षा)\s*[-:#]?\s*(\d{1,2})(?!\d)/gu,
    chapter: /(?:\bchapter|\bch\.?|\bpaath|अध्याय|पाठ)\s*[-:#]?\s*(\d+(?:\.\d+)*)(?!\d|\.\d)/gu,
    exercise: /(?:\bexercise|\bex\.?|\babhyas|अभ्यास)\s*[-:#]?\s*(\d+(?:\.\d+)*)(?!\d|\.\d)/gu,
    question: /(?:\bquestion(?:\s+(?:number|no\.?))?|\bq\.?|\bsawa?al|प्रश्न|सवाल)\s*[-:#]?\s*(\d+(?:\s*\([a-z]\)|[a-z]\b)?)(?!\d)/gu,
    edition: /(?:\bedition|\bversion|संस्करण)\s*[-:#]?\s*["“]?(\d{1,4}|first|second|third)\b/gu,
    textbook: /(?:\btextbook|\bbook|पाठ्यपुस्तक)\s*[:=]?\s*["“]([^"”]{1,100})["”]/gu,
    board: /(?:\bboard|बोर्ड)\s*[:=]?\s*["“]([^"”]{1,100})["”]/gu,
};
const reverseEdition = /\b(\d{4}|first|second|third)\s+(?:edition|version)\b/gu;
const reverseQuestion = /(?:^|\s)(\d+(?:st|nd|rd|th)|पहला|प्रथम|दूसरा|तीसरा|चौथा|पाँचवाँ|पांचवां|पाँचवां|पांचवाँ|छठा|सातवाँ|आठवाँ|नौवाँ|दसवाँ)\s+(?:question|sawa?al|सवाल|प्रश्न)/gu;
const editionOrdinals: Record<string, string> = { first: '1', second: '2', third: '3' };

export function understandEducationalQuery(input: string): EducationalQuery {
    const text = normalizeQuery(input);
    const hasHindi = /\p{Script=Devanagari}/u.test(text);
    const hasLatin = /[a-z]{2,}/u.test(text.replace(/\b(?:q|ex|ch)\b/gu, ''));
    const romanHindi = /\b(?:kaise|batao|dikhao|chahiye|kyu|kya|sawa?al|w[a-z]+la|dono|pehli|karu|karke|nikalein|jaata|rahi|ka|mein|hai|pe|wali)\b/u;
    const language = hasHindi ? (hasLatin ? 'hinglish' : 'hi') : romanHindi.test(text) ? 'hinglish' : 'en';
    const explicit: Entities = {};
    const conflicts: (keyof Entities)[] = [];
    let remaining = text;
    for (const [key, rule] of Object.entries(rules) as [keyof Entities, RegExp][]) {
        const matches = [...text.matchAll(rule)].map(match => match[1].trim().replace(/\s+(?=\()/gu, ''));
        remaining = remaining.replace(rule, ' ');
        if (key === 'edition') {
            matches.push(...[...text.matchAll(reverseEdition)].map(match => match[1]));
            remaining = remaining.replace(reverseEdition, ' ');
        }
        if (key === 'question') {
            matches.push(...[...text.matchAll(reverseQuestion)].map(match => hindiOrdinals[match[1]] ?? match[1].replace(/(?:st|nd|rd|th)$/u, '')));
            remaining = remaining.replace(reverseQuestion, ' ');
        }
        const values = [...new Set(matches.map(value => key === 'edition' ? editionOrdinals[value] ?? value : value))];
        if (values.length === 1) explicit[key] = values[0];
        else if (values.length > 1) conflicts.push(key);
    }
    const subjects = Object.entries(aliases).filter(([, names]) => names.some(name => hasPhrase(text, name)));
    if (subjects.length === 1) explicit.subject = subjects[0][0].toLowerCase();
    else if (subjects.length > 1) conflicts.push('subject');
    const officialBoard = /\b(cbse|icse|isc|ncert|state board)\b/u.exec(text)?.[1];
    if (!explicit.board && officialBoard) explicit.board = officialBoard;
    for (const [, names] of subjects) for (const name of names) remaining = remaining.split(name).join(' ');

    const conceptEntry = Object.entries(concepts).find(([, names]) => names.some(name => hasPhrase(remaining, name)));
    const resourceType = /\b(video|lecture|clip|recording|timestamp)\b|वीडियो|लेक्चर/u.test(text) ? 'video'
        : /\b(pdf|handout)\b|पीडीएफ/u.test(text) ? 'pdf'
        : /\b(notes?|summary)\b|नोट्स/u.test(text) ? 'notes'
        : /\b(practi[cs]e|worksheet|mock problems?)\b|अभ्यास\s+प्रश्न/u.test(text) ? 'practice' : undefined;
    const intent: Intent = explicit.question ? 'question' : explicit.exercise ? 'exercise' : resourceType === 'practice' ? 'practice'
        : /why|how|explain|क्यों|कैसे|kaise|kyu/u.test(text) ? 'explain' : 'browse';
    const marked = Boolean(explicit.exercise || explicit.question || conflicts.includes('exercise') || conflicts.includes('question'));
    const terms = words(remaining).slice(0, 16);
    const expansionTerms = conceptEntry ? words(conceptEntry[1].join(' ')).filter(word => !terms.includes(word)).slice(0, 16) : [];
    return { text, language, intent, resourceType, explicit, inferred: conceptEntry ? { concept: conceptEntry[0] } : {},
        conflicts, terms, expansionTerms, numbered: marked };
}
