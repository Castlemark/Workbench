import { createHash } from 'node:crypto';
import { requireValue } from './errors.mjs';
import { runGit } from './git.mjs';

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
