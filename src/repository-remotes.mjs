import { createHash } from 'node:crypto';
import { requireValue } from './errors.mjs';
import { runGit } from './git.mjs';

export const remoteFields = {
    'remote-add': ['target', 'fetchUrl', 'pushUrl', 'fetch'],
    'remote-edit': ['target', 'name', 'fetchUrl', 'pushUrl'],
    'remote-delete': ['target'],
    'remote-fetch': ['target', 'prune', 'pruneTags'],
    'remote-prune': ['target']
};

const config = async (root, pattern) => runGit(root, ['config', '--null', '--get-regexp', pattern]).catch(error => {
    if (error.cause?.code === 1) return '';
    throw error;
});

function displayUrl(value) {
    if (value.includes('::') || /[\x00-\x1f\x7f]/.test(value)) return '[configured URL]';
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
        try {
            const url = new URL(value);
            return `${url.protocol}//${url.host}${url.pathname}`;
        } catch {
            return '[configured URL]';
        }
    }
    return value.replace(/^[^/@\\:\s]+@(?=[^/\\:]+:)/, '').split(/[?#]/, 1)[0];
}

export async function readRemotes(root) {
    const raw = await config(root, '^(remote|url|fetch)\\.');
    const remotes = new Map();
    for (const entry of raw.split('\0')) {
        const match = /^remote\.(.+)\.([a-z]+)\n([\s\S]*)$/.exec(entry);
        if (!match) continue;
        const [, name, key, value] = match;
        if (!remotes.has(name)) remotes.set(name, { name, fetchUrls: [], pushUrls: [] });
        const remote = remotes.get(name);
        if (key === 'url') remote.fetchUrls.push(displayUrl(value));
        if (key === 'pushurl') remote.pushUrls.push(displayUrl(value));
    }
    return { remotes: [...remotes.values()].sort((a, b) => a.name.localeCompare(b.name)),
        remoteVersion: createHash('sha256').update(raw).digest('hex') };
}

const validName = name => typeof name === 'string' && /^[a-z0-9_][a-z0-9_.-]{0,127}$/i.test(name);

function validateUrl(value) {
    requireValue(typeof value === 'string' && value.length <= 4096 && value.trim() === value
        && value && !/^[-~]|::|[\x00-\x1f\x7f]/.test(value), 'Enter a supported Git remote URL or local path.');
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
        let url;
        try { url = new URL(value); } catch { requireValue(false, 'Enter a valid Git remote URL.'); }
        requireValue(['https:', 'http:', 'ssh:', 'git:', 'file:'].includes(url.protocol)
            && !url.password && (!url.username || url.protocol === 'ssh') && !url.search && !url.hash,
        'Use a supported Git URL without embedded credentials, query parameters, or fragments.');
    }
}

export function planRemote(input, snapshot) {
    const { action, target, name, fetchUrl, pushUrl, fetch, prune, pruneTags } = input;
    const existing = snapshot.remotes.find(remote => remote.name === target);
    const all = action === 'remote-fetch' && target === undefined;
    const network = action === 'remote-fetch' || action === 'remote-prune';
    requireValue(!snapshot.activeOperation && (all || validName(target)), 'Select a remote and finish any active Git operation.');
    requireValue(action === 'remote-add' ? !existing : all || existing, 'The selected remote no longer matches the configuration.');
    requireValue(!pruneTags || !all, 'Select one remote to prune tags. Tags are shared across remotes.');
    if (name !== undefined) requireValue(validName(name) && (name === target || !snapshot.remotes.some(remote => remote.name === name)),
        'Choose an unused remote name with letters, numbers, dots, underscores, or hyphens.');
    if (action === 'remote-add' || fetchUrl !== undefined) validateUrl(fetchUrl);
    if (pushUrl !== undefined && pushUrl !== '') validateUrl(pushUrl);
    requireValue([fetch, prune, pruneTags].every(value => value === undefined || typeof value === 'boolean'),
        'Select valid fetch and prune options.');
    const remotes = all ? snapshot.remotes.map(remote => remote.name) : [target];
    requireValue(remotes.length && remotes.every(validName), 'Select configured remotes with supported names.');
    const pruneBranches = Boolean(prune || action === 'remote-prune');
    const effect = action === 'remote-delete' ? 'Remove the remote configuration and its local remote-tracking refs.'
        : action === 'remote-edit' && name && name !== target ? `Rename to ${name} and move its local remote-tracking refs.`
        : action === 'remote-prune' ? 'Delete stale local remote-tracking branches.'
        : network || fetch ? `Fetch updates and replace local remote-tracking history if it was rewritten on the remote. ${pruneBranches
            ? 'Delete stale local remote-tracking branches. ' : ''}${pruneTags
            ? 'Fetch tags and delete local tags missing from the selected remote, including locally created tags or tags from other remotes.' : ''}`.trim() : '';
    return { remote: { action, target, name, fetchUrl, pushUrl, fetch, remotes, pruneBranches, pruneTags,
        version: snapshot.remoteVersion },
    confirmation: effect ? `${snapshot.checkout}\n${remotes.join(', ')}\n${effect}` : undefined };
}

const transport = { env: { GIT_ALLOW_PROTOCOL: 'file:https:http:ssh:git', GIT_NO_LAZY_FETCH: '1' } };

async function fetchRemote(root, name, prune, pruneTags, justPrune) {
    const raw = await config(root, '^remote\\..*\\.fetch$');
    const prefix = `remote.${name}.fetch\n`;
    const mappings = raw.split('\0').filter(entry => entry.startsWith(prefix)).map(entry => entry.slice(prefix.length));
    requireValue(mappings.every(mapping => {
        if (mapping.startsWith('^refs/heads/')) return !mapping.includes(':');
        const [source, destination, extra] = mapping.replace(/^\+/, '').split(':');
        return extra === undefined && source.startsWith('refs/heads/') && destination?.startsWith(`refs/remotes/${name}/`);
    }), 'Only branch mappings into this remote’s tracking namespace are supported.');
    if (justPrune) {
        await runGit(root, ['-c', 'fetch.pruneTags=false', '-c', `remote.${name}.pruneTags=false`,
            'remote', 'prune', '--', name], undefined, 60000, transport);
        return;
    }
    await runGit(root, ['fetch', '--no-all', '--atomic', '--no-recurse-submodules', ...(pruneTags ? ['--no-tags'] : []),
        prune || pruneTags ? '--prune' : '--no-prune', '--no-prune-tags',
        ...(pruneTags ? ['--refmap='] : []), '--', name,
        ...(pruneTags ? [...(prune ? mappings : []), 'refs/tags/*:refs/tags/*'] : [])], undefined, 60000, transport);
    if (pruneTags && !prune) await fetchRemote(root, name, false, false, false);
}

export async function executeRemote(root, plan, record) {
    const { action, target, name, fetchUrl, pushUrl, fetch, remotes, pruneBranches, pruneTags, version } = plan;
    if ((await readRemotes(root)).remoteVersion !== version) {
        return { state: 'failed', message: 'Remote configuration changed. Refresh and review before retrying.' };
    }
    const results = [];
    for (const remote of remotes) {
        const destination = name ?? remote;
        const network = action === 'remote-fetch' || action === 'remote-prune' || Boolean(fetch);
        record.message = [...results.map(result => result.message), `${remote}: working...`].join('; ');
        const readRefs = () => runGit(root, ['for-each-ref', '--format=%(refname) %(objectname)',
            `refs/remotes/${remote}/`, ...(pruneTags ? ['refs/tags/'] : [])]);
        let beforeRefs;
        try {
            if (network) beforeRefs = await readRefs();
            if (action === 'remote-add') {
                await runGit(root, ['remote', 'add', '--', remote, fetchUrl]);
            }
            if (action === 'remote-edit' && destination !== remote) {
                await runGit(root, ['remote', 'rename', '--', remote, destination]);
            }
            if (action === 'remote-edit' && fetchUrl !== undefined) {
                await runGit(root, ['config', '--local', '--replace-all', `remote.${destination}.url`, fetchUrl]);
            }
            if (pushUrl) await runGit(root, ['config', '--local', '--replace-all', `remote.${destination}.pushurl`, pushUrl]);
            if (pushUrl === '') await runGit(root, ['config', '--local', '--unset-all', `remote.${destination}.pushurl`]).catch(error => {
                if (error.cause?.code !== 5) throw error;
            });
            if (action === 'remote-delete') await runGit(root, ['remote', 'remove', '--', remote]);
            if (network) await fetchRemote(root, destination, pruneBranches, pruneTags, action === 'remote-prune');
            results.push({ ok: true, message: `${destination}: ${{
                'remote-add': fetch ? 'added and fetched' : 'added', 'remote-edit': 'updated',
                'remote-delete': 'removed', 'remote-fetch': 'fetched', 'remote-prune': 'pruned'
            }[action]}` });
        } catch {
            const [after, afterRefs] = await Promise.all([
                action === 'remote-add' ? readRemotes(root).catch(() => undefined) : undefined,
                beforeRefs !== undefined ? readRefs().catch(() => undefined) : undefined
            ]);
            const added = after?.remotes.some(entry => entry.name === remote);
            const changes = afterRefs !== undefined && afterRefs !== beforeRefs ? ' Local refs changed.' : '';
            results.push({ ok: false, message: `${remote}: ${added ? 'added, but ' : ''}could not complete ${network
                ? 'the operation; check connectivity, Git credentials, and remote configuration'
                : 'the configuration change; check Git configuration and permissions'}.${changes} Refresh and inspect local refs and configuration before retrying.` });
        }
    }
    return { state: results.every(result => result.ok) ? 'succeeded' : 'uncertain',
        message: results.map(result => result.message).join('; ') };
}
