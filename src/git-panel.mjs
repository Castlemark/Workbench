import { motionAllowed } from './motion.mjs';
import { installGitHistory } from './git-history.mjs';
import { installGitFiles } from './git-files.mjs';
import { appendGitFileLabel, gitFileStatus } from './git-file-icons.mjs';

export function installGitPanel(request, { onError } = {}) {
    const panel = document.querySelector('#git-panel');
    const dashboard = document.querySelector('#dashboard');
    const trigger = document.querySelector('#project-branch');
    const heading = document.querySelector('#git-heading');
    const refresh = document.querySelector('#git-refresh');
    const browseToggle = document.querySelector('#git-browse-toggle');
    const browseView = document.querySelector('#git-browse-view');
    const preview = document.querySelector('#git-file-preview');
    const maximize = document.querySelector('#git-maximize');
    const status = document.querySelector('#git-status');
    const details = document.querySelector('#git-details');
    const changes = document.querySelector('#git-changes');
    const message = document.querySelector('#git-message');
    const commit = document.querySelector('#git-commit');
    const operationStatus = document.querySelector('#git-operation-status');
    const branchName = document.querySelector('#project-branch-name');
    function shineBranch() {
        trigger.removeAttribute('data-shine');
        if (!motionAllowed() || trigger.hidden) return;
        void trigger.offsetWidth;
        trigger.dataset.shine = '';
    }
    new MutationObserver(shineBranch).observe(branchName, { childList: true, characterData: true, subtree: true });
    trigger.addEventListener('animationend', event => {
        if (event.target === trigger && event.animationName === 'accent-wipe') trigger.removeAttribute('data-shine');
    });
    const narrow = matchMedia('(max-width: 999px)');
    const history = installGitHistory(request);
    const fileBrowser = installGitFiles(request, { onSelect: showPreview, onClose: hidePreview,
        onIcons: loaded => {
            icons = loaded;
            if (snapshot?.state === 'available' && !panel.hidden) renderChanges();
        } });
    const scroll = document.querySelector('#git-scroll');
    const columnGroups = ['git-changes-group', 'git-files-group', 'git-history-group']
        .map(id => document.getElementById(id));
    const columns = {
        changes: changes,
        browse: browseView,
        preview,
        history: document.querySelector('#git-history-group')
    };
    const separators = ['changes', 'browse', 'preview']
        .map(name => ({ name, element: document.querySelector(`#git-resize-${name}`) }));
    const columnWidths = new Map();
    let generation = 0;
    let transition = 0;
    let expanded = false;
    let browsing = false;
    let previewAutoExpanded = false;
    let previewReturnFocus;
    let narrowPreviewScrollTop;
    let columnsExpanded = false;
    let savedDisclosures;
    let stackedScrollTop = 0;
    let snapshot;
    let icons;
    let submitting = false;
    let submittingAction;
    let poll;
    let backgroundPending = false;
    let submittedCommit;
    let draftCheckout;
    let rememberVisibility = false;
    let visibilityWrite = Promise.resolve();

    function saveVisibility(open) {
        if (!rememberVisibility) return;
        visibilityWrite = visibilityWrite.then(() =>
            request('git-panel-visibility', { open }, { keepalive: true }))
            .catch(error => onError(new Error(`Could not save Git panel visibility: ${error.message}`, { cause: error })));
    }

    const conflicted = change => change.index === 'U' || change.worktree === 'U'
        || ['AA', 'DD'].includes(change.index + change.worktree);
    const staged = change => ![' ', '?'].includes(change.index);
    const canUnstage = change => staged(change) && !conflicted(change);
    const unstaged = change => change.worktree !== ' ';

    function visibleColumns() {
        return ['changes', ...(browsing ? ['browse'] : []), ...(!preview.hidden ? ['preview'] : []), 'history'];
    }

    function resizeColumns(name, delta) {
        const names = visibleColumns();
        const index = names.indexOf(name);
        if (!columnsExpanded || index < 0 || index === names.length - 1) return;
        const widths = names.map(key => columns[key].getBoundingClientRect().width);
        const pair = widths[index] + widths[index + 1];
        const minimum = Math.min(120, pair / 2);
        const next = Math.max(minimum, Math.min(pair - minimum, widths[index] + delta));
        widths[index + 1] = pair - next;
        widths[index] = next;
        columnWidths.set(names.join(':'), widths);
        applyColumnWidths();
    }

    function applyColumnWidths() {
        if (!columnsExpanded) {
            scroll.style.removeProperty('grid-template-columns');
            return;
        }
        const names = visibleColumns();
        const widths = columnWidths.get(names.join(':'));
        if (widths) {
            scroll.style.gridTemplateColumns = names.map((name, index) =>
                `[${name}] minmax(120px, ${Math.max(1, widths[index])}fr)`).join(' ');
        } else scroll.style.removeProperty('grid-template-columns');
        for (const { name, element } of separators) {
            const index = names.indexOf(name);
            if (index < 0 || index === names.length - 1) continue;
            const left = columns[name].getBoundingClientRect().width;
            const right = columns[names[index + 1]].getBoundingClientRect().width;
            const minimum = Math.min(120, (left + right) / 2);
            element.setAttribute('aria-valuemin', String(Math.round(minimum)));
            element.setAttribute('aria-valuemax', String(Math.round(left + right - minimum)));
            element.setAttribute('aria-valuenow', String(Math.round(left)));
            element.setAttribute('aria-valuetext', `${Math.round(left)} pixels`);
        }
    }

    for (const { name, element } of separators) {
        let lastX;
        element.addEventListener('pointerdown', event => {
            if (!columnsExpanded || event.button !== 0) return;
            event.preventDefault();
            element.focus({ preventScroll: true });
            lastX = event.clientX;
            element.setPointerCapture(event.pointerId);
        });
        element.addEventListener('pointermove', event => {
            if (lastX === undefined || !element.hasPointerCapture(event.pointerId)) return;
            resizeColumns(name, event.clientX - lastX);
            lastX = event.clientX;
        });
        element.addEventListener('lostpointercapture', () => { lastX = undefined; });
        element.addEventListener('keydown', event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const amount = event.key === 'Home' ? -100000 : event.key === 'End' ? 100000
                : (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 50 : 10);
            resizeColumns(name, amount);
        });
    }
    for (const group of columnGroups) {
        const summary = group.querySelector(':scope > summary');
        summary.addEventListener('click', event => { if (columnsExpanded) event.preventDefault(); });
    }

    function updateActions() {
        const available = snapshot?.state === 'available';
        const busy = submitting || snapshot?.operation?.state === 'running' || panel.hasAttribute('aria-busy');
        refresh.disabled = submitting || panel.hasAttribute('aria-busy');
        browseToggle.disabled = !available;
        changes.querySelectorAll('button').forEach(button => { button.disabled = button.hasAttribute('data-not-available') || !available || busy; });
        message.disabled = !available || busy;
        const files = snapshot?.changes ?? [];
        document.querySelector('#git-stage-all').disabled = !available || busy || !files.some(unstaged);
        document.querySelector('#git-unstage-all').disabled = !available || busy || !files.some(canUnstage);
        commit.disabled = !available || busy || !message.value.trim() || !files.some(staged)
            || files.some(conflicted) || Boolean(snapshot.activeOperation);
        const progress = submittingAction ?? (snapshot?.operation?.state === 'running' ? snapshot.operation : undefined);
        changes.querySelectorAll('[data-git-progress]').forEach(button => {
            delete button.dataset.gitProgress;
            button.removeAttribute('aria-busy');
        });
        if (progress) {
            const mark = button => {
                if (!button) return;
                button.dataset.gitProgress = '';
                button.setAttribute('aria-busy', 'true');
            };
            if (progress.action === 'commit') mark(commit);
            else if (progress.action === 'push' || progress.action === 'pull') mark(document.querySelector(`#git-${progress.action}`));
            else if ((progress.action === 'stage' || progress.action === 'unstage') && progress.scope === 'all') {
                mark(document.querySelector(progress.action === 'stage' ? '#git-stage-all' : '#git-unstage-all'));
            } else if (progress.action === 'stage' || progress.action === 'unstage') {
                const list = document.querySelector(progress.action === 'stage' ? '#git-unstaged' : '#git-staged');
                for (const button of list.querySelectorAll('.symbol-button')) {
                    if (progress.paths?.includes(button.dataset.path)) mark(button);
                }
            }
        }
    }

    function renderChanges({ rebuild = true, updateOperation = true } = {}) {
        changes.hidden = snapshot.state !== 'available';
        if (changes.hidden) return;
        if (draftCheckout !== snapshot.checkout) {
            message.value = snapshot.commitDraft ?? '';
            draftCheckout = snapshot.checkout;
            submittedCommit = snapshot.operation?.action === 'commit' && snapshot.operation.state === 'running'
                ? { id: snapshot.operation.id, message: message.value } : undefined;
        }
        const focused = document.activeElement;
        const focusList = focused?.closest('.git-file-list');
        const focusLabel = focusList && focused.getAttribute('aria-label');
        const scroll = document.querySelector('#git-scroll');
        const scrollTop = scroll.scrollTop;
        if (rebuild) for (const [id, countId, filter, action] of [
            ['git-staged', 'git-staged-count', staged, 'unstage'],
            ['git-unstaged', 'git-unstaged-count', unstaged, 'stage']
        ]) {
            const list = document.getElementById(id);
            list.replaceChildren();
            const files = (snapshot.changes ?? []).filter(filter);
            document.getElementById(countId).textContent = String(files.length);
            for (const change of files) {
                const row = document.createElement('li');
                const label = document.createElement('button');
                label.type = 'button';
                label.className = 'git-change-label';
                const side = action === 'unstage' ? 'staged' : 'unstaged';
                const kind = gitFileStatus(change, side)?.text;
                const diffLabel = `View ${side} diff for ${change.path}`;
                label.dataset.gitDiff = change.path;
                label.setAttribute('aria-label', diffLabel);
                label.setAttribute('aria-description', `Status: ${kind}`);
                label.title = `${diffLabel} (${kind})`;
                appendGitFileLabel(label, change, icons, side);
                label.addEventListener('click', () => { void fileBrowser.select(change.path, side); });
                row.append(label);
                const external = document.createElement('button');
                external.type = 'button';
                external.className = 'quiet git-file-external';
                const externalLabel = `Open ${change.path} with the default application`;
                external.setAttribute('aria-label', externalLabel);
                external.title = externalLabel;
                const externalIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                externalIcon.setAttribute('viewBox', '0 0 16 16');
                externalIcon.setAttribute('aria-hidden', 'true');
                const externalSymbol = document.createElementNS(externalIcon.namespaceURI, 'use');
                externalSymbol.setAttribute('href', '#git-external-open-icon');
                externalIcon.append(externalSymbol);
                external.append(externalIcon);
                external.addEventListener('click', () => { void openFile(change.path); });
                row.append(external);
                if (action === 'unstage' && !canUnstage(change)) {
                    list.append(row);
                    continue;
                }
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'quiet symbol-button';
                button.dataset.path = change.path;
                const actionLabel = action === 'stage' ? 'Stage' : 'Unstage';
                button.setAttribute('aria-label', `${actionLabel} ${change.path}`);
                button.title = `${actionLabel} ${change.path}`;
                const icon = document.createElement('span');
                icon.className = action === 'stage' ? 'symbol-icon' : 'symbol-icon symbol-minus';
                icon.setAttribute('aria-hidden', 'true');
                icon.textContent = action === 'stage' ? '+' : '\u2212';
                button.append(icon);
                button.addEventListener('click', () => { void act(action, [change.path]); });
                row.append(button);
                list.append(row);
            }
        }
        if (rebuild && focusList && focusLabel) {
            [...focusList.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === focusLabel)
                ?.focus({ preventScroll: true });
        }
        if (rebuild) scroll.scrollTop = scrollTop;
        const operation = snapshot.operation;
        if (updateOperation) {
            operationStatus.textContent = operation && ['failed', 'uncertain'].includes(operation.state)
                ? `${operation.action}: ${operation.state}. ${operation.message ?? 'Check Git status before retrying.'}` : '';
        }
        if (operation && submittedCommit && operation.id === submittedCommit.id && operation.state === 'succeeded') {
            if (message.value === submittedCommit.message) message.value = '';
            submittedCommit = undefined;
        }
        updateActions();
    }

    async function openFile(file) {
        const id = transition;
        try {
            await request('repository/open', { path: file });
        } catch (error) {
            if (id !== transition || panel.hidden) return;
            operationStatus.textContent = `Cannot open ${file}: ${error.message}`;
        }
    }

    async function act(action, paths) {
        if (submitting) return;
        const id = ++generation;
        submitting = true;
        submittingAction = { action, scope: paths ? 'files' : 'all', paths };
        if (changes.contains(document.activeElement)) heading.focus({ preventScroll: true });
        updateActions();
        try {
            const prepared = await request('repository/prepare', { action, version: snapshot.version,
                ...(paths ? { paths } : {}), ...(action === 'commit' ? { message: message.value } : {}) });
            const operation = await request('repository/execute', { preparation: prepared.id });
            if (action === 'commit') submittedCommit = { id: operation.id, message: message.value };
            if (panel.hidden) return;
            await load();
        } catch (error) {
            if (id !== generation || panel.hidden) return;
            operationStatus.textContent = `${action} could not be confirmed: ${error.message} Refresh before retrying.`;
        } finally {
            submitting = false;
            submittingAction = undefined;
            updateActions();
        }
    }

    function layout() {
        dashboard.toggleAttribute('data-git-open', !panel.hidden);
        const full = !panel.hidden && (expanded || narrow.matches);
        dashboard.toggleAttribute('data-git-expanded', full);
        dashboard.querySelector('.workspace').inert = full;
        panel.toggleAttribute('data-git-browse', browsing);
        panel.toggleAttribute('data-git-preview', !preview.hidden);
        browseView.hidden = !browsing || snapshot?.state !== 'available';
        browseToggle.setAttribute('aria-pressed', String(browsing));
        const nextColumnsExpanded = full && !narrow.matches;
        if (nextColumnsExpanded !== columnsExpanded) {
            columnsExpanded = nextColumnsExpanded;
            if (columnsExpanded) savedDisclosures = columnGroups.map(group => group.open);
            columnGroups.forEach((group, index) => {
                const summary = group.querySelector(':scope > summary');
                group.open = columnsExpanded ? true : savedDisclosures[index];
                if (columnsExpanded) {
                    summary.setAttribute('tabindex', '-1');
                    summary.setAttribute('role', 'heading');
                    summary.setAttribute('aria-level', '3');
                } else {
                    summary.removeAttribute('tabindex');
                    summary.removeAttribute('role');
                    summary.removeAttribute('aria-level');
                }
            });
        }
        applyColumnWidths();
        maximize.hidden = narrow.matches;
        maximize.setAttribute('aria-label', expanded ? 'Restore' : 'Maximize');
        maximize.title = expanded ? 'Restore' : 'Maximize';
        maximize.setAttribute('aria-pressed', String(expanded));
    }

    function showPreview(opening) {
        if (preview.hidden) return;
        if (!preview.contains(document.activeElement)) previewReturnFocus = document.activeElement;
        if (opening && narrow.matches) narrowPreviewScrollTop = document.querySelector('#git-scroll').scrollTop;
        if (!expanded) {
            stackedScrollTop = document.querySelector('#git-scroll').scrollTop;
            expanded = true;
            previewAutoExpanded = true;
        }
        layout();
        if (narrow.matches) {
            document.querySelector('#git-scroll').scrollTop = 0;
            document.querySelector('#git-file-close').focus({ preventScroll: true });
        }
    }

    function hidePreview(returnFocus) {
        if (previewAutoExpanded) {
            expanded = false;
            previewAutoExpanded = false;
        }
        layout();
        if (narrow.matches && narrowPreviewScrollTop !== undefined) document.querySelector('#git-scroll').scrollTop = narrowPreviewScrollTop;
        else if (!expanded && !narrow.matches) document.querySelector('#git-scroll').scrollTop = stackedScrollTop;
        narrowPreviewScrollTop = undefined;
        if (returnFocus && !panel.hidden) {
            const target = previewReturnFocus?.isConnected && previewReturnFocus.checkVisibility()
                ? previewReturnFocus : browseToggle;
            target.focus({ preventScroll: true });
        }
        previewReturnFocus = undefined;
    }

    async function load({ background = false } = {}) {
        if (background && (backgroundPending || submitting || panel.hidden || panel.hasAttribute('data-leaving')
            || panel.hasAttribute('aria-busy') || snapshot?.operation?.state === 'running')) return;
        if (!background) clearTimeout(poll);
        else backgroundPending = true;
        const id = ++generation;
        if (!background) {
            refresh.disabled = true;
            panel.setAttribute('aria-busy', 'true');
            status.textContent = 'Reading repository...';
            updateActions();
        }
        try {
            const next = await request('repository');
            if (id !== generation || panel.hidden) return;
            const rebuild = !background || JSON.stringify(snapshot?.changes) !== JSON.stringify(next.changes);
            const updateOperation = !background || JSON.stringify(snapshot?.operation) !== JSON.stringify(next.operation);
            snapshot = next;
            details.hidden = snapshot.state !== 'available';
            status.textContent = snapshot.state === 'available' ? 'Repository ready.' : snapshot.message;
            if (snapshot.state === 'available') {
                const checkout = document.querySelector('#git-checkout');
                checkout.textContent = snapshot.checkout;
                checkout.title = snapshot.checkout;
                const commonDirectory = document.querySelector('#git-common-directory');
                commonDirectory.textContent = snapshot.commonDirectory;
                commonDirectory.title = snapshot.commonDirectory;
                const { head } = snapshot;
                const headValue = document.querySelector('#git-head');
                headValue.textContent = head.kind === 'unborn'
                    ? `${head.branch} (no commits yet)` : head.kind === 'detached' ? `Detached HEAD at ${head.oid}` : head.branch;
                headValue.title = headValue.textContent;
                const nextBranchName = head.branch ?? 'Detached HEAD';
                if (branchName.textContent !== nextBranchName) branchName.textContent = nextBranchName;
                const operation = document.querySelector('#git-operation');
                operation.textContent = snapshot.activeOperation ?? 'None';
                operation.title = operation.textContent;
            }
            renderChanges({ rebuild, updateOperation });
            history.refresh(snapshot);
            void fileBrowser.refresh(snapshot);
            layout();
            if (snapshot.operation?.state === 'running') poll = setTimeout(() => { void load(); }, 500);
        } catch (error) {
            if (id !== generation || panel.hidden) return;
            details.hidden = true;
            changes.hidden = true;
            snapshot = undefined;
            history.refresh(undefined);
            void fileBrowser.refresh(undefined);
            layout();
            status.textContent = `Could not read repository: ${error.message} Use Refresh to retry.`;
        } finally {
            if (background) backgroundPending = false;
            if (!background && id === generation) {
                refresh.disabled = false;
                panel.removeAttribute('aria-busy');
                updateActions();
            }
        }
    }

    function close({ focus = true, remember = true } = {}) {
        if (remember) saveVisibility(false);
        history.close();
        fileBrowser.close();
        clearTimeout(poll);
        generation++;
        const id = ++transition;
        if (focus) trigger.focus({ preventScroll: true });
        const finish = () => {
            panel.hidden = true;
            delete panel.dataset.leaving;
            trigger.setAttribute('aria-expanded', 'false');
            trigger.setAttribute('aria-label', 'Open Git panel');
            panel.removeAttribute('aria-busy');
            refresh.disabled = false;
            layout();
        };
        if (motionAllowed() && !panel.hidden) {
            panel.dataset.leaving = '';
            const animations = panel.getAnimations();
            void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
                if (id === transition && panel.hasAttribute('data-leaving')) finish();
            });
        } else finish();
    }

    function open({ focus = true, remember = true } = {}) {
        if (remember) saveVisibility(true);
        transition++;
        delete panel.dataset.leaving;
        panel.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        trigger.setAttribute('aria-label', 'Close Git panel');
        layout();
        if (focus) heading.focus({ preventScroll: true });
        void load();
    }
    trigger.addEventListener('click', () => {
        if (!panel.hidden && !panel.hasAttribute('data-leaving')) return close();
        open();
    });
    document.querySelector('#git-close').addEventListener('click', () => close());
    panel.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
        event.preventDefault();
        if (!preview.hidden) fileBrowser.closePreview();
        else close();
    });
    maximize.addEventListener('click', () => {
        const scroll = document.querySelector('#git-scroll');
        if (!expanded) stackedScrollTop = scroll.scrollTop;
        expanded = !expanded;
        previewAutoExpanded = false;
        if (!expanded && !preview.hidden) fileBrowser.closePreview();
        layout();
        if (!expanded) scroll.scrollTop = stackedScrollTop;
    });
    for (const target of [browseView, changes, document.querySelector('#git-history-group')]) {
        const clearReveal = event => {
            if (event.target === target && event.animationName === 'surface-reveal') {
                target.classList.remove('surface-reveal', 'surface-fade');
            }
        };
        target.addEventListener('animationend', clearReveal);
        target.addEventListener('animationcancel', clearReveal);
    }
    browseToggle.addEventListener('click', () => {
        browsing = !browsing;
        layout();
        if (motionAllowed()) {
            for (const target of browsing ? [browseView] : [changes, document.querySelector('#git-history-group')]) {
                target.classList.remove('surface-reveal');
                void target.offsetWidth;
                target.classList.add('surface-reveal', 'surface-fade');
            }
        }
    });
    refresh.addEventListener('click', () => { shineBranch(); void load(); });
    document.querySelector('#git-stage-all').addEventListener('click', () => { void act('stage'); });
    document.querySelector('#git-unstage-all').addEventListener('click', () => { void act('unstage'); });
    message.addEventListener('input', updateActions);
    document.querySelector('#git-commit-form').addEventListener('submit', event => {
        event.preventDefault();
        if (!commit.disabled) void act('commit');
    });
    narrow.addEventListener('change', layout);
    new ResizeObserver(() => applyColumnWidths()).observe(scroll);
    document.addEventListener('workbench:navigate', () => close({ focus: false, remember: false }));
    return {
        refreshBackground: () => { void load({ background: true }); },
        restoreVisibility(opened, supported) {
            rememberVisibility = supported;
            if (opened === true && panel.hidden) open({ focus: false, remember: false });
        }
    };
}
