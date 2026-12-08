export function mountGraph(container, { onSelect = () => {} } = {}) {
    const rows = [];
    const byId = new Map();
    const frontier = [];
    let selected = 0;
    let lanes = 1;
    let complete = true;
    let badges = new Map();
    let headOid;
    const rowHeight = 32;
    const namespace = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(namespace, 'svg');
    const canvas = document.createElement('div');
    canvas.className = 'git-history-canvas';
    svg.setAttribute('aria-hidden', 'true');
    container.classList.add('git-history-viewport');
    container.setAttribute('role', 'listbox');
    container.setAttribute('aria-label', 'Commit history');
    container.tabIndex = 0;
    container.append(canvas);
    canvas.append(svg);
    container.addEventListener('scroll', render);
    container.addEventListener('keydown', event => {
        if (!rows.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        selected = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
            : Math.max(0, Math.min(rows.length - 1, selected + (event.key === 'ArrowDown' ? 1 : -1)));
        if (selected * rowHeight < container.scrollTop) container.scrollTop = selected * rowHeight;
        if ((selected + 1) * rowHeight > container.scrollTop + container.clientHeight) {
            container.scrollTop = (selected + 1) * rowHeight - container.clientHeight;
        }
        render();
        container.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
        onSelect(rows[selected]);
    });
    function render() {
        const hadFocus = container.contains(document.activeElement);
        canvas.querySelectorAll('button').forEach(row => row.remove());
        svg.replaceChildren();
        const first = Math.max(0, Math.floor(container.scrollTop / rowHeight) - 4);
        const end = Math.min(rows.length, first + Math.min(80, Math.ceil(container.clientHeight / rowHeight) + 8));
        const graphWidth = Math.max(120, lanes * 24);
        canvas.style.setProperty('--git-graph-width', `${graphWidth}px`);
        canvas.style.height = `${rows.length * rowHeight}px`;
        canvas.style.minWidth = `${graphWidth + 340}px`;
        svg.setAttribute('width', String(graphWidth));
        svg.setAttribute('height', String(rows.length * rowHeight));
        for (let index = 0; index < rows.length; index++) {
            const commit = rows[index];
            const x = commit.lane * 24 + 12;
            const y = index * rowHeight + 16;
            for (const parent of commit.parents) {
                const target = byId.get(parent.id);
                const endY = target ? target.index * rowHeight + 16 : rows.length * rowHeight + 16;
                if (y > end * rowHeight || endY < first * rowHeight) continue;
                const parentX = (target?.lane ?? parent.lane) * 24 + 12;
                const edge = document.createElementNS(namespace, 'path');
                edge.dataset.from = commit.id;
                edge.dataset.to = parent.id;
                edge.style.setProperty('--git-lane-hue', `${(250 + parent.colorLane * 137.50776405003785) % 360}deg`);
                if (x === parentX) {
                    edge.setAttribute('d', `M${x},${y} L${parentX},${endY}`);
                } else {
                    const startY = parent.joins ? Math.max(y, endY - rowHeight) : y;
                    const finishY = Math.min(endY, startY + rowHeight);
                    const middleY = (startY + finishY) / 2;
                    edge.setAttribute('d', `M${x},${y} L${x},${startY} C${x},${middleY} ${parentX},${middleY} ${parentX},${finishY} L${parentX},${endY}`);
                }
                if (!target) edge.classList.add('git-history-continuation');
                svg.append(edge);
            }
            if (index < first || index >= end) continue;
            const circle = document.createElementNS(namespace, 'circle');
            circle.dataset.vertex = commit.id;
            circle.setAttribute('cx', String(x));
            circle.setAttribute('cy', String(y));
            circle.setAttribute('r', commit.id === headOid ? '6' : '4');
            if (commit.id === headOid) circle.classList.add('git-history-head');
            circle.style.setProperty('--git-lane-hue', `${(250 + commit.lane * 137.50776405003785) % 360}deg`);
            svg.append(circle);
            const row = document.createElement('button');
            row.type = 'button';
            row.dataset.commit = commit.id;
            row.style.setProperty('--git-lane-hue', `${(250 + commit.lane * 137.50776405003785) % 360}deg`);
            const names = badges.get(commit.id) ?? [];
            const subject = document.createElement('span');
            subject.className = 'git-history-subject';
            subject.textContent = commit.subject || '(no subject)';
            for (const ref of names) {
                if (ref.current) {
                    const marker = document.createElement('span');
                    marker.className = 'git-history-head-marker';
                    marker.setAttribute('aria-hidden', 'true');
                    row.append(marker);
                }
                const badge = document.createElement('span');
                badge.className = 'git-history-ref';
                if (ref.branch) {
                    badge.classList.add('git-history-ref-branch');
                    if (ref.current) badge.classList.add('git-history-ref-current');
                    const icon = document.createElement('span');
                    icon.className = 'git-history-ref-icon';
                    icon.setAttribute('aria-hidden', 'true');
                    const branch = document.createElementNS(namespace, 'svg');
                    branch.classList.add('git-branch-icon');
                    branch.setAttribute('viewBox', '0 0 16 16');
                    branch.setAttribute('focusable', 'false');
                    const use = document.createElementNS(namespace, 'use');
                    use.setAttribute('href', '#git-branch-icon');
                    branch.append(use);
                    icon.append(branch);
                    badge.append(icon);
                }
                const text = document.createElement('span');
                text.className = 'git-history-ref-name';
                text.textContent = ref.display;
                badge.append(text);
                row.append(badge);
            }
            row.append(subject);
            const hash = document.createElement('span');
            hash.className = 'git-history-hash';
            hash.textContent = commit.id.slice(0, 8);
            row.append(hash);
            row.setAttribute('role', 'option');
            const labels = names.map(ref => ref.label);
            row.setAttribute('aria-label', `${commit.subject || '(no subject)'} (${commit.id})${labels.length ? `; ${labels.join(', ')}` : ''}`);
            row.title = `${commit.subject}\n${commit.id}\n${commit.author ?? ''} ${commit.date ?? ''}\n${labels.join(', ')}`;
            row.setAttribute('aria-selected', String(index === selected));
            row.setAttribute('aria-posinset', String(index + 1));
            row.setAttribute('aria-setsize', complete ? String(rows.length) : '-1');
            row.tabIndex = index === selected ? 0 : -1;
            row.addEventListener('click', () => {
                selected = index;
                render();
                container.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
                onSelect(commit);
            });
            row.style.top = `${index * rowHeight}px`;
            row.style.left = `${graphWidth}px`;
            canvas.append(row);
        }
        if (hadFocus) {
            const active = container.querySelector('[aria-selected="true"]');
            (active ?? container).focus({ preventScroll: true });
        }
    }
    const graph = {
        append(commits) {
            for (const commit of commits) {
                if (byId.has(commit.id)) throw new Error('Duplicate commit in history page. Reload history.');
                let lane = frontier.indexOf(commit.id);
                if (lane === -1) {
                    lane = frontier.indexOf(null);
                    if (lane === -1) lane = frontier.length;
                }
                frontier[lane] = null;
                const parents = commit.parents.map(id => {
                    let parentLane = frontier.indexOf(id);
                    const joins = parentLane !== -1;
                    if (parentLane === -1) {
                        parentLane = frontier[lane] === null ? lane : frontier.indexOf(null);
                        if (parentLane === -1) parentLane = frontier.length;
                        frontier[parentLane] = id;
                    }
                    return { id, lane: parentLane, joins, colorLane: joins ? lane : parentLane };
                });
                lanes = Math.max(lanes, frontier.length);
                const row = { ...commit, parents, lane, index: rows.length };
                rows.push(row);
                byId.set(row.id, row);
            }
            render();
        },
        reset() {
            rows.length = 0;
            byId.clear();
            frontier.length = 0;
            selected = 0;
            lanes = 1;
            render();
        },
        metadata({ refs = [], stashes = [], head, complete: done = true } = {}) {
            complete = done;
            headOid = head?.oid;
            badges = new Map();
            const add = (id, ref) => {
                if (!id) return;
                if (!badges.has(id)) badges.set(id, []);
                badges.get(id).push(ref);
            };
            for (const ref of refs) {
                if (ref.name === 'refs/stash') continue;
                const label = ref.name.replace(/^refs\/(heads|remotes|tags)\//, '$1/');
                const branch = /^refs\/(heads|remotes)\//.test(ref.name);
                const current = Boolean(head?.branch && ref.oid === head.oid
                    && ref.name === `refs/heads/${head.branch}`);
                add(ref.oid, { label: current ? `${label}, HEAD: ${head.branch}` : label,
                    display: branch ? ref.name.replace(/^refs\/(heads|remotes)\//, '') : label, branch, current });
            }
            for (const stash of stashes) {
                const label = `${stash.name}: ${stash.subject}`;
                add(stash.oid, { label, display: label });
            }
            if (head?.oid && (!head.branch || !(badges.get(head.oid) ?? []).some(ref => ref.current))) {
                const label = head.branch ? `HEAD: ${head.branch}` : 'HEAD (detached)';
                add(head.oid, { label, display: label, current: true });
            }
            render();
        },
        select(id) {
            const row = byId.get(id);
            if (!row) return false;
            selected = row.index;
            render();
            return true;
        },
        get selectedId() { return rows[selected]?.id; },
        get size() { return rows.length; }
    };
    return graph;
}
