export function mountGraph(container, { onSelect = () => {}, onSelectWorking = () => {} } = {}) {
    const rows = [];
    const byId = new Map();
    const frontier = [];
    let selected = 0;
    let workingCount = 0;
    let workingSelected = false;
    let lanes = 1;
    let complete = true;
    let badges = new Map();
    let headOid;
    let headBranch;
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
    new ResizeObserver(render).observe(container);
    container.addEventListener('keydown', event => {
        if ((!rows.length && !workingCount) || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const offset = workingCount ? 1 : 0;
        const position = workingSelected ? 0 : selected + offset;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length + offset - 1
            : Math.max(0, Math.min(rows.length + offset - 1, position + (event.key === 'ArrowDown' ? 1 : -1)));
        workingSelected = Boolean(offset && next === 0);
        if (!workingSelected) selected = next - offset;
        if (next * rowHeight < container.scrollTop) container.scrollTop = next * rowHeight;
        if ((next + 1) * rowHeight > container.scrollTop + container.clientHeight) {
            container.scrollTop = (next + 1) * rowHeight - container.clientHeight;
        }
        render();
        container.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
        if (workingSelected) onSelectWorking();
        else onSelect(rows[selected]);
    });
    function render() {
        const hadFocus = container.contains(document.activeElement);
        canvas.querySelectorAll('button').forEach(row => row.remove());
        svg.replaceChildren();
        const offset = workingCount ? 1 : 0;
        const first = Math.max(0, Math.floor(container.scrollTop / rowHeight) - 4);
        const end = Math.min(rows.length + offset, first + Math.min(80, Math.ceil(container.clientHeight / rowHeight) + 8));
        const graphWidth = Math.max(120, lanes * 24);
        canvas.style.setProperty('--git-graph-width', `${graphWidth}px`);
        canvas.style.height = `${(rows.length + offset) * rowHeight}px`;
        canvas.style.minWidth = `${graphWidth + 340}px`;
        svg.setAttribute('width', String(graphWidth));
        svg.setAttribute('height', String((rows.length + offset) * rowHeight));
        if (workingCount) {
            const head = byId.get(headOid);
            const x = (head?.lane ?? 0) * 24 + 12;
            if (head) {
                const edge = document.createElementNS(namespace, 'path');
                edge.dataset.workingHead = head.id;
                edge.setAttribute('d', `M${x},16 L${x},${(head.index + 1) * rowHeight + 16}`);
                edge.classList.add('git-history-working-edge');
                svg.append(edge);
            }
            if (first === 0) {
                const circle = document.createElementNS(namespace, 'circle');
                circle.setAttribute('cx', String(x));
                circle.setAttribute('cy', '16');
                circle.setAttribute('r', '4');
                circle.classList.add('git-history-working-marker');
                svg.append(circle);
                const row = document.createElement('button');
                row.type = 'button';
                row.dataset.workingChanges = '';
                row.textContent = `Uncommitted Changes (${workingCount})`;
                row.setAttribute('aria-label', row.textContent);
                row.setAttribute('role', 'option');
                row.setAttribute('aria-selected', String(workingSelected));
                row.setAttribute('aria-posinset', '1');
                row.setAttribute('aria-setsize', complete ? String(rows.length + 1) : '-1');
                row.tabIndex = workingSelected ? 0 : -1;
                row.addEventListener('click', () => {
                    workingSelected = true;
                    render();
                    onSelectWorking();
                });
                row.style.top = '0';
                row.style.left = '0';
                canvas.append(row);
            }
        }
        for (let index = 0; index < rows.length; index++) {
            const commit = rows[index];
            const x = commit.lane * 24 + 12;
            const y = (index + offset) * rowHeight + 16;
            for (const parent of commit.parents) {
                const target = byId.get(parent.id);
                const endY = target ? (target.index + offset) * rowHeight + 16 : (rows.length + offset) * rowHeight + 16;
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
            if (index + offset < first || index + offset >= end) continue;
            const circle = document.createElementNS(namespace, 'circle');
            circle.dataset.vertex = commit.id;
            circle.setAttribute('cx', String(x));
            circle.setAttribute('cy', String(y));
            circle.setAttribute('r', '4');
            if (commit.id === headOid && !workingCount) circle.classList.add('git-history-head');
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
            if (commit.id === headOid) {
                const marker = document.createElement('span');
                marker.className = 'git-history-head-marker';
                marker.setAttribute('aria-hidden', 'true');
                marker.title = headBranch ? `The branch "${headBranch}" is currently checked out at this commit`
                    : 'This commit is currently checked out';
                row.append(marker);
            }
            for (const ref of names) {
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
                if (ref.remote) {
                    const remote = document.createElement('span');
                    remote.className = 'git-history-ref-remote';
                    remote.textContent = ref.remote;
                    badge.append(remote);
                }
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
            row.setAttribute('aria-selected', String(!workingSelected && index === selected));
            row.setAttribute('aria-posinset', String(index + offset + 1));
            row.setAttribute('aria-setsize', complete ? String(rows.length + offset) : '-1');
            row.tabIndex = !workingSelected && index === selected ? 0 : -1;
            row.addEventListener('click', () => {
                workingSelected = false;
                selected = index;
                render();
                container.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
                onSelect(commit);
            });
            row.style.top = `${(index + offset) * rowHeight}px`;
            row.style.left = '0';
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
            workingSelected = false;
            lanes = 1;
            render();
        },
        metadata({ refs = [], stashes = [], head, complete: done = true } = {}) {
            complete = done;
            headOid = head?.oid;
            headBranch = head?.branch;
            badges = new Map();
            const add = (id, ref) => {
                if (!id) return;
                if (!badges.has(id)) badges.set(id, []);
                badges.get(id).push(ref);
            };
            const refsByName = new Map(refs.map(ref => [ref.name, ref]));
            const groupedRemotes = new Set();
            for (const ref of refs) {
                const upstream = refsByName.get(ref.upstream);
                if (ref.name.startsWith('refs/heads/') && ref.upstreamRemote && ref.upstreamRemote !== '.'
                    && upstream?.name.startsWith('refs/remotes/') && !upstream.symbolicTarget && upstream.oid === ref.oid) {
                    groupedRemotes.add(upstream.name);
                }
            }
            for (const ref of refs) {
                if (ref.name === 'refs/stash' || groupedRemotes.has(ref.name)) continue;
                const label = ref.name.replace(/^refs\/(heads|remotes|tags)\//, '$1/');
                const branch = /^refs\/(heads|remotes)\//.test(ref.name);
                const current = Boolean(head?.branch && ref.oid === head.oid
                    && ref.name === `refs/heads/${head.branch}`);
                const display = branch ? ref.name.replace(/^refs\/(heads|remotes)\//, '') : label;
                const combined = ref.name.startsWith('refs/heads/') && groupedRemotes.has(ref.upstream)
                    && refsByName.get(ref.upstream)?.oid === ref.oid;
                const remoteName = combined ? ref.upstream.slice('refs/remotes/'.length) : '';
                const remote = combined ? remoteName === `${ref.upstreamRemote}/${display}` ? ref.upstreamRemote : remoteName : undefined;
                const accessible = `${label}${combined ? `, remotes/${remoteName}` : ''}${current ? `, HEAD: ${head.branch}` : ''}`;
                add(ref.oid, { label: accessible, display, branch, current, remote });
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
            workingSelected = false;
            render();
            return true;
        },
        workingChanges(count) {
            if (count === workingCount) return;
            const oldOffset = workingCount ? rowHeight : 0;
            workingCount = count;
            if (!count) workingSelected = false;
            if (container.scrollTop > 0) container.scrollTop += (count ? rowHeight : 0) - oldOffset;
            render();
        },
        selectWorking() {
            if (!workingCount) return false;
            workingSelected = true;
            render();
            return true;
        },
        get isWorkingSelected() { return workingSelected; },
        get selectedId() { return workingSelected ? undefined : rows[selected]?.id; },
        get size() { return rows.length; }
    };
    return graph;
}
