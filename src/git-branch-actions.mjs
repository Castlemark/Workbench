export function installBranchActions({ runAction, canAct, hasCommit }) {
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
    const valid = ({ target, oid, ref }) => hasCommit(oid) && (!ref || Boolean(findRef(target, oid)));

    function actionsFor(row, ref) {
        const oid = row.dataset.commit;
        if (!ref) return [
            { action: 'create-branch', label: 'Create Branch…', target: oid, oid, nameLabel: 'Name:' },
            { action: 'checkout-commit', label: 'Checkout…', target: oid, oid }
        ];
        if (!findRef(ref, oid)) return [];
        const local = ref.startsWith('refs/heads/');
        const current = local && ref === `refs/heads/${snapshot.head.branch}`;
        const target = { target: ref, oid, ref: true };
        return [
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
        const box = menu.getBoundingClientRect();
        menu.style.left = `${Math.max(4, Math.min(x, innerWidth - box.width - 4))}px`;
        menu.style.top = `${Math.max(4, Math.min(y, innerHeight - box.height - 4))}px`;
        menu.firstElementChild.focus({ preventScroll: true });
    }

    function renderHeading(action) {
        const heading = field('heading');
        const target = field('target');
        const isCommit = !action.ref;
        dialog.dataset.action = action.action;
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
        if (!canAct() || !valid(action)) { hideMenu(); return; }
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
        message.hidden = confirm.hidden = true;
        submit.hidden = false;
        submit.disabled = false;
        submit.textContent = action.action === 'checkout-commit' ? 'Yes, checkout'
            : action.action === 'delete-branch' ? 'Review deletion' : action.label.replace(/…$/, '');
        updateName();
        dialog.showModal();
        (action.nameLabel ? name : field('cancel')).focus();
        if (action.action === 'delete-branch' && !action.forceLabel) execute(active);
    }

    function execute(opened) {
        if (!valid(opened)) { closeDialog(); return; }
        const { action, target, nameLabel } = opened;
        const input = { action, target,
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
        if (active && !submit.hidden && !submit.disabled && canAct()) execute(active);
    });
    name.addEventListener('input', updateName);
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
                || next.version !== snapshot.version || next.activeOperation || next.operation?.state === 'running';
            const interrupted = Boolean(changed && (active || menu.matches(':popover-open')) && next?.checkout === snapshot?.checkout);
            snapshot = next;
            if (changed) close();
            return interrupted;
        }
    };
}
