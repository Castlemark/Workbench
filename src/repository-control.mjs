import { realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { runGit } from './git.mjs';
import { requireValue } from './errors.mjs';

export function createRepositoryControl(projectRoot) {
    return {
        async snapshot() {
            requireValue(projectRoot, 'Repository control needs an active project.', 'NOT_FOUND');
            const project = await realpath(projectRoot);
            let topLevel;
            try {
                topLevel = await runGit(project, ['rev-parse', '--show-toplevel']);
            } catch (error) {
                if (error.cause?.code === 'ENOENT') return { state: 'unavailable', reason: 'missing-git',
                    message: 'Git is not installed or is not available on PATH.' };
                if (error.cause?.code === 128 && /not a git repository/i.test(error.message)) {
                    return { state: 'unavailable', reason: 'not-repository',
                        message: 'The selected project is not inside a Git working copy.' };
                }
                throw error;
            }
            const checkout = await realpath(topLevel.replace(/\r?\n$/, ''));
            const [commonDirectory, gitDirectory] = await Promise.all([
                runGit(checkout, ['rev-parse', '--path-format=absolute', '--git-common-dir']).then(value => realpath(value.replace(/\r?\n$/, ''))),
                runGit(checkout, ['rev-parse', '--absolute-git-dir']).then(value => realpath(value.replace(/\r?\n$/, '')))
            ]);
            const status = await runGit(checkout, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=no']);
            const records = status.split('\0');
            const oid = records.find(record => record.startsWith('# branch.oid '))?.slice(13);
            const branchName = records.find(record => record.startsWith('# branch.head '))?.slice(14);
            requireValue(oid && branchName, 'Git did not return a readable HEAD state.');
            const head = { kind: oid === '(initial)' ? 'unborn' : branchName === '(detached)' ? 'detached' : 'branch',
                branch: branchName === '(detached)' ? null : branchName, oid: oid === '(initial)' ? null : oid };
            const [fileStatus, refStatus] = await Promise.all([
                runGit(checkout, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all']),
                runGit(checkout, ['for-each-ref', '--format=%(objectname) %(refname)'])
            ]);
            const changes = fileStatus.split('\0').filter(Boolean).map(record => ({
                index: record[0], worktree: record[1], path: record.slice(3)
            }));
            const refs = refStatus.trimEnd().split(/\r?\n/).filter(Boolean).map(record => ({
                oid: record.slice(0, record.indexOf(' ')), name: record.slice(record.indexOf(' ') + 1)
            }));
            const operations = [['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'],
                ['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']];
            let activeOperation = null;
            for (const [file, kind] of operations) {
                try {
                    await stat(path.join(gitDirectory, file));
                    activeOperation = kind;
                    break;
                } catch (error) {
                    if (error.code !== 'ENOENT') throw error;
                }
            }
            const snapshot = { state: 'available', checkout, commonDirectory, gitDirectory, head, changes, refs, activeOperation };
            return { ...snapshot, version: createHash('sha256').update(JSON.stringify(snapshot)).digest('hex') };
        }
    };
}
