import { requireValue } from './errors.mjs';
import { runGit } from './git.mjs';

export const rewriteFields = {
    'reset-history': ['target', 'oid', 'mode'],
    rebase: ['target', 'oid', 'ignoreDate', 'steps'],
    'rebase-preview': ['target', 'oid'],
    'drop-commit': ['target', 'oid']
};

const modes = {
    soft: 'Keep the index and working files unchanged.',
    mixed: 'Replace the index with the target; keep working files unchanged.',
    hard: 'Replace the index and tracked working files with the target, discarding tracked edits.'
};
const git = (root, args) => runGit(root, args, undefined, undefined, { env: { GIT_NO_LAZY_FETCH: '1' } });
const safe = ['-c', 'rerere.enabled=false', '-c', 'submodule.recurse=false'];

export async function protectLocalFiles(root, trees) {
    const untracked = (await git(root, ['ls-files', '--others', '-z'])).split('\0').filter(Boolean);
    if (!untracked.length) return;
    const fold = value => process.platform === 'win32' || process.platform === 'darwin' ? value.toLowerCase() : value;
    const localFiles = new Set(untracked.map(file => fold(file.replace(/\/$/, ''))));
    const directories = new Set();
    for (const file of localFiles) {
        for (let i = file.indexOf('/'); i !== -1; i = file.indexOf('/', i + 1)) directories.add(file.slice(0, i));
    }
    for (const tree of new Set(trees)) {
        const files = (await git(root, ['ls-tree', '-rz', '--name-only', tree])).split('\0').filter(Boolean);
        for (const name of files) {
            const file = fold(name);
            let collision = localFiles.has(file) || directories.has(file);
            for (let i = file.indexOf('/'); !collision && i !== -1; i = file.indexOf('/', i + 1)) {
                collision = localFiles.has(file.slice(0, i));
            }
            requireValue(!collision, `The action could overwrite an untracked or ignored file at ${name}. Move it before retrying.`);
        }
    }
}

async function linearCommits(root, base, head) {
    const output = await git(root, ['log', '--reverse', '--topo-order', '--max-count=101', '--format=%H%x00%P%x00%s', '-z', `${base}..${head}`]);
    const fields = output.split('\0');
    const commits = [];
    for (let i = 0; i + 2 < fields.length; i += 3) {
        requireValue(fields[i + 1].split(' ').filter(Boolean).length === 1, 'This rebase plan requires linear history.');
        commits.push({ oid: fields[i], subject: fields[i + 2] });
    }
    requireValue(commits.length > 0 && commits.length <= 100, 'Select a rebase range with 1 to 100 linear commits.');
    return commits;
}

function sequence(commits, steps) {
    const pending = new Set(commits.map(commit => commit.oid));
    requireValue(Array.isArray(steps) && steps.length === pending.size, 'Include every commit exactly once in the rebase plan.');
    const lines = [];
    const marker = '$(git rev-parse --git-path rebase-merge/workbench-pre-edit)';
    let kept = false;
    for (const step of steps) {
        requireValue(step && Object.keys(step).every(key => ['oid', 'operation', 'message'].includes(key))
            && pending.delete(step.oid) && ['pick', 'drop', 'reword', 'squash', 'fixup'].includes(step.operation),
        'Select a valid action for each commit exactly once.');
        const { oid, operation, message } = step;
        const fold = ['fixup', 'squash'].includes(operation);
        const edit = ['reword', 'squash'].includes(operation);
        requireValue(!fold || kept, 'Keep a commit before squashing or fixing up another.');
        requireValue(edit ? typeof message === 'string' && message.trim() && !message.includes('\0') && message.length <= 12000
            : message === undefined, 'Enter a message for each reword or squash, and only for those actions.');
        if (edit) lines.push(`exec git rev-parse HEAD > "${marker}"`);
        lines.push(`${fold ? 'fixup' : operation === 'reword' ? 'pick' : operation} ${oid}`);
        if (edit) {
            // Skip leaves HEAD at the recorded tip; never amend that commit.
            const octal = Array.from(Buffer.from(message), byte => `\\0${byte.toString(8).padStart(3, '0')}`).join('');
            lines.push(`exec before=$(cat "${marker}") && after=$(git rev-parse HEAD) && { test "$before" = "$after" || printf '%b\\n' '${octal}' | git commit --amend -F -; }`);
        }
        if (operation !== 'drop') kept = true;
    }
    const todo = `${lines.join('\n')}\n`;
    requireValue(todo.length <= 24000, 'The rebase plan and messages exceed the supported size.');
    return todo;
}

export async function planRewrite(input, snapshot, commitId) {
    const { action, target, oid, mode, ignoreDate, steps } = input;
    const { checkout, head, changes, refs, activeOperation } = snapshot;
    requireValue(!activeOperation && head.oid, 'Finish the active Git operation before rewriting history.');
    commitId(oid);
    requireValue(target === oid || action !== 'drop-commit' && refs.some(ref => ref.name === target && ref.oid === oid
        && !ref.symbolicTarget && /^refs\/(heads|remotes)\//.test(ref.name)), 'Select a current branch or commit.');
    requireValue((await git(checkout, ['cat-file', '-t', oid])).trim() === 'commit', 'Select an existing commit.');
    const destination = head.branch ?? 'detached HEAD';
    const confirmation = text => `${checkout}: ${text}`;
    requireValue(head.kind === 'branch', 'Check out a branch before rewriting history.');
    if (action === 'reset-history') {
        requireValue(typeof mode === 'string' && Object.hasOwn(modes, mode), 'Choose soft, mixed, or hard reset.');
        if (mode === 'hard') await protectLocalFiles(checkout, [oid]);
        return { args: [...safe, 'reset', `--${mode}`, oid],
            ...(mode === 'hard' && { protectedTrees: [oid] }),
            confirmation: confirmation(`Reset ${destination} (${head.oid}) to ${target} (${oid})? ${modes[mode]}`) };
    }
    requireValue(head.kind === 'branch' && !changes.some(change => change.index !== '?'),
        'Rebase or drop requires a checked-out branch and no staged or unstaged tracked changes.');
    requireValue(ignoreDate === undefined || typeof ignoreDate === 'boolean' && steps === undefined,
        'Ignore date is only available for a non-interactive rebase.');
    let base = oid;
    if (action === 'drop-commit') {
        const parents = (await git(checkout, ['show', '-s', '--format=%P', oid])).trim().split(' ').filter(Boolean);
        requireValue(parents.length === 1, 'Select a non-root, non-merge commit to drop.');
        base = parents[0];
        requireValue((await git(checkout, ['merge-base', oid, head.oid])).trim() === oid,
            'Select a commit on the current branch to drop.');
        requireValue(!(await git(checkout, ['rev-list', '--merges', '-n', '1', `${oid}..${head.oid}`])).trim(),
            'Dropping a commit with merge descendants requires Git outside Workbench.');
        requireValue(!(await git(checkout, ['rev-list', '-n', '1', `--ancestry-path=${oid}`, '--all', `^${head.oid}`])).trim(),
            'Drop requires a single path to the current branch tip; another ref reaches a divergent descendant.');
    }
    let todo;
    let protectedTrees;
    if (action === 'rebase-preview' || steps !== undefined) {
        const commits = await linearCommits(checkout, base, head.oid);
        if (action === 'rebase-preview') return { commits };
        todo = sequence(commits, steps);
        protectedTrees = [base, ...commits.map(commit => commit.oid)];
    } else {
        const commits = (await git(checkout, ['rev-list', `${action === 'drop-commit' ? oid : base}..${head.oid}`]))
            .trim().split(/\r?\n/).filter(Boolean);
        protectedTrees = [base, ...commits];
    }
    await protectLocalFiles(checkout, protectedTrees);
    return {
        args: [...safe, 'rebase', '--merge', '--no-autostash',
            '--no-fork-point', '--no-rebase-merges', '--no-update-refs', '--no-autosquash',
            ...(todo ? ['-i', '--reapply-cherry-picks', '--keep-empty', '--empty=keep', '--reschedule-failed-exec'] : []),
            ...(ignoreDate ? ['--ignore-date'] : []),
            ...(action === 'drop-commit' ? ['--reapply-cherry-picks', '--keep-empty', '--empty=keep', '--onto', base, oid] : [base])],
        protectedTrees,
        ...(todo && { todo }),
        confirmation: confirmation(action === 'drop-commit'
            ? `Drop ${oid} from ${destination} (${head.oid})? This removes the commit and can rewrite its descendants.`
            : `Rebase ${destination} (${head.oid}) onto ${target} (${oid})? This can rewrite commit IDs.${todo ? ` The plan covers ${steps.length} commits.` : ''}`)
    };
}
