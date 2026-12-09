import { renderFileChanges } from './preview.mjs';
import { restartSurfaceReveal } from './motion.mjs';
import { openGitFile } from './git-open-file.mjs';

export async function readGitFilePreview(request, path, side, revision) {
    const route = side === 'revision' ? 'revision-content' : side === 'comparison' ? 'comparison'
        : side === 'content' ? 'content' : 'diff';
    const params = new URLSearchParams({ path, ...(revision ?? {}),
        ...(['staged', 'unstaged'].includes(side) ? { side } : {}) });
    return request(`repository/${route}?${params}`);
}

export function renderGitFilePreview(result, path, side, status, content) {
    const sparse = result.source === 'sparse-index';
    status.textContent = sparse
        ? 'Sparse-checkout file: showing index content because the working file is not materialized.' : '';
    content.replaceChildren();
    if (result.binary) {
        status.textContent = `${sparse ? 'Sparse index content. ' : ''}Binary diff; text content is not available.`;
    } else if (side === 'content' || side === 'revision') {
        const pre = document.createElement('pre');
        pre.textContent = result.text;
        content.append(pre);
    } else {
        content.append(renderFileChanges({ patches: [{ name: path, text: result.text }] }));
    }
}

export function installGitFilePreview(request, { onSelect, onClose } = {}) {
    const tree = document.querySelector('#git-files');
    const preview = document.querySelector('#git-file-preview');
    const title = document.querySelector('#git-file-title');
    const openButton = document.querySelector('#git-file-open');
    const status = document.querySelector('#git-file-status');
    const content = document.querySelector('#git-file-content');
    let checkout;
    let contentGeneration = 0;
    let selected;

    async function select(path, side, { reveal = true, revision } = {}) {
        selected = { path, side, revision };
        tree.querySelectorAll('[data-git-file][aria-current]').forEach(button => button.removeAttribute('aria-current'));
        tree.querySelector(`[data-git-file="${CSS.escape(path)}"]`)?.setAttribute('aria-current', 'true');
        const id = ++contentGeneration;
        const expectedCheckout = checkout;
        const opening = preview.hidden;
        preview.hidden = false;
        preview.toggleAttribute('data-git-diff', !['content', 'revision'].includes(side));
        if (reveal) onSelect?.(opening);
        restartSurfaceReveal(preview, { fade: true });
        openButton.hidden = true;
        openButton.disabled = false;
        title.textContent = `${path}${['content', 'revision'].includes(side) ? '' : ` — ${side} diff`}`;
        content.replaceChildren();
        status.textContent = 'Loading...';
        try {
            const result = await readGitFilePreview(request, path, side, revision);
            if (id !== contentGeneration || !checkout || checkout !== expectedCheckout) return;
            if (result.checkout !== expectedCheckout) {
                status.textContent = 'Checkout changed. Refresh the repository before inspecting files.';
                return;
            }
            renderGitFilePreview(result, path, side, status, content);
            openButton.hidden = result.binary ? side !== 'comparison' : !['content', 'revision', 'comparison'].includes(side);
        } catch (error) {
            if (id !== contentGeneration || checkout !== expectedCheckout) return;
            status.textContent = `Cannot inspect ${path}: ${error.message}`;
        }
    }

    openButton.addEventListener('click', async () => {
        const target = selected;
        if (!target) return;
        const id = contentGeneration;
        const expectedCheckout = checkout;
        openButton.disabled = true;
        try {
            await openGitFile(request, target.path, {
                isCurrent: () => id === contentGeneration && checkout === expectedCheckout,
                onSuccess: message => { status.textContent = message; },
                onError: message => { status.textContent = message; }
            });
        } finally {
            if (id === contentGeneration && checkout === expectedCheckout) openButton.disabled = false;
        }
    });

    function closePreview() {
        contentGeneration++;
        selected = undefined;
        tree.querySelectorAll('[data-git-file][aria-current]').forEach(button => button.removeAttribute('aria-current'));
        const wasOpen = !preview.hidden;
        const returnFocus = preview.contains(document.activeElement);
        preview.hidden = true;
        preview.classList.remove('surface-reveal');
        openButton.hidden = true;
        openButton.disabled = false;
        content.replaceChildren();
        status.textContent = '';
        if (wasOpen) onClose?.(returnFocus);
    }

    function close() {
        checkout = undefined;
        closePreview();
    }

    document.querySelector('#git-file-close').addEventListener('click', closePreview);
    return {
        select,
        closePreview,
        close,
        setCheckout(value) { checkout = value; },
        get selected() { return selected; }
    };
}
