import { createHash } from 'node:crypto';
import { requireValue } from './errors.mjs';
import { runGit } from './git.mjs';
import { branchName } from './repository-branches.mjs';

const heads = 'refs/heads/';
const networkOptions = { env: { GIT_NO_LAZY_FETCH: '1' } };
const lines = output => output.trimEnd().split(/\r?\n/).filter(Boolean);
const fingerprint = value => createHash('sha256').update(value).digest('hex');

export async function readPushOptions(root) {
    const [remotes, tracking] = await Promise.all([
        runGit(root, ['remote']),
        runGit(root, ['for-each-ref', '--format=%(refname)%09%(upstream:remotename)%09%(upstream:remoteref)%09%(upstream)', heads])
    ]);
    return {
        remotes: lines(remotes).filter(remote => !remote.startsWith('-')),
        upstreams: lines(tracking).flatMap(line => {
            const [target, remote, ref, localRef] = line.split('\t');
            return remote && ref?.startsWith(heads) ? [{ target, remote, branch: ref.slice(heads.length), localRef }] : [];
        })
    };
}

async function pushUrl(root, remote) {
    const urls = lines(await runGit(root, ['remote', 'get-url', '--push', '--all', remote]).catch(() => ''));
    requireValue(urls.length === 1, `Remote ${remote} must have exactly one push URL. Configure a named remote per destination.`);
    return urls[0];
}

async function observe(root, remote, ref, destination) {
    const url = await pushUrl(root, remote);
    requireValue(fingerprint(url) === destination, `The push URL for ${remote} changed. Refresh and review again.`);
    const fetchUrl = (await runGit(root, ['remote', 'get-url', remote]).catch(() => '')).trimEnd();
    requireValue(url === fetchUrl, `Cannot verify ${remote}: its fetch and push URLs differ. Inspect the push destination externally.`);
    const output = await runGit(root, ['ls-remote', '--refs', '--', remote, ref], undefined, 15000, networkOptions).catch(() => {
        requireValue(false, `Could not read ${remote}. Check connectivity, credentials and repository access.`);
    });
    return lines(output).map(line => line.split('\t')).find(([, name]) => name === ref)?.[0] ?? '';
}

export async function planPush(input, snapshot) {
    const { checkout: root, pushOptions } = snapshot;
    const { target, force = false, setUpstream = false } = input;
    const source = snapshot.refs.find(ref => ref.name === target && !ref.symbolicTarget);
    requireValue(source?.name.startsWith(heads) && !snapshot.activeOperation && typeof force === 'boolean'
        && typeof setUpstream === 'boolean', 'Select a local branch and finish any active Git operation before pushing.');
    const upstream = pushOptions.upstreams.find(entry => entry.target === target);
    const choices = input.destinations === undefined
        ? upstream ? [{ remote: upstream.remote, branch: upstream.branch }] : [] : input.destinations;
    requireValue(Array.isArray(choices) && choices.length > 0 && choices.length <= 16 && (!setUpstream || choices.length === 1),
        'Select one to sixteen configured remotes. Upstream setup requires exactly one destination.');
    const remotes = new Set();
    const destinations = [];
    for (const choice of choices) {
        requireValue(choice && Object.keys(choice).every(key => ['remote', 'branch'].includes(key))
            && pushOptions.remotes.includes(choice.remote) && !remotes.has(choice.remote),
        'Select each configured remote at most once.');
        remotes.add(choice.remote);
        const ref = heads + await branchName(root, choice.branch);
        const destination = fingerprint(await pushUrl(root, choice.remote));
        const expected = force ? await observe(root, choice.remote, ref, destination) : undefined;
        if (force) {
            const tracking = pushOptions.upstreams.find(entry => entry.target === target && entry.remote === choice.remote
                && entry.branch === choice.branch);
            const lastSeen = tracking && snapshot.refs.find(entry => entry.name === tracking.localRef)?.oid;
            requireValue(expected === (lastSeen ?? ''), `Remote ${choice.remote}/${choice.branch} differs from the last fetched upstream. Fetch and review it before forcing.`);
        }
        destinations.push({ remote: choice.remote, ref, destination, expected });
    }
    const confirmation = force ? `${root}\nForce-push ${target} (${source.oid})?\nThis can replace remote history.\n`
        + destinations.map(({ remote, ref, expected }) => `${remote}: ${ref} (expected ${expected || 'absent'})`).join('\n') : undefined;
    return { push: { target, oid: source.oid, setUpstream, destinations }, confirmation };
}

export async function executePush(root, { target, oid, setUpstream, destinations }, record) {
    const results = [];
    for (const { remote, ref, destination, expected } of destinations) {
        const name = `${remote}/${ref.slice(heads.length)}`;
        record.message = `Pushing to ${name}…`;
        let started = false;
        let rejection;
        try {
            requireValue(fingerprint(await pushUrl(root, remote)) === destination, 'Push URL changed.');
            if (setUpstream) requireValue((await runGit(root, ['rev-parse', '--verify', target])).trim() === oid, 'Local branch moved.');
            started = true;
            await runGit(root, ['-c', `remote.${remote}.mirror=false`, 'push', '--porcelain', '--no-follow-tags',
                '--recurse-submodules=no',
                ...(expected !== undefined ? [`--force-with-lease=${ref}:${expected}`] : []),
                '--', remote, `${oid}:${ref}`], undefined, 120000, {
                ...networkOptions,
                onFailureOutput(output) {
                    rejection = lines(output).find(line => line.startsWith('!\t') && line.split('\t')[1]?.endsWith(`:${ref}`));
                }
            });
            if (setUpstream) {
                try {
                    requireValue((await runGit(root, ['rev-parse', '--verify', target])).trim() === oid, 'Local branch moved.');
                    await runGit(root, ['branch', `--set-upstream-to=${remote}/${ref.slice(heads.length)}`, '--', target.slice(heads.length)]);
                } catch {
                    results.push({ state: 'uncertain', message: `${name}: pushed, but upstream was not set; check local tracking configuration` });
                    continue;
                }
            }
            results.push({ state: 'succeeded', message: `${name}: pushed` });
        } catch (error) {
            if (!started) {
                results.push({ state: 'failed', message: `${name}: local branch or push destination changed; refresh and review` });
            } else if (!error.cause?.killed && !error.cause?.signal && rejection && /\[rejected\] \((non-fast-forward|fetch first|stale info)\)/.test(rejection)) {
                results.push({ state: 'failed', message: `${name}: rejected; fetch and review remote changes before retrying` });
            } else if (!error.cause?.killed && !error.cause?.signal
                && /authentication failed|permission denied|could not read username|terminal prompts disabled/i.test(error.message)) {
                results.push({ state: 'failed', message: `${name}: access denied; check your Git credentials and repository permissions` });
            } else {
                try {
                    const observed = await observe(root, remote, ref, destination);
                    results.push({ state: observed === oid && !setUpstream ? 'succeeded' : 'uncertain',
                        message: `${name}: ${observed === oid ? 'remote tip verified' : 'requested tip not confirmed'}${setUpstream ? '; verify upstream setup' : ''}` });
                } catch {
                    results.push({ state: 'uncertain', message: `${name}: could not verify the remote; inspect it before retrying` });
                }
            }
        }
    }
    const state = results.every(result => result.state === 'succeeded') ? 'succeeded'
        : results.every(result => result.state === 'failed') ? 'failed' : 'uncertain';
    return { state, message: results.map(result => result.message).join('; ') };
}
