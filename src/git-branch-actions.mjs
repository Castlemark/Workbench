export function installBranchActions({ runAction, canAct, hasCommit, commitParents }) {
    const graph = document.querySelector('#git-history');
    const menu = document.querySelector('#git-branch-menu');
    const dialog = document.querySelector('#git-branch-dialog');
    const field = id => document.getElementById(`git-branch-${id}`);
    const form = field('form');
    const name = field('name');
    const force = field('force');
    const checkout = field('checkout-after');
    const message = field('confirmation');
    const submit = field('submit');
    const confirm = field('confirm');
    const recovery = document.querySelector('#git-recovery');
    const verbs = { merge: 'Merge', 'cherry-pick': 'Cherry Pick', revert: 'Revert' };
    const integrationAction = action => Object.hasOwn(verbs, action);
    let snapshot, active, awaiting, menuRow;
    graph.setAttribute('data-branch-actions', '');

    function hideMenu() {
        if (menu.matches(':popover-open')) menu.hidePopover();
        menuRow = undefined;
    }

    function closeDialog() {
        const row = active?.row;
        active = undefined;
        awaiting?.(false);
        awaiting = undefined;
        if (dialog.open) dialog.close();
        if (row?.isConnected && row.checkVisibility()) row.focus({ preventScroll: true });
    }

    const close = () => { hideMenu(); closeDialog(); };
    const findRef = (target, oid) => snapshot?.refs?.find(ref =>
        ref.name === target && ref.oid === oid && !ref.symbolicTarget);
    const valid = ({ target, oid, ref, recovery }) => recovery ? snapshot?.recovery?.actions.includes(recovery)
        : hasCommit(oid) && (!ref || Boolean(findRef(target, oid)));

    function actionsFor(row, ref) {
        const oid = row.dataset.commit;
        if (!ref) return [
            { action: 'create-branch', label: 'Create Branch…', target: oid, oid, nameLabel: 'Name:' },
            { action: 'checkout-commit', label: 'Checkout…', target: oid, oid },
            ...Object.entries(verbs).map(([action, label]) => ({ action, target: oid, oid,
                label: action === 'merge' ? 'Merge into Current Branch…' : `${label}…` }))
        ];
        if (!findRef(ref, oid)) return [];
        const local = ref.startsWith('refs/heads/');
        const current = local && ref === `refs/heads/${snapshot.head.branch}`;
        const target = { target: ref, oid, ref: true };
        return [
            ...(!current ? [{ ...target, action: 'merge', label: 'Merge into Current Branch…' }] : []),
            ...(!current ? [{ ...target, action: 'checkout-branch', label: local ? 'Checkout Branch' : 'Checkout Branch…',
                ...(local ? {} : { nameLabel: 'Local tracking branch name', initialName: ref.split('/').slice(3).join('/') }) }] : []),
            ...(local ? [{ ...target, action: 'rename-branch', label: 'Rename Branch…', nameLabel: 'New branch name' }] : []),
            ...(!current ? [{ ...target, action: 'delete-branch', label: local ? 'Delete Branch…' : 'Delete Remote Branch…',
                ...(local ? { forceLabel: 'Force delete an unmerged local branch' } : {}) }] : [])
        ];
    }

    function item(label, data, activate) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'picker-option';
        button.textContent = label;
        Object.assign(button.dataset, data);
        button.onclick = activate;
        return button;
    }

    function showMenu(row, ref, x, y, keyboard = false) {
        const actions = actionsFor(row, ref);
        if (!actions.length) return;
        menuRow = row;
        menu.replaceChildren(...actions.map(action =>
            item(action.label, { branchAction: action.action }, () => openAction(row, action))));
        if (!ref && keyboard) {
            for (const badge of row.querySelectorAll('[data-git-ref]')) {
                const target = badge.dataset.gitRef;
                if (findRef(target, row.dataset.commit)) menu.append(item(`${target.replace(/^refs\/(heads|remotes)\//, '')} ›`,
                    { menuRef: target }, () => showMenu(row, target, x, y, true)));
            }
        }
        if (!menu.matches(':popover-open')) menu.showPopover({ source: row });
        menu.style.left = `${Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4))}px`;
        menu.style.top = `${Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4))}px`;
        menu.firstElementChild.focus({ preventScroll: true });
    }

    function renderHeading(action) {
        const heading = field('heading');
        const target = field('target');
        const isCommit = !action.ref;
        dialog.dataset.action = action.action;
        dialog.classList.toggle('git-action-popup', ['create-branch', 'checkout-commit'].includes(action.action)
            || integrationAction(action.action) || Boolean(action.recovery));
        field('name-field').classList.toggle('git-action-field', action.action === 'create-branch');
        if (integrationAction(action.action) || action.recovery) {
            heading.textContent = action.label.replace(/…$/, '');
            target.hidden = false;
            const source = action.ref ? action.target : action.oid?.slice(0, 8);
            target.textContent = action.recovery ? `${snapshot.activeOperation} in ${snapshot.checkout}`
                : `${verbs[action.action]} ${source} ${action.action === 'merge' ? 'into' : 'on'} ${snapshot.head.branch ?? 'detached HEAD'}?`;
            return;
        }
        target.hidden = isCommit;
        target.textContent = isCommit ? '' : action.target;
        if (!isCommit) {
            heading.textContent = action.label.replace(/…$/, '');
            return;
        }
        const hash = document.createElement('strong');
        hash.title = action.oid;
        hash.textContent = action.oid.slice(0, 8);
        if (action.action === 'create-branch') heading.replaceChildren('Create branch at commit ', hash, ':');
        else heading.replaceChildren('Are you sure you want to check out commit ', hash,
            '? This will result in a detached HEAD state.');
    }

    function updateName() {
        if (!active?.nameLabel) return;
        const value = name.value.trim();
        submit.disabled = !value;
        if (active.action !== 'create-branch') return;
        const existing = snapshot.refs?.some(ref => ref.name === `refs/heads/${value}`);
        if (force.dataset.branchName !== value) force.checked = false;
        force.dataset.branchName = value;
        field('force-field').hidden = !existing;
    }

    function openAction(row, action) {
        if (!canAct(action.recovery) || !valid(action)) { hideMenu(); return; }
        hideMenu();
        active = { ...action, row };
        if (action.action === 'checkout-branch' && !action.nameLabel) {
            execute(active);
            return;
        }
        renderHeading(action);
        field('controls').hidden = action.action === 'checkout-commit' || action.action === 'delete-branch' && !action.forceLabel;
        field('name-field').hidden = !action.nameLabel;
        field('name-label').textContent = action.nameLabel ?? '';
        name.disabled = !action.nameLabel;
        name.required = Boolean(action.nameLabel);
        name.value = action.initialName ?? '';
        checkout.checked = force.checked = false;
        field('checkout-field').hidden = action.action !== 'create-branch';
        const forceLabel = action.forceLabel ?? (action.action === 'create-branch' ? 'Replace an existing branch with this name' : '');
        field('force-field').hidden = !forceLabel;
        field('force-label').textContent = forceLabel;
        const integrating = integrationAction(action.action);
        const parents = ['cherry-pick', 'revert'].includes(action.action) ? commitParents(action.oid) : [];
        field('integration').hidden = !['merge', 'cherry-pick'].includes(action.action) && parents.length < 2
            && !(action.recovery === 'continue' && snapshot.activeOperation === 'merge');
        field('mode-field').hidden = action.action !== 'merge';
        field('mode').value = 'normal';
        field('origin-field').hidden = action.action !== 'cherry-pick';
        field('origin').checked = field('no-commit').checked = false;
        field('mainline-field').hidden = parents.length < 2;
        field('mainline').replaceChildren(...parents.map((oid, index) => new Option(`${index + 1}: ${oid.slice(0, 8)}`, index + 1)));
        field('message').value = '';
        updateIntegrationOptions();
        message.hidden = confirm.hidden = true;
        submit.hidden = false;
        submit.disabled = false;
        submit.textContent = integrating ? `Yes, ${verbs[action.action].toLowerCase()}`
            : action.action === 'checkout-commit' ? 'Yes, checkout'
            : action.action === 'delete-branch' ? 'Review deletion' : action.label.replace(/…$/, '');
        updateName();
        dialog.showModal();
        (action.nameLabel ? name : field('cancel')).focus();
        if (action.action === 'delete-branch' && !action.forceLabel) execute(active);
    }

    function updateIntegrationOptions() {
        const action = active?.action;
        const mergeCommit = action === 'merge' && field('mode').value !== 'squash';
        field('no-commit-field').hidden = !mergeCommit && action !== 'cherry-pick';
        field('fast-forward-note').hidden = !mergeCommit || field('mode').value !== 'normal';
        field('message-field').hidden = !(mergeCommit && !field('no-commit').checked
            || active?.recovery === 'continue' && snapshot.activeOperation === 'merge');
    }

    function execute(opened) {
        if (!valid(opened)) { closeDialog(); return; }
        const { action, target, nameLabel } = opened;
        const text = field('message').value.trim();
        const input = { action, ...(target !== undefined && { target }),
            ...(integrationAction(action) && { oid: opened.oid }),
            ...(action === 'merge' && { mode: field('mode').value }),
            ...(!field('integration').hidden && !field('no-commit-field').hidden && field('no-commit').checked && { noCommit: true }),
            ...(action === 'cherry-pick' && field('origin').checked && { recordOrigin: true }),
            ...(!field('integration').hidden && !field('mainline-field').hidden && { mainline: Number(field('mainline').value) }),
            ...(!field('integration').hidden && !field('message-field').hidden && text && { message: text }),
            ...(nameLabel && { name: name.value.trim() }),
            ...(action === 'create-branch' && checkout.checked && { checkout: true }),
            ...((opened.forceLabel || action === 'create-branch') && force.checked && { force: true }) };
        field('controls').hidden = submit.hidden = true;
        message.hidden = false;
        message.textContent = 'Preparing Git action…';
        if (dialog.open) field('cancel').focus();
        void runAction(input, {
            async authorize(prepared) {
                if (active !== opened) return false;
                if (!valid(opened) || prepared.action !== action || prepared.target !== target) {
                    throw new Error('The prepared action does not match a current graph target.');
                }
                if (prepared.confirmation === undefined) return true;
                message.textContent = prepared.confirmation;
                confirm.hidden = false;
                const accepted = await new Promise(resolve => { awaiting = resolve; });
                if (accepted && active === opened && !valid(opened)) throw new Error('The graph target changed.');
                return accepted && active === opened;
            },
            beforeExecute: closeDialog,
            onError() {
                if (active !== opened) return false;
                closeDialog();
                return true;
            }
        });
    }

    graph.addEventListener('contextmenu', event => {
        const row = event.target.closest('[data-commit]');
        if (!row || !canAct()) return;
        event.preventDefault();
        showMenu(row, event.target.closest('[data-git-ref]')?.dataset.gitRef, event.clientX, event.clientY);
    });
    graph.addEventListener('keydown', event => {
        const row = event.target.closest('[data-commit]');
        if (!row || !canAct() || !(event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) return;
        event.preventDefault();
        const box = row.querySelector('.git-history-subject').getBoundingClientRect();
        showMenu(row, undefined, box.left, box.bottom, true);
    });
    graph.addEventListener('dblclick', event => {
        const badge = event.target.closest('[data-git-ref]');
        if (!badge || !canAct() || event.ctrlKey || event.metaKey) return;
        const row = badge.closest('[data-commit]');
        const action = actionsFor(row, badge.dataset.gitRef).find(item => item.action === 'checkout-branch');
        if (action) openAction(row, action);
    });
    graph.addEventListener('scroll', hideMenu, { passive: true });
    menu.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            const row = menuRow;
            hideMenu();
            row?.focus({ preventScroll: true });
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            const items = [...menu.children];
            const index = items.indexOf(document.activeElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
            items[next]?.focus();
        }
    });
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (active && !submit.hidden && !submit.disabled && canAct(active.recovery)) execute(active);
    });
    name.addEventListener('input', updateName);
    field('mode').addEventListener('change', updateIntegrationOptions);
    field('no-commit').addEventListener('change', updateIntegrationOptions);
    recovery.addEventListener('click', event => {
        const button = event.target.closest('[data-recovery]');
        if (!button || button.disabled) return;
        openAction(button, { action: `${button.dataset.recovery}-operation`, recovery: button.dataset.recovery,
            label: `${button.textContent} ${snapshot.activeOperation}` });
    });
    field('cancel').onclick = closeDialog;
    confirm.onclick = () => {
        awaiting?.(true);
        awaiting = undefined;
    };
    dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
    document.addEventListener('workbench:navigate', close);

    return {
        close,
        update(next) {
            const changed = next?.state !== 'available' || next.checkout !== snapshot?.checkout
                || next.version !== snapshot.version || next.operation?.state === 'running';
            const interrupted = Boolean(changed && (active || menu.matches(':popover-open')) && next?.checkout === snapshot?.checkout);
            snapshot = next;
            if (changed) close();
            return interrupted;
        }
    };
}
