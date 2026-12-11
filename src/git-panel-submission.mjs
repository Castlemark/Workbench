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
    let lastCheckout;
    let preparing;
    let progress;
    let accepted;
    const dispatched = new Map();

    function closeProgress() {
        if (!progress) return;
        progress = undefined;
        progressDialog.close();
    }

    function readFailed(text) {
        if (!progress?.operation) return;
        accepted = undefined;
        closeProgress();
        showError('Could not verify Git operation', text);
    }

    function dismiss() {
        preparing = undefined;
        const sent = dispatched.get(lastCheckout);
        if (sent) sent.detached = true;
        accepted = undefined;
        closeProgress();
    }

    function update(next) {
        if (next?.checkout && next.checkout !== lastCheckout) {
            dismiss();
            lastCheckout = next.checkout;
        }
        if (next?.state !== 'available' || preparing && (next.version !== preparing.version
            || next.operation?.state === 'running')) preparing = undefined;
        snapshot = next;
        const operation = next?.operation;
        if (progress?.operation) {
            if (operation?.id === progress.operation.id) {
                if (operation.state !== 'running') closeProgress();
            } else if (next?.state !== 'available' || operation?.state !== 'running') {
                readFailed('Refresh and check Git status before retrying.');
            }
        }
        if (operation?.state !== 'failed' && operation?.state !== 'uncertain') return;
        const label = labels[operation.action] ?? operation.action;
        const outcome = operation.state === 'failed' ? 'failed' : 'has an uncertain outcome';
        // Snapshot-only observations cannot be attributed to a request in this view.
        if (!accepted || operation.id !== accepted.operation.id) {
            return `Latest repository operation (${label}) ${outcome}.`;
        }
        if (!accepted.reported) {
            accepted.reported = true;
            const target = operation.target ? ` (${operation.target})` : '';
            showError(`${label}${target}: ${operation.state === 'failed' ? 'failed' : 'outcome uncertain'}`,
                operation.message ?? 'Check Git status before retrying.');
        }
    }

    const visible = checkout => isVisible() && lastCheckout === checkout;
    const local = () => preparing ?? dispatched.get(lastCheckout);
    const busy = () => Boolean(local() || progress);

    async function submit(input, { modal = false, confirm } = {}) {
        if (busy() || !canStart() || snapshot?.state !== 'available' || snapshot.operation?.state === 'running') return;
        const { checkout, version } = snapshot;
        const { action, paths } = input;
        const label = labels[action] ?? action;
        const current = { checkout, version, action, paths, scope: paths ? 'files' : 'all', started: false };
        const canDispatch = () => preparing === current && visible(checkout)
            && snapshot?.state === 'available' && snapshot.version === version;
        const canReport = () => !current.detached && visible(checkout);
        preparing = current;
        invalidateReads();
        onChange();
        try {
            const prepared = await request('repository/prepare', { ...input, version });
            if (!canDispatch()) return;
            if (confirm && (!await confirm(prepared) || !canDispatch())) return;

            preparing = undefined;
            accepted = undefined;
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
                const fresh = visible(checkout) ? await reconcile() : undefined;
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
        readFailed,
        get busy() { return busy(); },
        get submitting() { return Boolean(local()); },
        get feedback() {
            const current = local();
            return current?.detached ? undefined : current;
        }
    };
}
