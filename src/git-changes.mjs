import { appendGitFileLabel, appendGitFileRow, styleGitFileAction } from './git-file-icons.mjs';
import { gitFileStatus, conflicted, staged, canUnstage, unstaged } from './git-status.mjs';
import { openGitFile } from './git-open-file.mjs';

export function installGitChanges(request, { onSelect, submit, showError, captureView }) {
    const section = document.querySelector('#git-changes');
    const heading = document.querySelector('#git-heading');
    const message = document.querySelector('#git-message');
    const commit = document.querySelector('#git-commit');
    const stageAll = document.querySelector('#git-stage-all');
    const unstageAll = document.querySelector('#git-unstage-all');
    const recovery = document.querySelector('#git-recovery');
    let snapshot;
    let icons;
    let reading = false;
    let submissionBusy = false;
    let submitting;
    let submittedCommit;
    let draftCheckout;

    function updateActions() {
        const available = snapshot?.state === 'available';
        const busy = reading || submissionBusy || snapshot?.operation?.state === 'running';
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

    function act(action, paths) {
        if (section.contains(document.activeElement)) heading.focus({ preventScroll: true });
        void submit({ action, ...(paths ? { paths } : {}), ...(action === 'commit' ? { message: message.value } : {}) });
    }

    for (const [button, action] of [[stageAll, 'stage'], [unstageAll, 'unstage'],
        [commit, 'commit'], [document.querySelector('#git-push'), 'push'], [document.querySelector('#git-pull'), 'pull']]) {
        button.dataset.gitAction = action;
    }
    stageAll.addEventListener('click', () => act('stage'));
    unstageAll.addEventListener('click', () => act('unstage'));
    message.addEventListener('input', updateActions);
    document.querySelector('#git-commit-form').addEventListener('submit', event => {
        event.preventDefault();
        if (!commit.disabled) act('commit');
    });

    return {
        updateSubmission(busy, feedback) {
            submissionBusy = busy;
            submitting = feedback;
            updateActions();
        },
        commitAccepted(id, message) { submittedCommit = { id, message }; },
        update(next, { loading = false } = {}) {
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
