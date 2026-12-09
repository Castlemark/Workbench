import { renderFileChanges } from './preview.mjs';
import { restartSurfaceReveal } from './motion.mjs';
import { openGitFile } from './git-open-file.mjs';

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

    async function select(path, side, { reveal = true } = {}) {
        selected = { path, side };
        tree.querySelectorAll('[data-git-file][aria-current]').forEach(button => button.removeAttribute('aria-current'));
        tree.querySelector(`[data-git-file="${CSS.escape(path)}"]`)?.setAttribute('aria-current', 'true');
        const id = ++contentGeneration;
        const expectedCheckout = checkout;
        const opening = preview.hidden;
        preview.hidden = false;
        preview.toggleAttribute('data-git-diff', side !== 'content');
        if (reveal) onSelect?.(opening);
        restartSurfaceReveal(preview, { fade: true });
        openButton.hidden = true;
        openButton.disabled = false;
        title.textContent = `${path}${side === 'content' ? '' : ` — ${side} diff`}`;
        content.replaceChildren();
        status.textContent = 'Loading...';
        try {
            const params = new URLSearchParams({ path, ...(side === 'content' ? {} : { side }) });
            const result = await request(`repository/${side === 'content' ? 'content' : 'diff'}?${params}`);
            if (id !== contentGeneration || !checkout || checkout !== expectedCheckout) return;
            if (result.checkout !== expectedCheckout) {
                status.textContent = 'Checkout changed. Refresh the repository before inspecting files.';
                return;
            }
            status.textContent = '';
            if (result.binary) {
                status.textContent = 'Binary diff; text content is not available.';
                return;
            }
            if (side === 'content') {
                const pre = document.createElement('pre');
                pre.textContent = result.text;
                content.append(pre);
                openButton.hidden = false;
            } else {
                content.append(renderFileChanges({ patches: [{ name: path, text: result.text }] }));
            }
        } catch (error) {
            if (id !== contentGeneration || checkout !== expectedCheckout) return;
            status.textContent = `Cannot inspect ${path}: ${error.message}`;
        }
    }

    openButton.addEventListener('click', async () => {
        const target = selected;
        if (!target || target.side !== 'content') return;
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
