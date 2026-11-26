export type MatchStudent = { id: string; name: string; identifier: string | null };

export function normalizeRegisterName(value: string): string {
    return value.normalize('NFKD').toLowerCase().replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
        .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

function normalizeIdentifier(value: string) {
    return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

export function editDistance(a: string, b: string) {
    const left = Array.from(a);
    const right = Array.from(b);
    let previous = right.map((_, index) => index + 1);
    previous.unshift(0);
    for (const [i, letter] of left.entries()) {
        const current = [i + 1];
        for (const [j, other] of right.entries()) {
            current.push(Math.min(current[j] + 1, previous[j + 1] + 1, previous[j] + (letter === other ? 0 : 1)));
        }
        previous = current;
    }
    return previous[right.length];
}

type Evidence = 'Identifier matches' | 'Exact name' | 'Same name tokens' | 'Similar spelling' | 'Shared name tokens';
export type RankedStudent<T> = { student: T; evidence: Evidence[]; rank: number };

export function rankRegisterStudents<T extends MatchStudent>(name: string, identifier: string, roster: T[]) {
    const query = normalizeRegisterName(name);
    const key = normalizeIdentifier(identifier);
    if (!query && !key) return { candidates: [] as RankedStudent<T>[], suggested: null as T | null, ambiguous: false };
    const queryTokens = query.split(' ');
    const candidates = roster.flatMap(student => {
        const target = normalizeRegisterName(student.name);
        const tokens = target.split(' ');
        const evidence: Evidence[] = [];
        let rank = 0;
        if (key && student.identifier && normalizeIdentifier(student.identifier) === key) {
            evidence.push('Identifier matches');
            rank += 100;
        }
        if (query && target === query) {
            evidence.push('Exact name');
            rank += 40;
        } else if (query) {
            if ([...queryTokens].sort().join(' ') === [...tokens].sort().join(' ')) {
                evidence.push('Same name tokens');
                rank += 28;
            }
            const distanceLimit = Math.max(1, Math.floor(query.length / 4));
            const lengthDifference = Math.abs(Array.from(query).length - Array.from(target).length);
            const distance = lengthDifference > distanceLimit ? lengthDifference : editDistance(query, target);
            if (distance <= distanceLimit) {
                evidence.push('Similar spelling');
                rank += 16 - Math.min(distance, 10);
            }
            const matches = queryTokens.filter(token => tokens.some(part => part === token ||
                (Array.from(token).length === 1 && part.startsWith(token)))).length;
            if (matches) {
                evidence.push('Shared name tokens');
                rank += 10 * matches / Math.max(tokens.length, queryTokens.length);
            }
        }
        return rank ? [{ student, evidence, rank }] : [];
    }).sort((left, right) => right.rank - left.rank || left.student.id.localeCompare(right.student.id));
    const [first, second] = candidates;
    const hasIdentifier = first?.evidence.includes('Identifier matches');
    const conflictingName = Boolean(hasIdentifier && query && !first.evidence.includes('Exact name') &&
        candidates.some(candidate => candidate.evidence.includes('Exact name') && candidate !== first));
    const ambiguous = Boolean(conflictingName || (first && second && (
        first.rank - second.rank < 8 || (hasIdentifier && second.evidence.includes('Identifier matches'))
    )));
    const suggested = first && !ambiguous && (hasIdentifier || first.evidence.includes('Exact name')) ? first.student : null;
    return { suggested, candidates: candidates.slice(0, 5), ambiguous };
}
