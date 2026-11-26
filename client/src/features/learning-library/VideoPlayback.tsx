import { useState } from 'react';
import type { Resource } from './api';

function youtubeEmbedUrl(id: string, start?: number | null, end?: number | null) {
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return;
    const url = new URL(`https://www.youtube-nocookie.com/embed/${id}`);
    if (typeof start === 'number' && Number.isInteger(start) && start >= 0 && typeof end === 'number' && Number.isInteger(end) && end > start) {
        url.searchParams.set('start', String(start));
        url.searchParams.set('end', String(end));
    }
    return url.toString();
}

export default function VideoPlayback({ video }: { video: Pick<Resource, 'title' | 'videoPlatformId' | 'videoManaged' | 'videoDisplayTitle' | 'videoDurationSeconds' | 'videoCanEmbed' | 'startSeconds' | 'endSeconds'> }) {
    const [playing, setPlaying] = useState(false);
    if (video.videoManaged && !video.videoCanEmbed) return <div className="space-y-1 text-sm">
        {video.videoDisplayTitle ? <>
            <p>Your institute provides the lesson title and curriculum mapping.</p>
            <p>YouTube display data (synthetic) · {video.videoDisplayTitle}
                {video.videoDurationSeconds != null ? ` · ${video.videoDurationSeconds} seconds` : ''}</p>
            {video.startSeconds != null && <p>Teacher-verified cue · ${video.startSeconds}–${video.endSeconds} seconds</p>}
            <p>Sample video preview. Playback is disabled for fixtures.</p>
        </> : <p>This video is currently unavailable.</p>}
    </div>;
    const id = video.videoPlatformId;
    if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
    const embedUrl = video.videoCanEmbed ? youtubeEmbedUrl(id, video.startSeconds, video.endSeconds) : undefined;
    return <div className="space-y-2">
        {embedUrl && (playing
            ? <iframe title={`YouTube player for ${video.title}`} src={embedUrl} className="aspect-video min-h-[200px] w-full min-w-[200px]"
                referrerPolicy="strict-origin-when-cross-origin" allow="encrypted-media; picture-in-picture" allowFullScreen />
            : <button type="button" className="min-h-11 underline" onClick={() => setPlaying(true)}>Load YouTube player</button>)}
        <a className="inline-flex min-h-11 items-center text-sm underline" target="_blank" rel="noreferrer"
            href={`https://www.youtube.com/watch?v=${id}${video.startSeconds != null ? `&t=${video.startSeconds}s` : ''}`}>Watch on YouTube</a>
    </div>;
}
