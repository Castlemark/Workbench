import { mountGraph } from './git-history-graph.mjs';
import { webUrl } from './link-target.mjs';
import { openGitFile } from './git-open-file.mjs';
import { animateBlockCollapse, animateBlockSize, restartSurfaceReveal } from './motion.mjs';
import { addGitFileIcon, appendGitFileLabel, appendGitFileRow, styleGitFileAction } from './git-file-icons.mjs';
import { gitFileStatus } from './git-status.mjs';
import { historyColumns, historyDisplay } from './git-history-display.mjs';
import { bindColumnResize } from './git-panel-layout.mjs';

export function installGitHistory(request) {
    const section = document.querySelector('#git-history-group');
    const viewport = document.querySelector('#git-history');
    const status = document.querySelector('#git-history-status');
    const copyStatus = document.querySelector('#git-history-copy-status');
    const selection = document.querySelector('#git-history-selection');
    const detail = document.querySelector('#git-revision-detail');
    const more = document.querySelector('#git-history-more');
    const retry = document.querySelector('#git-history-retry');
    const control = name => document.querySelector(`#git-history-${name}`);
    const findToggle = control('find-toggle');
    const findBar = control('find-bar');
    const find = control('find');
    const findStatus = control('find-status');
    const options = control('options-dialog');
    const branchChoice = control('branches');
    const branchPicker = control('branch-picker');
    const branchList = control('branch-list');
    const branchSearch = control('branch-search');
    const branchValue = control('branch-value');
    const showRemotes = control('show-remotes');
    let branchRefs = [];
    const patternChoice = control('pattern');
    const displayFields = control('display');
    const nextMatch = control('find-next');
    const previousMatch = control('find-previous');
    const head = control('head');
    const nextStash = control('next-stash');
    const previousStash = control('previous-stash');
    let display = historyDisplay();
    let preferencesSupported = false;
    let displayLoading = false;
    let displayEdited = false;
    let displayFormChanged = false;
    let saveDisplay = Promise.resolve();
    let matches = [];
    let matchIndex = -1;
    let messagesOmitted = false;
    let checkout;
    const historyLoading = {
        generation: 0,
        inFlight: false,
        queuedRefresh: undefined,
        scope: '',
        page: undefined,
        hadSelection: false,
        transitionScope(params) {
            const nextScope = params.toString();
            if (nextScope === this.scope) return false;
            this.scope = nextScope;
            this.page = undefined;
            this.hadSelection = false;
            this.invalidate();
            return true;
        },
        transitionCheckout(scope) {
            this.invalidate();
            this.scope = scope;
            this.page = undefined;
            this.hadSelection = false;
        },
        query(older) {
            return older ? `?${new URLSearchParams(this.page.next)}`
                : this.scope ? `?${this.scope}` : '';
        },
        replacePage(next, older) {
            const restarted = !older && this.page && next.version !== this.page.version;
            this.page = next;
            return restarted;
        },
        reconcileSelection(commits, selected) {
            const retained = Boolean(selected && commits.some(commit => commit.id === selected));
            const missing = this.hadSelection && !retained;
            if (missing) this.hadSelection = false;
            return { retained, missing };
        },
        markSelected() {
            this.hadSelection = true;
        },
        clearSelection() {
            this.hadSelection = false;
        },
        invalidate() {
            this.generation++;
            this.inFlight = false;
            this.queuedRefresh = undefined;
        },
        isCurrent(id) {
            return id === this.generation;
        },
        begin({ older, force }) {
            if (this.inFlight) {
                if (!older) this.queuedRefresh = { force: force || this.queuedRefresh?.force === true };
                return;
            }
            this.inFlight = true;
            return this.generation;
        },
        finish() {
            this.inFlight = false;
            const queued = this.queuedRefresh;
            this.queuedRefresh = undefined;
            return queued;
        }
    };
    const toolbarActions = section.querySelector('.git-history-toolbar-actions');
    new ResizeObserver(([entry]) => {
        toolbarActions.parentElement.style.setProperty('--git-history-actions-width', `${entry.borderBoxSize[0].inlineSize}px`);
    }).observe(toolbarActions, { box: 'border-box' });
    let detailGeneration = 0;
    let comparisonGeneration = 0;
    let activeComparison;
    const shortcut = /Mac/i.test(navigator.platform) ? 'Cmd' : 'Ctrl';
    let snapshotVersion;
    let expandedCommit;
    let filePreview;
    let pendingParent;
    let pendingStash;
    let icons;
    let closingDetail;
    let closingPreview;
    let findMotion;

    function collapseSurface(node, remove) {
        const animation = animateBlockCollapse(node);
        if (!animation) {
            remove();
            return;
        }
        node.inert = true;
        let finished = false;
        const finish = () => {
            if (finished) return;
            finished = true;
            animation.cancel();
            node.inert = false;
            remove();
        };
        void animation.finished.then(finish, finish);
        return finish;
    }

    function resetDetail({ animate = false } = {}) {
        pendingParent = undefined;
        pendingStash = undefined;
        detailGeneration++;
        activeComparison = undefined;
        closingDetail?.();
        expandedCommit = undefined;
        selection.textContent = '';
        if (animate) filePreview = undefined;
        const clear = () => {
            closingDetail = undefined;
            closeFilePreview();
            detail?.replaceChildren();
            graph.showDetail();
        };
        closingDetail = animate && detail ? collapseSurface(detail, clear) : undefined;
        if (!animate || !detail) clear();
    }
    async function copyText(value, label, feedback, isCurrent) {
        try {
            await navigator.clipboard.writeText(value);
            if (isCurrent()) feedback.textContent = `Copied ${label}.`;
        } catch (error) {
            if (isCurrent()) feedback.textContent = `Cannot copy: ${error.message}`;
        }
    }

    function closeFilePreview({ animate = false } = {}) {
        closingPreview?.();
        if (!filePreview) return;
        const { block, trigger } = filePreview;
        filePreview = undefined;
        if (trigger.hasAttribute('aria-expanded')) trigger.setAttribute('aria-expanded', 'false');
        const remove = () => {
            closingPreview = undefined;
            block.remove();
        };
        if (animate) closingPreview = collapseSurface(block, remove);
        else remove();
    }

    async function previewFile(trigger, path, side, revision) {
        const isDiff = side === 'comparison';
        const collapse = isDiff && filePreview?.trigger === trigger;
        closeFilePreview({ animate: collapse });
        if (collapse) {
            trigger.focus({ preventScroll: true });
            return;
        }
        const expectedCheckout = checkout;
        const block = document.createElement('section');
        filePreview = { block, trigger };
        block.className = 'git-revision-preview surface-fade';
        const heading = document.createElement('h4');
        heading.textContent = `${path} — ${side === 'revision' ? 'file at revision' : 'diff'}`;
        let close;
        if (isDiff) {
            trigger.setAttribute('aria-expanded', 'true');
        } else {
            close = document.createElement('button');
            close.type = 'button';
            close.id = 'git-revision-preview-close';
            styleGitFileAction(close, 'Close file preview', 'git-close-preview-icon');
            close.addEventListener('click', () => {
                trigger.focus({ preventScroll: true });
                closeFilePreview({ animate: true });
            });
            block.append(close);
        }
        const status = document.createElement('p');
        status.id = 'git-revision-preview-status';
        status.setAttribute('role', 'status');
        status.textContent = 'Loading...';
        const content = document.createElement('div');
        content.id = 'git-revision-preview-content';
        block.append(heading, status, content);
        trigger.closest('li').append(block);
        (close ?? trigger).focus({ preventScroll: true });
        (isDiff ? trigger : block).scrollIntoView({ block: 'nearest', inline: 'nearest' });
        restartSurfaceReveal(block, { fade: true });
        try {
            const { readGitFilePreview, renderGitFilePreview } = await import('./git-file-preview.mjs');
            const result = await readGitFilePreview(request, path, side, revision);
            if (filePreview?.block !== block || checkout !== expectedCheckout) return;
            if (result.checkout !== expectedCheckout) throw new Error('Checkout changed. Refresh and retry.');
            renderGitFilePreview(result, path, side, status, content);
        } catch (error) {
            if (filePreview?.block === block && checkout === expectedCheckout) status.textContent = `Cannot inspect ${path}: ${error.message}`;
        }
    }
    function copyButton(value, label, key, feedback) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.copy = key;
        button.textContent = label;
        button.addEventListener('click', () => {
            const id = detailGeneration;
            void copyText(value, label.toLowerCase(), feedback, () => id === detailGeneration);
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
    function appendPathActions(actions, file, feedback) {
        const slash = checkout.includes('\\') ? '\\' : '/';
        for (const [filePath, prefix] of [[file.path, ''], ...(file.oldPath ? [[file.oldPath, 'old ']] : [])]) {
            const absolute = `${checkout.replace(/[\\/]$/, '')}${slash}${filePath.replace(/\//g, slash)}`;
            const relativeLabel = `Copy ${prefix}relative path`;
            const absoluteLabel = `Copy ${prefix}absolute path`;
            actions.append(
                styleGitFileAction(copyButton(filePath, relativeLabel, `${prefix}relative-path`, feedback), relativeLabel, 'git-copy-path-icon'),
                styleGitFileAction(copyButton(absolute, absoluteLabel, `${prefix}absolute-path`, feedback), absoluteLabel, 'git-copy-absolute-icon'));
        }
        const open = document.createElement('button');
        open.type = 'button';
        styleGitFileAction(open, 'Open in default application', 'git-external-open-icon');
        open.addEventListener('click', () => {
            const id = detailGeneration;
            const expectedCheckout = checkout;
            void openGitFile(request, file.path, {
                isCurrent: () => id === detailGeneration && checkout === expectedCheckout,
                onSuccess: message => { feedback.textContent = message; },
                onError: message => { feedback.textContent = message; }
            });
        });
        actions.append(open);
    }
    function revisionFileRow(file, from, to, feedback, oid) {
        const row = document.createElement('li');
        const diff = document.createElement('button');
        diff.type = 'button';
        diff.className = 'git-change-label';
        const key = oid ? 'revisionDiff' : 'comparisonDiff';
        diff.dataset[key] = file.path;
        const name = `${file.oldPath ? `${file.oldPath} → ` : ''}${file.path}`
            + (file.source === 'sparse-index' ? ' (sparse index)' : '');
        const label = { path: file.path, name, index: file.status };
        const description = `View diff for ${name}`;
        diff.setAttribute('aria-label', description);
        diff.setAttribute('aria-expanded', 'false');
        const kind = gitFileStatus(label, 'staged')?.text ?? file.status;
        diff.setAttribute('aria-description', `Status: ${kind}`);
        diff.title = `${description} (${kind})`;
        appendGitFileLabel(diff, label, icons, 'staged');
        diff.addEventListener('click', () => { void previewFile(diff, file.path, 'comparison', { from, to }); });
        const actions = document.createElement('div');
        actions.className = 'git-file-actions';
        if (oid) {
            const content = document.createElement('button');
            content.type = 'button';
            content.dataset.revisionContent = file.path;
            styleGitFileAction(content, 'View at revision', 'git-view-revision-icon');
            content.addEventListener('click', () => { void previewFile(content, file.path, 'revision', { oid }); });
            actions.append(content);
        }
        appendPathActions(actions, file, feedback);
        appendGitFileRow(row, diff, actions);
        return row;
    }
    async function compare(to, container) {
        const from = expandedCommit;
        activeComparison = to;
        if (!container) return;
        container.previousElementSibling.hidden = true;
        const id = detailGeneration;
        const comparisonId = ++comparisonGeneration;
        const expectedCheckout = checkout;
        if (filePreview && container.contains(filePreview.block)) closeFilePreview();
        container.textContent = 'Comparing revisions...';
        try {
            const result = await request(`repository/comparison?${new URLSearchParams({ from, to })}`);
            if (id !== detailGeneration || comparisonId !== comparisonGeneration || checkout !== expectedCheckout) return;
            if (result.checkout !== expectedCheckout) throw new Error('Checkout changed. Refresh and retry.');
            container.replaceChildren();
            const description = document.createElement('p');
            description.textContent = `Comparing ${from.slice(0, 12)} → ${to === 'working' ? 'Uncommitted Changes' : to.slice(0, 12)}: ${result.files.length} changed files`;
            container.append(description);
            const list = document.createElement('ul');
            list.className = 'git-file-list git-revision-files';
            for (const file of result.files) {
                list.append(revisionFileRow(file, from, to, detail.querySelector('#git-revision-feedback')));
            }
            container.append(list);
            restartSurfaceReveal(container, { fade: true });
        } catch (error) {
            if (id === detailGeneration && comparisonId === comparisonGeneration && checkout === expectedCheckout) {
                container.textContent = `Cannot compare revisions: ${error.message}`;
            }
        }
    }
    async function loadAnnotations(oid, container, stashFiles, feedback, isCurrent) {
        try {
            const result = await request(`repository/revision?${new URLSearchParams({ oid, view: 'annotations' })}`);
            if (!isCurrent()) return;
            if (result.checkout !== checkout) throw new Error('Checkout changed. Refresh and retry.');
            for (const { tag } of result.refs) {
                if (!tag) continue;
                const item = document.createElement('p');
                appendMessage(item, `Tagger: ${tag.tagger} ${tag.date}\n${tag.message}`);
                container.append(item);
            }
            for (const stash of result.stashes) {
                const item = document.createElement('p');
                item.textContent = `${stash.name}: ${stash.subject}`;
                item.append(copyButton(stash.name, 'Copy stash name', 'stash', feedback));
                container.append(item);
            }
            for (const group of result.stashChanges ?? []) {
                const heading = document.createElement('h4');
                heading.textContent = group.label;
                const list = document.createElement('ul');
                list.className = 'git-file-list git-revision-files';
                for (const file of group.files) list.append(revisionFileRow(file, group.from, group.to, feedback, group.to));
                if (group.files.length) stashFiles.append(heading, list);
            }
        } catch (error) {
            if (isCurrent()) container.textContent = `Cannot load tag or stash details: ${error.message}`;
        }
    }

    async function inspect(commit, { preserve = false } = {}) {
        if (!detail) return;
        closingDetail?.();
        closeFilePreview();
        if (!preserve) activeComparison = undefined;
        const id = ++detailGeneration;
        const expectedCheckout = checkout;
        const isCurrent = () => id === detailGeneration && checkout === expectedCheckout;
        if (!preserve) detail.textContent = commit.subject ? `Loading revision: ${commit.subject}` : 'Loading revision...';
        expandedCommit = commit.id;
        graph.showDetail(commit.id);
        try {
            const result = await request(`repository/revision?${new URLSearchParams({ oid: commit.id, view: 'details' })}`);
            if (!isCurrent()) return;
            if (result.checkout !== expectedCheckout) throw new Error('Checkout changed. Refresh and retry.');
            const feedback = document.createElement('p');
            feedback.id = 'git-revision-feedback';
            feedback.setAttribute('role', 'status');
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
            const children = [...graph.commits()].filter(commit =>
                !commit.stash && commit.parents.some(parent => parent.id === result.commit.id)).map(commit => commit.id);
            for (const [label, value] of [
                ['Commit', result.commit.id],
                ['Parents', parents.join(', ') || 'None (root commit)'],
                ['Children', children.join(', ') || 'None in this view'],
                ['Author', identity(author)],
                ['Committer', identity(committer)],
                ['Date', Number.isNaN(date.getTime()) ? author.date : date.toString()]
            ]) {
                const row = document.createElement('div');
                const term = document.createElement('dt');
                term.textContent = `${label}:`;
                const definition = document.createElement('dd');
                definition.textContent = value;
                const relatives = label === 'Parents' ? parents : label === 'Children' ? children : [];
                if (relatives.length) {
                    definition.replaceChildren();
                    for (const relative of relatives) {
                        if (definition.firstChild) definition.append(', ');
                        const link = document.createElement('a');
                        link.href = `#${relative}`;
                        link.textContent = relative;
                        link.addEventListener('click', event => {
                            event.preventDefault();
                            navigateTo(relative);
                        });
                        definition.append(link);
                    }
                }
                if (label === 'Parents') definition.append(parentStatus);
                if (label === 'Committer') definition.title = committer.date;
                row.append(term, ' ', definition);
                metadata.append(row);
            }
            commitDetails.append(metadata, message);
            const annotations = document.createElement('div');
            annotations.setAttribute('aria-live', 'polite');
            commitDetails.append(annotations);
            const files = document.createElement('ul');
            files.className = 'git-file-list git-revision-files';
            for (const file of result.files) {
                files.append(revisionFileRow(file, result.commit.parents[0] ?? 'root', commit.id, feedback, commit.id));
            }
            const comparison = document.createElement('div');
            comparison.id = 'git-revision-comparison';
            const stashFiles = document.createElement('div');
            fileDetails.append(files, stashFiles, comparison, feedback);
            detail.replaceChildren(columns);
            void loadAnnotations(commit.id, annotations, stashFiles, feedback, isCurrent);
            if (activeComparison) void compare(activeComparison, comparison);
        } catch (error) {
            if (id === detailGeneration && checkout === expectedCheckout) detail.textContent = `Cannot inspect revision: ${error.message}`;
        }
    }
    const graph = mountGraph(viewport, { detail, headings: control('columns'), bindColumnResize, onSelect(commit, { activate = false } = {}) {
        pendingParent = undefined;
        pendingStash = undefined;
        if (activate && expandedCommit === commit.id) {
            resetDetail({ animate: true });
            return;
        }
        historyLoading.markSelected();
        selection.textContent = `${shortcut}+click to compare commits`;
        void inspect(commit);
    }, onCompare(target) {
        if (!expandedCommit) return false;
        if (target !== expandedCommit) {
            closeFilePreview();
            void compare(target, detail.querySelector('#git-revision-comparison'));
            graph.focusSelection({ revealDetail: true });
        }
        return true;
    }, onSelectWorking() {
        historyLoading.clearSelection();
        resetDetail();
        document.querySelector('#git-changes-group').open = true;
        document.querySelector('#git-message').focus();
    } });

    function restoreDisplay(supported) {
        if (!supported || preferencesSupported) return;
        preferencesSupported = true;
        displayLoading = displayFields.disabled = true;
        showRemotes.disabled = true;
        void request('git-history-display').then(result => {
            if (displayEdited) return;
            display = historyDisplay(result.display);
            graph.setDisplay(display);
            showRemotes.setAttribute('aria-pressed', String(display.remotes));
            const params = new URLSearchParams(historyLoading.scope);
            if (!display.remotes) params.set('remotes', '0');
            changeScope(params);
        }).catch(error => { control('tools-status').textContent = `Could not load graph preferences: ${error.message}`; })
            .finally(() => {
                displayLoading = displayFields.disabled = false;
                showRemotes.disabled = false;
                if (options.open) renderDisplayFields();
            });
    }

    function updateFind() {
        if (findBar.hidden || findBar.inert) return;
        const query = find.value.trim().toLowerCase();
        const matchedId = matches[matchIndex];
        const refNames = new Map();
        for (const ref of historyLoading.page?.refs ?? []) {
            const oid = ref.peeled ?? ref.oid;
            if (!refNames.has(oid)) refNames.set(oid, []);
            refNames.get(oid).push(ref.name);
        }
        matches = query ? Array.from(graph.commits()).filter(commit =>
            [commit.message ?? commit.subject, commit.author, commit.date, commit.id, ...(refNames.get(commit.id) ?? [])]
                .some(value => value?.toLowerCase().includes(query))).map(commit => commit.id) : [];
        matchIndex = matches.indexOf(matchedId);
        nextMatch.disabled = previousMatch.disabled = !matches.length;
        renderFindStatus(query);
    }

    function renderFindStatus(query = find.value.trim()) {
        const count = matchIndex < 0 ? `${matches.length} matches` : `${matchIndex + 1} of ${matches.length} matches`;
        const coverage = !historyLoading.page?.complete ? 'Older history not searched.'
            : historyLoading.page.shallow ? 'All available history searched; this checkout is shallow.' : 'All history in this view searched.';
        findStatus.textContent = query ? `${count}. ${coverage}${messagesOmitted ? ' Some message bodies were too large to search.' : ''}` : '';
    }

    function selectMatch(direction) {
        if (!matches.length) return;
        matchIndex = matchIndex < 0 ? (direction > 0 ? 0 : matches.length - 1)
            : (matchIndex + direction + matches.length) % matches.length;
        if (graph.select(matches[matchIndex], { notify: true })) graph.revealSelection();
        renderFindStatus();
    }

    function showFind(open) {
        const from = findBar.getBoundingClientRect().height;
        findMotion?.();
        findToggle.setAttribute('aria-expanded', String(open));
        if (open) {
            findBar.hidden = false;
            updateFind();
            const animation = animateBlockSize(findBar, from, { reveal: true });
            findMotion = animation ? () => animation.cancel() : undefined;
            find.focus({ preventScroll: true });
            find.select();
        } else {
            findToggle.focus({ preventScroll: true });
            findMotion = collapseSurface(findBar, () => {
                findMotion = undefined;
                findBar.hidden = true;
            });
        }
    }

    findToggle.onclick = () => showFind(findToggle.getAttribute('aria-expanded') !== 'true');
    nextMatch.onclick = () => selectMatch(1);
    previousMatch.onclick = () => selectMatch(-1);
    find.addEventListener('input', () => { matchIndex = -1; updateFind(); });
    find.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        selectMatch(event.shiftKey ? -1 : 1);
    });
    section.addEventListener('keydown', event => {
        if (event.isComposing) return;
        if (event.key === 'Escape' && findBar.contains(event.target)) {
            event.preventDefault();
            showFind(false);
            return;
        }
        if (event.key === 'Escape' && expandedCommit && viewport.contains(event.target)) {
            event.preventDefault();
            resetDetail({ animate: true });
            graph.focusSelection();
            return;
        }
        if (!(event.ctrlKey || event.metaKey)) return;
        const key = event.key.toLowerCase();
        if (key === 'f') {
            section.open = true;
            showFind(true);
        } else if (key === 'r') document.querySelector('#git-refresh')?.click();
        else if (key === 'h') head.click();
        else if (key === 's') (event.shiftKey ? previousStash : nextStash).click();
        else if (viewport.contains(event.target) && ['arrowup', 'arrowdown'].includes(key)) {
            const selected = graph.selectedId;
            const targets = key === 'arrowdown' ? graph.commitParents(selected)
                : [...graph.commits()].filter(commit => !commit.stash && commit.parents.some(parent => parent.id === selected))
                    .map(commit => commit.id);
            navigateTo(targets[event.shiftKey ? 1 : 0]);
        } else return;
        event.preventDefault();
        event.stopPropagation();
    }, { capture: true });

    const branchName = name => name.replace(/^refs\/(?:heads|remotes)\//, '');
    function toggleBranch(name) {
        const params = new URLSearchParams(historyLoading.scope);
        const selected = new Set(params.get('branch')?.split('\n'));
        if (!name) {
            selected.clear();
            params.delete('pattern');
        } else if (selected.has(name)) selected.delete(name);
        else selected.add(name);
        if (selected.size) params.set('branch', [...selected].join('\n'));
        else params.delete('branch');
        changeScope(params, name);
    }

    const branchMeasure = document.createElement('canvas').getContext('2d');
    let measuredBranches;
    let measuredRemotes;
    let measuredFont;
    function renderBranches({ focus, resetScroll = false } = {}) {
        const params = new URLSearchParams(historyLoading.scope);
        const selected = new Set(params.get('branch')?.split('\n'));
        const patterns = params.get('pattern')?.split('\n') ?? [];
        branchValue.textContent = [...Array.from(selected, branchName), ...patterns.map(glob => `Glob: ${glob}`)].join(', ') || 'Show All';
        branchChoice.title = branchValue.textContent;
        const font = getComputedStyle(branchChoice).font;
        if (measuredBranches !== branchRefs || measuredRemotes !== display.remotes || measuredFont !== font) {
            measuredBranches = branchRefs;
            measuredRemotes = display.remotes;
            measuredFont = font;
            branchMeasure.font = font;
            let width = branchMeasure.measureText('Show All').width;
            for (const { name } of branchRefs) {
                if (display.remotes || !name.startsWith('refs/remotes/')) {
                    width = Math.max(width, branchMeasure.measureText(branchName(name)).width);
                }
            }
            branchChoice.parentElement.style.setProperty('--git-branch-name-width', `${Math.ceil(width)}px`);
        }
        if (!branchPicker.matches(':popover-open')) return;
        const query = branchSearch.value.trim().toLowerCase();
        const pinned = [];
        const available = [['', 'Show All']];
        for (const { name } of branchRefs) {
            if (!display.remotes && name.startsWith('refs/remotes/')) continue;
            (selected.has(name) ? pinned : available).push([name, branchName(name)]);
        }
        const entries = [...pinned, ...available];
        const buttons = entries.filter(([, label]) => label.toLowerCase().includes(query)).map(([name, label]) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'quiet';
            const text = document.createElement('span');
            text.textContent = label;
            button.append(text);
            button.title = label;
            button.dataset.branch = name;
            button.setAttribute('aria-pressed', String(name ? selected.has(name) : !selected.size && !patterns.length));
            button.onclick = () => toggleBranch(name);
            return button;
        });
        const scroll = branchList.scrollTop;
        branchList.replaceChildren(...(buttons.length ? buttons : ['No results found.']));
        branchList.scrollTop = resetScroll ? 0 : scroll;
        if (focus !== undefined) buttons.find(button => button.dataset.branch === focus)?.focus();
    }

    branchPicker.addEventListener('toggle', event => {
        const open = event.newState === 'open';
        branchChoice.setAttribute('aria-expanded', String(open));
        if (open) {
            branchSearch.value = '';
            renderBranches({ resetScroll: true });
            branchSearch.focus();
        }
    });
    branchSearch.addEventListener('input', () => renderBranches({ resetScroll: true }));
    branchPicker.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            branchPicker.hidePopover();
            branchChoice.focus();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const items = [branchSearch, ...branchList.querySelectorAll('button')];
            const index = items.indexOf(document.activeElement);
            items[(index + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length].focus();
            event.preventDefault();
        }
    });

    function showOptions() {
        const params = new URLSearchParams(historyLoading.scope);
        patternChoice.value = params.get('pattern') ?? '';
        displayFormChanged = false;
        displayFields.disabled = displayLoading;
        renderDisplayFields();
        options.showModal();
    }

    function renderDisplayFields() {
        const showLines = document.createElement('input');
        showLines.type = 'checkbox';
        showLines.name = 'lines';
        showLines.checked = display.lines;
        const label = document.createElement('label');
        label.append(showLines, ' Show graph lines and markers');
        displayFields.replaceChildren(displayFields.firstElementChild, label);
        for (const [key, { label: columnName }] of Object.entries(historyColumns)) {
            const row = document.createElement('div');
            const visible = document.createElement('input');
            visible.type = 'checkbox';
            visible.name = key;
            visible.checked = display.columns[key].visible;
            const name = document.createElement('label');
            name.append(visible, ` Show ${columnName}`);
            const width = document.createElement('input');
            width.type = 'number';
            width.required = true;
            width.min = '48';
            width.max = '480';
            width.value = display.columns[key].width;
            width.name = `${key}-width`;
            width.setAttribute('aria-label', `${columnName} width in pixels`);
            row.append(name, width);
            displayFields.append(row);
        }
    }

    displayFields.addEventListener('input', () => { displayFormChanged = true; });
    control('options').onclick = showOptions;
    control('refresh').onclick = () => document.querySelector('#git-refresh')?.click();
    showRemotes.onclick = () => {
        displayEdited = true;
        display = { ...display, remotes: !display.remotes };
        showRemotes.setAttribute('aria-pressed', String(display.remotes));
        persistDisplay();
        const params = new URLSearchParams(historyLoading.scope);
        if (display.remotes) params.delete('remotes');
        else {
            params.set('remotes', '0');
            const local = params.get('branch')?.split('\n').filter(name => !name.startsWith('refs/remotes/'));
            if (local?.length) params.set('branch', local.join('\n'));
            else params.delete('branch');
        }
        changeScope(params);
    };
    function persistDisplay() {
        if (!preferencesSupported) return;
        const value = display;
        saveDisplay = saveDisplay.then(() => request('git-history-display', value)).catch(error => {
            control('tools-status').textContent = `Could not save graph preferences: ${error.message}`;
        });
    }
    options.querySelector('form').addEventListener('submit', event => {
        if (event.submitter?.value !== 'apply') return;
        if (displayFormChanged && !displayLoading) {
            const form = new FormData(event.currentTarget);
            displayEdited = true;
            display = historyDisplay({ lines: form.has('lines'), remotes: display.remotes,
                columns: Object.fromEntries(Object.keys(historyColumns).map(key => [key, {
                    visible: form.has(key), width: Number(form.get(`${key}-width`))
                }])) });
            graph.setDisplay(display);
            persistDisplay();
        }
        const params = new URLSearchParams(historyLoading.scope);
        const patterns = patternChoice.value.split('\n').map(value => value.trim()).filter(Boolean).join('\n');
        if (patterns) params.set('pattern', patterns);
        else params.delete('pattern');
        changeScope(params);
    });

    function changeScope(params, focus) {
        if (!historyLoading.transitionScope(params)) return;
        section.removeAttribute('aria-busy');
        renderBranches({ focus });
        resetDetail();
        messagesOmitted = false;
        viewport.scrollTop = 0;
        graph.reset();
        updateFind();
        void read();
    }

    function navigateTo(oid) {
        if (!oid) return;
        pendingStash = undefined;
        control('tools-status').textContent = '';
        pendingParent = oid;
        followParent();
    }
    function navigateStash(direction) {
        const commits = [...graph.commits()];
        const stashes = commits.filter(commit => commit.stash);
        const selected = commits.find(commit => commit.id === graph.selectedId);
        const target = direction < 0 ? stashes.findLast(stash => stash.index < (selected?.index ?? Infinity))
            : stashes.find(stash => stash.index > (selected?.index ?? -1));
        if (target && !(direction < 0 && !selected && hasUnloadedStashes(stashes.length))) {
            pendingStash = undefined;
            navigateTo(target.id);
        } else if (hasUnloadedStashes(stashes.length) && retry.hidden) {
            pendingParent = undefined;
            pendingStash = direction;
            control('tools-status').textContent = 'Looking for stashes in older history...';
            if (!historyLoading.inFlight) void read({ older: true });
        } else {
            pendingStash = undefined;
            const wrap = direction < 0 ? stashes.at(-1) : stashes[0];
            if (wrap) navigateTo(wrap.id);
            else control('tools-status').textContent = 'No stashes are available in this view.';
        }
    }

    function hasUnloadedStashes(loaded) {
        return Boolean(historyLoading.page?.next && new Set(historyLoading.page.stashes?.map(stash => stash.oid)).size > loaded);
    }
    function graphMetadata(page) {
        const selectedBranches = new URLSearchParams(historyLoading.scope).get('branch');
        if (selectedBranches === null) return page;
        const refs = new Map((page.refs ?? []).map(ref => [ref.name, ref.oid]));
        return { ...page, branchHeads: selectedBranches.split('\n').map(name => refs.get(name)).filter(Boolean) };
    }
    head.onclick = () => navigateTo(historyLoading.page?.head?.oid);
    nextStash.onclick = () => navigateStash(1);
    previousStash.onclick = () => navigateStash(-1);
    function followParent() {
        if (!pendingParent || historyLoading.inFlight) return;
        const isHead = pendingParent === historyLoading.page?.head?.oid;
        const parentStatus = (!isHead && detail.querySelector('.git-parent-status')) || control('tools-status');
        if (graph.select(pendingParent, { notify: true })) {
            graph.focusSelection();
        } else if (!retry.hidden) {
            pendingParent = undefined;
            parentStatus.textContent = 'Could not load the target. Reload history and try again.';
        } else if (historyLoading.page?.next) {
            parentStatus.textContent = 'Loading older history...';
            void read({ older: true });
        } else {
            pendingParent = undefined;
            parentStatus.textContent = isHead && historyLoading.scope ? 'HEAD is outside this branch filter.' : 'Target is not available in this history.';
        }
    }
    function showPage() {
        const filtered = new URLSearchParams(historyLoading.scope);
        status.textContent = historyLoading.page.complete ? graph.size ? `${graph.size} commits. All history loaded.` : filtered.has('branch') || filtered.has('pattern') ? 'No commits match this branch filter.' : 'No commits yet.'
            : `${graph.size} commits loaded. Older history available.`;
        more.hidden = historyLoading.page.complete;
        more.disabled = false;
        retry.hidden = true;
        head.disabled = !historyLoading.page.head?.oid;
        const loadedStashes = [...graph.commits()].filter(commit => commit.stash).length;
        nextStash.disabled = previousStash.disabled = !loadedStashes && !hasUnloadedStashes(loadedStashes);
        updateFind();
    }
    async function read({ older = false, force = false } = {}) {
        if (!checkout) return;
        const id = historyLoading.begin({ older, force });
        if (id === undefined) return;
        more.disabled = true;
        section.setAttribute('aria-busy', 'true');
        try {
            let next = await request(`repository/history${historyLoading.query(older)}`);
            if (!historyLoading.isCurrent(id)) return;
            if (next.checkout !== checkout) throw new Error('Repository changed. Reopen the panel.');
            if (older) {
                graph.update({ metadata: graphMetadata(next), append: next.commits });
                messagesOmitted ||= next.messagesOmitted === true;
            } else if (force || next.version !== historyLoading.page?.version) {
                const selected = graph.selectedId;
                const working = graph.isWorkingSelected;
                const { scrollTop, scrollLeft } = viewport;
                const previousSize = graph.size;
                const commits = [...next.commits];
                let omitted = next.messagesOmitted === true;
                while (next.next && commits.length < previousSize) {
                    next = await request(`repository/history?${new URLSearchParams(next.next)}`);
                    if (!historyLoading.isCurrent(id)) return;
                    if (next.checkout !== checkout) throw new Error('Repository changed. Reopen the panel.');
                    commits.push(...next.commits);
                    omitted ||= next.messagesOmitted === true;
                }
                const { retained, missing } = historyLoading.reconcileSelection(commits, selected);
                viewport.scrollTop = retained ? scrollTop : 0;
                viewport.scrollLeft = scrollLeft;
                if (missing) resetDetail();
                graph.update({ reset: true, metadata: graphMetadata(next), append: commits,
                    ...(retained ? { select: selected } : working ? { selectWorking: true } : {}) });
                messagesOmitted = omitted;
                if (retained && expandedCommit && historyLoading.page && next.version !== historyLoading.page.version) {
                    void inspect({ id: selected }, { preserve: true });
                }
                if (historyLoading.page && missing) {
                    selection.textContent = 'Selected commit is no longer in the reloaded page. Load older history to find it, or select another commit.';
                }
            } else {
                return;
            }
            const restarted = historyLoading.replacePage(next, older);
            const refs = (next.refs ?? []).filter(ref => !ref.symbolicTarget && /^refs\/(?:heads|remotes)\//.test(ref.name));
            if (refs.map(ref => ref.name).join('\n') !== branchRefs.map(ref => ref.name).join('\n')) {
                branchRefs = refs;
                renderBranches({ focus: branchList.contains(document.activeElement) ? document.activeElement.dataset.branch : undefined });
            }
            showPage();
            if (restarted) status.textContent += ' History changed; pagination restarted.';
        } catch (error) {
            if (!historyLoading.isCurrent(id)) return;
            status.textContent = `History incomplete: ${error.message}`;
            retry.hidden = false;
            more.disabled = true;
        } finally {
            if (historyLoading.isCurrent(id)) {
                const queued = historyLoading.finish();
                section.removeAttribute('aria-busy');
                if (historyLoading.page && retry.hidden) more.disabled = false;
                if (queued) void read(queued);
                else if (pendingParent) followParent();
                else if (pendingStash) navigateStash(pendingStash);
            }
        }
    }
    more.addEventListener('click', () => { if (historyLoading.page?.next) void read({ older: true }); });
    retry.addEventListener('click', () => { void read({ force: true }); });
    return {
        restoreDisplay,
        hasCommit(id) { return graph.hasCommit(id); },
        copyCommit(id, field) {
            const expectedGeneration = historyLoading.generation;
            copyStatus.textContent = '';
            void copyText(field === 'hash' ? id : graph.commitSubject(id) ?? '', `commit ${field}`, copyStatus,
                () => historyLoading.generation === expectedGeneration);
        },
        copyRefName(ref, kind) {
            const expectedGeneration = historyLoading.generation;
            copyStatus.textContent = '';
            const name = kind === 'tag' ? ref.slice('refs/tags/'.length) : branchName(ref);
            void copyText(name, `${kind} name`, copyStatus, () => historyLoading.generation === expectedGeneration);
        },
        isBranchSelected(ref) {
            return new URLSearchParams(historyLoading.scope).get('branch')?.split('\n').includes(ref) ?? false;
        },
        toggleBranch(ref) {
            toggleBranch(ref);
            branchChoice.focus({ preventScroll: true });
        },
        commitParents(id) { return graph.commitParents(id); },
        setIcons(value) {
            icons = value;
            for (const button of detail?.querySelectorAll('.git-revision-files .git-change-label:not(:has(img))') ?? []) {
                addGitFileIcon(button, button.dataset.revisionDiff ?? button.dataset.comparisonDiff, icons);
            }
        },
        refresh(snapshot) {
            if (copyStatus && snapshot?.checkout !== checkout) copyStatus.textContent = '';
            if (snapshot?.state !== 'available') {
                resetDetail();
                snapshotVersion = undefined;
                section.hidden = true;
                historyLoading.invalidate();
                section.removeAttribute('aria-busy');
                return;
            }
            section.hidden = false;
            const workingChanges = snapshot.changes?.length ?? 0;
            if (checkout !== snapshot.checkout) {
                resetDetail();
                snapshotVersion = undefined;
                checkout = snapshot.checkout;
                historyLoading.transitionCheckout(display.remotes ? '' : 'remotes=0');
                section.removeAttribute('aria-busy');
                branchRefs = [];
                renderBranches();
                messagesOmitted = false;
                graph.update({ reset: true, workingChanges });
                selection.textContent = '';
                status.textContent = 'Loading history...';
            } else {
                graph.workingChanges(workingChanges);
                if (snapshotVersion !== snapshot.version && activeComparison === 'working') {
                    void compare('working', detail.querySelector('#git-revision-comparison'));
                }
            }
            snapshotVersion = snapshot.version;
            void read();
        },
        close() {
            if (branchPicker.matches(':popover-open')) branchPicker.hidePopover();
            if (options.open) options.close();
            findMotion?.();
            findMotion = undefined;
            findBar.hidden = true;
            findToggle.setAttribute('aria-expanded', 'false');
            resetDetail();
            snapshotVersion = undefined;
            historyLoading.invalidate();
            section.removeAttribute('aria-busy');
        }
    };
}
