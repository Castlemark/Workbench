import { randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';

export async function replaceFileAtomically(file, contents) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    const handle = await open(temporary, 'wx');
    try {
        try {
            await handle.writeFile(contents);
        } finally {
            await handle.close();
        }
        await rename(temporary, file);
    } catch (error) {
        try {
            await unlink(temporary);
        } catch (cleanupError) {
            if (cleanupError.code !== 'ENOENT')
                throw new AggregateError([error, cleanupError], `${error.message} Temporary write cleanup failed: ${cleanupError.message}`);
        }
        throw error;
    }
}
