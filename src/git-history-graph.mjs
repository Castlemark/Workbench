import { historyColumns, historyDisplay } from './git-history-display.mjs';

const ROW_HEIGHT = 24;
const ROW_CENTER = ROW_HEIGHT / 2;
const LANE_WIDTH = 16;
const LANE_CENTER = LANE_WIDTH / 2;
const ROW_LABEL_WIDTH = 340;
const OVERSCAN_ROWS = 4;
const MAX_RENDERED_ROWS = 80;
const LANE_HUE_STEP = 137.50776405003785;
const laneHue = lane => `${(250 + lane * LANE_HUE_STEP) % 360}deg`;
const stashHue = '345deg';

export function layoutHistoryRows(commits, headId, branchHeads = []) {
    const byId = new Map(commits.map((commit, index) => [commit.id, { commit, index }]));
    const pathFor = new Map();
    const laneFor = new Map();
    const paths = [];
    // A first-parent edge to a commit outside the loaded page runs to the bottom, so that parent owns a lane to the end.
    const tailOwner = new Map();
    const anchor = byId.has(headId) ? headId
        : branchHeads.find(id => byId.has(id)) ?? commits.find(commit => !commit.stash)?.id;
    for (let id = anchor; byId.has(id) && !pathFor.has(id);) {
        pathFor.set(id, -1);
        laneFor.set(id, 0);
        const parent = byId.get(id).commit.parents[0];
        if (!byId.has(parent)) {
            if (parent) {
                tailOwner.set(parent, null);
                laneFor.set(parent, 0);
            }
            break;
        }
        id = parent;
    }

    function addPath(startId, sourceId) {
        if (!byId.has(startId) || pathFor.has(startId)) return;
        const ids = [];
        let id = startId;
        while (byId.has(id) && !pathFor.has(id)) {
            ids.push(id);
            id = byId.get(id).commit.parents[0];
        }
        if (!ids.length) return;
        let start = Infinity;
        let end = -Infinity;
        for (const pathId of ids) {
            const rowIndex = byId.get(pathId).index;
            start = Math.min(start, rowIndex);
            end = Math.max(end, rowIndex);
        }
        if (sourceId && byId.has(sourceId)) {
            const sourceIndex = byId.get(sourceId).index;
            start = Math.min(start, sourceIndex);
            end = Math.max(end, sourceIndex);
        }
        if (byId.has(id)) {
            const joinIndex = byId.get(id).index;
            start = Math.min(start, joinIndex);
            end = Math.max(end, joinIndex);
        }
        const path = { ids, start, end };
        if (id && !byId.has(id) && !tailOwner.has(id)) {
            path.end = commits.length;
            path.tail = id;
            tailOwner.set(id, path);
        }
        const pathIndex = paths.push(path) - 1;
        for (const pathId of ids) pathFor.set(pathId, pathIndex);
    }

    for (const id of branchHeads) addPath(id);
    for (const commit of commits) {
        for (const parentId of commit.parents.slice(1)) addPath(parentId, commit.id);
    }
    for (const commit of commits) addPath(commit.id);

    commits.forEach((commit, index) => {
        if (commit.stash || byId.has(commit.parents[0])) return;
        const owner = tailOwner.get(commit.parents[0]);
        if (owner && owner !== paths[pathFor.get(commit.id)]) owner.start = Math.min(owner.start, index);
    });

    const occupied = [];
    for (const path of paths.toSorted((a, b) => a.start - b.start || a.end - b.end)) {
        let lane = 1;
        while ((occupied[lane] ?? []).some(other => path.start <= other.end && path.end >= other.start)) lane++;
        if (!occupied[lane]) occupied[lane] = [];
        occupied[lane].push(path);
        for (const id of path.ids) laneFor.set(id, lane);
        if (path.tail) laneFor.set(path.tail, lane);
    }

    const rows = commits.map((commit, index) => {
        const lane = laneFor.get(commit.id) ?? 0;
        const parents = commit.parents.map((id, parentIndex) => {
            if (!commit.stash && parentIndex > 0 && !byId.has(id)) {
                return { id, lane, joins: false, colorLane: lane, unloaded: true };
            }
            const parentLane = laneFor.get(id) ?? (commit.stash ? 0 : lane);
            const joins = byId.has(id) && parentLane < lane;
            return { id, lane: parentLane, joins, colorLane: joins ? lane : parentLane };
        });
        return { ...commit, lane, parents, index };
    });
    let lanes = 1;
    for (const lane of laneFor.values()) lanes = Math.max(lanes, lane + 1);
    return { rows, lanes };
}

export function mountGraph(container, { detail, headings, bindColumnResize, onSelect = () => {}, onSelectWorking = () => {}, onCompare } = {}) {
    const rows = [];
    const byId = new Map();
    let sourceCommits = [];
    let selected = 0;
    let workingCount = 0;
    let workingSelected = false;
    let lanes = 1;
    let complete = true;
    let badges = new Map();
    let badgeLabels = new Map();
    let headOid;
    let headBranch;
    let detailId;
    let display = historyDisplay();
    const resized = new Map();
    const dashboard = headings && container.closest('#dashboard');
    const canResize = () => dashboard?.hasAttribute('data-git-expanded');
    const headerHeight = () => headings?.offsetHeight ?? 0;
    const visibleHeight = () => Math.max(0, container.clientHeight - headerHeight());
    const columnWidth = key => resized.get(key) ?? display.columns[key].width;
    const laneWidth = () => lanes * LANE_WIDTH + LANE_CENTER;
    function resizeBounds(key) {
        if (key === 'graph') return [laneWidth(), Math.max(480, laneWidth())];
        if (key === 'description') return [100, 720];
        return [48, 480];
    }
    const namespace = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(namespace, 'svg');
    const canvas = document.createElement('div');
    canvas.className = 'git-history-canvas';
    canvas.style.setProperty('--git-history-row-height', `${ROW_HEIGHT}px`);
    svg.setAttribute('aria-hidden', 'true');
    container.classList.add('git-history-viewport');
    const options = detail ? document.createElement('div') : container;
    options.setAttribute('role', 'listbox');
    options.setAttribute('aria-label', 'Commit history');
    options.tabIndex = 0;
    container.append(canvas);
    canvas.append(svg);
    if (detail) canvas.append(options, detail);
    const headingRow = headings ? document.createElement('div') : undefined;
    if (headingRow) {
        headingRow.className = 'git-history-column-labels';
        headings.append(headingRow);
    }
    let columnsChanged = false;
    if (dashboard) new MutationObserver(() => {
        if (canResize()) return;
        resized.clear();
        for (const [key, column] of Object.entries(historyColumns)) resized.set(key, column.width);
        columnsChanged = true;
        scheduleRender();
    }).observe(dashboard, { attributes: true, attributeFilter: ['data-git-expanded'] });

    let measuredGraphHeading;
    let previousLaneWidth;
    const headingSizes = headingRow && new ResizeObserver(entries => {
        for (const { target, borderBoxSize: [{ inlineSize }] } of entries) {
            const width = Math.round(inlineSize);
            if (target.dataset.column === 'graph') measuredGraphHeading = width;
            updateHeadingSize(target, width);
        }
    });

    function updateHeadingSize(cell, width) {
        const handle = cell.querySelector('.git-history-column-handle');
        if (!handle) return;
        const [min, max] = resizeBounds(cell.dataset.column);
        handle.setAttribute('aria-valuenow', String(width));
        handle.setAttribute('aria-valuemin', String(Math.min(min, width)));
        handle.setAttribute('aria-valuemax', String(Math.max(max, width)));
        handle.setAttribute('aria-valuetext', `${width} pixels`);
    }

    function renderHeadings() {
        if (!headingRow) return;
        headingSizes.disconnect();
        measuredGraphHeading = undefined;
        const entries = [['graph', 'Graph'], ['description', 'Description'],
            ...Object.entries(historyColumns).filter(([key]) => display.columns[key].visible).map(([key, column]) => [key, column.label])];
        headingRow.replaceChildren(...entries.map(([key, label]) => {
            const cell = document.createElement('div');
            cell.dataset.column = key;
            const text = document.createElement('span');
            text.textContent = label;
            cell.append(text);
            if (display.columns[key]) {
                cell.className = 'git-history-column';
                cell.style.setProperty('--column-width', `var(--git-history-${key}-width)`);
            }
            if (dashboard && bindColumnResize) {
                const handle = document.createElement('div');
                handle.className = 'git-history-column-handle';
                handle.setAttribute('role', 'separator');
                handle.setAttribute('aria-orientation', 'vertical');
                handle.setAttribute('aria-label', `Resize ${label} column`);
                handle.tabIndex = 0;
                bindColumnResize(handle, delta => {
                    const width = cell.getBoundingClientRect().width;
                    const [min, max] = resizeBounds(key);
                    const next = Math.max(min, Math.min(max, Math.round(width + delta)));
                    if (next === width) return 0;
                    resized.set(key, next);
                    layoutColumns();
                    return cell.getBoundingClientRect().width - width;
                }, canResize);
                cell.append(handle);
                headingSizes.observe(cell, { box: 'border-box' });
            }
            return cell;
        }));
    }
    renderHeadings();
    let renderFrame;
    let renderedRange;
    const rowOptions = new Map();
    const positions = [];
    const scheduleRender = () => {
        if (renderFrame !== undefined) return;
        renderFrame = requestAnimationFrame(() => {
            renderFrame = undefined;
            render(true);
        });
    };
    container.addEventListener('scroll', scheduleRender);
    new ResizeObserver(scheduleRender).observe(container);
    if (detail) new ResizeObserver(([entry]) => {
        render(true, Math.round(entry.borderBoxSize[0].blockSize));
    }).observe(detail, { box: 'border-box' });
    function compareOnActivate(row, target) {
        const compare = event => {
            if (!(event.ctrlKey || event.metaKey) || !onCompare?.(target)) return;
            event.preventDefault();
            event.stopImmediatePropagation();
        };
        row.addEventListener('click', compare);
        row.addEventListener('keydown', event => {
            if (!event.repeat && ['Enter', ' '].includes(event.key)) compare(event);
        });
    }
    function geometry(detailHeight) {
        const offset = workingCount ? 1 : 0;
        const owner = byId.get(detailId);
        const boundary = owner ? (owner.index + offset + 1) * ROW_HEIGHT : Infinity;
        const gap = owner ? (detailHeight ?? detail.offsetHeight) : 0;
        return {
            offset, boundary, gap,
            y: value => value < boundary ? value : value + gap,
            logical: value => value < boundary ? value : Math.max(boundary, value - gap)
        };
    }
    container.addEventListener('keydown', event => {
        if (detail?.contains(event.target) || headings?.contains(event.target)) return;
        if ((!rows.length && !workingCount) || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const offset = workingCount ? 1 : 0;
        const position = workingSelected ? 0 : selected + offset;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length + offset - 1
            : Math.max(0, Math.min(rows.length + offset - 1, position + (event.key === 'ArrowDown' ? 1 : -1)));
        workingSelected = Boolean(offset && next === 0);
        if (!workingSelected) selected = next - offset;
        render();
        if (workingSelected) onSelectWorking();
        else onSelect(rows[selected]);
        const top = geometry().y(next * ROW_HEIGHT);
        if (top < container.scrollTop) container.scrollTop = top;
        if (top + ROW_HEIGHT > container.scrollTop + visibleHeight()) {
            container.scrollTop = top + ROW_HEIGHT - visibleHeight();
        }
        render(true);
        options.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
    });
    function render(reuseMountedRows = false, detailHeight) {
        const layout = geometry(detailHeight);
        const { offset, boundary, gap, logical } = layout;
        const { scrollTop, clientWidth } = container;
        const first = Math.max(0, Math.floor(logical(scrollTop) / ROW_HEIGHT) - OVERSCAN_ROWS);
        const end = Math.min(rows.length + offset, first + MAX_RENDERED_ROWS,
            Math.ceil(logical(scrollTop + visibleHeight()) / ROW_HEIGHT) + OVERSCAN_ROWS);
        if (reuseMountedRows && renderedRange && offset === renderedRange.offset
            && first >= renderedRange.first && end <= renderedRange.end) {
            if (columnsChanged || clientWidth !== renderedRange.clientWidth) layoutColumns(clientWidth);
            if (boundary !== renderedRange.boundary || gap !== renderedRange.gap) {
                updateCanvasSize(layout);
                for (const update of positions) update(layout);
            }
            if (detailId !== renderedRange.detailId || detail?.inert !== renderedRange.inert) {
                for (const [index, row] of rowOptions) syncRowState(row, index);
            }
            Object.assign(renderedRange, { clientWidth, boundary, gap, detailId, inert: detail?.inert });
            return;
        }
        renderedRange = { offset, first, end, boundary, gap, clientWidth, detailId, inert: detail?.inert };
        const hadFocus = options.contains(document.activeElement);
        rowOptions.clear();
        positions.length = 0;
        canvas.querySelectorAll('.git-history-row').forEach(row => row.remove());
        svg.replaceChildren();
        layoutColumns(clientWidth);
        updateCanvasSize(layout);
        renderRows({ first, end, layout, rowHost: detail ? options : canvas, hadFocus });
    }

    function updateCanvasSize({ offset, boundary, gap }) {
        if (detail && Number.isFinite(boundary)) detail.style.top = `${boundary}px`;
        canvas.style.height = `${(rows.length + offset) * ROW_HEIGHT + gap}px`;
        svg.setAttribute('height', String((rows.length + offset) * ROW_HEIGHT + gap));
    }

    function layoutColumns(viewportWidth = container.clientWidth) {
        columnsChanged = false;
        // Include the label inset in the one-lane gap after the final branch.
        const labelInset = 6;
        const minimumGraphWidth = laneWidth();
        const graphColumnWidth = Math.max(minimumGraphWidth, resized.get('graph') ?? 0);
        const graphWidth = graphColumnWidth - labelInset;
        canvas.style.setProperty('--git-graph-width', `${graphWidth}px`);
        canvas.style.setProperty('--git-history-label-inset', `${labelInset}px`);
        let extraWidth = 0;
        for (const [key, column] of Object.entries(display.columns)) {
            const width = columnWidth(key);
            container.style.setProperty(`--git-history-${key}-width`, `${width}px`);
            if (column.visible) extraWidth += width + 6;
        }
        const descriptionWidth = resized.get('description');
        container.style.setProperty('--git-history-description', descriptionWidth === undefined ? '1 1 0px' : `0 0 ${descriptionWidth}px`);
        const canvasWidth = Math.max(viewportWidth,
            graphColumnWidth + (descriptionWidth ?? ROW_LABEL_WIDTH - 72) + extraWidth + 12);
        canvas.style.setProperty('--git-history-viewport-width', `${viewportWidth}px`);
        canvas.style.minWidth = `${canvasWidth}px`;
        svg.setAttribute('width', String(graphWidth));
        if (headingRow) {
            headingRow.style.setProperty('--git-heading-graph-width', `${graphColumnWidth}px`);
            headings.style.inlineSize = `${canvasWidth}px`;
            if (minimumGraphWidth !== previousLaneWidth && measuredGraphHeading !== undefined) {
                updateHeadingSize(headingRow.firstElementChild, measuredGraphHeading);
            }
            previousLaneWidth = minimumGraphWidth;
        }
    }

    function syncRowState(row, index) {
        const active = !workingSelected && index === selected;
        row.setAttribute('aria-selected', String(active));
        row.tabIndex = active ? 0 : -1;
        if (detail) row.setAttribute('aria-expanded', String(rows[index].id === detailId && !detail.inert));
    }

    function renderRows({ first, end, layout, rowHost, hadFocus }) {
        const { offset } = layout;
        const trackPosition = (read, write) => {
            let previous;
            const update = geometry => {
                const next = read(geometry);
                if (next === previous) return;
                previous = next;
                write(next);
            };
            update(layout);
            if (detail) positions.push(update);
        };
        if (workingCount) {
            const head = byId.get(headOid);
            const x = (head?.lane ?? 0) * LANE_WIDTH + LANE_CENTER;
            if (head) {
                const edge = document.createElementNS(namespace, 'path');
                edge.dataset.workingHead = head.id;
                trackPosition(({ y }) => `M${x},${ROW_CENTER} L${x},${y((head.index + 1) * ROW_HEIGHT + ROW_CENTER)}`,
                    value => edge.setAttribute('d', value));
                edge.classList.add('git-history-working-edge');
                svg.append(edge);
            }
            if (first === 0) {
                const circle = document.createElementNS(namespace, 'circle');
                circle.setAttribute('cx', String(x));
                circle.setAttribute('cy', String(ROW_CENTER));
                circle.setAttribute('r', '4');
                circle.classList.add('git-history-working-marker');
                svg.append(circle);
                const row = document.createElement('button');
                row.className = 'git-history-row';
                row.type = 'button';
                row.dataset.workingChanges = '';
                row.textContent = `Uncommitted Changes (${workingCount})`;
                row.setAttribute('aria-label', row.textContent);
                row.setAttribute('role', 'option');
                row.setAttribute('aria-selected', String(workingSelected));
                row.setAttribute('aria-posinset', '1');
                row.setAttribute('aria-setsize', complete ? String(rows.length + 1) : '-1');
                row.tabIndex = workingSelected ? 0 : -1;
                compareOnActivate(row, 'working');
                row.addEventListener('click', () => {
                    workingSelected = true;
                    render();
                    onSelectWorking();
                });
                row.style.top = '0';
                row.style.left = '0';
                rowHost.append(row);
            }
        }
        for (let index = 0; index < rows.length; index++) {
            const commit = rows[index];
            const x = commit.lane * LANE_WIDTH + LANE_CENTER;
            const baseY = (index + offset) * ROW_HEIGHT + ROW_CENTER;
            for (const parent of commit.parents) {
                const target = byId.get(parent.id);
                if (parent.unloaded) {
                    if (index + offset < first || index + offset >= end) continue;
                    const stub = document.createElementNS(namespace, 'path');
                    stub.dataset.from = commit.id;
                    stub.dataset.to = parent.id;
                    stub.classList.add('git-history-continuation');
                    stub.style.setProperty('--git-lane-hue', laneHue(parent.colorLane));
                    trackPosition(({ y }) => {
                        const center = y(baseY);
                        return `M${x},${center} C${x},${center + ROW_CENTER * 0.6} ${x + LANE_CENTER},${center + ROW_CENTER * 0.4} ${x + LANE_CENTER},${center + ROW_CENTER}`;
                    }, value => stub.setAttribute('d', value));
                    svg.append(stub);
                    continue;
                }
                const baseEnd = target ? (target.index + offset) * ROW_HEIGHT + ROW_CENTER
                    : (rows.length + offset) * ROW_HEIGHT + ROW_CENTER;
                if (baseY > end * ROW_HEIGHT || baseEnd < first * ROW_HEIGHT) continue;
                const parentX = (target?.lane ?? parent.lane) * LANE_WIDTH + LANE_CENTER;
                const edge = document.createElementNS(namespace, 'path');
                edge.dataset.from = commit.id;
                edge.dataset.to = parent.id;
                edge.style.setProperty('--git-lane-hue', commit.stash ? stashHue : laneHue(parent.colorLane));
                trackPosition(({ y, boundary, gap }) => {
                    const center = y(baseY);
                    const endY = y(baseEnd);
                    if (x === parentX) return `M${x},${center} L${parentX},${endY}`;
                    const start = parent.joins ? Math.max(baseY, baseEnd - ROW_HEIGHT) : baseY;
                    const finish = Math.min(baseEnd, start + ROW_HEIGHT);
                    const startY = y(start) + (start < boundary && finish >= boundary ? gap : 0);
                    const finishY = y(finish);
                    const bend = (finishY - startY) * 0.75;
                    return `M${x},${center} L${x},${startY} C${x},${startY + bend} ${parentX},${finishY - bend} ${parentX},${finishY} L${parentX},${endY}`;
                }, value => edge.setAttribute('d', value));
                if (!target) edge.classList.add('git-history-continuation');
                svg.append(edge);
            }
            if (index + offset < first || index + offset >= end) continue;
            const circle = document.createElementNS(namespace, 'circle');
            circle.dataset.vertex = commit.id;
            circle.setAttribute('cx', String(x));
            trackPosition(({ y }) => y(baseY), value => circle.setAttribute('cy', String(value)));
            circle.setAttribute('r', '4');
            if (commit.id === headOid && !workingCount) circle.classList.add('git-history-head');
            if (commit.stash) circle.classList.add('git-history-stash-marker');
            circle.style.setProperty('--git-lane-hue', commit.stash ? stashHue : laneHue(commit.lane));
            svg.append(circle);
            if (commit.stash) {
                const dot = document.createElementNS(namespace, 'circle');
                dot.classList.add('git-history-stash-dot');
                dot.setAttribute('cx', String(x));
                trackPosition(({ y }) => y(baseY), value => dot.setAttribute('cy', String(value)));
                dot.setAttribute('r', '1.5');
                dot.style.setProperty('--git-lane-hue', stashHue);
                svg.append(dot);
            }
            const row = document.createElement('button');
            row.className = 'git-history-row';
            row.type = 'button';
            row.dataset.commit = commit.id;
            row.style.setProperty('--git-lane-hue', commit.stash ? stashHue : laneHue(commit.lane));
            const names = badges.get(commit.id) ?? [];
            const subject = document.createElement('span');
            subject.className = 'git-history-subject';
            subject.textContent = commit.subject || '(no subject)';
            const descriptionCell = document.createElement('span');
            descriptionCell.className = 'git-history-description';
            if (commit.id === headOid) {
                const marker = document.createElement('span');
                marker.className = 'git-history-head-marker';
                marker.setAttribute('aria-hidden', 'true');
                marker.title = headBranch ? `The branch "${headBranch}" is currently checked out at this commit`
                    : 'This commit is currently checked out';
                descriptionCell.append(marker);
            }
            for (const ref of names) {
                const badge = document.createElement('span');
                badge.className = 'git-history-ref';
                if (ref.stash) badge.dataset.gitStash = ref.stash;
                if (ref.stash || ref.branch || ref.tag) {
                    const icon = document.createElement('span');
                    icon.className = 'git-history-ref-icon';
                    icon.setAttribute('aria-hidden', 'true');
                    const glyph = document.createElementNS(namespace, 'svg');
                    glyph.setAttribute('viewBox', '0 0 16 16');
                    glyph.setAttribute('focusable', 'false');
                    if (ref.branch) {
                        badge.classList.add('git-history-ref-branch');
                        if (ref.current) badge.classList.add('git-history-ref-current');
                        glyph.classList.add('git-branch-icon');
                        const use = document.createElementNS(namespace, 'use');
                        use.setAttribute('href', '#git-branch-icon');
                        glyph.append(use);
                    } else {
                        if (ref.tag) badge.classList.add('git-history-ref-tag');
                        const path = document.createElementNS(namespace, 'path');
                        path.setAttribute('d', ref.tag
                            ? 'M2.5 2.5h5l6 6-5 5-6-6z M5 4.5a.5.5 0 1 0 0 1 .5.5 0 1 0 0-1z'
                            : 'M2 5h12v7H2z M2 8h4l1 2h2l1-2h4');
                        glyph.append(path);
                    }
                    icon.append(glyph);
                    badge.append(icon);
                }
                if (ref.actionRef) badge.dataset.gitRef = ref.actionRef;
                const text = document.createElement('span');
                text.className = 'git-history-ref-name';
                text.textContent = ref.display;
                badge.append(text);
                if (ref.remote) {
                    const remote = document.createElement('span');
                    remote.className = 'git-history-ref-remote';
                    remote.dataset.gitRef = ref.remoteRef;
                    remote.textContent = ref.remote;
                    badge.append(remote);
                }
                descriptionCell.append(badge);
            }
            descriptionCell.append(subject);
            row.append(descriptionCell);
            const dateLabel = commit.date?.slice(0, 16).replace('T', ' ');
            for (const [key, value] of Object.entries({ date: dateLabel, author: commit.author, hash: commit.id.slice(0, 8) })) {
                const { visible } = display.columns[key];
                if (!visible) continue;
                const column = document.createElement('span');
                column.className = `git-history-column git-history-${key}`;
                column.style.setProperty('--column-width', `var(--git-history-${key}-width)`);
                column.textContent = value ?? '';
                row.append(column);
            }
            row.setAttribute('role', 'option');
            const labels = badgeLabels.get(commit.id) ?? '';
            row.setAttribute('aria-label', `${commit.subject || '(no subject)'} (${commit.id})${labels ? `; ${labels}` : ''}`);
            const description = [
                display.columns.date.visible && dateLabel && `Date: ${dateLabel}`,
                display.columns.author.visible && commit.author && `Author: ${commit.author}`
            ].filter(Boolean).join('; ');
            if (description) row.setAttribute('aria-description', description);
            row.title = `${commit.subject}\n${commit.id}\n${commit.author ?? ''} ${commit.date ?? ''}\n${labels}`;
            syncRowState(row, index);
            rowOptions.set(index, row);
            if (detail) {
                row.setAttribute('aria-controls', detail.id);
            }
            row.setAttribute('aria-posinset', String(index + offset + 1));
            row.setAttribute('aria-setsize', complete ? String(rows.length + offset) : '-1');
            compareOnActivate(row, commit.id);
            row.addEventListener('click', event => {
                if (container.hasAttribute('data-branch-actions') && event.target.closest('[data-git-ref]')
                    && !event.ctrlKey && !event.metaKey) return;
                const previous = selected;
                const workingRow = workingSelected && rowHost.querySelector('[data-working-changes]');
                workingSelected = false;
                selected = index;
                if (workingRow) {
                    workingRow.setAttribute('aria-selected', 'false');
                    workingRow.tabIndex = -1;
                }
                const previousRow = rowOptions.get(previous);
                if (previousRow && previous !== index) syncRowState(previousRow, previous);
                syncRowState(row, index);
                row.focus({ preventScroll: true });
                onSelect(commit, { activate: true });
            });
            trackPosition(({ y }) => y((index + offset) * ROW_HEIGHT), value => { row.style.top = `${value}px`; });
            row.style.left = '0';
            rowHost.append(row);
        }
        if (hadFocus) {
            const active = container.querySelector('[aria-selected="true"]');
            (active ?? options).focus({ preventScroll: true });
        }
    }
    function preflightCommits(commits, replacing = false) {
        const incoming = new Set();
        for (const commit of commits) {
            if ((!replacing && byId.has(commit.id)) || incoming.has(commit.id)) {
                throw new Error('Duplicate commit in history page. Reload history.');
            }
            incoming.add(commit.id);
        }
    }

    function rebuildLayout() {
        const layout = layoutHistoryRows(sourceCommits, headOid, branchHeads);
        rows.length = 0;
        byId.clear();
        for (const row of layout.rows) {
            rows.push(row);
            byId.set(row.id, row);
        }
        lanes = layout.lanes;
    }

    function appendCommits(commits) {
        for (const commit of commits) sourceCommits.push(commit);
        rebuildLayout();
    }

    function resetData() {
        sourceCommits = [];
        rows.length = 0;
        byId.clear();
        selected = 0;
        workingSelected = false;
        lanes = 1;
    }

    let branchHeads = [];
    function setMetadata({ refs = [], stashes = [], head, complete: done = true, branchHeads: scopedBranchHeads } = {}) {
        complete = done;
        headOid = head?.oid;
        headBranch = head?.branch;
        branchHeads = scopedBranchHeads ?? Array.from(new Set(refs
            .filter(ref => !ref.symbolicTarget && /^refs\/(?:heads|remotes)\//.test(ref.name))
            .map(ref => ref.oid).filter(Boolean)));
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
            const tag = ref.name.startsWith('refs/tags/');
            const current = Boolean(head?.branch && ref.oid === head.oid
                && ref.name === `refs/heads/${head.branch}`);
            const display = branch || tag ? ref.name.replace(/^refs\/(heads|remotes|tags)\//, '') : label;
            const combined = ref.name.startsWith('refs/heads/') && groupedRemotes.has(ref.upstream)
                && refsByName.get(ref.upstream)?.oid === ref.oid;
            const remoteName = combined ? ref.upstream.slice('refs/remotes/'.length) : '';
            const remote = combined ? remoteName === `${ref.upstreamRemote}/${display}` ? ref.upstreamRemote : remoteName : undefined;
            const accessible = `${label}${combined ? `, remotes/${remoteName}` : ''}${current ? `, HEAD: ${head.branch}` : ''}`;
            add(ref.oid, { label: accessible, display, branch, tag, current, remote,
                actionRef: (branch || tag) && !ref.symbolicTarget ? ref.name : undefined,
                remoteRef: combined ? ref.upstream : undefined });
        }
        for (const stash of stashes) {
            add(stash.oid, { label: stash.name, display: stash.name, stash: stash.name });
        }
        if (head?.oid && (!head.branch || !(badges.get(head.oid) ?? []).some(ref => ref.current))) {
            const label = head.branch ? `HEAD: ${head.branch}` : 'HEAD (detached)';
            add(head.oid, { label, display: label, current: true });
        }
        badgeLabels = new Map(Array.from(badges, ([id, refs]) => [id, refs.map(ref => ref.label).join(', ')]));
    }

    function setWorkingChanges(count) {
        if (count === workingCount) return false;
        const oldOffset = workingCount ? ROW_HEIGHT : 0;
        workingCount = count;
        if (!count) workingSelected = false;
        if (container.scrollTop > 0) container.scrollTop += (count ? ROW_HEIGHT : 0) - oldOffset;
        return true;
    }

    function setSelection(id) {
        const row = byId.get(id);
        if (!row) return false;
        selected = row.index;
        workingSelected = false;
        return true;
    }

    function setWorkingSelection() {
        if (!workingCount) return false;
        workingSelected = true;
        return true;
    }

    function applyUpdate({ reset = false, metadata, append, select, selectWorking = false, workingChanges } = {}) {
        if (append) preflightCommits(append, reset);
        if (reset) resetData();
        if (metadata !== undefined) setMetadata(metadata);
        if (append) appendCommits(append);
        else if (metadata !== undefined && sourceCommits.length) rebuildLayout();
        if (workingChanges !== undefined) setWorkingChanges(workingChanges);
        if (select !== undefined) setSelection(select);
        else if (selectWorking) setWorkingSelection();
        render();
        return graph;
    }

    const graph = {
        update: applyUpdate,
        setDisplay(value) {
            for (const key of Object.keys(historyColumns)) {
                if (value.columns[key].width !== display.columns[key].width) resized.delete(key);
            }
            display = value;
            renderHeadings();
            canvas.toggleAttribute('data-hide-lines', !display.lines);
            render();
        },
        *commits() { yield* rows; },
        showDetail(id) {
            if (!detail || id === detailId) return;
            detailId = id;
            detail.hidden = !id;
            render(true);
        },
        revealSelection({ revealDetail = false } = {}) {
            if (!workingSelected && rows[selected]) {
                const { offset, y } = geometry();
                const top = y((selected + offset) * ROW_HEIGHT);
                if (top < container.scrollTop || (revealDetail && top > container.scrollTop + visibleHeight() / 2)) {
                    container.scrollTop = top;
                } else if (top + ROW_HEIGHT > container.scrollTop + visibleHeight()) {
                    container.scrollTop = top + ROW_HEIGHT - visibleHeight();
                }
                render(true);
            }
        },
        focusSelection(optionsForReveal) {
            graph.revealSelection(optionsForReveal);
            (options.querySelector('[aria-selected="true"]') ?? options).focus({ preventScroll: true });
        },
        append(commits) {
            preflightCommits(commits);
            appendCommits(commits);
            render();
        },
        reset() {
            resetData();
            render();
        },
        metadata(value) {
            setMetadata(value);
            if (sourceCommits.length) rebuildLayout();
            render();
        },
        select(id, { notify = false } = {}) {
            if (!setSelection(id)) return false;
            render();
            if (notify) onSelect(rows[selected]);
            return true;
        },
        workingChanges(count) {
            if (!setWorkingChanges(count)) return;
            render();
        },
        selectWorking() {
            if (!setWorkingSelection()) return false;
            render();
            return true;
        },
        get isWorkingSelected() { return workingSelected; },
        hasCommit(id) { return byId.has(id); },
        commitSubject(id) { return byId.get(id)?.subject; },
        commitParents(id) { return byId.get(id)?.parents.map(parent => parent.id) ?? []; },
        get selectedId() { return workingSelected ? undefined : rows[selected]?.id; },
        get size() { return rows.length; }
    };
    return graph;
}
