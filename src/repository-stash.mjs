import { requireValue } from './errors.mjs';
import { conflicted } from './git-status.mjs';
import { runGit } from './git.mjs';
import { branchName } from './repository-branches.mjs';
import { lstat, mkdtemp, rm, rmdir, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const stashFields = {
    'stash-staged': ['message'],
    'stash-unstaged': ['message', 'includeUntracked'],
    'stash-apply': ['target', 'oid', 'restoreIndex'],
    'stash-pop': ['target', 'oid', 'restoreIndex'],
    'stash-drop': ['target', 'oid'],
    'stash-branch': ['target', 'oid', 'name']
};

export async function readStashes(checkout) {
    const list = () => runGit(checkout, ['stash', 'list', '--format=%H%x00%gd%x00%gs%x00%P%x00%an%x00%aI%x00'], 4 * 1024 * 1024);
    const output = await list().catch(error => {
        // Removing the last entry can delete the ref while Git is reading it.
        if (!error.message.includes("bad revision 'refs/stash'")) throw error;
        return list();
    });
    const fields = output.split('\0');
    const stashes = [];
    for (let index = 0; index + 6 < fields.length; index += 6) {
        const [oid, name, subject, parents, author, date] = fields.slice(index, index + 6);
        stashes.push({ oid: oid.trimStart(), name, subject, base: parents.split(' ')[0], author, date });
    }
    return stashes;
}

export async function planStash(input, snapshot, revisionId) {
    const { action, target, oid, name, message = '', includeUntracked = false, restoreIndex = false } = input;
    const { checkout, head, changes, stashes } = snapshot;
    const args = ['-c', 'submodule.recurse=false', '-c', 'rerere.enabled=false', 'stash'];
    requireValue(!snapshot.activeOperation && !changes.some(conflicted), 'Resolve the current Git operation or conflicts first.');
    if (action === 'stash-staged' || action === 'stash-unstaged') {
        requireValue(typeof includeUntracked === 'boolean' && typeof message === 'string'
            && message.length <= 12000 && !message.includes('\0'), 'Enter a valid stash message and options.');
        const staged = action === 'stash-staged';
        const unstaged = action === 'stash-unstaged';
        const eligible = changes.filter(({ index, worktree }) => index === '?' ? includeUntracked
            : staged ? index !== ' ' : worktree !== ' ');
        requireValue(head.oid && eligible.length,
            'No eligible changes to stash, or the repository has no initial commit.');
        const label = message.trim();
        if (unstaged && changes.some(({ index }) => index !== '?' && index !== ' ')) {
            return { stashEffect: 'save', unstagedStash: { message: label || 'Unstaged Changes',
                tracked: eligible.filter(change => change.index !== '?').map(change => change.path),
                untracked: eligible.filter(change => change.index === '?').map(change => change.path) } };
        }
        return { args: [...args, 'push', ...(staged ? ['--staged'] : []), ...(includeUntracked ? ['--include-untracked'] : []),
            ...(label ? ['-m', label] : [])], stashEffect: 'save' };
    }

    return planSavedStash(snapshot, { action, target, oid, name, restoreIndex }, revisionId, args);
}

export async function saveUnstagedStash(checkout, { message, tracked, untracked }, assertFresh) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'workbench-stash-index-'));
    const indexFile = path.join(directory, 'index');
    const run = (args, options) => runGit(checkout, args, undefined, 120000, options);
    const isolated = (args, input) => run(args, { env: { GIT_INDEX_FILE: indexFile }, input });
    const oid = async result => (await result).trim();
    const commit = (tree, parents, subject) => oid(run(['commit-tree', tree,
        ...parents.flatMap(parent => ['-p', parent]), '-F', '-'], { input: subject }));
    const paths = files => `${files.join('\0')}\0`;
    const pathspec = ['--pathspec-from-file=-', '--pathspec-file-nul'];
    try {
        // Use the saved index as the base so the stash diff excludes staged edits.
        const indexTree = await oid(run(['write-tree']));
        const head = await oid(run(['rev-parse', 'HEAD']));
        const base = await commit(indexTree, [head], 'Workbench unstaged stash base');
        const index = await commit(indexTree, [base], 'Workbench unstaged stash index');
        await isolated(['read-tree', indexTree]);
        if (tracked.length) await isolated(['add', '-u', ...pathspec], paths(tracked));
        const tree = await oid(isolated(['write-tree']));
        const parents = [base, index];
        if (untracked.length) {
            await isolated(['read-tree', '--empty']);
            await isolated(['add', ...pathspec], paths(untracked));
            const untrackedTree = await oid(isolated(['write-tree']));
            const entries = (await run(['ls-tree', '-rz', untrackedTree])).split('\0').filter(Boolean);
            requireValue(entries.length === untracked.length && entries.every(entry => /^\d+ blob /.test(entry)),
                'Could not capture the selected untracked files. Nested repositories are not supported.');
            parents.push(await commit(untrackedTree, [], 'Workbench stash untracked files'));
        }
        const entry = await commit(tree, parents, message);
        await assertFresh();
        await run(['stash', 'store', '-m', message, entry]);
        if (tracked.length) await run(['restore', '--worktree', ...pathspec], { input: paths(tracked) });
        for (const file of untracked) {
            let parent = checkout;
            for (const part of file.split('/').slice(0, -1)) {
                parent = path.join(parent, part);
                requireValue((await lstat(parent)).isDirectory(), `Stash saved, but the directory for ${file} changed.`);
            }
            await unlink(path.join(checkout, file));
        }
    } finally {
        await rm(indexFile, { force: true });
        await rm(`${indexFile}.lock`, { force: true });
        await rmdir(directory);
    }
}

async function planSavedStash({ checkout, stashes, refs }, { action, target, oid, name, restoreIndex }, revisionId, args) {
    revisionId(oid);
    const index = stashes.findIndex(stash => stash.name === target && stash.oid === oid);
    requireValue(index >= 0 && target === `stash@{${index}}`, 'The selected stash changed. Refresh and retry.', 'STALE_REPOSITORY');
    requireValue(typeof restoreIndex === 'boolean', 'Select a valid restore-index option.');
    const exact = `${checkout}: ${target} (${oid})`;
    const restore = [...args, 'apply', restoreIndex ? '--index' : '--no-index', oid];
    if (action === 'stash-apply') {
        return { args: restore, stashEffect: 'keep' };
    }
    if (action === 'stash-branch') {
        await branchName(checkout, name);
        requireValue(!refs.some(ref => ref.name === `refs/heads/${name}`), 'That branch already exists.');
        const base = revisionId((await runGit(checkout, ['rev-parse', `${oid}^1`])).trim());
        return { args: ['switch', '--no-recurse-submodules', '--no-overwrite-ignore', '-c', name, base],
            stashRestore: [...args, 'apply', '--index', oid], stashDrop: [...args, 'drop', target], stashEffect: index,
            confirmation: `${exact}: Create and check out ${name} at the stash base, restore the index and files, and remove the saved stash on success?` };
    }
    const pop = action === 'stash-pop';
    return { args: pop ? restore : [...args, 'drop', target], ...(pop && { stashDrop: [...args, 'drop', target] }), stashEffect: index,
        confirmation: `${exact}: ${pop ? 'Restore the changes and remove the saved stash on success' : 'Remove the saved stash without restoring it'}?` };
}

export async function verifyStash(checkout, before, effect) {
    const after = await readStashes(checkout);
    const entries = list => list.map(({ oid, subject }) => [oid, subject]);
    const expected = entries(before);
    if (typeof effect === 'number') expected.splice(effect, 1);
    if (effect === 'save') requireValue(after.length === before.length + 1, 'Git did not create the expected stash entry.');
    requireValue(JSON.stringify(entries(effect === 'save' ? after.slice(1) : after)) === JSON.stringify(expected),
        'The stash list does not match the expected result. Inspect the checkout and stash list before retrying.');
}
