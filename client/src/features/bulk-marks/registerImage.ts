import { REGISTER, findRegisterAnchors, rectifyRegister, registerCells, registerQuality } from './registerLayout';

function canvasOf(width: number, height: number) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Image controls are unavailable in this browser.');
    return { canvas, ctx };
}

export async function loadRegisterPhoto(file: File) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 12 * 1024 * 1024) {
        throw new Error('Choose a JPEG, PNG, or WebP image under 12 MB.');
    }
    const bitmap = await createImageBitmap(file);
    try {
        if (Math.min(bitmap.width, bitmap.height) < 550 || bitmap.width * bitmap.height > 42_000_000) {
            throw new Error('Retake the photo with the full page in frame at a resolution between 550 pixels and 42 megapixels.');
        }
        const scale = Math.min(1, 1650 / Math.max(bitmap.width, bitmap.height));
        const { canvas, ctx } = canvasOf(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        return { preview: canvas.toDataURL('image/jpeg', 0.86), raster: ctx.getImageData(0, 0, canvas.width, canvas.height) };
    } finally {
        bitmap.close();
    }
}

type Detector = { detect(input: HTMLCanvasElement): Promise<{ rawValue: string }[]> };
const detectorConstructor = () => (globalThis as typeof globalThis & { TextDetector?: new () => Detector }).TextDetector;

export async function readRegisterPhoto(
    raster: ImageData, points?: Array<{ x: number; y: number }>, includeNames = true,
) {
    const anchors = points ?? findRegisterAnchors(raster);
    if (!anchors) return null;
    const page = rectifyRegister(raster, anchors);
    const warning = registerQuality(page);
    const normalized = canvasOf(page.width, page.height);
    normalized.ctx.putImageData(new ImageData(page.data, page.width, page.height), 0, 0);

    const { stripWidth, cellHeight, rows } = REGISTER;
    const strip = canvasOf(stripWidth, cellHeight * rows);
    strip.ctx.fillStyle = 'white';
    strip.ctx.fillRect(0, 0, stripWidth, cellHeight * rows);
    const DetectorClass = detectorConstructor();
    let detector: Detector | undefined;
    if (includeNames && !warning && DetectorClass) {
        try { detector = new DetectorClass(); } catch { /* Device recognition is optional. */ }
    }
    let nameOcrAvailable = Boolean(detector);
    const nameDeadline = performance.now() + 4500;
    const identity = [];
    for (let row = 1; row <= rows; row++) {
        const cells = registerCells(row);
        const { x, y, width, height } = cells.score;
        const drawWidth = Math.round(width * 40 / height);
        strip.ctx.drawImage(normalized.canvas, x, y, width, height, (stripWidth - drawWidth) / 2,
            (row - 1) * cellHeight + 4, drawWidth, 40);
        const read = async (cell: typeof cells.name) => {
            if (!detector) return '';
            const remaining = nameDeadline - performance.now();
            if (remaining <= 0) {
                nameOcrAvailable = false;
                detector = undefined;
                return '';
            }
            const { canvas, ctx } = canvasOf(cell.width * 2, cell.height * 2);
            ctx.drawImage(normalized.canvas, cell.x, cell.y, cell.width, cell.height, 0, 0, canvas.width, canvas.height);
            let timeout: ReturnType<typeof setTimeout> | undefined;
            try {
                const results = await Promise.race([
                    detector.detect(canvas),
                    new Promise<never>((_resolve, reject) => {
                        timeout = setTimeout(() => reject(new Error('Local recognition timed out.')), Math.min(2000, remaining));
                    }),
                ]);
                return results.map(result => result.rawValue).join(' ').trim().slice(0, 100);
            } catch {
                nameOcrAvailable = false;
                detector = undefined;
                return '';
            } finally {
                clearTimeout(timeout);
            }
        };
        identity.push({ name: await read(cells.name), identifier: await read(cells.identifier) });
    }
    return {
        page: normalized.canvas.toDataURL('image/jpeg', 0.86),
        scoreStrip: strip.canvas.toDataURL('image/png'),
        warning,
        identity,
        nameOcrAvailable,
    };
}

export function printableRegister(exam: { name: string; className: string | null; maxMarks: number }) {
    const { width, height, anchors, top, bottom, rows, numberLeft, nameLeft, idLeft, scoreLeft, right } = REGISTER;
    const { canvas, ctx } = canvasOf(width, height);
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = 'black';
    for (const [x, y, size] of anchors) ctx.fillRect(x - size / 2, y - size / 2, size, size);
    ctx.font = 'bold 34px system-ui';
    ctx.fillText('MathLogs marks register', numberLeft, 123, right - numberLeft);
    ctx.font = '23px system-ui';
    ctx.fillText(exam.name, numberLeft, 166, right - numberLeft);
    ctx.font = '18px system-ui';
    ctx.fillText(`Class / batch  ${exam.className || '________________'}     Maximum marks  ${exam.maxMarks}`, numberLeft, 205, right - numberLeft);
    ctx.font = 'bold 17px system-ui';
    for (const [x, label] of [[numberLeft, 'Row'], [nameLeft, 'Student name'], [idLeft, 'Roll / student ID'], [scoreLeft, 'Marks']] as const) {
        ctx.fillText(label, x + 8, top - 15);
    }
    ctx.strokeStyle = '#424242';
    ctx.lineWidth = 1.25;
    for (const x of [numberLeft, nameLeft, idLeft, scoreLeft, right]) {
        ctx.beginPath();
        ctx.moveTo(x, top - 39);
        ctx.lineTo(x, bottom);
        ctx.stroke();
    }
    ctx.font = '17px system-ui';
    ctx.fillText('MathLogs register v1 · Photograph all four markers', numberLeft, 1050, right - numberLeft);
    const rowHeight = (bottom - top) / rows;
    for (let row = 0; row <= rows; row++) {
        const y = top + row * rowHeight;
        ctx.beginPath();
        ctx.moveTo(numberLeft, y);
        ctx.lineTo(right, y);
        ctx.stroke();
        if (row < rows) ctx.fillText(String(row + 1), numberLeft + 19, y + 43);
    }
    ctx.beginPath();
    ctx.moveTo(numberLeft, top - 39);
    ctx.lineTo(right, top - 39);
    ctx.stroke();
    return canvas.toDataURL('image/png');
}
