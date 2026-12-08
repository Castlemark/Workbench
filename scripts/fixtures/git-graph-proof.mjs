// Isolated feasibility proof; not imported by the production renderer.
export function mountGraph(container) {
    const rows = [];
    const byId = new Map();
    const frontier = [];
    let selected = 0;
    const namespace = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(namespace, 'svg');
    const canvas = document.createElement('div');
    canvas.style.cssText = 'position:relative';
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none';
    container.style.cssText = 'position:relative;height:480px;overflow:auto';
    container.setAttribute('role', 'listbox');
    container.setAttribute('aria-label', 'Commit history');
    container.append(canvas);
    canvas.append(svg);
    container.addEventListener('scroll', () => render());
    container.addEventListener('keydown', event => {
        if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        selected = Math.max(0, Math.min(rows.length - 1, selected + (event.key === 'ArrowDown' ? 1 : -1)));
        if (selected * 32 < container.scrollTop) container.scrollTop = selected * 32;
        if ((selected + 1) * 32 > container.scrollTop + 480) container.scrollTop = (selected + 1) * 32 - 480;
        render();
        container.querySelector(`[aria-selected="true"]`)?.focus();
    });
    function render() {
        const hadFocus = container.contains(document.activeElement);
        canvas.querySelectorAll('button').forEach(row => row.remove());
        svg.replaceChildren();
        const first = Math.max(0, Math.floor(container.scrollTop / 32) - 4);
        const end = Math.min(rows.length, first + 24);
        canvas.style.height = `${rows.length * 32}px`;
        svg.setAttribute('width', String(Math.max(120, frontier.length * 24)));
        svg.setAttribute('height', String(rows.length * 32));
        for (const [index, commit] of rows.entries()) {
            const x = commit.lane * 24 + 12;
            const y = index * 32 + 16;
            for (const parent of commit.parents) {
                const target = byId.get(parent.id);
                const endY = target ? target.index * 32 + 16 : rows.length * 32 + 16;
                if (y > end * 32 || endY < first * 32) continue;
                const path = document.createElementNS(namespace, 'path');
                path.dataset.from = commit.id;
                path.dataset.to = parent.id;
                path.setAttribute('d', `M${x},${y} L${parent.lane * 24 + 12},${y + 16} L${parent.lane * 24 + 12},${endY}`);
                path.setAttribute('stroke', 'currentColor');
                path.setAttribute('fill', 'none');
                svg.append(path);
            }
            if (index < first || index >= end) continue;
            const circle = document.createElementNS(namespace, 'circle');
            circle.dataset.vertex = commit.id;
            circle.setAttribute('cx', String(x));
            circle.setAttribute('cy', String(y));
            circle.setAttribute('r', '4');
            svg.append(circle);
            const row = document.createElement('button');
            row.dataset.commit = commit.id;
            row.textContent = commit.subject;
            row.setAttribute('role', 'option');
            row.setAttribute('aria-label', `${commit.subject} (${commit.id})`);
            row.setAttribute('aria-selected', String(index === selected));
            row.setAttribute('aria-posinset', String(index + 1));
            row.setAttribute('aria-setsize', String(rows.length));
            row.tabIndex = index === selected ? 0 : -1;
            row.addEventListener('click', () => {
                selected = index;
                render();
                container.querySelector('[aria-selected="true"]').focus();
            });
            row.style.cssText = `position:absolute;top:${index * 32}px;left:${Math.max(120, frontier.length * 24)}px;height:32px;white-space:nowrap`;
            canvas.append(row);
        }
        if (hadFocus) container.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
    }
    return {
        append(commits) {
            for (const commit of commits) {
                let lane = frontier.indexOf(commit.id);
                if (lane === -1) {
                    lane = frontier.indexOf(null);
                    if (lane === -1) lane = frontier.length;
                }
                frontier[lane] = null;
                const parents = commit.parents.map(id => {
                    let parentLane = frontier.indexOf(id);
                    if (parentLane === -1) {
                        parentLane = frontier[lane] === null ? lane : frontier.indexOf(null);
                        if (parentLane === -1) parentLane = frontier.length;
                        frontier[parentLane] = id;
                    }
                    return { id, lane: parentLane };
                });
                const row = { ...commit, parents, lane, index: rows.length };
                rows.push(row);
                byId.set(row.id, row);
            }
            render();
        }
    };
}
