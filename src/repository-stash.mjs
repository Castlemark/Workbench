import { requireValue } from './errors.mjs';
import { conflicted } from './git-status.mjs';
import { runGit } from './git.mjs';
import { branchName } from './repository-branches.mjs';

export const stashFields = {
    'stash-save': ['message', 'includeUntracked'],
    'stash-apply': ['target', 'oid', 'restoreIndex'],
    'stash-pop': ['target', 'oid', 'restoreIndex'],
    'stash-drop': ['target', 'oid'],
    'stash-branch': ['target', 'oid', 'name']
};

export async function readStashes(checkout) {
    const list = () => runGit(checkout, ['stash', 'list', '--format=%H%x00%gd%x00%gs%x00'], 4 * 1024 * 1024);
    const output = await list().catch(error => {
        // Removing the last entry can delete the ref while Git is reading it.
        if (!error.message.includes("bad revision 'refs/stash'")) throw error;
        return list();
    });
    const fields = output.split('\0');
    const stashes = [];
    for (let index = 0; index + 3 < fields.length; index += 3) {
        stashes.push({ oid: fields[index].trimStart(), name: fields[index + 1], subject: fields[index + 2] });
    }
    return stashes;
}

export async function planStash(input, snapshot, revisionId) {
    const { action, target, oid, name, message = '', includeUntracked = false, restoreIndex = false } = input;
    const { checkout, head, changes, stashes } = snapshot;
    const args = ['-c', 'submodule.recurse=false', '-c', 'rerere.enabled=false', 'stash'];
    requireValue(!snapshot.activeOperation && !changes.some(conflicted), 'Resolve the current Git operation or conflicts first.');
    if (action === 'stash-save') {
        requireValue(typeof includeUntracked === 'boolean' && typeof message === 'string'
            && message.length <= 12000 && !message.includes('\0'), 'Enter a valid stash message and options.');
        requireValue(head.oid && changes.some(change => includeUntracked || change.index !== '?'),
            'No eligible changes to stash, or the repository has no initial commit.');
        return { args: [...args, 'push', ...(includeUntracked ? ['--include-untracked'] : []),
            ...(message.trim() ? ['-m', message.trim()] : [])], stashEffect: 'save' };
    }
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
        requireValue(!snapshot.refs.some(ref => ref.name === `refs/heads/${name}`), 'That branch already exists.');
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
