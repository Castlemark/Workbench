import { requireValue } from './errors.mjs';
import { runGit } from './git.mjs';
import { planTagPush } from './repository-push.mjs';

const tags = 'refs/tags/';
export const tagFields = {
    'create-tag': ['target', 'name', 'message'],
    'delete-tag': ['target'],
    'push-tag': ['target', 'remotes', 'force'],
    'delete-remote-tag': ['target', 'remotes']
};

export async function planTag(input, { checkout, refs, activeOperation, pushOptions }, revisionId) {
    requireValue(!activeOperation, 'Finish the active Git operation before managing tags.');
    if (input.action === 'create-tag') {
        const target = revisionId(input.target);
        const { name, message } = input;
        requireValue(typeof name === 'string' && name.length <= 255 && name.length > 0
            && !name.startsWith('-') && !name.includes('\0'), 'Enter a valid tag name.');
        await runGit(checkout, ['check-ref-format', tags + name]).catch(() => requireValue(false, 'Enter a valid tag name.'));
        requireValue(message === undefined || typeof message === 'string' && message.trim()
            && message.length <= 12000 && !message.includes('\0'), 'Enter a nonempty annotation of at most 12,000 characters.');
        requireValue((await runGit(checkout, ['cat-file', '-t', target])).trim() === 'commit', 'Select a commit.');
        return { args: ['tag', ...(message === undefined ? [] : ['-a', '-m', message]), '--', name, target] };
    }
    const ref = refs.find(ref => ref.name === input.target && ref.name.startsWith(tags) && !ref.symbolicTarget);
    requireValue(ref, 'Select a current tag.');
    const oid = (await runGit(checkout, ['rev-parse', '--verify', ref.name])).trim();
    if (input.action !== 'delete-tag') {
        const removing = input.action === 'delete-remote-tag';
        const { remotes, force = false } = input;
        requireValue(typeof force === 'boolean' && Array.isArray(remotes) && remotes.length > 0 && remotes.length <= 16
            && new Set(remotes).size === remotes.length && remotes.every(remote => pushOptions.remotes.includes(remote)),
        'Select one to sixteen configured remotes without duplicates.');
        const destinations = await planTagPush(checkout, ref.name, remotes, removing || force, removing);
        const confirmation = removing || force ? `${checkout}\n${removing ? 'Delete remote tag' : 'Replace remote tag if different'} ${ref.name} (${oid})?\n`
            + destinations.map(({ remote, expected }) => `${remote}: ${ref.name} (expected: ${expected || 'tag must not exist'})`).join('\n')
            + (removing ? '\nThe local tag is kept.' : '\nThis can change which revision a release tag names.') : undefined;
        return { push: { target: ref.name, oid: removing ? '' : oid, destinations, tag: true, removing }, confirmation };
    }
    return { args: ['update-ref', '--no-deref', '-d', ref.name, oid],
        confirmation: `${checkout}\nDelete local tag ${ref.name} (${oid})? This does not delete remote tags.` };
}
