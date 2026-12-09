import { appendGitFileLabel } from './git-file-icons.mjs';
import { gitFileStatus, conflicted, staged, canUnstage, unstaged } from './git-status.mjs';
import { openGitFile } from './git-open-file.mjs';

export function installGitChanges(request, { onSelect, onComplete, onBusyChange, captureView }) {
    const section = document.querySelector('#git-changes');
    const heading = document.querySelector('#git-heading');
    const message = document.querySelector('#git-message');
    const commit = document.querySelector('#git-commit');
    const status = document.querySelector('#git-operation-status');
    const stageAll = document.querySelector('#git-stage-all');
    const unstageAll = document.querySelector('#git-unstage-all');
    let snapshot;
    let icons;
    let reading = false;
    let submitting;
    let submittedCommit;
    let draftCheckout;

    function updateActions() {
        const available = snapshot?.state === 'available';
        const busy = reading || Boolean(submitting) || snapshot?.operation?.state === 'running';
        section.querySelectorAll('button').forEach(button => {
            button.disabled = button.hasAttribute('data-not-available') || !available || busy;
        });
        message.disabled = !available || busy;
        const files = snapshot?.changes ?? [];
        stageAll.disabled = !available || busy || !files.some(unstaged);
        unstageAll.disabled = !available || busy || !files.some(canUnstage);
        commit.disabled = !available || busy || !message.value.trim() || !files.some(staged)
            || files.some(conflicted) || Boolean(snapshot?.activeOperation);
        const progress = submitting ?? (snapshot?.operation?.state === 'running' ? snapshot.operation : undefined);
        for (const button of section.querySelectorAll('button')) {
            const action = button.dataset.gitAction;
            const active = Boolean(progress && action === progress.action && (
                action === 'commit' || action === 'push' || action === 'pull'
                || (progress.scope === 'all' ? !button.dataset.path : progress.paths?.includes(button.dataset.path))));
            button.toggleAttribute('data-git-progress', active);
            if (active) button.setAttribute('aria-busy', 'true');
            else button.removeAttribute('aria-busy');
        }
    }

    function renderRows() {
        const focused = document.activeElement;
        const focusedList = focused?.closest('.git-file-list');
        const focusedPath = focused?.dataset.path ?? focused?.dataset.gitDiff;
        const focusedAction = focused?.dataset.gitAction ?? (focused?.classList.contains('git-file-external') ? 'open' : 'diff');
        const scrollTop = section.scrollTop;
        for (const [id, filter, action] of [
            ['git-staged', staged, 'unstage'], ['git-unstaged', unstaged, 'stage']
        ]) {
            const list = document.getElementById(id);
            const files = (snapshot.changes ?? []).filter(filter);
            document.getElementById(`${id}-count`).textContent = String(files.length);
            list.replaceChildren();
            for (const change of files) {
                const row = document.createElement('li');
                const label = document.createElement('button');
                label.type = 'button';
                label.className = 'git-change-label';
                const side = action === 'unstage' ? 'staged' : 'unstaged';
                const kind = gitFileStatus(change, side)?.text;
                const description = `View ${side} diff for ${change.path}`;
                label.dataset.gitDiff = change.path;
                label.setAttribute('aria-label', description);
                label.setAttribute('aria-description', `Status: ${kind}`);
                label.title = `${description} (${kind})`;
                appendGitFileLabel(label, change, icons, side);
                label.addEventListener('click', () => onSelect(change.path, side));
                const badge = label.querySelector('.git-tree-file-status');
                if (badge) {
                    row.dataset.gitStatus = label.dataset.gitStatus;
                    badge.remove();
                }
                const actions = document.createElement('div');
                actions.className = 'git-file-actions';
                const external = document.createElement('button');
                external.type = 'button';
                external.className = 'quiet git-file-external';
                external.dataset.path = change.path;
                external.setAttribute('aria-label', `Open ${change.path} with the default application`);
                external.title = external.getAttribute('aria-label');
                const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                svg.setAttribute('viewBox', '0 0 16 16');
                svg.setAttribute('aria-hidden', 'true');
                const use = document.createElementNS(svg.namespaceURI, 'use');
                use.setAttribute('href', '#git-external-open-icon');
                svg.append(use);
                external.append(svg);
                external.addEventListener('click', () => {
                    void openGitFile(request, change.path, {
                        isCurrent: captureView(),
                        onError: text => { status.textContent = text; }
                    });
                });
                actions.append(external);
                if (action !== 'unstage' || canUnstage(change)) {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'quiet symbol-button';
                    button.dataset.path = change.path;
                    button.dataset.gitAction = action;
                    button.setAttribute('aria-label', `${action === 'stage' ? 'Stage' : 'Unstage'} ${change.path}`);
                    button.title = button.getAttribute('aria-label');
                    const icon = document.createElement('span');
                    icon.className = action === 'stage' ? 'symbol-icon' : 'symbol-icon symbol-minus';
                    icon.setAttribute('aria-hidden', 'true');
                    icon.textContent = action === 'stage' ? '+' : '\u2212';
                    button.append(icon);
                    button.addEventListener('click', () => { void act(action, [change.path]); });
                    actions.append(button);
                }
                row.style.setProperty('--git-action-count', String(actions.childElementCount));
                row.append(label, actions);
                if (badge) row.append(badge);
                list.append(row);
            }
        }
        if (focusedList && focusedPath) {
            const candidates = [...focusedList.querySelectorAll('button')].filter(button =>
                (button.dataset.path ?? button.dataset.gitDiff) === focusedPath);
            candidates.find(button => focusedAction === 'diff' ? button.hasAttribute('data-git-diff')
                : focusedAction === 'open' ? button.classList.contains('git-file-external')
                    : button.dataset.gitAction === focusedAction)?.focus({ preventScroll: true });
        }
        section.scrollTop = scrollTop;
    }

    async function act(action, paths) {
        if (submitting || snapshot?.state !== 'available') return;
        const isCurrent = captureView();
        const checkout = snapshot.checkout;
        const submittedMessage = message.value;
        const version = snapshot.version;
        submitting = { action, scope: paths ? 'files' : 'all', paths };
        if (section.contains(document.activeElement)) heading.focus({ preventScroll: true });
        updateActions();
        onBusyChange();
        try {
            const prepared = await request('repository/prepare', { action, version,
                ...(paths ? { paths } : {}), ...(action === 'commit' ? { message: submittedMessage } : {}) });
            const operation = await request('repository/execute', { preparation: prepared.id });
            if (action === 'commit' && checkout === snapshot?.checkout) {
                submittedCommit = { id: operation.id, message: submittedMessage };
            }
            await onComplete(checkout);
        } catch (error) {
            if (isCurrent()) status.textContent = `${action} could not be confirmed: ${error.message} Refresh before retrying.`;
        } finally {
            submitting = undefined;
            updateActions();
            onBusyChange();
        }
    }

    for (const [button, action] of [[stageAll, 'stage'], [unstageAll, 'unstage'],
        [commit, 'commit'], [document.querySelector('#git-push'), 'push'], [document.querySelector('#git-pull'), 'pull']]) {
        button.dataset.gitAction = action;
    }
    stageAll.addEventListener('click', () => { void act('stage'); });
    unstageAll.addEventListener('click', () => { void act('unstage'); });
    message.addEventListener('input', updateActions);
    document.querySelector('#git-commit-form').addEventListener('submit', event => {
        event.preventDefault();
        if (!commit.disabled) void act('commit');
    });

    return {
        get submitting() { return Boolean(submitting); },
        update(next, { loading = false, resetStatus = false } = {}) {
            const previous = snapshot;
            snapshot = next;
            reading = loading;
            section.hidden = snapshot?.state !== 'available';
            if (!section.hidden) {
                if (draftCheckout !== snapshot.checkout) {
                    message.value = snapshot.commitDraft ?? '';
                    draftCheckout = snapshot.checkout;
                    submittedCommit = snapshot.operation?.action === 'commit' && snapshot.operation.state === 'running'
                        ? { id: snapshot.operation.id, message: message.value } : undefined;
                }
                const files = snapshot.changes ?? [];
                const oldFiles = previous?.changes ?? [];
                if (previous?.checkout !== snapshot.checkout || files.length !== oldFiles.length
                    || files.some((file, index) => ['path', 'index', 'worktree'].some(key => file[key] !== oldFiles[index][key]))) {
                    renderRows();
                }
                const operation = snapshot.operation;
                if (resetStatus || previous?.checkout !== snapshot.checkout
                    || ['id', 'action', 'state', 'message'].some(key => previous?.operation?.[key] !== operation?.[key])) {
                    status.textContent = operation && ['failed', 'uncertain'].includes(operation.state)
                        ? `${operation.action}: ${operation.state}. ${operation.message ?? 'Check Git status before retrying.'}` : '';
                }
                if (operation?.id === submittedCommit?.id && operation?.state === 'succeeded') {
                    if (message.value === submittedCommit.message) message.value = '';
                    submittedCommit = undefined;
                }
            }
            updateActions();
        },
        setIcons(loaded) {
            icons = loaded;
            if (snapshot?.state === 'available') { renderRows(); updateActions(); }
        }
    };
}
