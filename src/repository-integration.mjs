import { requireValue } from './errors.mjs';
import { runGit } from './git.mjs';
import { conflicted } from './git-status.mjs';
import { planRewrite, protectLocalFiles, rewriteFields } from './repository-rewrite.mjs';
import { planStash, stashFields } from './repository-stash.mjs';

export function mergeArgs(oid, mode, { noCommit = false, message } = {}) {
    return ['-c', 'rerere.enabled=false', '-c', 'submodule.recurse=false',
        'merge', '--no-edit', '--no-autostash', '--no-overwrite-ignore',
        ...(mode === 'no-fast-forward' ? ['--no-ff'] : mode === 'squash' ? ['--squash', '--ff'] : []),
        ...(noCommit ? ['--no-commit'] : []), ...(message === undefined ? [] : ['-m', message]), '--', oid];
}

export const integrationFields = {
    ...rewriteFields,
    ...stashFields,
    merge: ['target', 'oid', 'mode', 'noCommit', 'message'],
    'cherry-pick': ['target', 'oid', 'mainline', 'noCommit', 'recordOrigin'],
    revert: ['target', 'oid', 'mainline'],
    'continue-operation': ['message'],
    'abort-operation': [],
    'skip-operation': []
};

export function recoveryFor(snapshot) {
    const kind = snapshot.activeOperation;
    if (!['merge', 'cherry-pick', 'revert', 'rebase'].includes(kind)) return null;
    const hasConflicts = snapshot.changes.some(conflicted);
    return { actions: [...(hasConflicts ? [] : ['continue']), 'abort',
        ...(kind === 'merge' || kind === 'rebase' && !hasConflicts && !snapshot.recovery?.targets?.length ? [] : ['skip'])] };
}

export async function planIntegration(input, snapshot, commitId) {
    const { action, target, oid, mode = 'normal', noCommit = false, recordOrigin = false, mainline, message } = input;
    if (Object.hasOwn(rewriteFields, action)) return planRewrite(input, snapshot, commitId);
    if (Object.hasOwn(stashFields, action)) return planStash(input, snapshot, commitId);
    const { checkout, activeOperation, changes, head, refs } = snapshot;
    const validMessage = typeof message === 'string' && message.trim() && message.length <= 12000 && !message.includes('\0');
    requireValue(message === undefined || validMessage, 'Enter a nonempty message of at most 12,000 characters.');
    const confirm = text => `${checkout}: ${text}`;
    const safeGit = ['-c', 'rerere.enabled=false', '-c', 'submodule.recurse=false'];
    const recovery = /^(continue|abort|skip)-operation$/.exec(action)?.[1];
    if (recovery) {
        requireValue(recoveryFor(snapshot)?.actions.includes(recovery), 'This recovery action is not available. Resolve and stage conflicting files before continuing.');
        requireValue(message === undefined || recovery === 'continue' && activeOperation === 'merge',
            'Only a merge can use a custom recovery message.');
        const targets = snapshot.recovery?.targets?.join(', ');
        const protectedTrees = activeOperation === 'rebase' && recovery === 'abort' && snapshot.recovery.originalHead
            ? [snapshot.recovery.originalHead] : undefined;
        if (protectedTrees) await protectLocalFiles(checkout, protectedTrees);
        return {
            args: [...safeGit, ...(recovery === 'continue' && message !== undefined ? ['commit', '-m', message]
                : [activeOperation, `--${recovery}`])],
            noEditor: true,
            ...(protectedTrees && { protectedTrees }),
            ...(recovery !== 'continue' && { confirmation: confirm(
                `${recovery === 'abort' ? 'Abort' : 'Skip'} the active ${activeOperation}${targets ? ` (${targets})` : ''} on ${snapshot.recovery?.branch ?? head.branch ?? 'detached HEAD'}? Conflict-resolution changes may be lost.`) })
        };
    }
    requireValue(!activeOperation && head.oid && !changes.some(conflicted),
        'Finish the active Git operation and resolve conflicts before starting another.');
    commitId(oid);
    const branch = typeof target === 'string' && /^refs\/(heads|remotes)\//.test(target);
    requireValue(branch ? action === 'merge' && refs.some(ref => ref.name === target && ref.oid === oid && !ref.symbolicTarget)
        : target === oid, 'Select a current branch or commit.');
    const ancestry = await runGit(checkout, ['rev-list', '--parents', '-n', '1', oid], undefined, undefined,
        { env: { GIT_NO_LAZY_FETCH: '1' } });
    const [commit, ...parents] = ancestry.trim().split(' ');
    requireValue(commit === oid, 'Select an existing commit.');
    requireValue(typeof noCommit === 'boolean' && typeof recordOrigin === 'boolean', 'Select valid action options.');
    if (action === 'merge') {
        requireValue(['normal', 'no-fast-forward', 'squash'].includes(mode), 'Select a merge mode.');
        requireValue(mode !== 'squash' || !noCommit && message === undefined, 'Squash already stops without committing.');
        return { args: mergeArgs(oid, mode, { noCommit, message }) };
    }
    requireValue(parents.length > 1 ? Number.isInteger(mainline) && mainline >= 1 && mainline <= parents.length
        : mainline === undefined, 'Select a valid mainline parent for a merge commit.');
    return { args: [...safeGit, action, ...(action === 'revert' ? ['--no-edit'] : []),
        ...(mainline === undefined ? [] : ['-m', String(mainline)]),
        ...(noCommit ? ['--no-commit'] : []), ...(recordOrigin ? ['-x'] : []), '--', oid] };
}
