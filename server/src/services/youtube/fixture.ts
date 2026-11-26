import { fixtureEnabled } from './videoPolicy';
import { LibraryError } from '../learning/contract';
import { type ChannelVideo, type Page, YouTubeError, type YouTubeProvider } from './provider';

export const fixtureChannelId = (letter: string) => 'UC' + `MathLogsFixture${letter}`.padEnd(22, '0');
export const fixtureVideoId = (letter: string, index: number) => `MLF${letter}${index.toString().padStart(7, '0')}`;
const groups = ['A', 'B', 'C'];
const uploadsId = (letter: string) => `UUFixtureUploads${letter}`;
const playlistId = (letter: string) => `PLFixtureExercises${letter}`;
const paginate = <T>(items: T[], next?: string): Page<T> => {
    const start = next ? Number(next) : 0;
    if (!Number.isSafeInteger(start) || start < 0 || start > items.length) throw new YouTubeError('INVALID_RESPONSE');
    return { items: items.slice(start, start + 50), next: start + 50 < items.length ? String(start + 50) : undefined };
};

export function fixtureYouTube(version = 1): YouTubeProvider {
    const lookup = (id: string) => groups.find(group => fixtureChannelId(group) === id);
    const count = (group: string) => group === 'A' ? 132 : 14;
    function video(group: string, index: number): ChannelVideo {
        return { id: fixtureVideoId(group, index), channelId: fixtureChannelId(group),
            title: index % 3 === 0 ? `अध्याय 8 EX-13.10 Q${index} · Fixture ${group}`
                : `Class 10 Exercise 13.2 Question ${index} · Fixture ${group}${version > 1 && index === 2 ? ' revised' : ''}`,
            description: index % 7 ? `Display-only fixture description ${index}, revision ${version}` : '',
            durationSeconds: index % 11 ? 540 : null, publicVideo: index !== 125, embeddable: index !== 126,
            madeForKids: index === 128 ? true : false };
    }
    return {
        mode: 'FIXTURE',
        async channel(ref) {
            const group = ref.type === 'id' ? lookup(ref.value)
                : groups.find(letter => ref.value.toLowerCase().replace(/^@/, '') === `mathlogs-fixture-${letter.toLowerCase()}`);
            return group ? { id: fixtureChannelId(group), title: `Fictional YouTube channel ${group}`, uploadsId: uploadsId(group) } : null;
        },
        async playlists(id, next) {
            const group = lookup(id);
            if (!group) throw new YouTubeError('NOT_FOUND');
            return paginate([{ id: playlistId(group), title: `Fictional exercises ${group}` }], next);
        },
        async entries(playlist, next) {
            const group = groups.find(letter => [uploadsId(letter), playlistId(letter)].includes(playlist));
            if (!group) throw new YouTubeError('NOT_FOUND');
            const first = playlist === uploadsId(group) ? 1 : version === 1 ? 2 : 3;
            const end = playlist === uploadsId(group) ? count(group) + (version > 1 ? 1 : 0) : Math.min(count(group), 62);
            const ids = Array.from({ length: end - first + 1 }, (_, index) => fixtureVideoId(group, index + first))
                .filter(id => !(version > 1 && id === fixtureVideoId(group, 1)));
            if (playlist === playlistId(group)) ids.push(fixtureVideoId(group === 'A' ? 'B' : 'A', 4), ids[0]);
            return paginate(ids.map((id, position) => ({ id, position })), next);
        },
        async videos(ids) {
            return ids.flatMap(id => {
                const match = /^MLF([ABC])(\d{7})$/.exec(id);
                if (!match || Number(match[2]) === 127) return [];
                return [video(match[1], Number(match[2]))];
            });
        },
    };
}

export function configuredYouTube(env = process.env): YouTubeProvider {
    if (fixtureEnabled(env)) return fixtureYouTube();
    throw new LibraryError(404, 'The YouTube connector is unavailable.');
}
