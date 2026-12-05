import { randomUUID } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const windowsRenameDelays = [25, 50, 100, 200, 400];

async function replace(temporary, file, expectedContents) {
    for (let attempt = 0; ; attempt++) {
        try {
            if (expectedContents !== undefined) {
                const current = await readFile(file, 'utf8').catch(error => {
                    if (error.code === 'ENOENT') return null;
                    throw error;
                });
                if (current !== expectedContents) {
                    throw Object.assign(new Error(`${file} changed during replacement.`), { code: 'FILE_CHANGED' });
                }
            }
            await rename(temporary, file);
            return;
        } catch (error) {
            if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)
                || attempt >= windowsRenameDelays.length) throw error;
            await delay(windowsRenameDelays[attempt]);
        }
    }
}

export async function replaceFileAtomically(file, contents, { expectedContents } = {}) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    const handle = await open(temporary, 'wx');
    try {
        try {
            await handle.writeFile(contents);
        } finally {
            await handle.close();
        }
        await replace(temporary, file, expectedContents);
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
