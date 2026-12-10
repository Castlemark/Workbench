import { appendGitFileLabel, appendGitFileRow, styleGitFileAction } from './git-file-icons.mjs';
import { gitFileStatus, conflicted, staged, canUnstage, unstaged } from './git-status.mjs';
import { openGitFile } from './git-open-file.mjs';

const branchActions = {
    'create-branch': 'Create branch',
    'checkout-branch': 'Checkout branch',
    'checkout-commit': 'Checkout commit',
    'rename-branch': 'Rename branch',
    'delete-branch': 'Delete branch',
    'create-tag': 'Create tag',
    'delete-tag': 'Delete local tag',
    'push-tag': 'Push tag',
    'delete-remote-tag': 'Delete remote tag',
    archive: 'Save Git archive',
    merge: 'Merge',
    'cherry-pick': 'Cherry-pick',
    revert: 'Revert',
    rebase: 'Rebase',
    'stash-staged': 'Stash staged changes',
    'stash-unstaged': 'Stash unstaged changes',
    'stash-apply': 'Apply stash',
    'stash-pop': 'Pop stash',
    'stash-drop': 'Drop stash',
    'stash-branch': 'Create branch from stash',
    'discard-worktree': 'Discard working changes',
    'reset-pending': 'Reset tracked changes',
    'clean-untracked': 'Clean untracked files',
    'drop-commit': 'Drop commit',
    'reset-history': 'Reset history',
    'continue-operation': 'Continue Git operation',
    'abort-operation': 'Abort Git operation',
    'skip-operation': 'Skip current commit',
    push: 'Push branch',
    pull: 'Pull branch',
    'fetch-branch': 'Fetch into local branch',
    'remote-fetch': 'Fetch remotes'
};

export function installGitChanges(request, { onSelect, onComplete, onBusyChange, captureView }) {
    const section = document.querySelector('#git-changes');
    const heading = document.querySelector('#git-heading');
    const message = document.querySelector('#git-message');
    const commit = document.querySelector('#git-commit');
    const status = document.querySelector('#git-operation-status');
    const errorDialog = document.querySelector('#git-error-dialog');
    const errorTitle = document.querySelector('#git-error-title');
    const errorMessage = document.querySelector('#git-error-message');
    const closeError = () => { if (errorDialog.open) errorDialog.close(); };
    document.querySelector('#git-error-close').addEventListener('click', closeError);
    document.addEventListener('workbench:navigate', closeError);
    const shownErrors = new Map();
    function showError(title, text) {
        status.textContent = '';
        errorTitle.textContent = title;
        errorMessage.textContent = text;
        if (!errorDialog.open) errorDialog.showModal();
    }
    const stageAll = document.querySelector('#git-stage-all');
    const unstageAll = document.querySelector('#git-unstage-all');
    const recovery = document.querySelector('#git-recovery');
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
        const pendingBlocked = !available || busy || Boolean(snapshot?.activeOperation) || files.some(conflicted);
        for (const button of section.querySelectorAll('[data-git-pending]')) {
            const action = button.dataset.gitPending;
            button.disabled = pendingBlocked || (action === 'clean-untracked' ? !files.some(file => file.index === '?')
                : action === 'discard-worktree' ? false
                : !snapshot.head?.oid || !files.some(file => file.index !== '?'));
        }
        const actions = snapshot?.recovery?.actions ?? [];
        recovery.hidden = !snapshot?.activeOperation && !files.some(conflicted);
        recovery.querySelector('p').textContent = snapshot?.activeOperation
            ? `${snapshot.activeOperation} in progress.${files.some(conflicted) ? ' Resolve conflicts externally and stage the files.' : ''}`
            : 'Unresolved conflicts. Resolve them externally and stage the files. No resumable Git operation was found.';
        for (const button of recovery.querySelectorAll('button')) {
            button.hidden = !actions.includes(button.dataset.recovery);
        }
        stageAll.disabled = !available || busy || !files.some(unstaged);
        unstageAll.disabled = !available || busy || !files.some(canUnstage);
        commit.disabled = !available || busy || !message.value.trim() || !files.some(staged)
            || files.some(conflicted) || Boolean(snapshot?.activeOperation);
        document.querySelector('#git-push').disabled = !available || busy || !snapshot.head?.branch
            || !snapshot.head.oid || !snapshot.pushOptions?.remotes.length || Boolean(snapshot.activeOperation);
        document.querySelector('#git-pull').disabled = pendingBlocked || !snapshot.head?.oid
            || !snapshot.pushOptions?.remotes.length || !snapshot.refs.some(ref => ref.name.startsWith('refs/remotes/') && !ref.symbolicTarget);
        for (const button of section.querySelectorAll('.git-stash-scope')) {
            const eligible = button.dataset.gitAction === 'stash-staged' ? staged : unstaged;
            button.disabled = !available || busy || !snapshot.head?.oid || !files.some(eligible)
                || files.some(conflicted) || Boolean(snapshot.activeOperation);
        }
        const progress = ['push', 'pull'].includes(submitting?.action) && !submitting.started ? undefined
            : submitting ?? (snapshot?.operation?.state === 'running' ? snapshot.operation : undefined);
        for (const button of section.querySelectorAll('button')) {
            const action = button.dataset.gitAction;
            const active = Boolean(progress && action === progress.action && (
                action === 'commit' || action === 'push' || action === 'pull' || button.matches('.git-stash-scope')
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
                const actions = document.createElement('div');
                actions.className = 'git-file-actions';
                const external = document.createElement('button');
                external.type = 'button';
                external.className = 'git-file-external';
                external.dataset.path = change.path;
                styleGitFileAction(external, `Open ${change.path} with the default application`, 'git-external-open-icon');
                external.addEventListener('click', () => {
                    const isCurrent = captureView();
                    const checkout = snapshot.checkout;
                    void openGitFile(request, change.path, {
                        isCurrent: () => isCurrent() && snapshot?.checkout === checkout,
                        onError: text => showError('Could not open file', text)
                    });
                });
                const pending = side === 'staged' && canUnstage(change)
                    ? [['reset-pending', 'Reset all tracked changes in', '\u21ba']]
                    : side === 'unstaged' && !conflicted(change)
                        ? [[change.index === '?' ? 'clean-untracked' : 'discard-worktree',
                            change.index === '?' ? 'Clean' : 'Discard changes in', '\u21b6']]
                        : [];
                for (const [pendingAction, title, icon] of pending) {
                    const discard = document.createElement('button');
                    discard.type = 'button';
                    discard.className = 'quiet symbol-button';
                    discard.dataset.gitPending = pendingAction;
                    discard.dataset.gitAction = discard.dataset.gitPending;
                    discard.dataset.path = change.path;
                    discard.title = `${title} ${change.path}`;
                    discard.setAttribute('aria-label', discard.title);
                    discard.textContent = icon;
                    actions.append(discard);
                }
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
                appendGitFileRow(row, label, actions);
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
        const submittedMessage = message.value;
        return runAction({ action, ...(paths ? { paths } : {}), ...(action === 'commit' ? { message: submittedMessage } : {}) },
            { accepted(operation) { if (action === 'commit') submittedCommit = { id: operation.id, message: submittedMessage }; } });
    }

    async function runAction(input, { authorize, beforeExecute, accepted, onError, onSettled } = {}) {
        if (submitting || reading || snapshot?.state !== 'available' || snapshot.operation?.state === 'running') return;
        const isCurrent = captureView();
        const { checkout, version } = snapshot;
        const previousOperationId = snapshot.operation?.id;
        const { action, paths } = input;
        const label = branchActions[action] ?? action;
        submitting = { action, scope: paths ? 'files' : 'all', paths };
        if (section.contains(document.activeElement)) heading.focus({ preventScroll: true });
        updateActions();
        onBusyChange();
        let executing = false;
        try {
            const prepared = await request('repository/prepare', { ...input, version });
            if (!isCurrent() || snapshot?.checkout !== checkout || snapshot.version !== version) return;
            if (authorize) {
                if (!await authorize(prepared)) return;
                if (!isCurrent() || snapshot?.checkout !== checkout || snapshot.version !== version) return;
            }
            beforeExecute?.();
            if (action === 'push') {
                status.textContent = '';
                submitting.started = true;
                updateActions();
            } else if (authorize) {
                status.textContent = `${label}${input.target ? ` (${input.target})` : ''}: Starting…`;
                submitting.started = true;
                updateActions();
            } else if (action === 'remote-fetch') {
                status.textContent = '';
            }
            executing = true;
            const operation = await request('repository/execute', {
                preparation: prepared.id,
                ...(prepared.confirmation === undefined ? {} : { confirmation: prepared.confirmation })
            });
            if (checkout === snapshot?.checkout) accepted?.(operation);
            await onComplete(checkout);
        } catch (error) {
            if (authorize && executing) await onComplete(checkout);
            if (isCurrent() && (executing || !onError || onError())) {
                const result = snapshot?.operation;
                if (!authorize || !executing || result?.action !== action || result.id === previousOperationId) {
                    showError(`${label} could not be confirmed`, `${error.message} Refresh before retrying.`);
                }
            }
        } finally {
            submitting = undefined;
            updateActions();
            onBusyChange();
            if (isCurrent()) onSettled?.();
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
        get fetching() { return submitting?.action === 'remote-fetch'; },
        closeError,
        runAction,
        update(next, { loading = false, resetStatus = false, reportOutcome = false } = {}) {
            const previous = snapshot;
            snapshot = next;
            if (previous?.checkout !== next?.checkout) closeError();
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
                const operationError = operation?.state === 'failed' || operation?.state === 'uncertain';
                const branch = branchActions[operation?.action];
                const actionLabel = branch ?? (operation?.action === 'commit' ? 'Commit' : operation?.action);
                const target = operation?.target ? ` (${operation.target})` : '';
                if (reportOutcome && operationError && shownErrors.get(snapshot.checkout) !== operation.id) {
                    shownErrors.set(snapshot.checkout, operation.id);
                    showError(`${actionLabel}${target}: ${operation.state === 'failed' ? 'failed' : 'outcome uncertain'}`,
                        operation.message ?? 'Check Git status before retrying.');
                }
                if (resetStatus || previous?.checkout !== snapshot.checkout
                    || ['id', 'action', 'state', 'message'].some(key => previous?.operation?.[key] !== operation?.[key])) {
                    const quietOperation = ['push', 'remote-fetch'].includes(operation?.action);
                    status.textContent = operationError || quietOperation || !branch ? ''
                        : `${branch}${target}: ${operation.state === 'running' ? operation.message ?? 'Running…'
                            : `${operation.state}. ${operation.message ?? 'Completed.'}`}`;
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
