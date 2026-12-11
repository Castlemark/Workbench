import { motionAllowed } from './motion.mjs';
import { installGitHistory } from './git-history.mjs';
import { installGitFiles } from './git-files.mjs';
import { installGitChanges } from './git-changes.mjs';
import { installGitPanelLayout } from './git-panel-layout.mjs';
import { createGitPanelRefresh } from './git-panel-refresh.mjs';
import { createGitPanelSubmission } from './git-panel-submission.mjs';
import { installBranchActions } from './git-branch-actions.mjs';

export function installGitPanel(request, { onError }) {
    const panel = document.querySelector('#git-panel');
    const trigger = document.querySelector('#project-branch');
    const refresh = document.querySelector('#git-refresh');
    const browseToggle = document.querySelector('#git-browse-toggle');
    const status = document.querySelector('#git-status');
    const details = document.querySelector('#git-details');
    const branchName = document.querySelector('#project-branch-name');
    const progressDialog = document.querySelector('#git-progress-dialog');
    const progressLabel = document.querySelector('#git-progress-label');
    progressDialog.addEventListener('cancel', event => event.preventDefault());
    const errorDialog = document.querySelector('#git-error-dialog');
    const errorTitle = document.querySelector('#git-error-title');
    const errorMessage = document.querySelector('#git-error-message');
    const closeError = () => { if (errorDialog.open) errorDialog.close(); };
    document.querySelector('#git-error-close').addEventListener('click', closeError);
    function showError(title, text) {
        errorTitle.textContent = title;
        errorMessage.textContent = text;
        if (!errorDialog.open) errorDialog.showModal();
    }
    const history = installGitHistory(request);
    let snapshot;
    let archive;
    let loading = false;
    let session = 0;
    let rememberVisibility = false;
    let visibilityWrite = Promise.resolve();
    const layout = installGitPanelLayout({ onRestore: () => fileBrowser.closePreview() });
    const changes = installGitChanges(request, {
        onSelect: (path, side) => { void fileBrowser.select(path, side); },
        submit: input => submission.submit(input),
        showError,
        captureView() {
            const id = session;
            return () => id === session && layout.isOpen;
        }
    });
    const submission = createGitPanelSubmission(request, {
        canStart: () => layout.isOpen && !loading && !archive,
        isVisible: () => layout.isOpen,
        invalidateReads: () => reads.invalidate(),
        reconcile() {
            reads.invalidate();
            return reads.refresh();
        },
        onChange() {
            changes.updateSubmission(submission.busy, submission.feedback);
            updateActions();
        },
        progressDialog, progressLabel, showError,
        onCommitAccepted: changes.commitAccepted
    });
    const branches = installBranchActions({
        submitAction: submission.submit,
        previewRebase: input => request('repository/prepare', input),
        saveArchive,
        hasCommit: history.hasCommit,
        copyCommit: history.copyCommit,
        copyRefName: history.copyRefName,
        isBranchSelected: history.isBranchSelected,
        toggleBranch: history.toggleBranch,
        readTagDetails: oid => request(`repository/revision?${new URLSearchParams({ oid, view: 'annotations' })}`),
        commitParents: history.commitParents,
        canAct: recovery => layout.isOpen && snapshot?.state === 'available' && !loading && !submission.busy && !archive
            && snapshot.operation?.state !== 'running' && (recovery ? Boolean(snapshot.recovery) : !snapshot.activeOperation)
    });
    const fetchRemotes = document.querySelector('#git-fetch-remotes');
    fetchRemotes.addEventListener('click', () => {
        if (!fetchRemotes.disabled) void submission.submit({ action: 'remote-fetch' }, { modal: true });
    });
    const fileBrowser = installGitFiles(request, {
        onSelect: () => layout.showPreview(),
        onClose: returnFocus => layout.hidePreview(returnFocus),
        onIcons(icons) {
            changes.setIcons(icons);
            history.setIcons(icons);
        }
    });
    const reads = createGitPanelRefresh({
        read: ({ background }) => request('repository', undefined, { background }),
        canRead: ({ background }) => layout.isOpen && (!background || !submission.submitting && snapshot?.operation?.state !== 'running'),
        apply: applySnapshot,
        onError(error) {
            closeError();
            const text = `Could not read repository: ${error.message} Use Refresh to retry.`;
            submission.readFailed(text);
            snapshot = undefined;
            submission.update(undefined);
            branches.update(undefined);
            details.hidden = true;
            changes.update(undefined);
            history.refresh(undefined);
            void fileBrowser.refresh(undefined);
            layout.setAvailable(false);
            status.textContent = text;
        },
        onLoading(value) {
            loading = value;
            panel.toggleAttribute('aria-busy', loading);
            if (loading) status.textContent = 'Reading repository...';
            changes.update(snapshot, { loading });
            updateActions();
        }
    });

    function closeArchive(current = archive) {
        if (!current || current !== archive) return;
        archive = undefined;
        progressDialog.close();
        updateActions();
    }

    async function saveArchive(input) {
        const current = archive = { checkout: snapshot.checkout };
        progressLabel.textContent = 'Save Git archive…';
        progressDialog.showModal();
        updateActions();
        try {
            await request('repository/archive', input);
            closeArchive(current);
        } catch (error) {
            if (archive !== current) return;
            closeArchive(current);
            showError('Could not save Git archive', error.message);
        }
    }

    function updateActions() {
        const fetching = submission.feedback?.action === 'remote-fetch'
            || (snapshot?.operation?.action === 'remote-fetch' && snapshot.operation.state === 'running');
        fetchRemotes.toggleAttribute('data-git-progress', fetching);
        if (fetching) fetchRemotes.setAttribute('aria-busy', 'true');
        else fetchRemotes.removeAttribute('aria-busy');
        fetchRemotes.disabled = !layout.isOpen || snapshot?.state !== 'available' || loading || submission.busy || Boolean(archive)
            || Boolean(snapshot.activeOperation) || snapshot.operation?.state === 'running' || !snapshot.pushOptions?.remotes.length;
        refresh.disabled = loading || submission.submitting;
        browseToggle.disabled = snapshot?.state !== 'available';
    }

    function applySnapshot(next) {
        if (archive && next.checkout && next.checkout !== archive.checkout) closeArchive();
        if (snapshot?.checkout !== next.checkout) closeError();
        snapshot = next;
        const branchViewStale = branches.update(snapshot);
        const available = next.state === 'available';
        const operationStatus = submission.update(next);
        details.hidden = !available;
        status.textContent = !available ? next.message : branchViewStale
            ? 'Repository changed. Select a current graph target and try again.' : operationStatus ?? 'Repository ready.';
        if (available) {
            const { head } = next;
            const labels = {
                'git-checkout': next.checkout,
                'git-common-directory': next.commonDirectory,
                'git-head': head.kind === 'unborn' ? `${head.branch} (no commits yet)`
                    : head.kind === 'detached' ? `Detached HEAD at ${head.oid}` : head.branch,
                'git-operation': next.activeOperation ?? 'None'
            };
            for (const [id, text] of Object.entries(labels)) {
                const node = document.getElementById(id);
                node.textContent = text;
                node.title = text;
            }
            const branch = head.branch ?? 'Detached HEAD';
            if (branchName.textContent !== branch) branchName.textContent = branch;
        }
        changes.updateSubmission(submission.busy, submission.feedback);
        changes.update(snapshot, { loading });
        history.refresh(snapshot);
        void fileBrowser.refresh(snapshot);
        layout.setAvailable(available);
        updateActions();
    }

    function saveVisibility(open) {
        if (!rememberVisibility) return;
        visibilityWrite = visibilityWrite.then(() =>
            request('git-panel-visibility', { open }, { keepalive: true }))
            .catch(error => onError(new Error(`Could not save Git panel visibility: ${error.message}`, { cause: error })));
    }

    function close() {
        saveVisibility(false);
        session++;
        branches.close();
        submission.dismiss();
        closeArchive();
        closeError();
        reads.invalidate();
        history.close();
        fileBrowser.close();
        layout.close();
    }

    function open({ focus = true, remember = true } = {}) {
        if (remember) saveVisibility(true);
        session++;
        layout.open({ focus });
        void reads.refresh();
    }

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
    trigger.addEventListener('click', () => { if (layout.isOpen) close(); else open(); });
    document.querySelector('#git-close').addEventListener('click', () => close());
    panel.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
        event.preventDefault();
        if (!document.querySelector('#git-file-preview').hidden) fileBrowser.closePreview();
        else close();
    });
    refresh.addEventListener('click', () => { shineBranch(); void reads.refresh(); });
    document.addEventListener('workbench:navigate', () => {
        submission.dismiss();
        closeError();
    });
    return {
        restoreHistoryDisplay: history.restoreDisplay,
        refreshBackground: () => { void reads.refresh({ background: true }); },
        restoreVisibility(opened, supported) {
            rememberVisibility = supported;
            if (opened === true && !layout.isOpen) open({ focus: false, remember: false });
        }
    };
}
