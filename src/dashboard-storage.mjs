import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { WorkbenchError, requireValue } from './errors.mjs';
import { replaceFileAtomically } from './atomic-file.mjs';

const host = createHash('sha256').update(hostname()).digest('hex');
const ownerPattern = /^([a-f0-9]{64})-([1-9]\d*)-[a-f0-9-]{36}$/;
const deliveryLockRecovery = 'If the lock was left behind, close all Workbench instances using this dashboard and follow the lock recovery instructions in the User Guide.';

function exitedLocally(name) {
    const owner = ownerPattern.exec(name);
    if (owner?.[1] !== host) return false;
    const pid = Number(owner[2]);
    if (pid > 0x7fffffff) return false;
    try {
        process.kill(pid, 0);
    } catch (error) {
        if (error.code === 'ESRCH') return true;
        if (error.code !== 'EPERM') throw error;
    }
    return false;
}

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

    async function acquireOwned(lock, prepared) {
        try {
            await rename(prepared, lock);
            return true;
        } catch (error) {
            if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
            const entries = await readdir(lock).catch(missing);
            if (entries?.length === 1 && exitedLocally(entries[0])) {
                await unlink(path.join(lock, entries[0])).catch(missing);
                entries.pop();
            }
            if (entries?.length === 0) {
                // A new owner is always published with its marker; rmdir cannot remove it.
                await rmdir(lock).catch(error => {
                    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
                });
            }
            return false;
        }
    }

    async function locked(operation, lock = boardLock, owned = false) {
        let acquired = false;
        let prepared;
        let owner;
        try {
            await mkdir(path.dirname(file), { recursive: true });
            if (owned) {
                prepared = await mkdtemp(`${lock}.pending-`);
                owner = `${host}-${process.pid}-${randomUUID()}`;
                await writeFile(path.join(prepared, owner), '', { flag: 'wx' });
            }
            const deadline = Date.now() + lockWaitMs;
            while (!acquired) {
                try {
                    if (owned) acquired = await acquireOwned(lock, prepared);
                    else {
                        await mkdir(lock);
                        acquired = true;
                    }
                } catch (error) {
                    if (error.code !== 'EEXIST') throw error;
                }
                if (!acquired) {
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
            if (owned && prepared) {
                const directory = acquired ? lock : prepared;
                await unlink(path.join(directory, owner)).catch(missing);
                await rmdir(directory).catch(error => {
                    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
                });
            } else if (acquired) {
                await rmdir(lock).catch(cause => {
                    if (lock === boardLock) throw cause;
                    throw Object.assign(new WorkbenchError('STORAGE_ERROR',
                        `Could not release the work item's delivery lock: ${cause.message}. ${deliveryLockRecovery}`), { cause });
                });
            }
        }
    }

    async function write(state, onSaved, expectedContents) {
        validate(state);
        const contents = `${JSON.stringify(state, null, 2)}\n`;
        try {
            await replaceFileAtomically(file, contents, { expectedContents });
        } catch (error) {
            if (error.code === 'FILE_CHANGED') {
                throw new WorkbenchError('STALE_STATE', 'Dashboard state changed during creation. Refresh and retry.');
            }
            throw error;
        }
        onSaved?.();
        return contents;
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
        deliverFreestyle: (id, operation) => locked(operation, `${deliveryLock(id)}.owned`, true),
        async requireNotDelivering(id) {
            requireValue(!await lstat(deliveryLock(id)).catch(missing),
                `A delivery lock blocks this work item. If another operation is active, wait for it to finish. ${deliveryLockRecovery}`, 'STORAGE_BUSY');
        },
        async commit(state, onSaved, expectedContents) {
            state.revision += 1;
            return write(state, onSaved, expectedContents);
        }
    };
}
