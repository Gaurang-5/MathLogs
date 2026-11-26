const { parentPort, workerData } = require('node:worker_threads');
const { dirname, join, sep } = require('node:path');

async function extract() {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({
        data: workerData.bytes,
        stopAtErrors: true,
        isEvalSupported: false,
        enableXfa: false,
        useWasm: false,
        useSystemFonts: false,
        disableFontFace: true,
        standardFontDataUrl: join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + sep,
        maxImageSize: 8000000,
    });
    try {
        const document = await task.promise;
        if (!document.numPages || document.numPages > 80) throw new Error('Page limit');
        const pages = [];
        let characters = 0;
        for (let number = 1; number <= document.numPages; number++) {
            const page = await document.getPage(number);
            const content = workerData.includeText ? await page.getTextContent() : undefined;
            const text = content?.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('') ?? '';
            characters += text.length;
            if (characters > 200000) throw new Error('Text limit');
            pages.push({ page: number, text });
            page.cleanup();
        }
        const { info } = await document.getMetadata();
        return { pages, metadata: { pages: document.numPages, embeddedTitle: typeof info.Title === 'string' ? info.Title.slice(0, 160) : undefined } };
    } finally {
        await task.destroy();
    }
}

extract().then(data => parentPort.postMessage(data)).catch(() => parentPort.postMessage(null));
