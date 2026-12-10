export function installBranchActions({ runAction, runHistoryAction, previewRebase, saveArchive, canAct,
    hasCommit, commitParents, copyCommit, copyRefName, isBranchSelected, toggleBranch, readTagDetails }) {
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
    const stashButtons = document.querySelectorAll('.git-stash-scope');
    const pendingLabels = { 'discard-worktree': 'Discard Working Changes',
        'reset-pending': 'Hard Reset (Index and Working Files)', 'clean-untracked': 'Clean Untracked Files' };
    const pendingAction = action => Object.hasOwn(pendingLabels, action);
    const stashSave = action => action === 'stash-staged' || action === 'stash-unstaged';
    const stashLabels = { 'stash-apply': 'Apply Stash', 'stash-pop': 'Pop Stash',
        'stash-branch': 'Create Branch from Stash', 'stash-drop': 'Drop Stash' };
    const stashEffects = {
        'stash-apply': 'Restore the changes and keep the saved stash.',
        'stash-pop': 'Restore the changes and remove the saved stash only on success.',
        'stash-branch': 'Create and check out a branch at the stash base, restore the index and files, and remove the stash only on success.',
        'stash-drop': 'Permanently remove the saved stash without restoring its changes.'
    };
    const verbs = { merge: 'Merge', 'cherry-pick': 'Cherry Pick', revert: 'Revert',
        rebase: 'Rebase', 'reset-history': 'Reset', 'drop-commit': 'Drop' };
    const rewriteLabels = { rebase: 'Rebase Current Branch onto This Target…',
        'reset-history': 'Reset Current Branch to This Target…', 'drop-commit': 'Drop Commit…' };
    const integrationAction = action => Object.hasOwn(verbs, action);
    const branchNetwork = action => action === 'fetch-branch' || action === 'pull';
    const tagNetwork = action => action === 'push-tag' || action === 'delete-remote-tag';
    const tagName = ref => ref.slice('refs/tags/'.length);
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
        ref.name === target && (ref.peeled ?? ref.oid) === oid && !ref.symbolicTarget);
    const localBranches = () => snapshot.refs.filter(ref => ref.name.startsWith('refs/heads/') && !ref.symbolicTarget);
    const fetchDestinations = excluded => localBranches().filter(ref =>
        ref.name !== `refs/heads/${snapshot.head.branch}`
        && ref.name.slice('refs/heads/'.length) !== excluded);
    const trackingDestination = target => {
        const matches = snapshot.pushOptions.upstreams.filter(upstream => upstream.localRef === target);
        const branch = matches.length === 1 && localBranches().find(ref => ref.name === matches[0].target);
        return branch && branch.name !== `refs/heads/${snapshot.head.branch}`
            ? branch.name.slice('refs/heads/'.length) : undefined;
    };
    const destinationKey = () => JSON.stringify([snapshot?.checkout, snapshot?.head]);
    const valid = ({ action, target, oid, ref, recovery, destination, paths, tagObject }) => action === 'push'
        ? Boolean(snapshot?.pushOptions?.remotes.length && findRef(target, oid))
        : branchNetwork(action) ? Boolean(snapshot?.head?.oid && snapshot.pushOptions?.remotes.length
            && (!target || findRef(target, oid)))
        : pendingAction(action)
        ? snapshot?.state === 'available' && (!paths || paths.every(path => snapshot.changes.some(change => change.path === path)))
        : stashSave(action)
        ? Boolean(snapshot?.head?.oid && snapshot.changes.length)
        : Object.hasOwn(stashLabels, action) ? snapshot?.stashes?.some(stash => stash.name === target && stash.oid === oid)
        : recovery ? snapshot?.recovery?.actions.includes(recovery)
        : hasCommit(oid) && (!ref || Boolean(findRef(target, oid))) && (!destination || destination === destinationKey())
            && (!tagObject || findRef(target, oid)?.oid === tagObject);

    function actionsFor(row, ref) {
        const oid = row.dataset.commit;
        const stashes = snapshot.stashes?.filter(stash => stash.oid === oid && (!ref || ref === stash.name));
        if (stashes?.length) {
            return stashes.flatMap(stash => Object.entries(stashLabels).map(([action, title]) => ({
                action, target: stash.name, oid, label: `${title}${stashes.length > 1 ? ` (${stash.name})` : ''}…`,
                ...(action === 'stash-branch' && { nameLabel: 'Branch name' })
            })));
        }
        if (!ref) return [
            { action: 'create-tag', label: 'Add Tag…', target: oid, oid, nameLabel: 'Name:' },
            { action: 'create-branch', label: 'Create Branch…', target: oid, oid, nameLabel: 'Name:' },
            { action: 'checkout-commit', label: 'Checkout…', target: oid, oid, startsGroup: true },
            { action: 'cherry-pick', label: 'Cherry Pick…', target: oid, oid },
            { action: 'revert', label: 'Revert…', target: oid, oid },
            ...(snapshot.head.kind === 'branch' && commitParents(oid).length === 1
                ? [{ action: 'drop-commit', label: 'Drop…', target: oid, oid }] : []),
            { action: 'merge', label: 'Merge into current branch…', target: oid, oid, startsGroup: true },
            ...(snapshot.head.kind === 'branch' ? [
                { action: 'rebase', label: 'Rebase current branch on this Commit…', target: oid, oid },
                { action: 'reset-history', label: 'Reset current branch to this Commit…', target: oid, oid }
            ] : [])
        ];
        const currentRef = findRef(ref, oid);
        if (!currentRef) return [];
        const local = ref.startsWith('refs/heads/');
        const current = local && ref === `refs/heads/${snapshot.head.branch}`;
        const target = { target: ref, oid, ref: true };
        const archive = { ...target, action: 'archive', label: 'Create Archive' };
        if (ref.startsWith('refs/tags/')) {
            const tag = { ...target, tagObject: currentRef.oid };
            return [
                { ...tag, action: 'tag-details', label: 'View Details' },
                { ...tag, action: 'delete-tag', label: 'Delete Tag…' },
                { ...tag, action: 'push-tag', label: 'Push Tag…', disabled: !snapshot.pushOptions?.remotes.length },
                { ...archive, ...tag },
                { ...tag, action: 'copy-tag', label: 'Copy Tag Name to Clipboard' }
            ];
        }
        if (!/^refs\/(heads|remotes)\//.test(ref)) return [];
        const tracked = !local && trackingDestination(ref);
        const fetch = { ...target, action: 'fetch-branch' };
        return [
            ...(!current ? [{ ...target, action: 'merge', label: 'Merge into Current Branch…' }] : []),
            ...(!current && snapshot.head.kind === 'branch' ? [{ ...target, action: 'rebase', label: rewriteLabels.rebase }] : []),
            ...(snapshot.head.kind === 'branch' ? [{ ...target, action: 'reset-history', label: rewriteLabels['reset-history'] }] : []),
            ...(!current ? [{ ...target, action: 'checkout-branch', label: local ? 'Checkout Branch' : 'Checkout Branch…',
                ...(local ? {} : { nameLabel: 'Local tracking branch name', initialName: ref.split('/').slice(3).join('/') }) }] : []),
            ...(!local && snapshot.pushOptions?.remotes.length ? [
                ...(tracked ? [
                    { ...fetch, label: `Fetch into ${tracked}`, fetchDestination: tracked },
                    { ...fetch, label: `Force Fetch into ${tracked}…`, fetchDestination: tracked, forceFetch: true }
                ] : []),
                ...(fetchDestinations(tracked).length ? [
                    { ...fetch, label: tracked ? 'Fetch into another branch…' : 'Fetch into Local Branch…',
                        excludedDestination: tracked, forceLabel: 'Allow a non-fast-forward update' }
                ] : []),
                { ...target, action: 'pull', label: 'Pull Branch…' }
            ] : []),
            ...(!current ? [{ ...target, action: 'delete-branch', label: local ? 'Delete Branch…' : 'Delete Remote Branch…',
                ...(local ? { forceLabel: 'Force delete an unmerged local branch' } : {}) }] : []),
            ...(local ? [{ ...target, action: 'rename-branch', label: 'Rename Branch…', nameLabel: 'New branch name' }] : []),
            ...(local && snapshot.pushOptions?.remotes.length ? [{ ...target, action: 'push', label: 'Push Branch…' }] : []),
            { ...archive, startsGroup: true },
            { ...target, action: 'toggle-branch', label: `${isBranchSelected(ref) ? 'Unselect' : 'Select'} in Branches Dropdown` },
            { ...target, action: 'copy-branch', label: 'Copy Branch Name to Clipboard', startsGroup: true }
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
        menu.replaceChildren(...actions.flatMap(action => {
            const button = item(action.label, { branchAction: action.forceFetch ? 'force-fetch-tracking-branch'
                : action.fetchDestination ? 'fetch-tracking-branch' : action.action }, () => openAction(row, action));
            button.disabled = Boolean(action.disabled);
            return action.startsGroup ? [document.createElement('hr'), button] : [button];
        }));
        if (!ref) {
            menu.append(document.createElement('hr'));
            for (const [field, label] of [['hash', 'Hash'], ['subject', 'Subject']]) {
                menu.append(item(`Copy Commit ${label} to Clipboard`, { copy: field }, () => {
                    const id = row.dataset.commit;
                    hideMenu();
                    row.focus({ preventScroll: true });
                    if (hasCommit(id)) copyCommit(id, field);
                }));
            }
        }
        if (!ref && keyboard) {
            for (const badge of row.querySelectorAll('[data-git-ref]')) {
                const target = badge.dataset.gitRef;
                if (findRef(target, row.dataset.commit)) menu.append(item(`${target.replace(/^refs\/(heads|remotes|tags)\//, '')} ›`,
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
            || integrationAction(action.action) || pendingAction(action.action) || action.action === 'push' || branchNetwork(action.action)
            || action.action.startsWith('stash-') || Boolean(action.recovery));
        field('name-field').classList.toggle('git-action-field', ['create-branch', 'create-tag'].includes(action.action));
        field('force-field').classList.toggle('git-action-field', action.action === 'fetch-branch');
        if (branchNetwork(action.action)) {
            heading.textContent = action.label.replace(/…$/, '');
            target.hidden = false;
            target.textContent = snapshot.checkout;
            return;
        }
        if (action.action === 'push') {
            heading.textContent = 'Push Branch';
            target.hidden = false;
            target.textContent = `${action.target.slice('refs/heads/'.length)} (${action.oid.slice(0, 8)}) in ${snapshot.checkout}`;
            return;
        }
        if (pendingAction(action.action)) {
            heading.textContent = action.label;
            target.hidden = false;
            target.textContent = action.paths?.[0] ?? snapshot.checkout;
            return;
        }
        if (action.action.startsWith('stash-')) {
            heading.textContent = action.label.replace(/…$/, '');
            target.hidden = stashSave(action.action);
            target.textContent = target.hidden ? '' :
                `${action.target} (${action.oid.slice(0, 8)}) in ${snapshot.checkout}. ${stashEffects[action.action]}`;
            return;
        }
        if (action.action === 'create-tag') {
            dialog.classList.add('git-action-popup');
            const hash = document.createElement('strong');
            hash.textContent = action.oid.slice(0, 8);
            hash.title = action.oid;
            heading.replaceChildren('Add tag to commit ', hash, ':');
            target.hidden = true;
            target.textContent = '';
            return;
        }
        if (action.tagObject && ['tag-details', 'delete-tag', 'push-tag'].includes(action.action)) {
            dialog.classList.add('git-action-popup');
            const tag = document.createElement('strong');
            tag.textContent = tagName(action.target);
            heading.replaceChildren(action.action === 'tag-details' ? 'Tag '
                : `Are you sure you want to ${action.action === 'delete-tag' ? 'delete' : 'push'} the tag `,
            tag, action.action === 'tag-details' ? '' : '?');
            target.hidden = true;
            target.textContent = '';
            return;
        }
        if (action.action.includes('-tag') || action.action === 'archive') {
            dialog.classList.add('git-action-popup');
            heading.textContent = action.label.replace(/…$/, '');
            target.hidden = false;
            target.textContent = `${action.ref ? action.target : 'Commit'} (${action.oid.slice(0, 8)}) in ${snapshot.checkout}`;
            return;
        }
        if (integrationAction(action.action) || action.recovery) {
            heading.textContent = rewriteLabels[action.action] ? verbs[action.action] : action.label.replace(/…$/, '');
            target.hidden = false;
            const source = action.ref ? action.target : action.oid?.slice(0, 8);
            const destination = snapshot.head.branch ?? 'detached HEAD';
            if (['rebase', 'reset-history'].includes(action.action)) {
                const hash = document.createElement('strong');
                hash.textContent = source;
                hash.title = action.oid;
                const reset = action.action === 'reset-history';
                heading.replaceChildren(`${verbs[action.action]} ${destination} ${reset ? 'to' : 'onto'} `, hash);
                target.hidden = !reset;
                target.textContent = reset ? snapshot.checkout : '';
                return;
            }
            target.textContent = action.recovery ? `${snapshot.activeOperation} in ${snapshot.checkout}`
                : `${verbs[action.action]} ${source} ${action.action === 'merge' ? 'into' : 'on'} ${destination}?`;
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
        if (active.action === 'create-tag') {
            field('tag-message-field').hidden = field('tag-type').value === 'lightweight';
            field('tag-remote-field').hidden = !field('tag-push').checked;
            submit.disabled = !value || (field('tag-push').checked && !field('tag-remote').value);
            return;
        }
        submit.disabled = !value;
        if (active.action !== 'create-branch') return;
        const existing = snapshot.refs?.some(ref => ref.name === `refs/heads/${value}`);
        if (force.dataset.branchName !== value) force.checked = false;
        force.dataset.branchName = value;
        field('force-field').hidden = !existing;
    }

    function updatePushUpstream() {
        if (active.action === 'delete-tag') {
            const remote = field('delete-tag-remote').checked;
            field('push-destinations').hidden = !remote;
            submit.disabled = remote && !field('push-destinations').querySelector('input:checked');
            return;
        }
        if (tagNetwork(active.action)) {
            field('push-upstream-field').hidden = true;
            submit.disabled = !field('push-destinations').querySelector('input:checked');
            if (active.action === 'push-tag') submit.textContent = field('push-force').checked ? 'Review force push' : 'Push Tag';
            return;
        }
        const target = active.target;
        const hasUpstream = snapshot.pushOptions.upstreams.some(entry => entry.target === target)
            || snapshot.refs.some(ref => ref.name === target && ref.upstream);
        const hidden = hasUpstream || field('push-destinations').querySelectorAll('input[type="checkbox"]:checked').length !== 1;
        field('push-upstream-field').hidden = hidden;
        if (hidden) field('push-upstream').checked = false;
    }

    function renderPushDestinations(target) {
        const upstream = snapshot.pushOptions.upstreams.find(entry => entry.target === target);
        field('push-upstream').checked = false;
        field('push-force').checked = false;
        field('push-destinations').replaceChildren(...snapshot.pushOptions.remotes.map(remote => {
            const row = document.createElement('div');
            row.className = 'git-action-field';
            const label = document.createElement('label');
            const choice = document.createElement('input');
            choice.type = 'checkbox';
            choice.value = remote;
            const tag = tagNetwork(active.action) || active.action === 'delete-tag';
            choice.checked = tag ? snapshot.pushOptions.remotes.length === 1 : remote === upstream?.remote;
            const remoteName = document.createElement('span');
            remoteName.textContent = remote;
            label.append(choice, remoteName);
            if (tag) {
                row.append(label);
                return row;
            }
            const branch = document.createElement('input');
            branch.type = 'text';
            branch.value = choice.checked ? upstream.branch : target.slice('refs/heads/'.length);
            branch.spellcheck = false;
            branch.setAttribute('aria-label', `Destination branch on ${remote}`);
            row.append(label, branch);
            return row;
        }));
        updatePushUpstream();
    }

    function renderBranchNetwork(action) {
        const source = field('network-source');
        const destination = field('network-destination');
        const local = localBranches();
        const remote = snapshot.refs.filter(ref => ref.name.startsWith('refs/remotes/') && !ref.symbolicTarget);
        const current = `refs/heads/${snapshot.head.branch}`;
        const sourceRef = action.target ?? snapshot.pushOptions.upstreams.find(upstream => upstream.target === current)?.localRef;
        source.replaceChildren(new Option('Select a remote branch', ''),
            ...remote.map(ref => new Option(ref.name.slice('refs/remotes/'.length), ref.name)));
        source.value = remote.some(ref => ref.name === sourceRef) ? sourceRef : '';
        source.disabled = Boolean(action.target);
        const choices = action.action === 'pull' ? local : fetchDestinations(action.excludedDestination);
        destination.replaceChildren(new Option('Select a local branch', ''),
            ...choices.map(ref => new Option(ref.name.slice('refs/heads/'.length), ref.name.slice('refs/heads/'.length))));
        destination.value = action.fetchDestination ?? (action.action === 'pull' && current ? snapshot.head.branch : '');
        field('network-checkout').checked = false;
    }

    function updateBranchNetwork() {
        if (!branchNetwork(active?.action)) return;
        const destination = field('network-destination').value;
        const switching = active.action === 'pull' && Boolean(destination) && destination !== snapshot.head.branch;
        const checkout = field('network-checkout');
        field('network-checkout-field').hidden = !switching;
        if (!switching) checkout.checked = false;
        submit.textContent = switching ? 'Checkout and Pull' : active.action === 'pull' ? 'Pull' : 'Fetch';
        submit.disabled = !destination || !field('network-source').value || switching && !checkout.checked;
    }

    function openAction(row, action) {
        if (!canAct(action.recovery) || !valid(action)) { hideMenu(); return; }
        hideMenu();
        if (action.action === 'copy-tag' || action.action === 'copy-branch') {
            row.focus({ preventScroll: true });
            const kind = action.action === 'copy-tag' ? 'tag' : 'branch';
            copyRefName(action.target, kind);
            return;
        }
        if (action.action === 'toggle-branch') {
            toggleBranch(action.target);
            return;
        }
        if (action.fetchDestination && !action.forceFetch) {
            row.focus({ preventScroll: true });
            void runHistoryAction({ action: action.action, target: action.target, destination: action.fetchDestination, force: false }, {
                authorize(prepared) {
                    if (!valid(action) || trackingDestination(action.target) !== action.fetchDestination
                        || prepared.action !== action.action || prepared.target !== action.target || prepared.confirmation !== undefined) {
                        throw new Error('The prepared fetch does not match the selected tracking branch.');
                    }
                    return true;
                }
            });
            return;
        }
        active = { ...action, row, ...(Object.hasOwn(rewriteLabels, action.action) && { destination: destinationKey() }) };
        if (action.action === 'checkout-branch' && !action.nameLabel) {
            execute(active);
            return;
        }
        renderHeading(action);
        const deleteWithRemote = action.action === 'delete-tag' && Boolean(snapshot.pushOptions?.remotes.length);
        field('delete-tag-remote-field').hidden = !deleteWithRemote;
        field('delete-tag-remote').checked = false;
        field('push-destinations').hidden = false;
        field('push').hidden = action.action !== 'push' && !tagNetwork(action.action) && !deleteWithRemote;
        field('push-force-field').hidden = ['delete-tag', 'delete-remote-tag'].includes(action.action);
        if (!field('push').hidden) renderPushDestinations(action.target);
        field('tag-options').hidden = action.action !== 'create-tag';
        if (action.action === 'create-tag') {
            const remotes = snapshot.pushOptions?.remotes ?? [];
            field('tag-type').value = 'annotated';
            field('tag-message').value = '';
            field('tag-push').checked = false;
            field('tag-push').disabled = !remotes.length;
            field('tag-push').title = remotes.length ? 'Push the new tag without force' : 'No Git remotes are configured';
            field('tag-remote').replaceChildren(
                ...(remotes.length === 1 ? [] : [new Option('Select a remote', '')]),
                ...remotes.map(remote => new Option(remote, remote)));
        }
        field('network').hidden = !branchNetwork(action.action);
        if (branchNetwork(action.action)) renderBranchNetwork(action);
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
        field('integration').hidden = !['merge', 'cherry-pick', 'pull'].includes(action.action) && parents.length < 2
            && !(action.recovery === 'continue' && snapshot.activeOperation === 'merge');
        field('mode-field').hidden = !['merge', 'pull'].includes(action.action);
        field('mode').value = 'normal';
        field('origin-field').hidden = action.action !== 'cherry-pick';
        field('origin').checked = field('no-commit').checked = false;
        field('mainline-field').hidden = parents.length < 2;
        field('mainline').replaceChildren(...parents.map((oid, index) => new Option(`${index + 1}: ${oid.slice(0, 8)}`, index + 1)));
        field('message').value = '';
        const saveStash = stashSave(action.action);
        const restoreStash = ['stash-apply', 'stash-pop'].includes(action.action);
        field('stash').hidden = !saveStash && !restoreStash;
        field('stash-message-field').hidden = !saveStash;
        field('stash-untracked-field').hidden = action.action !== 'stash-unstaged';
        field('stash-index-field').hidden = !restoreStash;
        field('stash-message').value = '';
        field('stash-untracked').checked = false;
        field('stash-index').checked = false;
        field('rewrite').hidden = !['rebase', 'reset-history'].includes(action.action);
        field('reset-field').hidden = field('reset-effect').hidden = action.action !== 'reset-history';
        field('reset-mode').value = 'mixed';
        updateResetMode();
        field('interactive-field').hidden = field('ignore-date-field').hidden = action.action !== 'rebase';
        field('interactive').checked = field('ignore-date').checked = false;
        field('plan-status').hidden = field('plan').hidden = true;
        field('plan').replaceChildren();
        updateIntegrationOptions();
        message.hidden = confirm.hidden = true;
        field('warning').hidden = true;
        if (action.action === 'create-tag' || action.tagObject && field('target').hidden) dialog.removeAttribute('aria-describedby');
        else dialog.setAttribute('aria-describedby', 'git-branch-target');
        field('push-without-lease').hidden = action.action !== 'push';
        confirm.textContent = 'Confirm';
        field('cancel').textContent = action.action === 'tag-details' ? 'Close' : 'Cancel';
        submit.hidden = false;
        submit.disabled = false;
        submit.textContent = pendingAction(action.action) ? 'Review changes'
            : action.action === 'delete-tag' ? 'Delete Tag'
            : action.action === 'reset-history' ? 'Reset'
            : rewriteLabels[action.action] ? `Review ${verbs[action.action].toLowerCase()}`
            : integrating ? `Yes, ${verbs[action.action].toLowerCase()}`
            : action.action === 'checkout-commit' ? 'Yes, checkout'
            : action.action === 'delete-branch' ? 'Review deletion' : action.label.replace(/…$/, '');
        updateName();
        if (tagNetwork(action.action) || deleteWithRemote) updatePushUpstream();
        updateBranchNetwork();
        if (action.action === 'tag-details') {
            field('controls').hidden = submit.hidden = true;
            message.hidden = false;
            message.textContent = 'Loading tag details…';
            const opened = active;
            const expectedCheckout = snapshot.checkout;
            void readTagDetails(action.oid).then(result => {
                if (active !== opened || !valid(opened)) return;
                if (result.checkout !== expectedCheckout) throw new Error('Checkout changed. Refresh and retry.');
                const tag = result.refs.find(ref => ref.name === action.target)?.tag;
                if (action.tagObject !== action.oid && tag?.oid !== action.tagObject) {
                    throw new Error('Tag changed. Refresh and retry.');
                }
                message.replaceChildren(...[
                    ['Object', action.tagObject], ['Commit', action.oid],
                    ...(tag ? [['Tagger', tag.email ? `${tag.tagger} <${tag.email}>` : tag.tagger],
                        ['Date', tag.date], ['Message', tag.message]] : [])
                ].filter(([, value]) => value).map(([label, value], index) => {
                    const line = document.createElement('span');
                    const key = document.createElement('strong');
                    key.textContent = `${label}: `;
                    line.append(index ? '\n' : '', key, value);
                    return line;
                }));
            }).catch(error => {
                if (active === opened) message.textContent = `Cannot load tag details: ${error.message}`;
            });
        }
        dialog.showModal();
        (action.nameLabel ? name : saveStash ? field('stash-message') : field('cancel')).focus();
        if (action.forceFetch || action.action === 'delete-branch' && !action.forceLabel) execute(active);
    }

    function updateResetMode() {
        const mode = field('reset-mode');
        field('reset-effect').textContent = mode.selectedOptions[0].dataset.effect;
        submit.classList.toggle('danger', active?.action === 'reset-history' && mode.value === 'hard');
        submit.classList.toggle('primary', !submit.classList.contains('danger'));
    }

    function renderPlan(commits) {
        const list = field('plan');
        for (const { oid, subject } of commits) {
            const row = document.createElement('li');
            row.dataset.oid = oid;
            const label = document.createElement('span');
            label.textContent = `${oid.slice(0, 8)} ${subject}`;
            const controls = document.createElement('div');
            const select = document.createElement('select');
            select.setAttribute('aria-label', `Action for ${label.textContent}`);
            select.replaceChildren(...['pick', 'drop', 'reword', 'squash', 'fixup'].map(value => new Option(value, value)));
            const text = document.createElement('textarea');
            text.hidden = true;
            text.rows = 2;
            text.maxLength = 12000;
            text.setAttribute('aria-label', `New commit message for ${label.textContent}`);
            select.onchange = () => { text.hidden = !['reword', 'squash'].includes(select.value); text.required = !text.hidden; };
            controls.append(select);
            for (const [direction, symbol] of [['up', '↑'], ['down', '↓']]) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'quiet';
                button.textContent = symbol;
                button.setAttribute('aria-label', `Move ${label.textContent} ${direction}`);
                button.onclick = () => {
                    const sibling = direction === 'up' ? row.previousElementSibling : row.nextElementSibling;
                    if (!sibling) return;
                    if (direction === 'up') sibling.before(row);
                    else sibling.after(row);
                    button.focus();
                };
                controls.append(button);
            }
            row.append(label, controls, text);
            list.append(row);
        }
    }

    async function toggleInteractive() {
        const opened = active;
        field('ignore-date-field').hidden = field('interactive').checked;
        field('plan').hidden = field('plan-status').hidden = true;
        field('plan').replaceChildren();
        const token = Symbol();
        opened.planRequest = token;
        submit.disabled = field('interactive').checked;
        if (!submit.disabled) return;
        const note = field('plan-status');
        note.hidden = false;
        note.textContent = 'Loading rebase plan…';
        try {
            const { commits } = await previewRebase({ action: 'rebase-preview', target: opened.target,
                oid: opened.oid, version: snapshot.version });
            if (active !== opened || opened.planRequest !== token) return;
            renderPlan(commits);
            field('plan').hidden = false;
            note.hidden = true;
            submit.disabled = false;
        } catch (error) {
            if (active === opened && opened.planRequest === token) note.textContent = error.message;
        }
    }

    function updateIntegrationOptions() {
        const action = active?.action;
        const mergeCommit = action === 'merge' && field('mode').value !== 'squash';
        field('no-commit-field').hidden = !mergeCommit && action !== 'cherry-pick';
        field('fast-forward-note').hidden = !mergeCommit || field('mode').value !== 'normal';
        field('message-field').hidden = !(mergeCommit && !field('no-commit').checked
            || active?.recovery === 'continue' && snapshot.activeOperation === 'merge');
    }

    function execute(opened, withoutLease = false) {
        if (!valid(opened)) { closeDialog(); return; }
        const { action, nameLabel } = opened;
        if (action === 'archive') {
            closeDialog();
            void saveArchive({ target: opened.target, version: snapshot.version });
            return;
        }
        const target = branchNetwork(action) ? field('network-source').value : opened.target;
        let cancelled = false;
        const text = field('message').value.trim();
        const input = { action, ...(target !== undefined && { target }),
            ...((tagNetwork(action) || action === 'delete-tag' && field('delete-tag-remote').checked) && {
                remotes: [...field('push-destinations').querySelectorAll('input:checked')].map(choice => choice.value),
                ...(action === 'push-tag' && { force: field('push-force').checked })
            }),
            ...(action === 'create-tag' && {
                type: field('tag-type').value,
                ...(field('tag-type').value === 'annotated' && field('tag-message').value.trim() && { message: field('tag-message').value }),
                ...(field('tag-push').checked && { remote: field('tag-remote').value })
            }),
            ...(action === 'push' && {
                destinations: [...field('push-destinations').children].flatMap(row => {
                    const [choice, branch] = row.querySelectorAll('input');
                    return choice.checked ? [{ remote: choice.value, branch: branch.value.trim() }] : [];
                }),
                setUpstream: !field('push-upstream-field').hidden && field('push-upstream').checked,
                force: withoutLease ? 'without-lease' : field('push-force').checked
            }),
            ...(opened.paths && { paths: opened.paths }),
            ...(branchNetwork(action) && { destination: field('network-destination').value }),
            ...(action === 'pull' && { mode: field('mode').value, checkout: field('network-checkout').checked }),
            ...((integrationAction(action) || Object.hasOwn(stashLabels, action)) && { oid: opened.oid }),
            ...(stashSave(action) && { message: field('stash-message').value }),
            ...(action === 'stash-unstaged' && { includeUntracked: field('stash-untracked').checked }),
            ...(['stash-apply', 'stash-pop'].includes(action) && { restoreIndex: field('stash-index').checked }),
            ...(action === 'merge' && { mode: field('mode').value }),
            ...(action === 'reset-history' && { mode: field('reset-mode').value }),
            ...(action === 'rebase' && (field('interactive').checked
                ? { steps: [...field('plan').children].map(row => {
                    const operation = row.querySelector('select').value;
                    const text = row.querySelector('textarea');
                    return { oid: row.dataset.oid, operation, ...(!text.hidden && { message: text.value }) };
                }) }
                : { ignoreDate: field('ignore-date').checked })),
            ...(!field('integration').hidden && !field('no-commit-field').hidden && field('no-commit').checked && { noCommit: true }),
            ...(action === 'cherry-pick' && field('origin').checked && { recordOrigin: true }),
            ...(!field('integration').hidden && !field('mainline-field').hidden && { mainline: Number(field('mainline').value) }),
            ...(!field('integration').hidden && !field('message-field').hidden && text && { message: text }),
            ...(nameLabel && { name: name.value.trim() }),
            ...(action === 'create-branch' && checkout.checked && { checkout: true }),
            ...((opened.forceFetch || (opened.forceLabel || action === 'create-branch') && force.checked) && { force: true }) };
        field('controls').hidden = submit.hidden = true;
        field('push-without-lease').hidden = true;
        message.hidden = false;
        message.textContent = 'Preparing Git action…';
        if (dialog.open) field('cancel').focus();
        const run = graph.contains(opened.row) ? runHistoryAction : runAction;
        void run(input, {
            async authorize(prepared) {
                if (active !== opened) return false;
                if (!valid(opened) || prepared.action !== action || prepared.target !== target) {
                    throw new Error('The prepared action does not match a current graph target.');
                }
                if ((withoutLease || ['fetch-branch', 'push-tag'].includes(action) && input.force
                    || ['delete-tag', 'delete-remote-tag'].includes(action)) && !prepared.confirmation) {
                    throw new Error('This action requires confirmation.');
                }
                // These dialogs show the consequences before the user submits.
                if (action === 'delete-tag' || action === 'reset-history' || action.startsWith('stash-')
                    || prepared.confirmation === undefined) return true;
                message.textContent = prepared.confirmation;
                if (action === 'push-tag') confirm.textContent = 'Yes, push';
                if (withoutLease || action === 'fetch-branch') {
                    field('warning').hidden = false;
                    const title = withoutLease ? 'Force Push Without Lease' : 'Force Fetch into Local Branch';
                    field('heading').textContent = title;
                    field('target').hidden = true;
                    dialog.setAttribute('aria-describedby', 'git-branch-confirmation');
                    confirm.textContent = title;
                }
                confirm.hidden = false;
                const accepted = await new Promise(resolve => { awaiting = resolve; });
                cancelled = !accepted;
                if (accepted && active === opened && !valid(opened)) throw new Error('The graph target changed.');
                return accepted && active === opened;
            },
            beforeExecute: closeDialog,
            onSettled() {
                if ((pendingAction(action) || action === 'push') && cancelled && !dialog.open
                    && opened.row.isConnected && !opened.row.disabled) {
                    opened.row.focus({ preventScroll: true });
                }
            },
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
        const badge = event.target.closest('[data-git-ref], [data-git-stash]');
        showMenu(row, badge?.dataset.gitRef ?? badge?.dataset.gitStash, event.clientX, event.clientY);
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
            const items = [...menu.querySelectorAll('button:not(:disabled)')];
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
    field('push-without-lease').addEventListener('click', () => {
        if (active?.action === 'push' && !field('push-without-lease').hidden && canAct()) execute(active, true);
    });
    name.addEventListener('input', updateName);
    field('tag-options').addEventListener('change', updateName);
    field('push').addEventListener('change', event => {
        if ((active?.action === 'push' || active?.action === 'delete-tag' || tagNetwork(active?.action))
            && event.target.matches('input[type="checkbox"]')) updatePushUpstream();
    });
    field('mode').addEventListener('change', updateIntegrationOptions);
    field('network').addEventListener('change', event => {
        if (event.target === field('network-destination')) field('network-checkout').checked = false;
        updateBranchNetwork();
    });
    field('reset-mode').addEventListener('change', updateResetMode);
    field('interactive').addEventListener('change', () => { if (active?.action === 'rebase') void toggleInteractive(); });
    field('no-commit').addEventListener('change', updateIntegrationOptions);
    recovery.addEventListener('click', event => {
        const button = event.target.closest('[data-recovery]');
        if (!button || button.disabled) return;
        openAction(button, { action: `${button.dataset.recovery}-operation`, recovery: button.dataset.recovery,
            label: `${button.textContent} ${snapshot.activeOperation}` });
    });
    field('cancel').onclick = closeDialog;
    const pushButton = document.querySelector('#git-push');
    pushButton.onclick = () => {
        const { branch, oid } = snapshot.head;
        openAction(pushButton, { action: 'push', target: `refs/heads/${branch}`, oid, label: 'Push' });
    };
    const pullButton = document.querySelector('#git-pull');
    pullButton.onclick = () => openAction(pullButton, { action: 'pull', label: 'Pull Branch…' });
    for (const button of stashButtons) {
        button.onclick = () => openAction(button, { action: button.dataset.gitAction, label: button.title.replace(/\.\.\.$/, '') });
    }
    document.querySelector('#git-changes').addEventListener('click', event => {
        const button = event.target.closest('[data-git-pending]');
        if (!button || button.disabled) return;
        const action = button.dataset.gitPending;
        openAction(button, { action, label: pendingLabels[action], paths: [button.dataset.path] });
    });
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
