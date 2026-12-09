import { motionAllowed } from './motion.mjs';
import { installGitHistory } from './git-history.mjs';
import { installGitFiles } from './git-files.mjs';

export function installGitPanel(request) {
    const panel = document.querySelector('#git-panel');
    const dashboard = document.querySelector('#dashboard');
    const trigger = document.querySelector('#project-branch');
    const heading = document.querySelector('#git-heading');
    const refresh = document.querySelector('#git-refresh');
    const maximize = document.querySelector('#git-maximize');
    const status = document.querySelector('#git-status');
    const details = document.querySelector('#git-details');
    const changes = document.querySelector('#git-changes');
    const message = document.querySelector('#git-message');
    const commit = document.querySelector('#git-commit');
    const operationStatus = document.querySelector('#git-operation-status');
    const narrow = matchMedia('(max-width: 999px)');
    const history = installGitHistory(request);
    const fileBrowser = installGitFiles(request);
    let generation = 0;
    let transition = 0;
    let expanded = false;
    let stackedScrollTop = 0;
    let snapshot;
    let submitting = false;
    let submittingAction;
    let poll;
    let backgroundPending = false;
    let submittedCommit;
    let draftCheckout;

    const conflicted = change => change.index === 'U' || change.worktree === 'U'
        || ['AA', 'DD'].includes(change.index + change.worktree);
    const staged = change => ![' ', '?'].includes(change.index);
    const canUnstage = change => staged(change) && !conflicted(change);
    const unstaged = change => change.worktree !== ' ';

    function updateActions() {
        const available = snapshot?.state === 'available';
        const busy = submitting || snapshot?.operation?.state === 'running' || panel.hasAttribute('aria-busy');
        refresh.disabled = submitting || panel.hasAttribute('aria-busy');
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
                label.className = 'git-file-open';
                label.title = `Open ${change.path} with the default application`;
                label.setAttribute('aria-label', `Open ${change.path} with the default application`);
                const kind = conflicted(change) ? 'Conflicted' : change.index === '?' ? 'Untracked'
                    : `${change.index}${change.worktree}`;
                label.textContent = `${kind}: ${change.path}`;
                label.addEventListener('click', () => { void openFile(change.path); });
                row.append(label);
                const diff = document.createElement('button');
                diff.type = 'button';
                diff.className = 'quiet git-file-diff';
                diff.dataset.gitDiff = change.path;
                diff.textContent = 'Diff';
                diff.setAttribute('aria-label', `View ${action === 'unstage' ? 'staged' : 'unstaged'} diff for ${change.path}`);
                diff.addEventListener('click', () => { void fileBrowser.select(change.path, action === 'unstage' ? 'staged' : 'unstaged'); });
                row.append(diff);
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
        maximize.hidden = narrow.matches;
        maximize.setAttribute('aria-label', expanded ? 'Restore' : 'Maximize');
        maximize.title = expanded ? 'Restore' : 'Maximize';
        maximize.setAttribute('aria-pressed', String(expanded));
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
                document.querySelector('#project-branch-name').textContent = head.branch ?? 'Detached HEAD';
                const operation = document.querySelector('#git-operation');
                operation.textContent = snapshot.activeOperation ?? 'None';
                operation.title = operation.textContent;
            }
            renderChanges({ rebuild, updateOperation });
            history.refresh(snapshot);
            void fileBrowser.refresh(snapshot);
            if (snapshot.operation?.state === 'running') poll = setTimeout(() => { void load(); }, 500);
        } catch (error) {
            if (id !== generation || panel.hidden) return;
            details.hidden = true;
            changes.hidden = true;
            snapshot = undefined;
            history.refresh(undefined);
            void fileBrowser.refresh(undefined);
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

    function close({ focus = true } = {}) {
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

    trigger.addEventListener('click', () => {
        if (!panel.hidden && !panel.hasAttribute('data-leaving')) return close();
        transition++;
        delete panel.dataset.leaving;
        panel.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        trigger.setAttribute('aria-label', 'Close Git panel');
        layout();
        heading.focus({ preventScroll: true });
        void load();
    });
    document.querySelector('#git-close').addEventListener('click', () => close());
    panel.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
        event.preventDefault();
        close();
    });
    maximize.addEventListener('click', () => {
        const scroll = document.querySelector('#git-scroll');
        if (!expanded) stackedScrollTop = scroll.scrollTop;
        expanded = !expanded;
        layout();
        if (!expanded) scroll.scrollTop = stackedScrollTop;
    });
    refresh.addEventListener('click', () => { void load(); });
    document.querySelector('#git-stage-all').addEventListener('click', () => { void act('stage'); });
    document.querySelector('#git-unstage-all').addEventListener('click', () => { void act('unstage'); });
    message.addEventListener('input', updateActions);
    document.querySelector('#git-commit-form').addEventListener('submit', event => {
        event.preventDefault();
        if (!commit.disabled) void act('commit');
    });
    narrow.addEventListener('change', layout);
    document.addEventListener('workbench:navigate', () => close({ focus: false }));
    return { refreshBackground: () => { void load({ background: true }); } };
}
