import { loadGitFileIcons, appendGitFileLabel } from './git-file-icons.mjs';
import { gitFileStatus } from './git-status.mjs';
import { installGitFilePreview } from './git-file-preview.mjs';

export function installGitFiles(request, { onSelect, onClose, onIcons } = {}) {
    const tree = document.querySelector('#git-files');
    const treeStatus = document.querySelector('#git-files-status');
    let checkout;
    let version;
    let treeGeneration = 0;
    let loadingVersion;
    let icons;
    const openDirectories = new Set();
    const visibleCounts = new Map();
    const pageSize = 200;
    const filePreview = installGitFilePreview(request, { onSelect, onClose });

    function render(files) {
        const root = { directories: new Map(), files: [] };
        for (const file of files) {
            const parts = file.path.split('/');
            let directory = root;
            let directoryPath = '';
            const status = gitFileStatus(file);
            for (const part of parts.slice(0, -1)) {
                directoryPath = directoryPath ? `${directoryPath}/${part}` : part;
                if (!directory.directories.has(part)) directory.directories.set(part,
                    { path: directoryPath, directories: new Map(), files: [] });
                directory = directory.directories.get(part);
                if (status && !['deleted', 'submodule'].includes(status.color)) {
                    const priority = status.color === 'conflicting' ? 4 : status.color === 'modified' ? 2 : 1;
                    if (!directory.status || directory.status.priority < priority) directory.status = { ...status, priority };
                }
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
                    summary.dataset.gitFocusControl = 'directory';
                    summary.dataset.gitFocusPath = child.path;
                    const icon = document.createElement('img');
                    icon.className = 'git-tree-icon';
                    icon.alt = '';
                    icon.src = icons.folder(child.path, disclosure.open);
                    const label = document.createElement('span');
                    label.className = 'git-tree-name';
                    label.textContent = name;
                    summary.title = child.path;
                    summary.append(icon, label);
                    if (child.status) {
                        summary.dataset.gitStatus = child.status.color;
                        const badge = document.createElement('span');
                        badge.className = 'git-tree-directory-status';
                        badge.setAttribute('aria-label', 'Contains changes');
                        summary.append(badge);
                    }
                    const nested = document.createElement('ul');
                    if (disclosure.open) append(nested, child);
                    disclosure.addEventListener('toggle', () => {
                        if (!disclosure.isConnected) return;
                        icon.src = icons.folder(child.path, disclosure.open);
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
                button.dataset.gitFocusControl = 'file';
                button.dataset.gitFocusPath = file.path;
                if (filePreview.selected?.path === file.path) button.setAttribute('aria-current', 'true');
                button.title = file.path;
                appendGitFileLabel(button, file, icons);
                button.setAttribute('aria-label', `${file.path}${file.kind === 'submodule' ? ', submodule' : ''}`
                    + (file.renameFrom ? `, renamed from ${file.renameFrom}` : '')
                    + (file.index || file.worktree ? `, index ${file.index ?? ' '}, working tree ${file.worktree ?? ' '}` : ''));
                button.addEventListener('click', () => { void filePreview.select(file.path, 'content'); });
                item.append(button);
                list.append(item);
            }
            if (entries.length > limit) {
                const item = document.createElement('li');
                const more = document.createElement('button');
                more.type = 'button';
                more.className = 'quiet';
                more.dataset.gitFocusControl = 'page';
                more.dataset.gitFocusPath = directoryPath;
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
        const active = tree.contains(document.activeElement)
            ? document.activeElement.closest('[data-git-focus-control]') : undefined;
        const focusedControl = active && {
            control: active.dataset.gitFocusControl,
            path: active.dataset.gitFocusPath
        };
        tree.replaceChildren();
        append(tree, root);
        if (focusedControl) {
            [...tree.querySelectorAll('[data-git-focus-control]')]
                .find(node => node.dataset.gitFocusControl === focusedControl.control
                    && node.dataset.gitFocusPath === focusedControl.path)?.focus({ preventScroll: true });
        }
    }

    async function refresh(snapshot) {
        if (snapshot?.state !== 'available') {
            close();
            return;
        }
        if (snapshot.checkout !== checkout) {
            close();
            checkout = snapshot.checkout;
            filePreview.setCheckout(checkout);
        }
        if (snapshot.version === version || snapshot.version === loadingVersion) return;
        const id = ++treeGeneration;
        loadingVersion = snapshot.version;
        const expectedCheckout = checkout;
        treeStatus.textContent = 'Reading files...';
        if (filePreview.selected) void filePreview.select(filePreview.selected.path, filePreview.selected.side,
            { reveal: false, revision: filePreview.selected.revision });
        try {
            const [result, loadedIcons] = await Promise.all([
                request('repository/files'), icons ? Promise.resolve(icons) : loadGitFileIcons()
            ]);
            if (id !== treeGeneration || checkout !== expectedCheckout) return;
            if (!icons) {
                icons = loadedIcons;
                onIcons?.(icons);
            }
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
        checkout = undefined;
        version = undefined;
        loadingVersion = undefined;
        openDirectories.clear();
        visibleCounts.clear();
        tree.replaceChildren();
        filePreview.close();
        treeStatus.textContent = '';
    }

    return {
        refresh,
        select: filePreview.select,
        close,
        closePreview: filePreview.closePreview
    };
}
