import { mountGraph } from './git-history-graph.mjs';
import { webUrl } from './link-target.mjs';
import { openGitFile } from './git-open-file.mjs';
import { restartSurfaceReveal } from './motion.mjs';

export function installGitHistory(request) {
    const section = document.querySelector('#git-history-group');
    const viewport = document.querySelector('#git-history');
    const status = document.querySelector('#git-history-status');
    const selection = document.querySelector('#git-history-selection');
    const detail = document.querySelector('#git-revision-detail');
    const more = document.querySelector('#git-history-more');
    const retry = document.querySelector('#git-history-retry');
    let page;
    let checkout;
    let generation = 0;
    let loading = false;
    let refreshQueued;
    let detailGeneration = 0;
    let comparisonGeneration = 0;
    let comparisonBase;
    let activeComparison;
    let snapshotVersion;
    let expandedCommit;
    let filePreview;
    let pendingParent;

    function resetDetail() {
        pendingParent = undefined;
        detailGeneration++;
        activeComparison = undefined;
        filePreview = undefined;
        expandedCommit = undefined;
        detail?.replaceChildren();
        graph.showDetail();
    }

    async function previewFile(trigger, path, side, revision) {
        filePreview?.remove();
        const expectedCheckout = checkout;
        const block = document.createElement('section');
        filePreview = block;
        block.className = 'git-revision-preview surface-fade';
        const heading = document.createElement('h4');
        heading.textContent = `${path} — ${side === 'revision' ? 'file at revision' : 'diff'}`;
        const close = document.createElement('button');
        close.type = 'button';
        close.id = 'git-revision-preview-close';
        close.textContent = 'Close file preview';
        close.addEventListener('click', () => {
            filePreview = undefined;
            block.remove();
            if (trigger.isConnected) trigger.focus();
            else graph.focusSelection();
        });
        const status = document.createElement('p');
        status.id = 'git-revision-preview-status';
        status.setAttribute('role', 'status');
        status.textContent = 'Loading...';
        const content = document.createElement('div');
        content.id = 'git-revision-preview-content';
        block.append(heading, close, status, content);
        trigger.closest('li').append(block);
        close.focus({ preventScroll: true });
        block.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        restartSurfaceReveal(block, { fade: true });
        try {
            const { readGitFilePreview, renderGitFilePreview } = await import('./git-file-preview.mjs');
            const result = await readGitFilePreview(request, path, side, revision);
            if (filePreview !== block || checkout !== expectedCheckout) return;
            if (result.checkout !== expectedCheckout) throw new Error('Checkout changed. Refresh and retry.');
            renderGitFilePreview(result, path, side, status, content);
        } catch (error) {
            if (filePreview === block && checkout === expectedCheckout) status.textContent = `Cannot inspect ${path}: ${error.message}`;
        }
    }
    function copyButton(value, label, key, feedback) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.copy = key;
        button.textContent = label;
        button.addEventListener('click', async () => {
            const id = detailGeneration;
            try {
                await navigator.clipboard.writeText(value);
                if (id === detailGeneration) feedback.textContent = `Copied ${label.toLowerCase()}.`;
            } catch (error) {
                if (id === detailGeneration) feedback.textContent = `Cannot copy: ${error.message}`;
            }
        });
        return button;
    }
    function appendMessage(node, text) {
        const expression = /https?:\/\/[^\s<>"']+/gi;
        let last = 0;
        for (const match of text.matchAll(expression)) {
            const url = webUrl(match[0]);
            if (!url || url.username || url.password
                || [...url.searchParams.keys()].some(key => /(?:token|secret|password|credential|api[-_]?key|auth)/i.test(key))) continue;
            node.append(document.createTextNode(text.slice(last, match.index)));
            const link = document.createElement('a');
            link.href = url.href;
            link.dataset.workbenchWebLink = '';
            link.textContent = match[0];
            node.append(link);
            last = match.index + match[0].length;
        }
        node.append(document.createTextNode(text.slice(last)));
    }
    function copyPaths(item, file, feedback) {
        const slash = checkout.includes('\\') ? '\\' : '/';
        for (const [filePath, prefix] of [[file.path, ''], ...(file.oldPath ? [[file.oldPath, 'old ']] : [])]) {
            const absolute = `${checkout.replace(/[\\/]$/, '')}${slash}${filePath.replace(/\//g, slash)}`;
            item.append(copyButton(filePath, `Copy ${prefix}relative path`, `${prefix}relative-path`, feedback),
                copyButton(absolute, `Copy ${prefix}absolute path`, `${prefix}absolute-path`, feedback));
        }
        const open = document.createElement('button');
        open.type = 'button';
        open.textContent = 'Open in default application';
        open.addEventListener('click', () => {
            const id = detailGeneration;
            const expectedCheckout = checkout;
            void openGitFile(request, file.path, {
                isCurrent: () => id === detailGeneration && checkout === expectedCheckout,
                onSuccess: message => { feedback.textContent = message; },
                onError: message => { feedback.textContent = message; }
            });
        });
        item.append(open);
    }
    async function compare(to, container) {
        const from = comparisonBase;
        if (!from) return;
        activeComparison = { to, container };
        const id = detailGeneration;
        const comparisonId = ++comparisonGeneration;
        const expectedCheckout = checkout;
        container.textContent = 'Comparing revisions...';
        try {
            const result = await request(`repository/comparison?${new URLSearchParams({ from, to })}`);
            if (id !== detailGeneration || comparisonId !== comparisonGeneration || checkout !== expectedCheckout) return;
            if (result.checkout !== expectedCheckout) throw new Error('Checkout changed. Refresh and retry.');
            container.replaceChildren();
            const description = document.createElement('p');
            description.textContent = `Comparing ${from} → ${to}: ${result.files.length} changed files`;
            container.append(description);
            const list = document.createElement('ul');
            for (const file of result.files) {
                const item = document.createElement('li');
                const button = document.createElement('button');
                button.type = 'button';
                button.dataset.comparisonDiff = file.path;
                button.textContent = `${file.status}: ${file.oldPath ? `${file.oldPath} → ` : ''}${file.path}`
                    + (file.source === 'sparse-index' ? ' (sparse index)' : '');
                button.addEventListener('click', () => { void previewFile(button, file.path, 'comparison', { from, to }); });
                item.append(button);
                copyPaths(item, file, detail.querySelector('#git-revision-feedback'));
                list.append(item);
            }
            container.append(list);
            restartSurfaceReveal(container, { fade: true });
        } catch (error) {
            if (id === detailGeneration && comparisonId === comparisonGeneration && checkout === expectedCheckout) {
                container.textContent = `Cannot compare revisions: ${error.message}`;
            }
        }
    }
    async function inspect(commit, { preserve = false } = {}) {
        if (!detail) return;
        const previousTo = preserve ? activeComparison?.to : undefined;
        filePreview = undefined;
        activeComparison = undefined;
        const id = ++detailGeneration;
        const expectedCheckout = checkout;
        if (!preserve) detail.textContent = 'Loading revision...';
        expandedCommit = commit.id;
        graph.showDetail(commit.id);
        try {
            const result = await request(`repository/revision?${new URLSearchParams({ oid: commit.id })}`);
            if (id !== detailGeneration || checkout !== expectedCheckout) return;
            if (result.checkout !== expectedCheckout) throw new Error('Checkout changed. Refresh and retry.');
            const feedback = document.createElement('p');
            feedback.id = 'git-revision-feedback';
            feedback.setAttribute('role', 'status');
            const capability = document.createElement('p');
            capability.textContent = 'Editor integration is unavailable. The default application may not be an editor.';
            const message = document.createElement('div');
            message.className = 'git-revision-message';
            appendMessage(message, result.commit.message);
            const columns = document.createElement('div');
            columns.className = 'git-revision-columns';
            const commitDetails = document.createElement('section');
            commitDetails.setAttribute('aria-label', 'Commit details');
            const fileDetails = document.createElement('section');
            fileDetails.setAttribute('aria-label', 'Changed files and comparisons');
            columns.append(commitDetails, fileDetails);
            const metadata = document.createElement('dl');
            metadata.className = 'git-revision-metadata';
            const identity = ({ name, email }) => `${name} <${email}>`;
            const { author, committer, parents } = result.commit;
            const date = new Date(author.date);
            const parentStatus = document.createElement('span');
            parentStatus.className = 'git-parent-status';
            parentStatus.setAttribute('role', 'status');
            for (const [label, value] of [
                ['Commit', result.commit.id],
                ['Parents', parents.join(', ') || 'None (root commit)'],
                ['Author', identity(author)],
                ['Committer', identity(committer)],
                ['Date', Number.isNaN(date.getTime()) ? author.date : date.toString()]
            ]) {
                const row = document.createElement('div');
                const term = document.createElement('dt');
                term.textContent = `${label}:`;
                const definition = document.createElement('dd');
                definition.textContent = value;
                if (label === 'Parents' && parents.length) {
                    definition.replaceChildren();
                    for (const parent of parents) {
                        if (definition.firstChild) definition.append(', ');
                        const link = document.createElement('a');
                        link.href = `#${parent}`;
                        link.textContent = parent;
                        link.addEventListener('click', event => {
                            event.preventDefault();
                            pendingParent = parent;
                            followParent();
                        });
                        definition.append(link);
                    }
                    definition.append(parentStatus);
                }
                if (label === 'Committer') definition.title = committer.date;
                row.append(term, ' ', definition);
                metadata.append(row);
            }
            commitDetails.append(metadata, message, copyButton(commit.id, 'Copy hash', 'hash', feedback),
                copyButton(result.commit.subject, 'Copy subject', 'subject', feedback));
            for (const ref of result.refs) {
                if (!ref.tag) continue;
                const item = document.createElement('p');
                appendMessage(item, `Tagger: ${ref.tag.tagger} ${ref.tag.date}\n${ref.tag.message}`);
                commitDetails.append(item);
            }
            for (const stash of result.stashes) {
                const item = document.createElement('p');
                item.textContent = `${stash.name}: ${stash.subject}`;
                item.append(copyButton(stash.name, 'Copy stash name', 'stash', feedback));
                commitDetails.append(item);
            }
            const files = document.createElement('ul');
            for (const file of result.files) {
                const item = document.createElement('li');
                const diff = document.createElement('button');
                diff.type = 'button';
                diff.dataset.revisionDiff = file.path;
                diff.textContent = `${file.status}: ${file.oldPath ? `${file.oldPath} → ` : ''}${file.path}`;
                diff.addEventListener('click', () => { void previewFile(diff, file.path, 'comparison',
                    { from: result.commit.parents[0] ?? 'root', to: commit.id }); });
                const content = document.createElement('button');
                content.type = 'button';
                content.dataset.revisionContent = file.path;
                content.textContent = 'View at revision';
                content.addEventListener('click', () => { void previewFile(content, file.path, 'revision', { oid: commit.id }); });
                item.append(diff, content);
                copyPaths(item, file, feedback);
                files.append(item);
            }
            fileDetails.append(files, capability, feedback);
            const controls = document.createElement('div');
            const base = document.createElement('button');
            base.id = 'git-comparison-base';
            base.type = 'button';
            base.textContent = 'Set comparison base';
            const baseLabel = document.createElement('span');
            const buttons = [];
            const updateBase = () => {
                baseLabel.textContent = comparisonBase ? `Base: ${comparisonBase}` : 'No comparison base selected';
                buttons.forEach(button => { button.disabled = !comparisonBase; });
            };
            base.addEventListener('click', () => {
                comparisonBase = commit.id;
                comparisonGeneration++;
                activeComparison = undefined;
                comparison.replaceChildren();
                updateBase();
            });
            controls.append(base, baseLabel);
            const comparison = document.createElement('div');
            for (const [id, label, to] of [
                ['git-compare-selected', 'Compare with selected commit', commit.id],
                ['git-compare-index', 'Compare with index', 'index'],
                ['git-compare-working', 'Compare with working tree', 'working']
            ]) {
                const button = document.createElement('button');
                button.id = id;
                button.type = 'button';
                button.textContent = label;
                button.addEventListener('click', () => { void compare(to, comparison); });
                buttons.push(button);
                controls.append(button);
            }
            updateBase();
            fileDetails.append(controls, comparison);
            detail.replaceChildren(columns);
            restartSurfaceReveal(detail, { fade: true });
            if (previousTo && comparisonBase) void compare(previousTo, comparison);
        } catch (error) {
            if (id === detailGeneration && checkout === expectedCheckout) detail.textContent = `Cannot inspect revision: ${error.message}`;
        }
    }
    const graph = mountGraph(viewport, { detail, onSelect(commit, { activate = false } = {}) {
        pendingParent = undefined;
        if (activate && expandedCommit === commit.id) {
            resetDetail();
            return;
        }
        selection.textContent = `${commit.subject || '(no subject)'} — ${commit.id} · ${commit.author ?? ''} ${commit.date ?? ''}`;
        void inspect(commit);
    }, onSelectWorking() {
        selection.textContent = '';
        resetDetail();
        document.querySelector('#git-changes-group').open = true;
        document.querySelector('#git-message').focus();
    } });
    function followParent() {
        if (!pendingParent || loading) return;
        const parentStatus = detail.querySelector('.git-parent-status');
        if (graph.select(pendingParent, { notify: true })) {
            graph.focusSelection();
        } else if (!retry.hidden) {
            pendingParent = undefined;
            if (parentStatus) parentStatus.textContent = 'Could not load the parent. Reload history and try again.';
        } else if (page?.next) {
            if (parentStatus) parentStatus.textContent = 'Loading older history...';
            void read({ older: true });
        } else {
            pendingParent = undefined;
            if (parentStatus) parentStatus.textContent = 'Parent is not available in this history.';
        }
    }
    function showPage() {
        status.textContent = page.complete ? graph.size ? `${graph.size} commits. All history loaded.` : 'No commits yet.'
            : `${graph.size} commits loaded. Older history available.`;
        more.hidden = page.complete;
        more.disabled = false;
        retry.hidden = true;
    }
    async function read({ older = false, force = false } = {}) {
        if (!checkout) return;
        if (loading) {
            if (!older) refreshQueued = { force: force || refreshQueued?.force === true };
            return;
        }
        const id = generation;
        loading = true;
        more.disabled = true;
        section.setAttribute('aria-busy', 'true');
        try {
            const query = older ? `?${new URLSearchParams(page.next)}` : '';
            let next = await request(`repository/history${query}`);
            if (id !== generation) return;
            if (next.checkout !== checkout) throw new Error('Repository changed. Reopen the panel.');
            if (older) {
                graph.update({ metadata: next, append: next.commits });
            } else if (force || next.version !== page?.version) {
                const previousSelection = graph.selectedId;
                const workingSelected = graph.isWorkingSelected;
                const hadSelection = selection.textContent !== '';
                const previousScroll = viewport.scrollTop;
                const previousLeft = viewport.scrollLeft;
                const previousSize = graph.size;
                const commits = [...next.commits];
                while (next.next && commits.length < previousSize) {
                    next = await request(`repository/history?${new URLSearchParams(next.next)}`);
                    if (id !== generation) return;
                    if (next.checkout !== checkout) throw new Error('Repository changed. Reopen the panel.');
                    commits.push(...next.commits);
                }
                const retained = previousSelection && commits.some(commit => commit.id === previousSelection);
                if (hadSelection && !retained) resetDetail();
                viewport.scrollTop = retained ? previousScroll : 0;
                viewport.scrollLeft = previousLeft;
                graph.update({ reset: true, metadata: next, append: commits,
                    ...(retained ? { select: previousSelection } : workingSelected ? { selectWorking: true } : {}) });
                if (retained && expandedCommit && page && next.version !== page.version) {
                    void inspect({ id: previousSelection }, { preserve: true });
                }
                if (page) {
                    selection.textContent = hadSelection && !retained
                        ? 'Selected commit is no longer in the reloaded page. Load older history to find it, or select another commit.'
                        : selection.textContent;
                    status.textContent = 'History changed. Pagination restarted.';
                }
            } else {
                return;
            }
            const restarted = !older && page && next.version !== page.version;
            page = next;
            showPage();
            if (restarted) status.textContent += ' History changed; pagination restarted.';
        } catch (error) {
            if (id !== generation) return;
            status.textContent = `History incomplete: ${error.message}`;
            retry.hidden = false;
            more.disabled = true;
        } finally {
            if (id === generation) {
                loading = false;
                section.removeAttribute('aria-busy');
                if (page && retry.hidden) more.disabled = false;
                if (refreshQueued) {
                    const queued = refreshQueued;
                    refreshQueued = undefined;
                    void read(queued);
                } else if (pendingParent) followParent();
            }
        }
    }
    more.addEventListener('click', () => { if (page?.next) void read({ older: true }); });
    retry.addEventListener('click', () => { void read({ force: true }); });
    return {
        refresh(snapshot) {
            if (snapshot?.state !== 'available') {
                resetDetail();
                snapshotVersion = undefined;
                section.hidden = true;
                generation++;
                loading = false;
                refreshQueued = undefined;
                section.removeAttribute('aria-busy');
                return;
            }
            section.hidden = false;
            const workingChanges = snapshot.changes?.length ?? 0;
            if (checkout !== snapshot.checkout) {
                resetDetail();
                comparisonBase = undefined;
                snapshotVersion = undefined;
                generation++;
                loading = false;
                refreshQueued = undefined;
                checkout = snapshot.checkout;
                page = undefined;
                graph.update({ reset: true, workingChanges });
                selection.textContent = '';
                status.textContent = 'Loading history...';
            } else {
                graph.workingChanges(workingChanges);
                if (snapshotVersion !== snapshot.version && activeComparison
                    && ['index', 'working'].includes(activeComparison.to)) {
                    void compare(activeComparison.to, activeComparison.container);
                }
            }
            snapshotVersion = snapshot.version;
            void read();
        },
        close() {
            resetDetail();
            comparisonBase = undefined;
            snapshotVersion = undefined;
            generation++;
            loading = false;
            refreshQueued = undefined;
            section.removeAttribute('aria-busy');
        }
    };
}
