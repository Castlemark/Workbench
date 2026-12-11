import { staged, unstaged } from './git-status.mjs';

const labels = {
    'create-branch': 'Create branch',
    'checkout-branch': 'Checkout branch',
    'checkout-commit': 'Checkout commit',
    'rename-branch': 'Rename branch',
    'delete-branch': 'Delete branch',
    'create-tag': 'Create tag',
    'delete-tag': 'Delete local tag',
    'push-tag': 'Push tag',
    'delete-remote-tag': 'Delete remote tag',
    commit: 'Commit',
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
// These execute errors are returned before an operation is registered.
const rejections = new Set(['INVALID_INPUT', 'STALE_REPOSITORY', 'REPOSITORY_BUSY']);

export function createGitPanelSubmission(request, { canStart, isVisible, invalidateReads, reconcile, onChange,
    progressDialog, progressLabel, showError, onCommitAccepted }) {
    let snapshot;
    let preparing;
    let progress;
    let accepted;
    const dispatched = new Map();
    const dismissed = new Map();
    const pendingDismissals = new Map();
    const reported = new Map();

    function closeProgress() {
        if (!progress) return;
        progress = undefined;
        progressDialog.close();
    }

    function dismiss() {
        preparing = undefined;
        const sent = dispatched.get(snapshot?.checkout);
        if (sent) {
            sent.detached = true;
            if (sent.operation) dismissed.set(sent.checkout, sent.operation.id);
        }
        if (accepted) dismissed.set(accepted.checkout, accepted.operation.id);
        accepted = undefined;
        closeProgress();
    }

    function update(next) {
        if (snapshot?.checkout !== next?.checkout) dismiss();
        else if (next?.state !== 'available' || preparing && (next.version !== preparing.version
            || next.operation?.state === 'running')) preparing = undefined;
        snapshot = next;
        const operation = next?.operation;
        const sent = dispatched.get(next?.checkout);
        const unacknowledged = sent && !sent.operation && operation && operation.id !== sent.previousOperationId;
        const pending = next?.state === 'available' ? pendingDismissals.get(next.checkout) : undefined;
        if (pending) pendingDismissals.delete(next.checkout);
        if ((unacknowledged && (sent.detached || sent.lostReply))
            || (pending && operation && operation.id !== pending.previousOperationId)) {
            // Do not turn an unattributed snapshot record into feedback for the old request.
            dismissed.set(next.checkout, operation.id);
        }
        if (accepted && operation?.id === accepted.operation.id && operation.state !== 'running') accepted = undefined;
        if (progress?.operation) {
            if (operation?.id === progress.operation.id) {
                if (operation.state !== 'running') closeProgress();
            }
            else if (next.state !== 'available' || !operation) {
                closeProgress();
                showError('Could not verify Git operation', 'Refresh and check Git status before retrying.');
            } else return; // An unrelated operation cannot resolve this progress dialog.
        }
        if (operation?.state === 'failed' || operation?.state === 'uncertain') {
            const { checkout } = next;
            if (unacknowledged) return;
            if (dismissed.get(checkout) === operation.id || reported.get(checkout) === operation.id) return;
            reported.set(checkout, operation.id);
            const target = operation.target ? ` (${operation.target})` : '';
            showError(`${labels[operation.action] ?? operation.action}${target}: ${operation.state === 'failed' ? 'failed' : 'outcome uncertain'}`,
                operation.message ?? 'Check Git status before retrying.');
        }
    }

    const visible = checkout => isVisible() && snapshot?.checkout === checkout;
    const local = () => preparing ?? dispatched.get(snapshot?.checkout);
    const busy = () => Boolean(local() || progress);

    async function submit(input, { modal = false, confirm } = {}) {
        if (busy() || !canStart() || snapshot?.state !== 'available' || snapshot.operation?.state === 'running') return;
        const { checkout, version } = snapshot;
        const { action, paths } = input;
        const label = labels[action] ?? action;
        const current = { checkout, version, action, paths, scope: paths ? 'files' : 'all', started: false,
            previousOperationId: snapshot.operation?.id };
        const canDispatch = () => preparing === current && visible(checkout) && snapshot.version === version;
        const canReport = () => !current.detached && visible(checkout);
        preparing = current;
        invalidateReads();
        onChange();
        try {
            const prepared = await request('repository/prepare', { ...input, version });
            if (!canDispatch()) return;
            if (confirm && (!await confirm(prepared) || !canDispatch())) return;

            preparing = undefined;
            current.started = true;
            dispatched.set(checkout, current);
            const response = request('repository/execute', {
                preparation: prepared.id,
                ...(prepared.confirmation === undefined ? {} : { confirmation: prepared.confirmation })
            });
            if (modal) {
                progress = current;
                progressLabel.textContent = `${label}…`;
                progressDialog.showModal();
            }
            onChange();
            const operation = await response;
            if (typeof operation?.id !== 'string' || !operation.id || operation.action !== action
                || !['running', 'succeeded', 'failed', 'uncertain'].includes(operation.state)) {
                throw new Error('The server did not return a usable Git operation.');
            }
            current.operation = operation;
            if (current.detached) dismissed.set(checkout, current.operation.id);
            if (visible(checkout)) {
                if (!current.detached) accepted = current;
                if (action === 'commit') onCommitAccepted(current.operation.id, input.message);
                await reconcile();
            }
        } catch (error) {
            const title = `${label} could not be confirmed`;
            const text = `${error.message} Refresh before retrying.`;
            if (!current.started) {
                if (canDispatch()) showError(title, text);
                return;
            }
            if (!rejections.has(error.code)) {
                current.lostReply = true;
                const fresh = visible(checkout) ? await reconcile() : undefined;
                if (current.detached && fresh?.checkout !== checkout) pendingDismissals.set(checkout, current);
                if (canReport()) {
                    closeProgress();
                    const stagedPaths = action === 'stage' && paths?.length && fresh?.checkout === checkout
                        && paths.every(path => fresh.changes?.some(change => change.path === path && staged(change) && !unstaged(change)));
                    showError(`${label}: outcome uncertain`, stagedPaths
                        ? 'The selected paths are staged in the refreshed snapshot, but Workbench could not verify whether this request staged them.'
                        : `${error.message} Check Git status before retrying.`);
                }
                return;
            }
            if ((confirm || modal) && visible(checkout)) await reconcile();
            if (canReport()) {
                closeProgress();
                showError(`${label} rejected`, text);
            }
        } finally {
            if (preparing === current) preparing = undefined;
            if (dispatched.get(checkout) === current) dispatched.delete(checkout);
            if (progress === current && !current.operation) closeProgress();
            onChange();
        }
    }

    return {
        submit, update,
        dismiss() {
            dismiss();
            onChange();
        },
        readFailed(text) {
            if (!progress?.operation) return;
            closeProgress();
            showError('Could not verify Git operation', text);
        },
        get busy() { return busy(); },
        get submitting() { return Boolean(local()); },
        get feedback() {
            const current = local();
            return current?.detached ? undefined : current;
        }
    };
}
