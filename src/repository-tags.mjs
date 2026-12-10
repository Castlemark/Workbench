import { requireValue } from './errors.mjs';
import { runGit } from './git.mjs';
import { planTagPush } from './repository-push.mjs';

const tags = 'refs/tags/';
export const tagFields = {
    'create-tag': ['target', 'name', 'type', 'message', 'remote'],
    'delete-tag': ['target', 'remotes'],
    'push-tag': ['target', 'remotes', 'force'],
    'delete-remote-tag': ['target', 'remotes']
};

export async function planTag(input, { checkout, refs, activeOperation, pushOptions }, revisionId) {
    requireValue(!activeOperation, 'Finish the active Git operation before managing tags.');
    if (input.action === 'create-tag') {
        const target = revisionId(input.target);
        const { name, message, type = message === undefined ? 'lightweight' : 'annotated', remote } = input;
        requireValue(typeof name === 'string' && name.length <= 255 && name.length > 0
            && !name.startsWith('-') && !name.includes('\0'), 'Enter a valid tag name.');
        await runGit(checkout, ['check-ref-format', tags + name]).catch(() => requireValue(false, 'Enter a valid tag name.'));
        requireValue(['lightweight', 'annotated'].includes(type)
            && (message === undefined || type === 'annotated' && typeof message === 'string'
                && message.length <= 12000 && !message.includes('\0')), 'Choose a tag type and an optional annotation of at most 12,000 characters.');
        requireValue((await runGit(checkout, ['cat-file', '-t', target])).trim() === 'commit', 'Select a commit.');
        const ref = tags + name;
        requireValue(!refs.some(entry => entry.name === ref), 'A tag with this name already exists.');
        requireValue(remote === undefined || pushOptions.remotes.includes(remote), 'Select a configured remote.');
        const destinations = remote === undefined ? undefined : await planTagPush(checkout, ref, [remote], false, false);
        return {
            args: ['tag', ...(type === 'lightweight' ? ['--no-sign'] : ['-a', '-m', message ?? '']), '--', name, target],
            ...(destinations && { pushCreatedTag: { ref, commit: target, type, destinations } })
        };
    }

    const ref = refs.find(ref => ref.name === input.target && ref.name.startsWith(tags) && !ref.symbolicTarget);
    requireValue(ref, 'Select a current tag.');
    const oid = ref.oid;
    if (input.action !== 'delete-tag') {
        const removing = input.action === 'delete-remote-tag';
        const { remotes, force = false } = input;
        requireValue(typeof force === 'boolean' && Array.isArray(remotes) && remotes.length > 0 && remotes.length <= 16
            && new Set(remotes).size === remotes.length && remotes.every(remote => pushOptions.remotes.includes(remote)),
        'Select one to sixteen configured remotes without duplicates.');
        const destinations = await planTagPush(checkout, ref.name, remotes, removing || force, removing);
        const confirmation = removing || force
            ? `${checkout}\n${removing ? 'Delete remote tag' : 'Replace remote tag if different'} ${ref.name} (${oid})?\n`
                + destinations.map(({ remote, expected, endpoint }) =>
                    `${remote}: ${ref.name} at ${endpoint} (expected: ${expected || 'tag must not exist'})`).join('\n')
                + (removing ? '\nThe local tag is kept.' : '\nThis can change which revision a release tag names.')
            : undefined;
        return { push: { target: ref.name, oid: removing ? '' : oid, destinations, tag: true, removing }, confirmation };
    }
    const { remotes = [] } = input;
    requireValue(Array.isArray(remotes) && remotes.length <= 16 && new Set(remotes).size === remotes.length
        && remotes.every(remote => pushOptions.remotes.includes(remote)), 'Select configured remotes without duplicates.');
    const destinations = remotes.length ? await planTagPush(checkout, ref.name, remotes, true, true) : [];
    return { args: ['update-ref', '--no-deref', '-d', ref.name, oid],
        ...(destinations.length && { deleteTagRemotely: { target: ref.name, oid: '', destinations, tag: true, removing: true } }),
        confirmation: `${checkout}\nDelete local tag ${ref.name} (${oid})?`
            + (destinations.length ? '\nAlso delete from:\n' + destinations.map(({ remote, endpoint, expected }) =>
                `${remote}: ${endpoint} (expected: ${expected})`).join('\n') : ' This does not delete remote tags.') };
}

export async function readCreatedTag(checkout, { ref, commit, type }) {
    const oid = (await runGit(checkout, ['rev-parse', '--verify', ref])).trim();
    const matches = type === 'lightweight' ? oid === commit
        : (await runGit(checkout, ['cat-file', '-t', oid])).trim() === 'tag'
            && (await runGit(checkout, ['rev-parse', '--verify', `${oid}^{commit}`])).trim() === commit;
    requireValue(matches && (await runGit(checkout, ['rev-parse', '--verify', ref])).trim() === oid,
        'The local tag changed before it could be pushed.');
    return oid;
}
