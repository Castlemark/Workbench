import { hasStepDelivery } from './step-state.mjs';
import { blockerText, isDoneStatus, ticketLabel, ticketStatuses, wayfinderResearchIncomplete } from './insights.mjs';
import { documentHref } from './markdown.mjs';
import { createMotionVisibilityObserver, motionAllowed } from './motion.mjs';

const width = 148;
const height = 82;
const columnGap = 48;
const rowGap = 52;
const workflowLoopClearance = 52;
const arrowheadInset = 8;
const arrowShaftClearance = 10;
const arrowheadRefX = 4;
const arrowheadTipX = 10.75;
const ticketRowHeight = 30;
const ticketListHeight = 180;
const sessionHeadHeight = 54;
const sessionWidth = 252;
const svgNamespace = 'http://www.w3.org/2000/svg';

export function documentLink(ticket) {
    const link = document.createElement('a');
    link.textContent = ticket.title;
    link.href = documentHref(ticket.source);
    link.rel = 'noopener noreferrer';
    return link;
}

export function graphLinkReplacement(link) {
    const graph = link.closest('.workflow-graph');
    const workId = graph?.dataset.workId;
    const step = link.closest('[data-artifact-step]')?.dataset.artifactStep;
    const href = link.getAttribute('href');
    if (!workId || !step || !href) return null;
    const selector = `.workflow-graph[data-work-id="${CSS.escape(workId)}"] [data-artifact-step="${CSS.escape(step)}"] a[href="${CSS.escape(href)}"]`;
    return () => graph.ownerDocument.querySelector(selector);
}

export function implementationStepFor(work) {
    const implementationSteps = ['implement', 'implement-spec'];
    if (!work) {
        return undefined;
    }
    return implementationSteps.includes(work.currentStepId) ? work.currentStepId
        : [...(work.inferredHistory ?? []), ...work.history].findLast(entry => implementationSteps.includes(entry.stepId))?.stepId;
}

export function ticketStepFor(work) {
    if (work?.workflow === 'wayfinder' && work.currentStepId === 'chart' && work.project?.tickets.length) return 'chart';
    const selected = implementationStepFor(work);
    if (!work) {
        return undefined;
    }
    const tickets = work.project?.tickets ?? [];
    const started = selected && (
        [...(work.inferredHistory ?? []), ...work.history].some(entry => entry.stepId === selected)
        || (work.currentStepId === selected && hasStepDelivery(work.status))
        || tickets.some(ticket => isDoneStatus(ticket.status) || ['in-progress', 'claimed'].includes(ticket.status))
    );
    return started ? selected : tickets.length ? 'tickets' : undefined;
}

function svgElement(tag, attributes) {
    const node = document.createElementNS(svgNamespace, tag);
    for (const [key, value] of Object.entries(attributes)) {
        node.setAttribute(key, value);
    }
    return node;
}

const ticketStatePaths = {
    ready: 'M 12 7 A 5 5 0 1 1 2 7 A 5 5 0 1 1 12 7 Z',
    active: 'M 7 2 A 5 5 0 1 1 2 7',
    blocked: 'M 12 7 A 5 5 0 1 1 2 7 A 5 5 0 1 1 12 7 Z M 4 7 H 10',
    failed: 'M 7 2 L 12 12 H 2 Z M 7 5 V 8 M 7 10 V 10.5',
    done: 'M 2.5 7 L 5.5 10 L 11.5 4',
    dropped: 'M 3.5 3.5 L 10.5 10.5 M 10.5 3.5 L 3.5 10.5'
};

function paintTicketStatus(status, state, label) {
    const icon = svgElement('svg', { viewBox: '0 0 14 14', 'aria-hidden': 'true' });
    icon.append(svgElement('path', { d: ticketStatePaths[state] }));
    status.dataset.ticketState = state;
    status.replaceChildren(icon, label);
}

function reachable(workflow, start) {
    const reached = new Set();
    const pending = [start];
    while (pending.length) {
        const id = pending.pop();
        if (id === null || reached.has(id)) {
            continue;
        }
        reached.add(id);
        pending.push(...workflow.edges.filter(edge => edge.from === id).map(edge => edge.to));
    }
    return reached;
}

function connectorPath(waypoints, cornerLimit = 20) {
    const [targetX, targetY] = waypoints.at(-1);
    const [beforeX, beforeY] = waypoints.at(-2);
    // End the shaft inside the marker's base, leaving room for its tip before the node.
    const points = waypoints.with(-1, [
        targetX + Math.sign(beforeX - targetX) * arrowheadInset,
        targetY + Math.sign(beforeY - targetY) * arrowheadInset
    ]);
    const commands = [`M ${points[0].join(' ')}`];
    for (let index = 1; index < points.length - 1; index++) {
        const [x, y] = points[index];
        const [beforeX, beforeY] = points[index - 1];
        const [afterX, afterY] = points[index + 1];
        const remaining = Math.hypot(afterX - x, afterY - y);
        const radius = Math.max(0, Math.min(cornerLimit, Math.hypot(beforeX - x, beforeY - y) / 2,
            remaining / 2, index === points.length - 2 ? remaining - arrowShaftClearance : Infinity));
        commands.push(`L ${x + Math.sign(beforeX - x) * radius} ${y + Math.sign(beforeY - y) * radius}`,
            `Q ${x} ${y} ${x + Math.sign(afterX - x) * radius} ${y + Math.sign(afterY - y) * radius}`);
    }
    return [...commands, `L ${points.at(-1).join(' ')}`].join(' ');
}

function route(from, to, self, bottom) {
    const right = from.x + from.width;
    const sourceX = from.x + from.width / 2;
    const targetX = to.x + to.width / 2;
    if (self) {
        const top = from.top ?? from.y;
        return {
            points: [[sourceX, top], [sourceX, top - 28], [right + 26, top - 28],
                [right + 26, from.y + 28], [right, from.y + 28]],
            x: sourceX, y: top - 38, style: 'repeat'
        };
    }
    if (from.column === to.column) {
        const targetRight = to.x + to.width;
        const channel = Math.max(right, targetRight) + 24;
        const sourceY = from.y + height / 2;
        const targetY = to.y + height / 2;
        return {
            points: [[right, sourceY], [channel, sourceY], [channel, targetY], [targetRight, targetY]],
            x: channel, y: (sourceY + targetY) / 2, style: 'repeat'
        };
    }
    if (to.x < from.x) {
        return {
            points: [[sourceX, from.y + from.height], [sourceX, bottom], [targetX, bottom], [targetX, to.y + to.height]],
            x: (sourceX + targetX) / 2, y: bottom - 10, style: 'repeat'
        };
    }
    // Fan out from separate ports so differently colored paths don't cover each other at forks or merges.
    const direction = Math.sign(to.y - from.y);
    const portOffset = direction * 24;
    const sourceY = from.y + height / 2 + portOffset;
    const targetY = to.y + height / 2 - portOffset;
    const bentForward = direction !== 0 && to.x > right;
    const shaftEnd = to.x - arrowheadInset;
    const tip = shaftEnd + arrowheadTipX - arrowheadRefX;
    const channel = bentForward ? (right + tip) / 2 : to.x - 30 - direction * 14;
    // Both bends must use the same radius, even though the incoming shaft stops short of the tip.
    const cornerLimit = bentForward ? Math.min(20, (shaftEnd - channel) / 2, shaftEnd - channel - arrowShaftClearance) : undefined;
    const adjacentBend = direction !== 0 && to.column - from.column === 1;
    const lower = direction > 0 ? to : from;
    return {
        points: direction ? [[right, sourceY], [channel, sourceY], [channel, targetY], [to.x, targetY]]
            : [[right, sourceY], [to.x, targetY]],
        cornerLimit,
        x: (right + to.x) / 2,
        y: adjacentBend ? (lower.top ?? lower.y) - rowGap / 2 + 3
            : direction ? sourceY - 12 : Math.max(from.y + from.height, to.y + to.height) + 24,
        style: direction > 0 ? 'descending' : 'forward'
    };
}

function routeAroundCards(line, from, to, positions, graphWidth, graphHeight, routed) {
    const segments = routed.flatMap(points => points.slice(1).map((point, index) => [points[index], point]));
    const segmentCosts = new Map();
    const crossings = points => points.slice(1).reduce((count, point, index) =>
        count + segments.filter(([a, b]) => crosses(points[index], point, a, b)).length, 0);
    const overlaps = points => points.slice(1).reduce((total, point, index) =>
        total + segments.reduce((sum, [a, b]) => sum + segmentOverlap(points[index], point, a, b), 0), 0);
    const length = points => points.slice(1).reduce((total, point, index) =>
        total + Math.abs(point[0] - points[index][0]) + Math.abs(point[1] - points[index][1]), 0);
    let best = routeCandidate(line, from, to, positions, graphWidth, graphHeight, routed, segments, segmentCosts);
    let bestCrossings = crossings(best.points);
    let bestOverlap = overlaps(best.points);
    let bestLength = length(best.points);
    if ((!bestCrossings && bestOverlap <= 2) || from === to || to.column <= from.column) return best;

    const side = (card, name, offset = 0) => name === 'left' ? [card.x, card.y + height / 2 + offset]
        : name === 'right' ? [card.x + card.width, card.y + height / 2 + offset]
            : [card.x + card.width / 2 + offset, name === 'bottom' ? card.y + card.height : card.top ?? card.y];
    const outward = (point, card) => point[0] === card.x ? [-1, 0]
        : point[0] === card.x + card.width ? [1, 0]
            : point[1] === card.y + card.height ? [0, 1] : [0, -1];
    const alternatives = [
        ['bottom', 'bottom', 0], ['bottom', 'bottom', 12], ['bottom', 'bottom', -12],
        ['right', 'left', 0], ['right', 'bottom', 0], ['bottom', 'left', 0],
        ['top', 'top', 0], ['right', 'top', 0], ['top', 'left', 0],
        ['left', 'right', 0], ['left', 'bottom', 0], ['left', 'top', 0],
        ['right', 'right', 0], ['bottom', 'top', 0], ['top', 'bottom', 0], ['top', 'right', 0]
    ];
    for (const [sourceSide, targetSide, offset] of alternatives) {
        const start = side(from, sourceSide);
        const end = side(to, targetSide, offset);
        const sourceDirection = outward(start, from);
        const targetDirection = outward(end, to);
        const first = [start[0] + sourceDirection[0] * 20, start[1] + sourceDirection[1] * 20];
        const last = [end[0] + targetDirection[0] * 20, end[1] + targetDirection[1] * 20];
        const candidateLine = { ...line, points: [start, first, last, end] };
        const candidate = routeCandidate(candidateLine, from, to, positions, graphWidth, graphHeight, routed, segments, segmentCosts, true);
        if (!candidate) continue;
        const count = crossings(candidate.points);
        const shared = overlaps(candidate.points);
        const distance = length(candidate.points);
        if (shared < bestOverlap || (shared === bestOverlap && (count < bestCrossings
            || (count === bestCrossings && distance < bestLength)))) {
            best = candidate;
            bestCrossings = count;
            bestOverlap = shared;
            bestLength = distance;
            if (!count && !shared) return best;
        }
    }
    return best;
}

function segmentOverlap(a, b, c, d) {
    const axis = a[0] === b[0] && c[0] === d[0] && a[0] === c[0] ? 1
        : a[1] === b[1] && c[1] === d[1] && a[1] === c[1] ? 0 : -1;
    return axis < 0 ? 0 : Math.max(0, Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis]))
        - Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis])));
}

function crosses(a, b, c, d, includeEnds = false) {
    const pair = a[1] === b[1] && c[0] === d[0] ? [a, b, c, d]
        : a[0] === b[0] && c[1] === d[1] ? [c, d, a, b] : null;
    if (!pair) return false;
    const [h1, h2, v1, v2] = pair;
    const within = (value, first, second) => includeEnds
        ? value >= Math.min(first, second) && value <= Math.max(first, second)
        : value > Math.min(first, second) && value < Math.max(first, second);
    return within(v1[0], h1[0], h2[0]) && within(h1[1], v1[1], v2[1]);
}

function routeCandidate(line, from, to, positions, graphWidth, graphHeight, routed, segments, segmentCosts, force = false) {
    const clearance = 6;
    const boxes = [...positions.values()].map(point => ({
        left: point.x - clearance, right: point.x + point.width + clearance,
        top: (point.top ?? point.y) - clearance, bottom: point.y + point.height + clearance,
        point
    }));
    const intersects = (a, b, box) => a[0] === b[0]
        ? a[0] > box.left && a[0] < box.right && Math.max(a[1], b[1]) > box.top && Math.min(a[1], b[1]) < box.bottom
        : a[1] > box.top && a[1] < box.bottom && Math.max(a[0], b[0]) > box.left && Math.min(a[0], b[0]) < box.right;
    const blocked = (a, b, obstacles) => obstacles.some(box => intersects(a, b, box));
    const others = boxes.filter(box => box.point !== from && box.point !== to);
    const samePort = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 10;
    if (!force && !routed.some(points => samePort(line.points[0], points[0]) || samePort(line.points.at(-1), points.at(-1)))
        && !line.points.slice(1).some((point, index) => blocked(line.points[index], point, others)
        || segments.some(([a, b]) => segmentOverlap(line.points[index], point, a, b) > 2
            || crosses(line.points[index], point, a, b)))) {
        return { ...line, d: connectorPath(line.points, line.cornerLimit) };
    }

    if (!force && line.points.length === 2 && line.points[0][1] === line.points[1][1]) {
        for (const offset of [0, -12, 12, -24, 24, -32, 32]) {
            const start = [line.points[0][0], line.points[0][1] + offset];
            const end = [line.points[1][0], line.points[1][1] + offset];
            if (start[1] < from.y + 10 || start[1] > from.y + height - 10
                || end[1] < to.y + 10 || end[1] > to.y + height - 10) continue;
            if (routed.some(points => samePort(start, points[0]) || samePort(end, points.at(-1)))
                || blocked(start, end, others) || segments.some(([a, b]) => segmentOverlap(start, end, a, b) > 2
                    || crosses(start, end, a, b))) continue;
            const points = [start, end];
            return { ...line, points, d: connectorPath(points, line.cornerLimit) };
        }
    }

    const port = (point, toward, card, used) => {
        const axis = point[0] === toward[0] ? 0 : 1;
        const minimum = axis === 0 ? card.x + 10 : card.y + 10;
        const maximum = axis === 0 ? card.x + card.width - 10 : card.y + height - 10;
        for (const offset of [0, -12, 12, -24, 24, -32, 32]) {
            const candidate = [...point];
            candidate[axis] += offset;
            if (candidate[axis] < minimum || candidate[axis] > maximum) continue;
            if (used.every(other => Math.hypot(candidate[0] - other[0], candidate[1] - other[1]) >= 10)) return candidate;
        }
        return point;
    };
    const start = port(line.points[0], line.points[1], from, routed.map(points => points[0]));
    const end = port(line.points.at(-1), line.points.at(-2), to, routed.map(points => points.at(-1)));
    const next = line.points[1];
    const previous = line.points.at(-2);
    const anchorDistance = force ? arrowheadInset + arrowShaftClearance + 2 : arrowheadInset + arrowShaftClearance + 6;
    const anchor = (point, original, toward) => original[0] === toward[0]
        ? [point[0], point[1] + Math.sign(toward[1] - original[1]) * anchorDistance]
        : [point[0] + Math.sign(toward[0] - original[0]) * anchorDistance, point[1]];
    let first = anchor(start, line.points[0], next);
    const last = anchor(end, line.points.at(-1), previous);
    if (force && ([...first, ...last].some((value, index) =>
        value < clearance || value > (index % 2 ? graphHeight : graphWidth) - clearance)
        || blocked(start, first, others) || blocked(last, end, others)
        || boxes.some(box => [first, last].some(([x, y]) =>
            x > box.left && x < box.right && y > box.top && y < box.bottom)))) return null;
    const bottomWaypoint = line.style === 'repeat' && line.points.length === 4 && next[0] === first[0]
        && next[1] > first[1] && !blocked(first, next, boxes);
    if (bottomWaypoint) first = next;
    const coordinates = (axis, limit) => [...new Set([
        first[axis], last[axis], clearance, limit - clearance,
        ...boxes.flatMap(box => axis === 0 ? [box.left, box.right] : [box.top, box.bottom]),
        ...line.points.map(point => point[axis])
    ].filter(value => value >= 0 && value <= limit))].sort((a, b) => a - b);
    const xs = coordinates(0, graphWidth);
    const ys = coordinates(1, graphHeight);
    const key = (x, y, direction) => `${x},${y},${direction}`;
    const distance = (x, y) => Math.abs(xs[x] - last[0]) + Math.abs(ys[y] - last[1]);
    const initial = { x: xs.indexOf(first[0]), y: ys.indexOf(first[1]), direction: '', cost: 0,
        priority: Math.abs(first[0] - last[0]) + Math.abs(first[1] - last[1]) };
    const queue = [initial];
    const push = state => {
        let index = queue.length;
        queue.push(state);
        while (index > 0) {
            const parent = Math.floor((index - 1) / 2);
            if (queue[parent].priority <= state.priority) break;
            queue[index] = queue[parent];
            index = parent;
        }
        queue[index] = state;
    };
    const pop = () => {
        const first = queue[0];
        const last = queue.pop();
        if (queue.length) {
            let index = 0;
            while (index * 2 + 1 < queue.length) {
                let child = index * 2 + 1;
                if (child + 1 < queue.length && queue[child + 1].priority < queue[child].priority) child++;
                if (queue[child].priority >= last.priority) break;
                queue[index] = queue[child];
                index = child;
            }
            queue[index] = last;
        }
        return first;
    };
    const best = new Map([[key(initial.x, initial.y, ''), initial]]);
    let result;
    while (queue.length) {
        const current = pop();
        if (best.get(key(current.x, current.y, current.direction)) !== current) continue;
        if (xs[current.x] === last[0] && ys[current.y] === last[1]) {
            const previous = current.previous && [xs[current.previous.x], ys[current.previous.y]];
            if (!previous || (last[0] - previous[0]) * (end[0] - last[0])
                + (last[1] - previous[1]) * (end[1] - last[1]) >= 0) {
                result = current;
                break;
            }
        }
        for (const [dx, dy, direction] of [[-1, 0, 'h-'], [1, 0, 'h+'], [0, -1, 'v-'], [0, 1, 'v+']]) {
            if (current.direction && current.direction[0] === direction[0] && current.direction !== direction) continue;
            const x = current.x + dx;
            const y = current.y + dy;
            if (x < 0 || x >= xs.length || y < 0 || y >= ys.length) continue;
            const a = [xs[current.x], ys[current.y]];
            const b = [xs[x], ys[y]];
            const segmentKey = dx < 0 || dy < 0 ? `${b},${a}` : `${a},${b}`;
            let segmentCost = segmentCosts.get(segmentKey);
            if (segmentCost === undefined) {
                segmentCost = blocked(a, b, boxes) ? Infinity
                    : Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1])
                        + segments.reduce((sum, [c, d]) => sum + segmentOverlap(a, b, c, d) * 20
                            + (crosses(a, b, c, d, true) ? 250 : 0), 0);
                segmentCosts.set(segmentKey, segmentCost);
            }
            if (!Number.isFinite(segmentCost)) continue;
            const cost = current.cost + segmentCost + (current.direction && current.direction[0] !== direction[0] ? 12 : 0);
            const id = key(x, y, direction);
            if (best.has(id) && best.get(id).cost <= cost) continue;
            const state = { x, y, direction, cost, priority: cost + distance(x, y), previous: current };
            best.set(id, state);
            push(state);
        }
    }
    if (!result) {
        if (force) return null;
        throw new Error(`Unable to route graph connector from ${start.join(',')} to ${end.join(',')} around cards.`);
    }
    const middle = [];
    for (let state = result; state; state = state.previous) middle.push([xs[state.x], ys[state.y]]);
    const points = [start, ...middle.reverse(), end].filter((point, index, all) =>
        index === 0 || point[0] !== all[index - 1][0] || point[1] !== all[index - 1][1]);
    const simplified = points.filter((point, index) => {
        const before = points[index - 1];
        const after = points[index + 1];
        return !before || !after || !((before[0] === point[0] && point[0] === after[0])
            || (before[1] === point[1] && point[1] === after[1]));
    });
    const horizontal = simplified.slice(1).map((point, index) => [simplified[index], point])
        .filter(([a, b]) => a[1] === b[1]).sort(([a, b], [c, d]) =>
            (bottomWaypoint ? c[1] - a[1] : 0) || Math.abs(d[0] - c[0]) - Math.abs(b[0] - a[0]))[0];
    return {
        ...line, points: simplified, d: connectorPath(simplified, 4),
        ...(horizontal ? { x: (horizontal[0][0] + horizontal[1][0]) / 2, y: horizontal[0][1] - 10 } : {})
    };
}

function svgText(className, x, y, text) {
    const node = svgElement('text', { class: className, x, y });
    node.textContent = text;
    return node;
}

// A logo-styled pickaxe and rock whose animation shows the session's state.
export function pickaxe(state) {
    const icon = svgElement('svg', { class: 'pickaxe', viewBox: '0 0 40 32', width: 40, height: 32, 'aria-hidden': 'true' });
    if (state) icon.dataset.motion = state;
    const rockShape = 'M 19 31 L 22 22 L 29 18 L 37 21 L 39 31 Z';
    const rock = svgElement('g', { class: 'pickaxe-rock' });
    rock.append(
        svgElement('path', { class: 'pickaxe-rock-shape', d: rockShape }),
        svgElement('path', { class: 'pickaxe-rock-facet', d: 'M 22 22 L 29 31 L 29 18 M 29 31 L 37 21' })
    );
    icon.append(rock, svgElement('path', { class: 'pickaxe-shine', d: rockShape, pathLength: 60 }));
    const sparks = svgElement('g', { class: 'pickaxe-sparks' });
    for (const [x, y] of [[24, 14], [29, 11], [20, 20]]) {
        sparks.append(svgElement('circle', { cx: x, cy: y, r: 1.3 }));
    }
    // The curved head sits perpendicular to the handle, as in the logo.
    const tool = svgElement('g', { class: 'pickaxe-tool' });
    tool.append(
        svgElement('path', { class: 'pickaxe-head', d: 'M 10.5 6.8 C 14.8 5.9 23 11.4 23.8 15.7' }),
        svgElement('path', { class: 'pickaxe-handle', d: 'M 6 28 L 18 10' })
    );
    const bubble = svgElement('g', { class: 'pickaxe-bubble' });
    bubble.append(
        svgElement('path', { d: 'M 27 -8 H 38 Q 41 -8 41 -5 V 1 Q 41 4 38 4 H 32 L 28 8 L 29 4 Q 24 4 24 1 V -5 Q 24 -8 27 -8 Z' }),
        svgText('pickaxe-bubble-mark', 32.5, 1.5, '?')
    );
    const sleep = svgElement('g', { class: 'pickaxe-sleep' });
    sleep.append(...Array.from({ length: 3 }, () => svgText('pickaxe-z', 31, 15, 'z')));
    const pause = svgElement('g', { class: 'pickaxe-pause' });
    pause.append(
        svgElement('circle', { cx: 35, cy: 9, r: 5.5 }),
        svgElement('rect', { x: 32.8, y: 6.5, width: 1.6, height: 5, rx: 0.5 }),
        svgElement('rect', { x: 35.6, y: 6.5, width: 1.6, height: 5, rx: 0.5 })
    );
    const dots = svgElement('g', { class: 'pickaxe-dots' });
    dots.append(...[23, 29, 35].map(x => svgElement('circle', { cx: x, cy: 11, r: 1.8 })));
    const stop = svgElement('g', { class: 'pickaxe-stop' });
    stop.append(
        svgElement('circle', { cx: 35, cy: 9, r: 5.5 }),
        svgElement('rect', { x: 32.5, y: 6.5, width: 5, height: 5, rx: 1 })
    );
    const lock = svgElement('g', { class: 'pickaxe-lock' });
    lock.append(
        svgElement('rect', { x: 30, y: 8, width: 10, height: 7, rx: 1.5 }),
        svgElement('path', { d: 'M 32 8 V 6 A 3 3 0 0 1 38 6 V 8' })
    );
    icon.append(sparks, tool, bubble, sleep, pause, stop, lock, dots);
    return icon;
}

const activityText = {
    busy: 'Working…',
    waiting: 'Needs your input in the chat',
    idle: 'Agent finished its turn. Open the chat to review and complete the step.',
    stopped: 'Turn stopped. Open the chat to continue.',
    offline: 'Session paused. Open the chat to resume it.',
    loading: 'Checking the agent session…'
};

// Updates the active step's session box in place so polling never re-renders the chart.
export function paintSessionActivity(root, activity) {
    for (const head of root.querySelectorAll('.session-head[data-session-id]')) {
        const info = activity?.[head.dataset.sessionId];
        // Until the first activity poll returns, the session's state is unknown rather than paused.
        const state = info?.status ?? (activity || !head.dataset.sessionId ? 'offline' : 'loading');
        head.dataset.state = state;
        head.querySelector('.pickaxe').dataset.motion = state;
        const summary = head.querySelector('.session-summary');
        summary.textContent = info?.summary ?? (head.dataset.sessionId ? activityText[state] : 'No agent session was recorded. Check the step below before retrying.');
        summary.title = summary.textContent;
        head.querySelector('.session-state').textContent = { busy: 'Agent working', waiting: 'Waiting on you', idle: 'Idle', stopped: 'Stopped', offline: 'Paused', loading: 'Connecting' }[state];
    }
}

function layoutGraph(nodes, { headed, nodeWidth, extraHeight, verticalGap = rowGap, topPadding = 64, bottomPadding = 80 }) {
    const columns = [];
    const rows = [];
    // The session box's header sits above its step, so that row is pushed down to keep step buttons aligned.
    const rowPads = [];
    for (const step of nodes) {
        columns[step.column] = Math.max(columns[step.column] ?? width, nodeWidth(step));
        rows[step.row] = Math.max(rows[step.row] ?? height, height + extraHeight(step));
        if (headed(step)) {
            rowPads[step.row] = sessionHeadHeight;
        }
    }
    const rowTop = row => topPadding + Array.from({ length: row }, (_, index) => (rows[index] ?? height) + (rowPads[index] ?? 0) + verticalGap)
        .reduce((sum, size) => sum + size, 0);
    // `top` includes the session header so edge labels above the session box stay clear of it.
    const positions = new Map(nodes.map(step => [step.id, {
        x: 20 + Array.from({ length: step.column }, (_, index) => (columns[index] ?? width) + columnGap).reduce((sum, size) => sum + size, 0),
        y: rowTop(step.row) + (rowPads[step.row] ?? 0),
        top: rowTop(step.row) + (rowPads[step.row] ?? 0) - (headed(step) ? sessionHeadHeight : 0),
        width: nodeWidth(step),
        height: height + extraHeight(step), column: step.column
    }]));
    const graphWidth = Math.max(...[...positions.values()].map(point => point.x + point.width)) + 32;
    const graphHeight = Math.max(...[...positions.values()].map(point => point.y + point.height)) + bottomPadding;
    return { positions, graphWidth, graphHeight };
}

export function graphRenderKey(workflow, work) {
    const { closed, status, currentStepId, sessionId, history, inferredHistory, pendingOutcome, project } = work;
    return JSON.stringify([workflow, closed, status, currentStepId, sessionId, history, inferredHistory, pendingOutcome?.inferred, project?.source, project?.tickets]);
}

export function projectGraph(workflow, work) {
    const nodes = [...workflow.steps, { id: '$complete', ...workflow.end }];
    const open = Boolean(work && !work.closed);
    const sessionStepId = open && hasStepDelivery(work.status) ? work.currentStepId : null;
    const outgoing = open ? workflow.edges.filter(edge => edge.from === work.currentStepId
        && !(workflow.id === 'wayfinder' && edge.to === null
            && (work.pendingOutcome?.inferred || wayfinderResearchIncomplete(work.wayfinderResearch)
                || (work.trackerFolder || work.project ? !work.project?.wayfinderRouteClear : work.currentStepId !== 'chart')))) : [];
    const ready = open && work.status === 'ready' && work.currentStepId != null;
    const previousStepId = ready
        ? [...(work.inferredHistory ?? []), ...work.history].findLast(entry => entry.nextStepId === work.currentStepId)?.stepId
        : undefined;
    const choices = new Map(open && work.status === 'choosing'
        ? outgoing.map(edge => [edge.to ?? '$complete', edge.label])
        : []);
    // Steps that can be started next get the same header as a live session, with guidance instead of activity.
    const upNext = new Map(open && work.status === 'ready' ? [[work.currentStepId, {
        kind: 'next', state: 'Up next', summary: 'Start this step to open its chat.'
    }]] : [...choices].filter(([stepId]) => stepId !== '$complete').map(([stepId, label]) => [stepId, { kind: 'choose', state: 'Pick a path', summary: `${label ?? 'Next'}: choose this step to continue.` }]));
    const headed = step => step.id === sessionStepId || upNext.has(step.id);
    const tickets = work?.project?.tickets ?? [];
    const ticketHost = ticketStepFor(work);
    const specSource = work?.project?.source.endsWith('/spec.md') ? work.project.source : undefined;
    const showsTickets = step => step.id === ticketHost;
    const showsSpec = step => step.id === 'spec' && Boolean(specSource);
    const ticketHeight = 28 + Math.min(tickets.length * ticketRowHeight, ticketListHeight);
    const extraHeight = step => showsTickets(step) ? ticketHeight : showsSpec(step) ? 34 : 0;
    const nodeWidth = step => Math.max(showsTickets(step) ? 230 : width, headed(step) ? sessionWidth : 0);
    const { positions, graphWidth, graphHeight } = layoutGraph(nodes, { headed, nodeWidth, extraHeight });
    const skipped = new Set();
    if (work) {
        const chosen = reachable(workflow, work.currentStepId);
        for (const entry of [...work.history, ...(work.inferredHistory ?? [])]) chosen.add(entry.stepId);
        for (const step of workflow.steps) {
            if (!chosen.has(step.id)) skipped.add(step.id);
        }
    }
    const routed = [];
    const edges = workflow.edges.map(edge => {
        const to = edge.to ?? '$complete';
        const source = positions.get(edge.from);
        const target = positions.get(to);
        let loopBottom;
        if (target.x < source.x) {
            const left = target.x + target.width / 2;
            const right = source.x + source.width / 2;
            loopBottom = Math.max(...[...positions.values()]
                .filter(point => point.x <= right && point.x + point.width >= left)
                .map(point => point.y + point.height)) + workflowLoopClearance;
        }
        const line = routeAroundCards(route(source, target, edge.from === edge.to, loopBottom),
            source, target, positions, graphWidth, graphHeight, routed);
        routed.push(line.points);
        const taken = work?.history.some(entry => entry.stepId === edge.from && entry.nextStepId === edge.to);
        const style = taken ? 'taken' : skipped.has(edge.from) || skipped.has(edge.to) ? 'skipped' : line.style;
        const flow = previousStepId
            ? edge.from === previousStepId && edge.to === work.currentStepId
            : edge.from === work?.currentStepId && choices.has(to);
        return { ...edge, to, line, style, flow };
    });
    const steps = workflow.steps.map(step => {
        const count = work?.history.filter(entry => entry.stepId === step.id).length ?? 0;
        const inferred = work?.inferredHistory?.some(entry => entry.stepId === step.id);
        const current = !work?.closed && work?.currentStepId === step.id;
        const done = !current && (count > 0 || inferred);
        const notChosen = skipped.has(step.id);
        const status = !work ? 'Not started' : current ? work.pendingOutcome?.inferred ? 'From artifacts' : work.status
            : count ? `Completed (${count})` : inferred ? 'From artifacts' : work.closed ? 'Closed' : notChosen ? 'Not chosen' : 'Locked';
        return {
            step, point: positions.get(step.id), headed: headed(step), next: upNext.get(step.id),
            count, current, done, notChosen, status,
            action: choices.has(step.id) ? 'choose' : !current || choices.size > 0 ? null
                : work.status === 'ready' ? 'start' : work.sessionId ? 'resume' : null,
            choice: choices.get(step.id) ?? 'Next',
            artifact: showsTickets(step) ? 'tickets' : showsSpec(step) ? 'spec' : null
        };
    });
    return {
        graphWidth, graphHeight, edges, steps, tickets, specSource, choosing: choices.size > 0,
        current: positions.get(work?.currentStepId),
        end: { point: positions.get('$complete'), choice: choices.has('$complete') ? choices.get('$complete') ?? 'complete' : null,
            done: !work?.closed && work?.currentStepId === null }
    };
}

let graphSequence = 0;
function graphCanvas({ graphWidth, graphHeight, edges }, accessibleName, onChoose) {
    const viewport = document.createElement('div');
    viewport.className = 'graph-viewport';
    viewport.tabIndex = 0;
    viewport.setAttribute('role', 'group');
    viewport.setAttribute('aria-label', accessibleName);
    const graph = document.createElement('div');
    graph.className = 'workflow-graph';
    graph.style.setProperty('--step-width', `${width}px`);
    graph.style.setProperty('--step-height', `${height}px`);
    graph.style.setProperty('--ticket-row-height', `${ticketRowHeight}px`);
    graph.style.setProperty('--session-head-height', `${sessionHeadHeight}px`);
    graph.style.width = `${graphWidth}px`;
    graph.style.height = `${graphHeight}px`;
    const svg = svgElement('svg', { width: graphWidth, height: graphHeight, 'aria-hidden': 'true', class: 'graph-edges' });
    const defs = svgElement('defs', {});
    const graphId = ++graphSequence;
    const markerId = style => `workbench-graph-${graphId}-${style}-arrow`;
    for (const style of ['forward', 'descending', 'repeat', 'taken', 'skipped']) {
        const marker = svgElement('marker', {
            id: markerId(style), class: `graph-arrow ${style}`, viewBox: '0 0 12 12', refX: arrowheadRefX, refY: 6,
            markerWidth: 12, markerHeight: 12, markerUnits: 'userSpaceOnUse', orient: 'auto'
        });
        marker.append(svgElement('path', {
            d: `M 2 2.5 Q 2 0.75 3.5 1.65 L 10 5.2 Q ${2 * arrowheadTipX - 10} 6 10 6.8 L 3.5 10.35 Q 2 11.25 2 9.5 Z`
        }));
        defs.append(marker);
    }
    svg.append(defs);
    for (const { from, to, label: caption, line, style, flow } of edges) {
        const group = svgElement('g', {
            class: `graph-edge ${style}`,
            'data-from': from, 'data-to': to
        });
        group.append(svgElement('path', { d: line.d, 'marker-end': `url(#${markerId(style)})` }));
        if (onChoose && flow) {
            group.append(svgElement('path', { d: line.d, class: 'graph-transition-flow' }));
        }
        if (caption) {
            const label = svgElement('text', { x: line.x, y: line.y, 'text-anchor': 'middle' });
            const words = caption.split(' ');
            const lines = [''];
            for (const word of words) {
                if (`${lines.at(-1)} ${word}`.trim().length > 15) {
                    lines.push(word);
                } else {
                    lines[lines.length - 1] = `${lines.at(-1)} ${word}`.trim();
                }
            }
            for (const [index, text] of lines.entries()) {
                const span = svgElement('tspan', { x: line.x, dy: index === 0 ? -(lines.length - 1) * 12 : 12 });
                span.textContent = text;
                label.append(span);
            }
            group.append(label);
        }
        svg.append(group);
    }
    graph.append(svg);
    return { viewport, graph };
}

export function ticketLayout(tickets) {
    const numbers = new Map(tickets.filter(ticket => Number.isInteger(ticket.number)).map(ticket => [ticket.number, ticket.source]));
    const pending = new Map(tickets.map(ticket => [ticket.source, (ticket.blockedBy ?? []).map(number => numbers.get(number)).filter(Boolean)]));
    const columns = new Map();
    while (pending.size) {
        const ready = [...pending].filter(([, blockers]) => blockers.every(blocker => columns.has(blocker)));
        if (!ready.length) {
            // Cycles still need visible nodes and links; do not treat them as ready to implement.
            const column = Math.max(-1, ...columns.values()) + 1;
            for (const id of pending.keys()) columns.set(id, column);
            break;
        }
        for (const [id, blockers] of ready) {
            columns.set(id, Math.max(-1, ...blockers.map(blocker => columns.get(blocker))) + 1);
            pending.delete(id);
        }
    }
    const rows = new Map();
    const nodes = tickets.map(({ source: id }) => {
        const column = columns.get(id);
        const row = rows.get(column) ?? 0;
        rows.set(column, row + 1);
        return { id, column, row };
    });
    const routingPadding = tickets.some(ticket => (ticket.blockedBy ?? []).some(number => numbers.has(number))) ? 36 : 16;
    const layout = layoutGraph(nodes, {
        headed: () => false, nodeWidth: () => 190, extraHeight: () => 0,
        verticalGap: rowGap / 2, topPadding: routingPadding, bottomPadding: routingPadding
    });
    const connections = tickets.flatMap(({ source: to, blockedBy = [] }) => blockedBy.flatMap(number => {
        const from = numbers.get(number);
        return from ? [{ from, to }] : [];
    }));
    const routed = [];
    const edges = [...connections].sort((left, right) =>
        Math.abs(columns.get(left.to) - columns.get(left.from)) - Math.abs(columns.get(right.to) - columns.get(right.from)))
        .map(({ from, to }) => {
        const a = layout.positions.get(from);
        const b = layout.positions.get(to);
        const right = a.x + a.width;
        const start = a.y + height / 2;
        const end = b.y + height / 2 + (from === to ? 22 : 0);
        const routedLine = a.column === b.column ? {
            points: [[right, start], [right + 24, start], [right + 24, end], [right, end]], style: 'repeat'
        } : route(a, b, false, layout.graphHeight - 8);
        const line = routeAroundCards(routedLine, a, b, layout.positions, layout.graphWidth, layout.graphHeight, routed);
        routed.push(line.points);
        return { from, to, line, style: line.style };
    });
    return { ...layout, edges };
}

export function createTicketGraph(panel, attachPreview, openSession) {
    const count = panel.querySelector('summary span');
    let structure;
    let frame;
    let viewport;
    let stopMotion;
    const nodes = new Map();
    return (tickets, live = false) => {
        panel.hidden = !tickets.length;
        const summary = `Tickets (${tickets.length})`;
        if (count.textContent !== summary) count.textContent = summary;
        const key = JSON.stringify(tickets.map(ticket => [ticket.source, ticket.number, ticket.blockedBy]));
        if (key !== structure) {
            structure = key;
            const scroll = [viewport?.scrollLeft ?? 0, viewport?.scrollTop ?? 0];
            stopMotion?.();
            stopMotion = undefined;
            frame?.remove();
            nodes.clear();
            if (!tickets.length) {
                frame = undefined;
                viewport = undefined;
                return;
            }
            const model = ticketLayout(tickets);
            const canvas = graphCanvas(model, 'Ticket dependencies; scroll to inspect all tickets');
            viewport = canvas.viewport;
            viewport.classList.add('ticket-graph-viewport');
            viewport.append(canvas.graph);
            const edgeNodes = [...canvas.graph.querySelectorAll('.graph-edge')];
            let hovered;
            let focused;
            const highlight = source => {
                canvas.graph.classList.toggle('has-ticket-highlight', Boolean(source));
                for (const edge of edgeNodes) {
                    edge.classList.toggle('ticket-edge-highlight', Boolean(source)
                        && (edge.dataset.from === source || edge.dataset.to === source));
                }
            };
            for (const ticket of tickets) {
                const { source } = ticket;
                const point = model.positions.get(source);
                const node = document.createElement('div');
                node.className = 'step graph-node ticket-graph-node';
                node.dataset.ticketSource = source;
                Object.assign(node.style, { left: `${point.x}px`, top: `${point.y}px`, width: `${point.width}px` });
                const link = documentLink(ticket);
                link.dataset.noDocumentPreview = '';
                const status = document.createElement('small');
                status.className = 'ticket-state';
                const worktree = document.createElement('small');
                const sessionButton = document.createElement('button');
                sessionButton.type = 'button';
                sessionButton.className = 'quiet ticket-session-button';
                sessionButton.textContent = 'Chat';
                sessionButton.hidden = true;
                sessionButton.onclick = () => openSession?.(sessionButton.dataset.sessionId);
                node.append(link, status, worktree, sessionButton);
                canvas.graph.append(node);
                node.addEventListener('pointerenter', event => {
                    if (event.pointerType === 'touch') return;
                    hovered = source;
                    highlight(source);
                });
                node.addEventListener('pointerleave', event => {
                    if (event.pointerType === 'touch') return;
                    hovered = undefined;
                    highlight(focused);
                });
                node.addEventListener('focusin', () => {
                    focused = source;
                    highlight(source);
                });
                node.addEventListener('focusout', event => {
                    if (node.contains(event.relatedTarget)) return;
                    focused = undefined;
                    highlight(hovered);
                });
                attachPreview(source, node);
                nodes.set(source, { node, link, status, worktree, sessionButton });
            }
            frame = document.createElement('div');
            frame.className = 'ticket-graph-frame';
            frame.append(viewport);
            panel.append(frame);
            stopMotion = observeWorkflowMotion(viewport);
            viewport.scrollTo(...scroll);
        }
        for (const { ticket, status: state, waitingOn } of ticketStatuses(tickets)) {
            const { node, link, status, worktree, sessionButton } = nodes.get(ticket.source);
            const previous = node.dataset.state;
            if (previous !== state) {
                node.dataset.state = state;
                node.classList.toggle('current', state === 'active');
                node.classList.toggle('done', state === 'done' || state === 'dropped');
                node.classList.toggle('locked', !['active', 'done', 'dropped'].includes(state));
                paintTicketStatus(status, state, { ready: 'To do', blocked: 'To do (blocked)', active: 'Doing', failed: 'Failed / interrupted', done: 'Done', dropped: 'Closed' }[state]);
                if (live && panel.open && previous && motionAllowed()) {
                    node.animate([{ opacity: .55 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
                }
            }
            const title = `${Number.isInteger(ticket.number) ? `${ticketLabel(ticket.number)} ` : ''}${ticket.title}`;
            if (link.title !== title) link.textContent = link.title = title;
            status.title = state === 'blocked' ? blockerText({ ...ticket, waitingOn }) : ticket.status;
            const location = ticket.parallelActivity
                ? `Decision agent: ${ticket.parallelActivity.status}${ticket.parallelActivity.error ? ` — ${ticket.parallelActivity.error}` : ''}`
                : ticket.worktree ? `Worktree: ${ticket.worktree}` : 'Worktree: Not recorded';
            if (worktree.title !== location) worktree.textContent = worktree.title = location;
            sessionButton.hidden = !ticket.parallelActivity?.sessionId || !openSession;
            sessionButton.dataset.sessionId = ticket.parallelActivity?.sessionId ?? '';
            sessionButton.setAttribute('aria-label', `Open decision chat: ${title}`);
        }
    };
}

export function observeWorkflowMotion(viewport) {
    const targets = viewport.querySelectorAll('.session-node, .step.candidate, .graph-end.candidate, .graph-transition-flow, .ticket-state');
    if (!targets.length) return undefined;
    const observer = createMotionVisibilityObserver({ margin: '24px' });
    for (const target of targets) observer.observe(target);
    return () => observer.disconnect();
}

export function renderGraph(workflow, work, { onStart, onResume, onChoose, activity, center = true } = {}) {
    const model = projectGraph(workflow, work);
    const { steps, tickets, specSource, choosing, current: currentPoint, end: endNode } = model;
    const { viewport, graph } = graphCanvas(model, `${workflow.title} workflow chart; scroll horizontally to inspect branches and loops`, onChoose);
    if (work) graph.dataset.workId = work.id;
    const place = ({ headed, next, point }, element) => {
        if (!headed) {
            graph.append(element);
            return;
        }
        const box = document.createElement('div');
        box.className = 'graph-node session-node';
        box.style.left = `${point.x}px`;
        box.style.top = `${point.y - sessionHeadHeight}px`;
        box.style.width = `${point.width}px`;
        box.style.height = `${point.height + sessionHeadHeight}px`;
        const head = document.createElement('div');
        head.className = 'session-head';
        if (next) {
            head.dataset.state = next.kind;
        } else {
            head.dataset.sessionId = work.sessionId ?? '';
        }
        head.setAttribute('role', 'status');
        const state = document.createElement('span');
        state.className = 'session-state';
        state.textContent = next?.state ?? '';
        const summary = document.createElement('p');
        summary.className = 'session-summary';
        summary.textContent = next?.summary ?? '';
        summary.title = summary.textContent;
        head.append(state, summary, pickaxe(head.dataset.state));
        element.classList.remove('graph-node');
        element.style.left = '';
        element.style.top = '';
        element.style.width = '';
        element.style.height = '';
        element.classList.add('session-body');
        box.append(head, element);
        // The header acts as part of the step button for pointer users; keyboard focus stays on the button itself.
        const stepButton = element.matches('button.step') ? element : element.querySelector('button.step');
        if (stepButton && !stepButton.disabled) {
            box.classList.add('clickable');
            head.addEventListener('click', () => stepButton.click());
        }
        paintSessionActivity(box, activity);
        graph.append(box);
    };
    for (const model of steps) {
        const { step, point, count, current, done, notChosen, status, action, choice, artifact } = model;
        const button = document.createElement('button');
        button.className = `step graph-node ${current ? 'current' : done ? 'done' : 'locked'}${notChosen ? ' skipped' : ''}`;
        button.type = 'button';
        button.dataset.stepId = step.id;
        const candidate = action === 'choose' && Boolean(onChoose);
        const activate = candidate ? onChoose : action === 'resume' ? onResume : action === 'start' ? onStart : undefined;
        button.disabled = !activate;
        if (candidate) {
            button.classList.add('candidate');
        }
        if (current && choosing && !candidate) {
            button.classList.replace('current', 'done');
        }
        button.style.left = `${point.x}px`;
        button.style.top = `${point.y}px`;
        button.setAttribute('aria-label', `${step.title}: ${status}. Skill: ${step.skill}`);
        if (current) {
            button.setAttribute('aria-current', 'step');
        }
        for (const [tag, text, className] of [
            ['span', candidate ? `Choose: ${choice}`
                : current && choosing ? work.pendingOutcome?.inferred ? 'From artifacts / pick next' : 'Completed / pick next'
                : current ? `Current step${count ? ` / run ${count + 1}` : ''}` : status, 'pill'],
            ['strong', step.title, ''], ['small', `/${step.skill}`, '']
        ]) {
            const child = document.createElement(tag);
            child.textContent = text;
            child.className = className;
            if ((done || (current && choosing && !candidate)) && className === 'pill') {
                const check = document.createElement('span');
                check.className = 'step-check';
                check.textContent = '\u2713';
                check.setAttribute('aria-hidden', 'true');
                child.prepend(check);
            }
            button.append(child);
        }
        if (candidate) {
            button.setAttribute('aria-label', `Choose ${step.title} as the next step (${choice === 'Next' ? 'next' : choice}). Skill: ${step.skill}`);
        }
        if (activate) button.onclick = () => activate(step);
        if (artifact) {
            const node = document.createElement('div');
            node.className = `graph-node artifact-node ${artifact === 'tickets' ? 'ticket-node' : 'spec-node'}`;
            node.dataset.artifactStep = step.id;
            node.style.left = `${point.x}px`;
            node.style.top = `${point.y}px`;
            node.style.width = `${point.width}px`;
            node.style.height = `${point.height}px`;
            button.classList.remove('graph-node');
            button.style.left = '';
            button.style.top = '';
            node.append(button);
            if (artifact === 'spec') {
                const link = documentLink({ title: 'Open spec', source: specSource });
                link.className = 'spec-link';
                node.append(link);
                place(model, node);
                continue;
            }
            const summary = document.createElement('p');
            summary.className = 'ticket-summary';
            summary.textContent = !tickets.length ? 'No linked tickets yet'
                : step.id === 'tickets' ? `${tickets.length} ${tickets.length === 1 ? 'ticket' : 'tickets'} created`
                : tickets.some(ticket => ticket.wayfinder)
                    ? `${ticketStatuses(tickets).filter(entry => entry.status === 'done').length}/${tickets.length} done / ${ticketStatuses(tickets).filter(entry => entry.status === 'dropped').length} closed`
                    : `${tickets.filter(ticket => isDoneStatus(ticket.status)).length}/${tickets.length} done / ${tickets.filter(ticket => ticket.status === "won't do").length} won't do`;
            node.append(summary);
            if (tickets.length) {
                const list = document.createElement('ul');
                list.className = 'node-tickets';
                list.style.maxHeight = `${Math.min(tickets.length * ticketRowHeight, ticketListHeight)}px`;
                list.setAttribute('aria-label', `${step.title} ticket status`);
                for (const { ticket, status: state, waitingOn } of ticketStatuses(tickets)) {
                    const item = document.createElement('li');
                    item.dataset.source = ticket.source;
                    item.className = state === 'done' ? 'ticket-done' : state === 'dropped' ? 'ticket-closed' : '';
                    const status = document.createElement('span');
                    status.className = 'ticket-state';
                    paintTicketStatus(status, state, ticket.status);
                    if (state === 'blocked') status.title = blockerText({ ...ticket, waitingOn });
                    item.append(documentLink(ticket), status);
                    list.append(item);
                }
                node.append(list);
            }
            place(model, node);
        } else {
            place(model, button);
        }
    }
    const endChoice = endNode.choice !== null && Boolean(onChoose);
    const end = document.createElement(endChoice ? 'button' : 'div');
    const endPoint = endNode.point;
    end.className = `graph-node graph-end${endNode.done ? ' done' : ''}${endChoice ? ' candidate' : ''}`;
    end.style.left = `${endPoint.x}px`;
    end.style.top = `${endPoint.y}px`;
    end.textContent = work?.closed ? (work.workflow === 'wayfinder' ? 'Workflow abandoned' : 'Workflow closed')
        : endChoice ? `Finish: ${endNode.choice}` : 'Workflow complete';
    if (endChoice) {
        end.type = 'button';
        end.onclick = () => onChoose(null);
    }
    graph.append(end);
    viewport.append(graph);
    if (center && currentPoint) {
        requestAnimationFrame(() => {
            viewport.scrollLeft = Math.max(0, currentPoint.x - (viewport.clientWidth - currentPoint.width) / 2);
        });
    }
    return viewport;
}
