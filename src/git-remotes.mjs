export function installGitRemotes({ runAction, canAct }) {
    const field = id => document.querySelector(`#git-remote-${id}`);
    const dialog = document.querySelector('#git-remotes-dialog');
    const opener = document.querySelector('#git-remotes-open');
    const select = field('select');
    const name = field('name');
    const url = field('url');
    const pushUrl = field('push-url');
    const confirm = field('confirm');
    const controls = field('controls');
    const review = field('review');
    let snapshot;
    let awaiting;
    let generation = 0;

    function close() {
        generation++;
        awaiting?.(false);
        awaiting = undefined;
        if (dialog.open) dialog.close();
    }

    function selectionChanged() {
        const selected = snapshot?.remotes?.find(remote => remote.name === select.value);
        name.value = selected?.name ?? '';
        url.value = pushUrl.value = '';
        url.placeholder = pushUrl.placeholder = selected ? 'Leave blank to keep existing URLs' : '';
        for (const id of ['clear', 'add-fetch', 'prune-branches', 'prune-tags']) field(id).checked = false;
        field('urls').textContent = selected
            ? `Fetch: ${selected.fetchUrls.join(', ') || 'not configured'}\nPush: ${selected.pushUrls.join(', ') || 'uses fetch URL'}` : '';
        field('clear-field').hidden = !selected?.pushUrls.length;
        field('add-fetch-field').hidden = Boolean(selected);
        field('prune').hidden = field('delete').hidden = !selected;
        field('save').textContent = selected ? 'Save changes' : 'Add remote';
        field('fetch').textContent = selected ? `Fetch ${selected.name}` : 'Fetch all';
        field('fetch').disabled = !snapshot?.remotes?.length;
        field('prune-tags').disabled = !selected;
    }

    function request(input) {
        if (!canAct() || !dialog.open || controls.hidden) return;
        const id = generation;
        controls.hidden = true;
        review.hidden = false;
        review.textContent = 'Preparing Git action…';
        field('close').textContent = 'Cancel';
        field('close').focus();
        void runAction(input, {
            async authorize(prepared) {
                if (id !== generation) return false;
                if (prepared.action !== input.action || prepared.target !== input.target) {
                    throw new Error('The prepared action does not match the selected remote.');
                }
                if (prepared.confirmation === undefined) return true;
                review.textContent = prepared.confirmation;
                confirm.hidden = false;
                return await new Promise(resolve => { awaiting = resolve; });
            },
            beforeExecute: close,
            onSettled() {
                if (!dialog.open && !opener.disabled) opener.focus({ preventScroll: true });
            },
            onError() {
                if (id !== generation) return false;
                close();
                return true;
            }
        });
    }

    opener.addEventListener('click', () => {
        if (!canAct()) return;
        select.replaceChildren(new Option('Add remote / fetch all', ''), ...(snapshot.remotes ?? [])
            .map(remote => new Option(remote.name, remote.name)));
        selectionChanged();
        controls.hidden = confirm.disabled = false;
        confirm.hidden = review.hidden = true;
        field('close').textContent = 'Close';
        dialog.showModal();
    });
    select.addEventListener('change', selectionChanged);
    field('form').addEventListener('submit', event => {
        event.preventDefault();
        const target = select.value;
        const fetchUrl = url.value.trim();
        const separate = pushUrl.value.trim();
        request(target ? { action: 'remote-edit', target, name: name.value.trim(),
            ...(fetchUrl && { fetchUrl }), ...(separate || field('clear').checked ? { pushUrl: separate } : {}) }
            : { action: 'remote-add', target: name.value.trim(), fetchUrl,
                ...(separate && { pushUrl: separate }), fetch: field('add-fetch').checked });
    });
    field('fetch').addEventListener('click', () => request({ action: 'remote-fetch',
        ...(select.value && { target: select.value }), prune: field('prune-branches').checked,
        pruneTags: field('prune-tags').checked }));
    field('prune').addEventListener('click', () => request({ action: 'remote-prune', target: select.value }));
    field('delete').addEventListener('click', () => request({ action: 'remote-delete', target: select.value }));
    confirm.addEventListener('click', () => { confirm.disabled = true; awaiting?.(true); awaiting = undefined; });
    field('close').addEventListener('click', close);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    return {
        close,
        update(next) {
            if (dialog.open && (snapshot?.checkout !== next?.checkout || snapshot?.version !== next?.version)) close();
            snapshot = next;
            opener.disabled = !canAct();
            if (!dialog.open) confirm.disabled = false;
        }
    };
}
