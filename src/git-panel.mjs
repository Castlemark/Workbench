import { motionAllowed } from './motion.mjs';
import { installGitHistory } from './git-history.mjs';
import { installGitFiles } from './git-files.mjs';
import { installGitChanges } from './git-changes.mjs';
import { installGitPanelLayout } from './git-panel-layout.mjs';
import { createGitPanelRefresh } from './git-panel-refresh.mjs';

export function installGitPanel(request, { onError }) {
    const panel = document.querySelector('#git-panel');
    const trigger = document.querySelector('#project-branch');
    const refresh = document.querySelector('#git-refresh');
    const browseToggle = document.querySelector('#git-browse-toggle');
    const branchTrigger = document.querySelector('#git-branches');
    const status = document.querySelector('#git-status');
    const details = document.querySelector('#git-details');
    const branchName = document.querySelector('#project-branch-name');
    const history = installGitHistory(request);
    let snapshot;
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
    const branches = installBranchDialog(branchTrigger, changes.runAction, () => history.selectedCommit);
    const fileBrowser = installGitFiles(request, {
        onSelect: () => layout.showPreview(),
        onClose: returnFocus => layout.hidePreview(returnFocus),
        onIcons(icons) {
            changes.setIcons(icons);
            history.setIcons(icons);
        }
    });
    const reads = createGitPanelRefresh({
        read: () => request('repository'),
        canRead: ({ background }) => layout.isOpen && (!background || !changes.submitting && snapshot?.operation?.state !== 'running'),
        apply: applySnapshot,
        onError(error) {
            snapshot = undefined;
            branches.update(undefined);
            details.hidden = true;
            changes.update(undefined);
            history.refresh(undefined);
            void fileBrowser.refresh(undefined);
            layout.setAvailable(false);
            status.textContent = `Could not read repository: ${error.message} Use Refresh to retry.`;
        },
        onLoading(value) {
            loading = value;
            panel.toggleAttribute('aria-busy', loading);
            if (loading) status.textContent = 'Reading repository...';
            changes.update(snapshot, { loading });
            updateActions();
        }
    });

    function updateActions() {
        refresh.disabled = loading || changes.submitting;
        browseToggle.disabled = snapshot?.state !== 'available';
        branchTrigger.disabled = !layout.isOpen || snapshot?.state !== 'available'
            || loading || changes.submitting || snapshot?.operation?.state === 'running' || Boolean(snapshot?.activeOperation);
    }

    function applySnapshot(next, { background }) {
        snapshot = next;
        const branchViewStale = branches.update(snapshot);
        const available = next.state === 'available';
        details.hidden = !available;
        status.textContent = !available ? next.message : branchViewStale
            ? 'Repository changed. Reopen Manage branches and review your selection.' : 'Repository ready.';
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
        changes.update(snapshot, { loading, resetStatus: !background });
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
        reads.invalidate();
        history.close();
        fileBrowser.close();
        layout.close();
    }

    function installBranchDialog(trigger, runAction, selectedCommit) {
        const element = id => document.getElementById(`git-branch-${id}`);
        const dialog = element('dialog');
        const controls = element('controls');
        const head = element('head');
        const refs = element('ref');
        const refName = element('name');
        const refNameLabel = element('name-label');
        const checkout = element('checkout');
        const rename = element('rename');
        const remove = element('delete');
        const forceDelete = element('delete-force');
        const forceDeleteLabel = element('delete-force-label');
        const start = element('start');
        const detach = element('detach');
        const create = element('create');
        const createName = element('create-name');
        const createCheckout = element('create-checkout');
        const createForce = element('create-force');
        const text = element('confirmation');
        const confirm = element('confirm');
        const cancel = element('cancel');
        let snapshot;
        let view;
        let awaiting;
        let returnFocus;

        function close() {
            view = undefined;
            awaiting?.(false);
            awaiting = undefined;
            if (dialog.open) dialog.close();
            if (returnFocus?.disabled) document.querySelector('#git-heading').focus({ preventScroll: true });
            else returnFocus?.focus({ preventScroll: true });
            returnFocus = undefined;
        }

        function updateControls() {
            if (!view) return;
            const current = view.head.kind === 'branch' && refs.value === `refs/heads/${view.head.branch}`;
            const local = refs.value.startsWith('refs/heads/');
            const remote = refs.value.startsWith('refs/remotes/');
            refName.hidden = refNameLabel.hidden = !local && !remote;
            refNameLabel.textContent = remote ? 'Local tracking branch name' : 'New name for this branch';
            checkout.disabled = !refs.value || current || remote && !refName.value.trim();
            checkout.textContent = remote ? 'Check out as tracking branch' : 'Check out local branch';
            rename.hidden = !local;
            rename.disabled = !refName.value.trim();
            remove.disabled = !refs.value || current;
            remove.textContent = remote ? 'Delete on remote…' : 'Delete local branch…';
            forceDeleteLabel.hidden = !local || current;
            detach.disabled = !start.value || view.head.kind === 'detached' && start.value === view.head.oid;
            create.disabled = !start.value || !createName.value.trim();
        }

        function resetRefFields() {
            refName.value = refs.value.startsWith('refs/remotes/') ? refs.value.split('/').slice(3).join('/') : '';
            forceDelete.checked = false;
            updateControls();
        }

        trigger.addEventListener('click', () => {
            if (trigger.disabled || dialog.open) return;
            view = snapshot;
            returnFocus = trigger;
            const { head: current } = snapshot;
            head.textContent = current.kind === 'detached' ? `Detached HEAD at ${current.oid}`
                : current.kind === 'unborn' ? `${current.branch} (no commits yet)` : `Current branch: ${current.branch}`;
            refs.replaceChildren(new Option('Select a branch', ''));
            for (const [prefix, label] of [['refs/heads/', 'Local branches'], ['refs/remotes/', 'Remote branches']]) {
                const group = document.createElement('optgroup');
                group.label = label;
                for (const ref of snapshot.refs ?? []) {
                    if (ref.name.startsWith(prefix) && !ref.symbolicTarget) {
                        group.append(new Option(ref.name.slice(prefix.length), ref.name));
                    }
                }
                if (group.children.length) refs.append(group);
            }
            if (current.kind === 'branch' && [...refs.options].some(option => option.value === `refs/heads/${current.branch}`)) {
                refs.value = `refs/heads/${current.branch}`;
            }
            const selected = selectedCommit();
            start.replaceChildren();
            if (selected) start.append(new Option(`History selection: ${selected}`, selected));
            if (current.oid && current.oid !== selected) start.append(new Option(`Current HEAD: ${current.oid}`, current.oid));
            if (!start.options.length) start.append(new Option('No commit available', ''));
            createName.value = '';
            createCheckout.checked = createForce.checked = false;
            controls.hidden = false;
            text.hidden = confirm.hidden = true;
            cancel.textContent = 'Close';
            resetRefFields();
            dialog.showModal();
        });
        refs.addEventListener('change', resetRefFields);
        start.addEventListener('change', updateControls);
        refName.addEventListener('input', updateControls);
        createName.addEventListener('input', updateControls);
        checkout.addEventListener('click', () => submit({ action: 'checkout-branch', target: refs.value,
            ...(refs.value.startsWith('refs/remotes/') && { name: refName.value.trim() }) }));
        rename.addEventListener('click', () => submit({ action: 'rename-branch', target: refs.value, name: refName.value.trim() }));
        remove.addEventListener('click', () => submit({ action: 'delete-branch', target: refs.value,
            ...(refs.value.startsWith('refs/heads/') && forceDelete.checked && { force: true }) }));
        detach.addEventListener('click', () => submit({ action: 'checkout-commit', target: start.value }));
        create.addEventListener('click', () => submit({ action: 'create-branch', target: start.value, name: createName.value.trim(),
            ...(createCheckout.checked && { checkout: true }), ...(createForce.checked && { force: true }) }));
        cancel.addEventListener('click', close);
        dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
        dialog.addEventListener('close', () => { if (!dialog.open && view) close(); });
        confirm.addEventListener('click', () => {
            awaiting?.(true);
            awaiting = undefined;
        });

        function submit(input) {
            if (!view || controls.hidden || trigger.disabled) return;
            const opened = view;
            const isOpen = () => dialog.open && view === opened;
            const usesHistory = ['create-branch', 'checkout-commit'].includes(input.action)
                && input.target !== opened.head.oid;
            const assertCurrentSelection = () => {
                if (usesHistory && selectedCommit() !== input.target) {
                    throw new Error('History changed. Reopen Manage branches and select a current commit.');
                }
            };
            controls.hidden = true;
            text.textContent = 'Preparing Git action…';
            text.hidden = false;
            cancel.textContent = 'Cancel';
            cancel.focus();
            void runAction(input, {
                async authorize(prepared) {
                    if (!isOpen()) return false;
                    assertCurrentSelection();
                    if (prepared.action !== input.action || prepared.target !== input.target) {
                        throw new Error('The prepared action does not match the selected target.');
                    }
                    if (prepared.confirmation === undefined) return true;
                    text.textContent = prepared.confirmation;
                    confirm.hidden = false;
                    const accepted = await new Promise(resolve => { awaiting = resolve; });
                    if (accepted && isOpen()) assertCurrentSelection();
                    return accepted && isOpen();
                },
                beforeExecute: close,
                onError() {
                    if (!isOpen()) return false;
                    close();
                    return true;
                }
            });
        }

        return {
            update(next) {
                snapshot = next;
                if (!view) return false;
                const sameCheckout = next?.state === 'available' && next.checkout === view.checkout;
                if (sameCheckout && next.version === view.version && !next.activeOperation
                    && next.operation?.state !== 'running') return false;
                close();
                return sameCheckout;
            },
            close
        };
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
        refreshBackground: () => { void reads.refresh({ background: true }); },
        restoreVisibility(opened, supported) {
            rememberVisibility = supported;
            if (opened === true && !layout.isOpen) open({ focus: false, remember: false });
        }
    };
}
