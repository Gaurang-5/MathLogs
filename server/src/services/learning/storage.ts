import { getR2ObjectStorage } from '../../utils/r2ObjectStorage';
import { LibraryError } from './contract';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

export interface LearningStorage {
    put(key: string, bytes: Buffer, mime: string): Promise<void>;
    get(key: string): Promise<Buffer | null>;
    delete(key: string): Promise<void>;
}

export function libraryStorage(): LearningStorage {
    const local = process.env.LEARNING_LOCAL_STORAGE_DIR?.trim();
    if (local && process.env.NODE_ENV !== 'production' && isAbsolute(local)) {
        const path = (key: string) => {
            if (!/^learning\/[a-f\d]{24}\/[a-f\d-]{36}$/.test(key)) throw new Error('Invalid library object key');
            return join(local, key);
        };
        return {
            async put(key, body) {
                const destination = path(key);
                await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
                await writeFile(destination, body, { mode: 0o600, flag: 'wx' });
            },
            async get(key) {
                try { return await readFile(path(key)); }
                catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
            },
            async delete(key) {
                try { await unlink(path(key)); }
                catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
            },
        };
    }
    const bucket = process.env.LEARNING_PRIVATE_BUCKET?.trim();
    if (!bucket) throw new LibraryError(503, 'Private library storage is unavailable.');
    let store;
    try { store = getR2ObjectStorage(); }
    catch { throw new LibraryError(503, 'Private library storage is unavailable.'); }
    return {
        put: (key, bytes, mime) => store.putObject({ bucket, key, body: bytes, contentType: mime, signal: AbortSignal.timeout(10_000) }),
        get: key => store.getObject(bucket, key, AbortSignal.timeout(10_000)),
        delete: key => store.deleteObject(bucket, key, AbortSignal.timeout(10_000)),
    };
}
