import { useEffect, useState } from 'react';

export function PinnedQuizVisual({ path, token, alt }: { path: string; token: string; alt: string }) {
    const [image, setImage] = useState<{ path: string; url: string } | null>(null);
    const [failedPath, setFailedPath] = useState<string | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        let url: string | undefined;
        void fetch(path, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: 'no-store' })
            .then(response => {
                if (!response.ok || !['image/png', 'image/webp', 'image/svg+xml'].includes(response.headers.get('Content-Type')?.split(';')[0] ?? '')) {
                    throw new Error('Unavailable visual');
                }
                return response.blob();
            })
            .then(blob => {
                if (controller.signal.aborted) return;
                url = URL.createObjectURL(blob);
                setImage({ path, url });
            })
            .catch(() => { if (!controller.signal.aborted) setFailedPath(path); });
        return () => {
            controller.abort();
            if (url) URL.revokeObjectURL(url);
        };
    }, [path, token]);

    if (image?.path === path) return <img src={image.url} alt={alt} className="max-h-64 w-auto object-contain" />;
    if (failedPath === path) return <p role="status">This question’s diagram is unavailable. Reopen the attempt or contact your teacher.</p>;
    return <p role="status">Loading diagram…</p>;
}
