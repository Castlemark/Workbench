import { createHash } from 'node:crypto';
import { requireValue } from './errors.mjs';
import { runGit } from './git.mjs';
import { conflicted } from './git-status.mjs';
import { branchName, planBranchAction, remoteBranch } from './repository-branches.mjs';
import { mergeArgs } from './repository-integration.mjs';
import { protectLocalFiles } from './repository-rewrite.mjs';

const readConfig = root => runGit(root, ['config', '--null', '--get-regexp', '^(remote|url|fetch)\\.']).catch(error => {
    if (error.cause?.code === 1) return '';
    throw error;
});
const fingerprint = raw => createHash('sha256').update(raw).digest('hex');
const transport = { env: { GIT_ALLOW_PROTOCOL: 'file:https:http:ssh:git', GIT_NO_LAZY_FETCH: '1' } };

export async function readRemoteVersion(root) {
    return fingerprint(await readConfig(root));
}

export function planRemoteFetch(snapshot) {
    const remotes = snapshot.pushOptions.remotes;
    requireValue(!snapshot.activeOperation && remotes.length, 'Configure a remote and finish any active Git operation before fetching.');
    return { remoteFetch: { remotes, version: snapshot.remoteVersion } };
}

export function sameRemoteFetchTarget(before, after) {
    return before.version === after.version && before.remotes.length === after.remotes.length
        && before.remotes.every((name, index) => name === after.remotes[index]);
}

export const branchNetworkFields = {
    'fetch-branch': ['target', 'destination', 'force'],
    pull: ['target', 'destination', 'checkout', 'mode']
};

const localRef = name => `refs/heads/${name}`;
const result = (state, message) => ({ state, message });

async function assertNotCheckedOut(root, ref) {
    const worktrees = await runGit(root, ['worktree', 'list', '--porcelain', '-z']);
    requireValue(!worktrees.split('\0').includes(`branch ${ref}`), `${ref} is checked out in a worktree.`);
}

export async function planBranchNetwork(input, snapshot) {
    const { checkout: root, refs } = snapshot;
    const source = refs.find(ref => ref.name === input.target && ref.name.startsWith('refs/remotes/') && !ref.symbolicTarget);
    requireValue(source && !snapshot.activeOperation, 'Select a current remote branch and finish any active Git operation.');
    const mapped = await remoteBranch(root, source.name);
    await runGit(root, ['check-ref-format', mapped.ref]);
    const destination = localRef(await branchName(root, input.destination));
    const existing = refs.find(ref => ref.name === destination);
    requireValue(existing && !existing.symbolicTarget, 'Select an existing local branch.');
    const plan = { ...mapped, action: input.action, source: source.name, sourceOid: source.oid, destination,
        destinationOid: existing.oid, version: snapshot.remoteVersion };
    if (input.action === 'pull') {
        const { checkout = false, mode = 'normal' } = input;
        const switching = localRef(snapshot.head.branch) !== destination || snapshot.head.kind !== 'branch';
        requireValue(typeof checkout === 'boolean' && checkout === switching, 'Confirm checkout explicitly to pull into another branch.');
        requireValue(['normal', 'no-fast-forward', 'squash'].includes(mode), 'Select a pull mode.');
        requireValue(!snapshot.changes.some(conflicted), 'Resolve and stage conflicting files before pulling.');
        if (checkout) {
            await assertNotCheckedOut(root, destination);
            await protectLocalFiles(root, [existing.oid]);
        }
        return { branchNetwork: { ...plan, mode, checkoutArgs: checkout
            ? (await planBranchAction({ action: 'checkout-branch', target: destination }, snapshot)).args : undefined } };
    }
    const { force = false } = input;
    requireValue(typeof force === 'boolean', 'Select a valid force-fetch option.');
    await assertNotCheckedOut(root, destination);
    return { branchNetwork: { ...plan, force },
        ...(force && { confirmation: `${root}: Force fetch ${mapped.remote} ${mapped.ref} (${source.oid}) into ${destination} (${existing.oid})? This can remove commits from the local branch.` }) };
}

async function fetchBranch(root, { remote, ref, version }) {
    requireValue(await readRemoteVersion(root) === version, 'Remote configuration changed. Refresh before retrying.');
    await runGit(root, ['-c', `remote.${remote}.followRemoteHEAD=never`,
        'fetch', '--no-all', '--no-tags', '--no-prune', '--no-prune-tags', '--write-fetch-head',
        '--no-recurse-submodules', '--refmap=', '--', remote, ref], undefined, 60000, transport);
    return (await runGit(root, ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'], undefined, undefined, transport)).trim();
}

async function updateRef(root, ref, oid, expected, message) {
    await runGit(root, ['update-ref', '--no-deref', '-m', message, ref, oid, expected]);
}

export async function executeBranchNetwork(root, plan, readSnapshot, record) {
    const { destination, destinationOid, force, sourceOid } = plan;
    let progress = '';
    const outcome = (state, message) => result(state, `${progress}${message}`);
    const runLocal = args => runGit(root, args, undefined, 120000,
        { env: { ...transport.env, GIT_EDITOR: 'false', GIT_SEQUENCE_EDITOR: 'false' } });
    const validPullCheckout = snapshot => snapshot.state === 'available' && snapshot.head.kind === 'branch'
        && localRef(snapshot.head.branch) === destination && snapshot.head.oid === destinationOid
        && !snapshot.activeOperation && !snapshot.changes.some(conflicted);
    if (plan.checkoutArgs) {
        try {
            await runLocal(plan.checkoutArgs);
        } catch {
            const after = await readSnapshot();
            return outcome(after.head?.branch === destination.slice('refs/heads/'.length) ? 'uncertain' : 'failed',
                `Checkout of ${destination} did not complete cleanly. Pull was not attempted. Check for local edits that would be overwritten and inspect the checkout before retrying.`);
        }
        progress = `Checked out ${destination}. `;
        if (!validPullCheckout(await readSnapshot())) {
            return outcome('failed', 'The checkout changed after switching branches. Pull was not attempted.');
        }
        record.message = `${progress}Fetching ${plan.remote} ${plan.ref}…`;
    }
    let oid;
    try {
        oid = await fetchBranch(root, plan);
    } catch {
        return outcome('uncertain', 'Could not verify the fetch. Check connectivity, Git credentials, and remote configuration. The local branch tip was not updated.');
    }
    if (plan.action === 'pull') {
        const afterFetch = await readSnapshot();
        if (!validPullCheckout(afterFetch)) {
            return outcome('failed', 'Fetched the source, but the checkout changed. Merge was not attempted.');
        }
        try {
            await protectLocalFiles(root, [oid]);
        } catch {
            return outcome('failed', 'Fetched the source, but could not verify that local files are safe to merge. Inspect local files before retrying.');
        }
        try {
            await updateRef(root, plan.source, oid, sourceOid, 'Workbench: fetch for pull');
        } catch {
            return outcome('uncertain', 'Could not update the remote-tracking ref. Merge was not attempted. Refresh before retrying.');
        }
        try {
            await runLocal(['-c', `branch.${afterFetch.head.branch}.mergeOptions=`, '-c', 'merge.ff=true', ...mergeArgs(oid, plan.mode)]);
        } catch {
            const afterMerge = await readSnapshot();
            if (afterMerge.changes?.some(conflicted)) {
                return outcome('failed', 'Fetched the source, but the pull has conflicts. Resolve and stage the files in Changes.');
            }
            return outcome('uncertain', 'Fetched the source, but merge did not complete cleanly. Check Changes for local edits Git could not preserve, and check Git hooks and signing before retrying.');
        }
        return outcome('succeeded', plan.mode === 'squash' ? 'Pull finished in squash mode; review and commit any staged changes.'
            : `Pulled ${plan.remote} ${plan.ref} into ${destination}.`);
    }
    if (force && oid !== sourceOid) return result('failed', 'The remote branch moved. Fetch from Remotes and review the new tip before forcing.');
    if (!force && !await runGit(root, ['merge-base', '--is-ancestor', destinationOid, oid], undefined, undefined, transport)
        .then(() => true, error => { if (error.cause?.code === 1) return false; throw error; })) {
        return result('failed', 'Not a fast-forward. The local branch was not updated.');
    }
    await assertNotCheckedOut(root, destination);
    await updateRef(root, destination, oid, destinationOid, 'Workbench: fetch into local branch');
    return result('succeeded', `Fetched ${plan.remote} ${plan.ref} into ${destination}.`);
}

export async function executeRemoteFetch(root, { remotes, version }) {
    const results = [];
    let succeeded = 0;
    let uncertain = false;
    for (const remote of remotes) {
        const raw = await readConfig(root);
        if (fingerprint(raw) !== version) {
            results.push('Remote configuration changed. Refresh before fetching again.');
            break;
        }
        const prefix = `remote.${remote}.fetch\n`;
        const safeMapping = mapping => {
            if (mapping.startsWith('^refs/heads/')) return !mapping.includes(':');
            const [source, destination, extra] = mapping.replace(/^\+/, '').split(':');
            return extra === undefined && source.startsWith('refs/heads/') && destination?.startsWith(`refs/remotes/${remote}/`);
        };
        if (!raw.split('\0').filter(entry => entry.startsWith(prefix)).every(entry => safeMapping(entry.slice(prefix.length)))) {
            results.push(`${remote}: skipped; fetch mappings must stay inside this remote’s tracking namespace.`);
            continue;
        }
        try {
            await runGit(root, ['fetch', '--no-all', '--atomic', '--no-recurse-submodules',
                '--no-prune', '--no-prune-tags', '--', remote], undefined, 60000, transport);
            succeeded++;
            results.push(`${remote}: fetched`);
        } catch {
            uncertain = true;
            results.push(`${remote}: could not complete the fetch; check connectivity, Git credentials, and remote configuration. Refresh and inspect local refs before retrying.`);
        }
    }
    return { state: succeeded === remotes.length ? 'succeeded' : uncertain || succeeded ? 'uncertain' : 'failed',
        message: results.join('; ') };
}
