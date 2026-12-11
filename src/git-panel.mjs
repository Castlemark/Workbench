import { motionAllowed } from './motion.mjs';
import { installGitHistory } from './git-history.mjs';
import { installGitFiles } from './git-files.mjs';
import { gitActionLabels, installGitChanges } from './git-changes.mjs';
import { installGitPanelLayout } from './git-panel-layout.mjs';
import { createGitPanelRefresh } from './git-panel-refresh.mjs';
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
    const history = installGitHistory(request);
    let snapshot;
    let progress;
    let loading = false;
    let session = 0;
    let rememberVisibility = false;
    let visibilityWrite = Promise.resolve();
    const layout = installGitPanelLayout({ onRestore: () => fileBrowser.closePreview() });
    const changes = installGitChanges(request, {
        onSelect: (path, side) => { void fileBrowser.select(path, side); },
        onComplete(checkout) {
            if (!layout.isOpen || snapshot?.checkout !== checkout) return;
            reads.invalidate();
            return reads.refresh();
        },
        onBusyChange() {
            if (changes.submitting) reads.invalidate();
            updateActions();
        },
        captureView() {
            const id = session;
            return () => id === session && layout.isOpen;
        }
    });
    const branches = installBranchActions({
        runAction: changes.runAction,
        runHistoryAction,
        previewRebase: input => request('repository/prepare', input),
        saveArchive,
        hasCommit: history.hasCommit,
        copyCommit: history.copyCommit,
        copyRefName: history.copyRefName,
        isBranchSelected: history.isBranchSelected,
        toggleBranch: history.toggleBranch,
        readTagDetails: oid => request(`repository/revision?${new URLSearchParams({ oid, view: 'annotations' })}`),
        commitParents: history.commitParents,
        canAct: recovery => layout.isOpen && snapshot?.state === 'available' && !loading && !changes.submitting && !progress
            && snapshot.operation?.state !== 'running' && (recovery ? Boolean(snapshot.recovery) : !snapshot.activeOperation)
    });
    const fetchRemotes = document.querySelector('#git-fetch-remotes');
    fetchRemotes.addEventListener('click', () => {
        if (!fetchRemotes.disabled && !progress) void runHistoryAction({ action: 'remote-fetch' });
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
        canRead: ({ background }) => layout.isOpen && (!background || !changes.submitting && snapshot?.operation?.state !== 'running'),
        apply: applySnapshot,
        onError(error) {
            const operationProgress = progress?.id ? progress : undefined;
            snapshot = undefined;
            branches.update(undefined);
            details.hidden = true;
            changes.update(undefined);
            history.refresh(undefined);
            void fileBrowser.refresh(undefined);
            layout.setAvailable(false);
            status.textContent = `Could not read repository: ${error.message} Use Refresh to retry.`;
            if (operationProgress) failProgress(operationProgress, 'Could not verify Git operation', status.textContent);
        },
        onLoading(value) {
            loading = value;
            panel.toggleAttribute('aria-busy', loading);
            if (loading) status.textContent = 'Reading repository...';
            changes.update(snapshot, { loading });
            updateActions();
        }
    });

    function showProgress(action) {
        progress = { checkout: snapshot.checkout };
        progressLabel.textContent = `${gitActionLabels[action]}…`;
        progressDialog.showModal();
        return progress;
    }

    function closeProgress(current = progress) {
        if (!current || current !== progress) return;
        progress = undefined;
        progressDialog.close();
    }

    function failProgress(current, title, text) {
        if (!current || current !== progress) return;
        closeProgress(current);
        changes.showError(title, text);
    }

    function runHistoryAction(input, options = {}) {
        let current;
        return changes.runAction(input, {
            ...options,
            beforeExecute() {
                options.beforeExecute?.();
                current = showProgress(input.action);
            },
            accepted(operation) { current.id = operation.id; },
            onExecuteError(title, text) { failProgress(current, title, text); },
            onSettled() {
                if (current && !current.id) closeProgress(current);
                options.onSettled?.();
            }
        });
    }

    async function saveArchive(input) {
        const current = showProgress('archive');
        try {
            await request('repository/archive', input);
            closeProgress(current);
        } catch (error) {
            failProgress(current, 'Could not save Git archive', error.message);
        }
    }

    function updateActions() {
        const fetching = changes.fetching || (snapshot?.operation?.action === 'remote-fetch' && snapshot.operation.state === 'running');
        fetchRemotes.toggleAttribute('data-git-progress', fetching);
        if (fetching) fetchRemotes.setAttribute('aria-busy', 'true');
        else fetchRemotes.removeAttribute('aria-busy');
        fetchRemotes.disabled = !layout.isOpen || snapshot?.state !== 'available' || loading || changes.submitting
            || Boolean(snapshot.activeOperation) || snapshot.operation?.state === 'running' || !snapshot.pushOptions?.remotes.length;
        refresh.disabled = loading || changes.submitting;
        browseToggle.disabled = snapshot?.state !== 'available';
    }

    function applySnapshot(next) {
        let unverified = false;
        if (progress && next.checkout && next.checkout !== progress.checkout) closeProgress();
        else if (progress?.id) {
            if (next.operation?.id === progress.id && next.operation.state !== 'running') closeProgress();
            else if (next.state !== 'available' || next.operation?.id !== progress.id) {
                unverified = true;
                closeProgress();
            }
        }
        snapshot = next;
        const branchViewStale = branches.update(snapshot);
        const available = next.state === 'available';
        details.hidden = !available;
        status.textContent = !available ? next.message : branchViewStale
            ? 'Repository changed. Select a current graph target and try again.' : 'Repository ready.';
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
        changes.update(snapshot, { loading, reportOutcome: true });
        if (unverified) {
            changes.showError('Could not verify Git operation', 'Refresh and check Git status before retrying.');
        }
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
        closeProgress();
        changes.closeError();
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
    return {
        restoreHistoryDisplay: history.restoreDisplay,
        refreshBackground: () => { void reads.refresh({ background: true }); },
        restoreVisibility(opened, supported) {
            rememberVisibility = supported;
            if (opened === true && !layout.isOpen) open({ focus: false, remember: false });
        }
    };
}
