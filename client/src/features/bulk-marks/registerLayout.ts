export const REGISTER = {
    width: 820, height: 1160, top: 278, bottom: 1008, rows: 10,
    numberLeft: 88, nameLeft: 155, idLeft: 445, scoreLeft: 610, right: 742,
    anchors: [[50, 50, 36], [770, 50, 28], [770, 1110, 22], [50, 1110, 16]] as const,
    stripWidth: 288, cellHeight: 48,
};

type Point = { x: number; y: number };
type Raster = { data: Uint8ClampedArray; width: number; height: number };

export function registerCells(row: number) {
    const { top, bottom, rows, nameLeft, idLeft, scoreLeft, right } = REGISTER;
    const height = (bottom - top) / rows;
    const y = top + (row - 1) * height + 7;
    const cell = (x: number, end: number) => ({ x: x + 6, y, width: end - x - 12, height: height - 14 });
    return { name: cell(nameLeft, idLeft), identifier: cell(idLeft, scoreLeft), score: cell(scoreLeft, right) };
}

function gray(data: Uint8ClampedArray, index: number) {
    return (data[index] * 3 + data[index + 1] * 6 + data[index + 2]) / 10;
}

export function findRegisterAnchors(image: Raster): Point[] | null {
    const { width, height, data } = image;
    const step = Math.max(1, Math.ceil(Math.max(width, height) / 530));
    const cols = Math.ceil(width / step);
    const rows = Math.ceil(height / step);
    const grid = new Uint8Array(cols * rows);
    for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) grid[y * cols + x] = Number(gray(data, (y * step * width + x * step) * 4) < 75);
    }
    const marks: Array<Point & { count: number }> = [];
    for (let index = 0; index < grid.length; index++) {
        if (!grid[index]) continue;
        grid[index] = 0;
        const queue = [index];
        let left = cols, right = 0, top = rows, bottom = 0;
        for (let i = 0; i < queue.length; i++) {
            const at = queue[i];
            const x = at % cols, y = Math.floor(at / cols);
            left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
            for (const next of [x > 0 ? at - 1 : -1, x + 1 < cols ? at + 1 : -1, at - cols, at + cols]) {
                if (grid[next]) {
                    grid[next] = 0;
                    queue.push(next);
                }
            }
        }
        const w = right - left + 1, h = bottom - top + 1;
        if (w < 5 || h < 5 || Math.max(w, h) > Math.min(cols, rows) / 8 || w / h < 0.58 || w / h > 1.72 ||
            queue.length / (w * h) < 0.62) continue;
        marks.push({ x: (left + right) * step / 2, y: (top + bottom) * step / 2, count: queue.length });
    }
    const selected = marks.sort((a, b) => b.count - a.count).slice(0, 4);
    if (selected.length !== 4 || selected.some((mark, index) => index > 0 && selected[index - 1].count < mark.count * 1.12)) return null;
    const directions = selected.map((point, i) => {
        const b = selected[(i + 1) % 4], c = selected[(i + 2) % 4];
        return (b.x - point.x) * (c.y - b.y) - (b.y - point.y) * (c.x - b.x);
    });
    return directions.every(value => value > width * height / 8) ? selected : null;
}

/** Project a unit rectangle to any convex quadrilateral in consistent corner order. */
function quadProjection([a, b, c, d]: Point[]) {
    const sx = a.x - b.x + c.x - d.x, sy = a.y - b.y + c.y - d.y;
    const ax = b.x - c.x, bx = d.x - c.x, ay = b.y - c.y, by = d.y - c.y;
    const det = ax * by - bx * ay;
    if (Math.abs(det) < 1) throw new Error('Select the four page markers in order.');
    const g = (sx * by - bx * sy) / det, h = (ax * sy - sx * ay) / det;
    const xx = b.x - a.x + g * b.x, xy = d.x - a.x + h * d.x;
    const yx = b.y - a.y + g * b.y, yy = d.y - a.y + h * d.y;
    return (u: number, v: number): Point => {
        const den = g * u + h * v + 1;
        return { x: (xx * u + xy * v + a.x) / den, y: (yx * u + yy * v + a.y) / den };
    };
}

export function rectifyRegister(source: Raster, points: Point[]) {
    if (points.length !== 4 || !points.every((point, index) => {
        const next = points[(index + 1) % 4], end = points[(index + 2) % 4];
        return (next.x - point.x) * (end.y - next.y) - (next.y - point.y) * (end.x - next.x) > source.width * source.height / 14;
    })) throw new Error('Select the four separate template markers in clockwise order.');
    const { width, height } = REGISTER;
    const buffer = new Uint8ClampedArray(width * height * 4).fill(255);
    const project = quadProjection(points);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const point = project((x - 50) / 720, (y - 50) / 1060);
            const px = Math.round(point.x), py = Math.round(point.y);
            if (px < 0 || py < 0 || px >= source.width || py >= source.height) continue;
            const from = (py * source.width + px) * 4, to = (y * width + x) * 4;
            buffer[to] = source.data[from];
            buffer[to + 1] = source.data[from + 1];
            buffer[to + 2] = source.data[from + 2];
        }
    }
    return { data: buffer, width, height };
}

export function registerQuality(image: Raster) {
    let bright = 0, edges = 0, count = 0;
    for (let y = 50; y < image.height - 50; y += 4) {
        for (let x = 50; x < image.width - 50; x += 4) {
            const pixel = (y * image.width + x) * 4;
            const value = gray(image.data, pixel);
            bright += value;
            edges += Math.abs(gray(image.data, pixel + 4) - value);
            count++;
        }
    }
    if (!count || bright / count < 105 || edges / count < 0.65) return 'The page looks dark or blurred. Retake it for OCR or enter scores from the preview.';
    const verticalBorders = [REGISTER.nameLeft, REGISTER.idLeft, REGISTER.scoreLeft, REGISTER.right];
    for (const border of verticalBorders) {
        let hits = 0, samples = 0;
        for (let y = REGISTER.top + 12; y < REGISTER.bottom - 12; y += 7) {
            let found = false;
            for (let offset = -5; offset <= 5; offset++) {
                if (gray(image.data, (y * image.width + border + offset) * 4) < 145) found = true;
            }
            if (found) hits++;
            samples++;
        }
        if (hits < samples * 0.65) return 'The register columns could not be verified. Retake the photo or review it manually.';
    }
    return '';
}
