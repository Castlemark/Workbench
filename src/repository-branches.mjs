import { createHash } from 'node:crypto';
import { requireValue } from './errors.mjs';
import { runGit } from './git.mjs';

const localPrefix = 'refs/heads/';
const remotePrefix = 'refs/remotes/';
const safeSwitch = ['switch', '--no-recurse-submodules', '--no-overwrite-ignore'];
export const branchActions = new Set(['create-branch', 'checkout-branch', 'checkout-commit', 'rename-branch', 'delete-branch']);

export async function branchName(root, name) {
    requireValue(typeof name === 'string' && name.length <= 1024 && name !== 'HEAD'
        && !name.startsWith('-') && !name.includes('\0') && !name.includes('@{'), 'Enter a valid local branch name.');
    try {
        await runGit(root, ['check-ref-format', `${localPrefix}${name}`]);
    } catch (error) {
        if (error.cause?.code !== 1) throw error;
        requireValue(false, 'Enter a valid local branch name.');
    }
    return name;
}

export async function remoteBranch(root, target) {
    const remotes = (await runGit(root, ['remote'])).trimEnd().split(/\r?\n/).filter(Boolean);
    const matches = [];
    for (const remote of remotes) {
        if (remote.startsWith('-')) continue;
        const specs = await runGit(root, ['config', '--get-all', `remote.${remote}.fetch`]).then(
            output => output.trimEnd().split(/\r?\n/), error => {
                if (error.cause?.code === 1) return [];
                throw error;
            });
        const excluded = specs.filter(spec => spec.startsWith('^')).map(spec => spec.slice(1));
        const mapRef = (pattern, ref) => {
            if (!pattern.includes('*')) return pattern === ref ? '' : null;
            const [start, end] = pattern.split('*');
            return ref.startsWith(start) && ref.endsWith(end) && ref.length >= start.length + end.length
                ? ref.slice(start.length, ref.length - end.length) : null;
        };
        for (const spec of specs) {
            const [source, destination] = spec.replace(/^\+/, '').split(':');
            if (!destination || !source.startsWith(localPrefix)) continue;
            const wildcard = mapRef(destination, target);
            if (wildcard === null) continue;
            const ref = source.replace('*', wildcard);
            if (!excluded.some(pattern => mapRef(pattern, ref) !== null)
                && !matches.some(match => match.remote === remote && match.ref === ref)) matches.push({ remote, ref });
        }
    }
    requireValue(matches.length === 1, 'The selected tracking ref must map to exactly one configured remote branch.');
    return matches[0];
}

export async function planBranchAction(input, snapshot, commitId) {
    const { action, target, name, checkout, force } = input;
    const root = snapshot.checkout;
    requireValue(!snapshot.activeOperation && typeof target === 'string'
        && (checkout === undefined || action === 'create-branch' && typeof checkout === 'boolean')
        && (force === undefined || ['create-branch', 'delete-branch'].includes(action) && typeof force === 'boolean'),
    'Finish the active Git operation and select valid branch action options.');
    const needsCommit = action === 'create-branch' || action === 'checkout-commit';
    const local = target.startsWith(localPrefix);
    const remote = target.startsWith(remotePrefix);
    requireValue(name === undefined || ['create-branch', 'rename-branch'].includes(action)
        || action === 'checkout-branch' && remote, 'This action does not accept a local branch name.');
    let confirmation;
    const confirm = message => { confirmation = `${root}: ${message}`; };
    let args, remoteDeletion;
    if (needsCommit) {
        commitId(target);
        const type = await runGit(root, ['cat-file', '-t', target], undefined, undefined, {
            env: { GIT_NO_LAZY_FETCH: '1' }
        });
        requireValue(type.trim() === 'commit', 'Select an existing commit.');
        if (action === 'checkout-commit') args = [...safeSwitch, '--detach', target];
        else {
            const branch = await branchName(root, name);
            const existing = snapshot.refs.find(ref => ref.name === `${localPrefix}${branch}`);
            requireValue(!existing || force && !existing.symbolicTarget, 'The local branch already exists.');
            if (existing) confirm(`Replace ${existing.name} (${existing.oid}) with ${target}${checkout ? ' and check it out' : ''}?`);
            args = checkout ? [...safeSwitch, existing ? '-C' : '-c', branch, target]
                : ['branch', ...(existing ? ['--force'] : []), '--', branch, target];
        }
    } else {
        const ref = snapshot.refs.find(ref => ref.name === target && !ref.symbolicTarget);
        requireValue(ref && (local || remote), 'Select a current branch, not a symbolic ref.');
        const branch = local ? await branchName(root, target.slice(localPrefix.length)) : undefined;
        if (action === 'checkout-branch') {
            args = local ? [...safeSwitch, '--no-guess', '--', branch]
                : [...safeSwitch, '--track=direct', '-c', await branchName(root, name), '--', target];
        } else if (action === 'rename-branch') {
            requireValue(local, 'Only local branches can be renamed.');
            const next = await branchName(root, name);
            requireValue(!snapshot.refs.some(ref => ref.name === `${localPrefix}${next}`), 'The local branch already exists.');
            const worktrees = await runGit(root, ['worktree', 'list', '--porcelain', '-z']);
            const checkedOut = worktrees.split('\0').filter(field => field === `branch ${target}`).length;
            requireValue(checkedOut <= (snapshot.head.branch === branch ? 1 : 0), 'That branch is checked out in another worktree.');
            args = ['branch', '-m', '--', branch, next];
        } else if (local) {
            confirm(`${force ? 'Force-delete' : 'Delete'} ${target} (${ref.oid})? ${force ? 'This can remove the branch even if its commits are not merged.' : 'Git will refuse to delete an unmerged branch.'}`);
            args = ['branch', force ? '-D' : '-d', '--', branch];
        } else {
            requireValue(!force, 'Remote deletion always checks the last observed commit.');
            const mapped = await remoteBranch(root, target);
            const urls = (await runGit(root, ['remote', 'get-url', '--push', '--all', mapped.remote])).trimEnd().split(/\r?\n/);
            requireValue(urls.length === 1 && urls[0], 'Remote deletion requires one configured push destination.');
            remoteDeletion = { ...mapped, oid: ref.oid, destination: createHash('sha256').update(urls[0]).digest('hex') };
            confirm(`Delete ${mapped.ref} from remote ${mapped.remote} at the last observed commit ${ref.oid}?`);
            args = ['-c', `remote.${mapped.remote}.mirror=false`, 'push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no',
                `--force-with-lease=${mapped.ref}:${ref.oid}`, '--', mapped.remote, `:${mapped.ref}`];
        }
    }
    return { args, confirmation, remoteDeletion };
}

export async function reconcileRemoteDeletion(root, { remote, ref, oid, destination }) {
    const urls = (await runGit(root, ['remote', 'get-url', '--push', '--all', remote])).trimEnd().split(/\r?\n/);
    requireValue(urls.length === 1 && createHash('sha256').update(urls[0]).digest('hex') === destination,
        'The remote push destination changed.');
    const fetchUrl = (await runGit(root, ['remote', 'get-url', remote])).trimEnd();
    requireValue(fetchUrl === urls[0], 'The configured fetch and push destinations are different.');
    const output = await runGit(root, ['ls-remote', '--refs', '--', remote, ref], undefined, 15000);
    const observed = output.split(/\r?\n/).map(line => line.split('\t')).find(([, name]) => name === ref)?.[0];
    if (!observed) return { state: 'succeeded', message: 'The targeted remote branch is confirmed absent.' };
    return { state: 'failed', message: observed === oid
        ? 'The remote branch still exists. Check your credentials, permissions, and remote branch protections before retrying.'
        : 'The remote branch moved and was not deleted. Fetch or inspect the remote before preparing a new deletion.' };
}
