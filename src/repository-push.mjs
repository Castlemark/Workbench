import { createHash, randomUUID } from 'node:crypto';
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
    const output = await runGit(root, ['remote', 'get-url', '--push', remote]).catch(() => {
        requireValue(false, `Could not read the push URL for ${remote}. Check your Git remote configuration.`);
    });
    const url = output.replace(/\r?\n$/, '');
    requireValue(url && !/[\r\n]/.test(url), `Remote ${remote} has an unsupported push URL.`);
    return url;
}

async function pinnedRemote(root, remote, url) {
    const alias = `workbench-push-${randomUUID()}`;
    const token = `${alias}://destination`;
    // The URL is already resolved by Git. Rewrite a unique token once, without putting credentials in argv.
    const settings = [[`remote.${alias}.url`, token], [`url.${url}.insteadOf`, token]];
    for (const key of ['fetch', 'receivepack', 'proxy', 'proxyAuthMethod', 'pushOption', 'vcs']) {
        const values = await runGit(root, ['config', '--null', '--get-all', `remote.${remote}.${key}`]).catch(error => {
            if (error.cause?.code === 1) return '';
            throw error;
        });
        for (const value of values.split('\0').slice(0, -1)) settings.push([`remote.${alias}.${key}`, value]);
    }
    const env = { ...networkOptions.env };
    let index = Number(process.env.GIT_CONFIG_COUNT ?? 0);
    for (const [key, value] of settings) {
        env[`GIT_CONFIG_KEY_${index}`] = key;
        env[`GIT_CONFIG_VALUE_${index++}`] = value;
    }
    env.GIT_CONFIG_COUNT = String(index);
    return { alias, env };
}

async function observe(root, { alias, env }, ref) {
    const output = await runGit(root, ['ls-remote', '--refs', '--', alias, ref], undefined, 15000, { env });
    return lines(output).map(line => line.split('\t')).find(([, name]) => name === ref)?.[0] ?? '';
}

export async function planTagPush(root, ref, remotes, checkLease, removing) {
    const destinations = [];
    for (const remote of remotes) {
        const url = await pushUrl(root, remote);
        const expected = checkLease ? await observe(root, await pinnedRemote(root, remote, url), ref)
            .catch(() => requireValue(false, `Could not verify ${ref} on ${remote}. Check connectivity and Git credentials.`)) : undefined;
        if (removing) requireValue(expected, `Tag ${ref} does not exist on ${remote}.`);
        // Do not echo credentials, query parameters, or custom transport commands.
        const endpoint = /^[a-z][a-z\d+.-]*::/i.test(url) ? 'configured custom transport'
            : url.replace(/^([a-z][a-z\d+.-]*:\/\/)[^/]*@/i, '$1')
                .replace(/^[^/@:\\]+@(?=[^/]+:)/, '').split(/[?#]/, 1)[0];
        destinations.push({ remote, ref, destination: fingerprint(url), expected, endpoint });
    }
    return destinations;
}

export async function planPush(input, snapshot) {
    const { checkout: root, pushOptions } = snapshot;
    const { target, force = false, setUpstream = false } = input;
    const withoutLease = force === 'without-lease';
    const source = snapshot.refs.find(ref => ref.name === target && !ref.symbolicTarget);
    requireValue(source?.name.startsWith(heads) && !snapshot.activeOperation && (typeof force === 'boolean' || withoutLease)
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
        const tracking = pushOptions.upstreams.find(entry => entry.remote === choice.remote && entry.branch === choice.branch);
        const expected = force === true ? snapshot.refs.find(entry =>
            entry.name === (tracking?.localRef ?? `refs/remotes/${choice.remote}/${choice.branch}`))?.oid ?? '' : undefined;
        destinations.push({ remote: choice.remote, ref, destination, expected });
    }
    const warning = withoutLease
        ? 'Warning: This push runs without a lease. It can overwrite remote history and remove commits others pushed, even if the remote changed since your last fetch.'
        : 'Warning: This can replace remote history and remove others’ commits from the branch. Git checks the lease during the push; Workbench does not verify the remote tip beforehand.';
    const confirmation = force ? `${root}\nForce-push ${target} (${source.oid})?\n${warning}\n`
        + destinations.map(({ remote, ref, expected }) => `${remote}: ${ref}`
            + (withoutLease ? '' : ` (lease: ${expected || 'branch must not exist'})`)).join('\n') : undefined;
    return { push: { target, oid: source.oid, setUpstream, withoutLease, destinations }, confirmation };
}

export function samePushTarget(before, after) {
    return before.target === after.target && before.oid === after.oid
        && before.setUpstream === after.setUpstream && before.withoutLease === after.withoutLease
        && before.destinations.length === after.destinations.length
        && before.destinations.every(({ remote, ref, destination, expected }, index) => {
            const next = after.destinations[index];
            return remote === next.remote && ref === next.ref && destination === next.destination && expected === next.expected;
        });
}

export async function executePush(root, { target, oid, setUpstream, withoutLease, destinations, tag, removing }, record) {
    const results = [];
    for (const { remote, ref, destination, expected } of destinations) {
        const name = tag ? `${remote}: ${ref}` : `${remote}/${ref.slice(heads.length)}`;
        record.message = [...results.map(result => result.message), `${removing ? 'Deleting from' : 'Pushing to'} ${name}…`].join('; ');
        let started = false;
        let rejection;
        let route;
        try {
            const url = await pushUrl(root, remote);
            requireValue(fingerprint(url) === destination, 'Push URL changed.');
            route = await pinnedRemote(root, remote, url);
            if (setUpstream) requireValue((await runGit(root, ['rev-parse', '--verify', target])).trim() === oid, 'Local branch moved.');
            started = true;
            await runGit(root, ['push', '--porcelain', '--no-follow-tags',
                '--recurse-submodules=no',
                ...(withoutLease ? ['--force'] : expected !== undefined ? [`--force-with-lease=${ref}:${expected}`] : []),
                '--', route.alias, `${oid}:${ref}`], undefined, 120000, {
                env: route.env,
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
            results.push({ state: 'succeeded', message: `${name}: ${removing ? 'deleted' : 'pushed'}` });
        } catch (error) {
            if (!started) {
                results.push({ state: 'failed', message: `${name}: ${tag ? 'tag' : 'branch'} or push destination changed; refresh and review` });
            } else if (!error.cause?.killed && !error.cause?.signal && rejection && /\[rejected\] \((non-fast-forward|fetch first|stale info|already exists)\)/.test(rejection)) {
                results.push({ state: 'failed', message: `${name}: rejected; fetch and review remote changes before retrying` });
            } else {
                const accessDenied = /authentication failed|permission denied|could not read username|terminal prompts disabled/i.test(error.message);
                const hint = accessDenied ? '; check your Git credentials and repository permissions' : '';
                try {
                    const observed = await observe(root, route, ref);
                    results.push({ state: observed === oid && !setUpstream ? 'succeeded' : 'uncertain',
                        message: `${name}: ${observed === oid ? 'remote tip verified' : `requested tip not confirmed${hint}`}${setUpstream ? '; verify upstream setup' : ''}` });
                } catch {
                    results.push({ state: 'uncertain', message: `${name}: could not verify the remote; check connectivity, credentials and repository permissions, then inspect it before retrying` });
                }
            }
        }
    }
    const state = results.every(result => result.state === 'succeeded') ? 'succeeded'
        : results.every(result => result.state === 'failed') ? 'failed' : 'uncertain';
    return { state, message: results.map(result => result.message).join('; ') };
}
