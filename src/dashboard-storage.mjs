import { lstat, mkdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { WorkbenchError, requireValue } from './errors.mjs';

export function createDashboardStorage(file, { format, validate, migrate, lockWaitMs }) {
    const boardLock = `${file}.lock`;
    const deliveryLock = id => `${file}.delivery-${createHash('sha256').update(id).digest('hex')}.lock`;
    const missing = error => {
        if (error.code !== 'ENOENT') throw error;
    };

    async function readSource() {
        try {
            return await readFile(file, 'utf8');
        } catch (error) {
            if (error.code === 'ENOENT') return null;
            throw new WorkbenchError('STORAGE_ERROR', `Cannot read dashboard: ${error.message}`);
        }
    }

    async function read() {
        const contents = await readSource();
        if (contents === null) return { format, version: 2, revision: 0, items: [] };
        try {
            return migrate(validate(JSON.parse(contents)));
        } catch (error) {
            if (error instanceof WorkbenchError) throw error;
            throw new WorkbenchError('CORRUPT_STATE', `Invalid dashboard JSON: ${error.message}. The artifact has not been overwritten.`);
        }
    }

    async function locked(operation, lock = boardLock) {
        let acquired = false;
        try {
            await mkdir(path.dirname(file), { recursive: true });
            const deadline = Date.now() + lockWaitMs;
            while (!acquired) {
                try {
                    await mkdir(lock);
                    acquired = true;
                } catch (error) {
                    if (error.code !== 'EEXIST') throw error;
                    if (Date.now() >= deadline) {
                        throw new WorkbenchError('STORAGE_BUSY', 'Another dashboard is writing. Refresh and retry. If a provider crashed, see the README for lock recovery.');
                    }
                    await new Promise(resolve => setTimeout(resolve, 25 + Math.random() * 50));
                }
            }
            return await operation();
        } catch (error) {
            if (error instanceof WorkbenchError) throw error;
            throw new WorkbenchError('STORAGE_ERROR', `Dashboard storage failed: ${error.message}`);
        } finally {
            if (acquired) await rmdir(lock);
        }
    }

    async function write(state) {
        validate(state);
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
            await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { flag: 'wx' });
            await rename(temporary, file);
        } finally {
            await unlink(temporary).catch(missing);
        }
    }

    async function initialize() {
        let current;
        try {
            current = JSON.parse(await readSource());
        } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
        }
        if (current?.format !== format || current.version !== 2) await locked(async () => write(await read()));
    }

    return {
        read, initialize, locked,
        deliver: (id, operation) => locked(operation, deliveryLock(id)),
        async requireNotDelivering(id) {
            requireValue(!await lstat(deliveryLock(id)).catch(missing),
                'Skill delivery owns this work item. Wait for it to finish, or see the README for lock recovery.', 'STORAGE_BUSY');
        },
        async commit(state) {
            state.revision += 1;
            await write(state);
        }
    };
}
