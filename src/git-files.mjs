import { renderFileChanges } from './preview.mjs';
import { motionAllowed } from './motion.mjs';

export function installGitFiles(request) {
    const tree = document.querySelector('#git-files');
    const treeStatus = document.querySelector('#git-files-status');
    const preview = document.querySelector('#git-file-preview');
    const title = document.querySelector('#git-file-title');
    const openButton = document.querySelector('#git-file-open');
    const status = document.querySelector('#git-file-status');
    const content = document.querySelector('#git-file-content');
    let checkout;
    let version;
    let treeGeneration = 0;
    let loadingVersion;
    let contentGeneration = 0;
    let selected;
    const openDirectories = new Set();
    const visibleCounts = new Map();
    const pageSize = 200;

    function render(files) {
        const root = { directories: new Map(), files: [] };
        for (const file of files) {
            const parts = file.path.split('/');
            let directory = root;
            let directoryPath = '';
            for (const part of parts.slice(0, -1)) {
                directoryPath = directoryPath ? `${directoryPath}/${part}` : part;
                if (!directory.directories.has(part)) directory.directories.set(part,
                    { path: directoryPath, directories: new Map(), files: [] });
                directory = directory.directories.get(part);
            }
            directory.files.push({ ...file, name: parts.at(-1) });
        }
        function append(list, directory) {
            const entries = [
                ...[...directory.directories].map(([name, child]) => ({ name, child })),
                ...directory.files.map(file => ({ file }))
            ];
            const directoryPath = directory.path ?? '';
            const limit = visibleCounts.get(directoryPath) ?? pageSize;
            for (const entry of entries.slice(0, limit)) {
                const item = document.createElement('li');
                if (entry.child) {
                    const { name, child } = entry;
                    const disclosure = document.createElement('details');
                    disclosure.open = openDirectories.has(child.path);
                    const summary = document.createElement('summary');
                    summary.textContent = name;
                    const nested = document.createElement('ul');
                    if (disclosure.open) append(nested, child);
                    disclosure.addEventListener('toggle', () => {
                        if (!disclosure.isConnected) return;
                        if (disclosure.open) {
                            openDirectories.add(child.path);
                            nested.replaceChildren();
                            append(nested, child);
                        } else {
                            openDirectories.delete(child.path);
                            nested.replaceChildren();
                        }
                    });
                    disclosure.append(summary, nested);
                    item.append(disclosure);
                    list.append(item);
                    continue;
                }
                const { file } = entry;
                const button = document.createElement('button');
                button.type = 'button';
                button.dataset.gitFile = file.path;
                if (selected?.path === file.path) button.setAttribute('aria-current', 'true');
                button.textContent = `${file.name}${file.renameFrom ? ` (renamed from ${file.renameFrom})` : ''}`
                    + `${file.kind === 'submodule' ? ' (submodule)' : ''}`
                    + (file.index || file.worktree ? ` [${file.index ?? ' '}${file.worktree ?? ' '}]` : '');
                button.setAttribute('aria-label', `${file.path}${file.kind === 'submodule' ? ', submodule' : ''}`
                    + (file.renameFrom ? `, renamed from ${file.renameFrom}` : '')
                    + (file.index || file.worktree ? `, index ${file.index ?? ' '}, working tree ${file.worktree ?? ' '}` : ''));
                button.addEventListener('click', () => { void select(file.path, 'content'); });
                item.append(button);
                list.append(item);
            }
            if (entries.length > limit) {
                const item = document.createElement('li');
                const more = document.createElement('button');
                more.type = 'button';
                more.className = 'quiet';
                more.textContent = `Show more (${Math.min(limit, entries.length)} of ${entries.length} shown)`;
                more.addEventListener('click', () => {
                    visibleCounts.set(directoryPath, limit + pageSize);
                    list.replaceChildren();
                    append(list, directory);
                    (list.querySelector('.quiet') ?? list.querySelector('li:last-child button'))?.focus({ preventScroll: true });
                });
                item.append(more);
                list.append(item);
            }
        }
        const focusedPath = tree.contains(document.activeElement) ? document.activeElement.dataset.gitFile : undefined;
        tree.replaceChildren();
        append(tree, root);
        if (focusedPath) [...tree.querySelectorAll('[data-git-file]')]
            .find(button => button.dataset.gitFile === focusedPath)?.focus({ preventScroll: true });
    }

    async function select(path, side) {
        selected = { path, side };
        tree.querySelectorAll('[data-git-file][aria-current]').forEach(button => button.removeAttribute('aria-current'));
        tree.querySelector(`[data-git-file="${CSS.escape(path)}"]`)?.setAttribute('aria-current', 'true');
        const id = ++contentGeneration;
        const expectedCheckout = checkout;
        preview.hidden = false;
        preview.classList.remove('surface-reveal');
        if (motionAllowed()) {
            void preview.offsetWidth;
            preview.classList.add('surface-reveal');
        }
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

    preview.addEventListener('animationend', event => {
        if (event.target === preview && event.animationName === 'surface-reveal') preview.classList.remove('surface-reveal');
    });

    openButton.addEventListener('click', async () => {
        const target = selected;
        if (!target || target.side !== 'content') return;
        const id = contentGeneration;
        const expectedCheckout = checkout;
        openButton.disabled = true;
        try {
            await request('repository/open', { path: target.path });
            if (id !== contentGeneration || checkout !== expectedCheckout) return;
            status.textContent = `Opened ${target.path} in the default application.`;
        } catch (error) {
            if (id !== contentGeneration || checkout !== expectedCheckout) return;
            status.textContent = `Cannot open ${target.path}: ${error.message}`;
        } finally {
            if (id === contentGeneration && checkout === expectedCheckout) openButton.disabled = false;
        }
    });

    async function refresh(snapshot) {
        if (snapshot?.state !== 'available') {
            close();
            return;
        }
        if (snapshot.checkout !== checkout) {
            close();
            checkout = snapshot.checkout;
        }
        if (snapshot.version === version || snapshot.version === loadingVersion) return;
        const id = ++treeGeneration;
        loadingVersion = snapshot.version;
        const expectedCheckout = checkout;
        treeStatus.textContent = 'Reading files...';
        if (selected) void select(selected.path, selected.side);
        try {
            const result = await request('repository/files');
            if (id !== treeGeneration || checkout !== expectedCheckout) return;
            if (result.checkout !== expectedCheckout) {
                tree.replaceChildren();
                treeStatus.textContent = 'Checkout changed. Refresh the repository before browsing files.';
                return;
            }
            if (result.version !== snapshot.version) {
                treeStatus.textContent = 'Repository changed while loading files. Refresh to try again.';
                return;
            }
            render(result.files);
            version = snapshot.version;
            treeStatus.textContent = result.files.length ? '' : 'No repository files.';
        } catch (error) {
            if (id !== treeGeneration || checkout !== expectedCheckout) return;
            tree.replaceChildren();
            treeStatus.textContent = `Cannot read repository files: ${error.message}`;
        } finally {
            if (id === treeGeneration) loadingVersion = undefined;
        }
    }

    function close() {
        treeGeneration++;
        contentGeneration++;
        checkout = undefined;
        version = undefined;
        loadingVersion = undefined;
        selected = undefined;
        openDirectories.clear();
        visibleCounts.clear();
        tree.replaceChildren();
        preview.hidden = true;
        preview.classList.remove('surface-reveal');
        openButton.hidden = true;
        openButton.disabled = false;
        content.replaceChildren();
        status.textContent = '';
        treeStatus.textContent = '';
    }

    return { refresh, select, close };
}
