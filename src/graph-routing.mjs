export const height = 82;
export const rowGap = 52;
const arrowheadInset = 8;
const arrowShaftClearance = 10;
const connectorSeparation = 12;
export const arrowheadRefX = 4;
export const arrowheadTipX = 10.75;

export function segmentIntersectsBox(a, b, box) {
    return a[0] === b[0]
        ? a[0] > box.left && a[0] < box.right && Math.max(a[1], b[1]) > box.top && Math.min(a[1], b[1]) < box.bottom
        : a[1] > box.top && a[1] < box.bottom && Math.max(a[0], b[0]) > box.left && Math.min(a[0], b[0]) < box.right;
}

export function routeIntersectsBox(line, box) {
    const points = line.points;
    if (points.slice(1).some((point, index) => segmentIntersectsBox(points[index], point, box))) return true;
    for (let index = 1; index < points.length - 1; index++) {
        const [x, y] = points[index];
        const [beforeX, beforeY] = points[index - 1];
        const [afterX, afterY] = points[index + 1];
        const radius = Math.min(line.cornerLimit ?? 20, Math.hypot(beforeX - x, beforeY - y) / 2,
            Math.hypot(afterX - x, afterY - y) / 2);
        const x1 = x + Math.sign(beforeX - x) * radius;
        const y1 = y + Math.sign(beforeY - y) * radius;
        const x2 = x + Math.sign(afterX - x) * radius;
        const y2 = y + Math.sign(afterY - y) * radius;
        if (Math.min(x, x1, x2) < box.right && Math.max(x, x1, x2) > box.left
            && Math.min(y, y1, y2) < box.bottom && Math.max(y, y1, y2) > box.top) return true;
    }
    return false;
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

export function route(from, to, self, bottom, { sourceOffset = 0, targetOffset = 0 } = {}) {
    const right = from.x + from.width;
    const sourceX = from.x + from.width / 2;
    const targetX = to.x + to.width / 2;
    if (self) {
        const top = from.top ?? from.y;
        return {
            points: [[sourceX + sourceOffset, top], [sourceX + sourceOffset, top - 28], [right + 26, top - 28],
                [right + 26, from.y + 28 + targetOffset], [right, from.y + 28 + targetOffset]],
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

export function routeAroundCards(line, from, to, positions, graphWidth, graphHeight, routed,
    { sourceSide, targetSide, sourceOffset = 0, targetOffset = 0 } = {}) {
    const segments = routed.flatMap(points => points.slice(1).map((point, index) => [points[index], point]));
    const segmentCosts = new Map();
    const crossings = points => points.slice(1).reduce((count, point, index) =>
        count + segments.filter(([a, b]) => crosses(points[index], point, a, b)).length, 0);
    const overlaps = points => points.slice(1).reduce((total, point, index) =>
        total + segments.reduce((sum, [a, b]) => sum + segmentOverlap(points[index], point, a, b), 0), 0);
    const length = points => points.slice(1).reduce((total, point, index) =>
        total + Math.abs(point[0] - points[index][0]) + Math.abs(point[1] - points[index][1]), 0);
    const side = (card, name, offset = 0) => name === 'left' ? [card.x, card.y + height / 2 + offset]
        : name === 'right' ? [card.x + card.width, card.y + height / 2 + offset]
            : [card.x + card.width / 2 + offset, name === 'bottom' ? card.y + card.height : card.top ?? card.y];
    const outward = (point, card) => point[0] === card.x ? [-1, 0]
        : point[0] === card.x + card.width ? [1, 0]
            : point[1] === card.y + card.height ? [0, 1] : [0, -1];
    if (sourceSide && targetSide) {
        const start = side(from, sourceSide, sourceOffset);
        const targetCenter = side(to, targetSide, targetOffset);
        const end = targetSide === 'bottom' && sourceSide === 'left'
            && routed.some(points => [points[0], points.at(-1)].some(point =>
                Math.hypot(point[0] - targetCenter[0], point[1] - targetCenter[1]) < 10))
            ? side(to, targetSide, connectorSeparation) : targetCenter;
        const sourceDirection = outward(start, from);
        const targetDirection = outward(end, to);
        const first = start.map((value, axis) => value + sourceDirection[axis] * 24);
        const last = end.map((value, axis) => value + targetDirection[axis] * 24);
        const perpendicular = (sourceDirection[0] !== 0) !== (targetDirection[0] !== 0);
        const bend = sourceDirection[0] === 0 ? [start[0], end[1]] : [end[0], start[1]];
        const outwardBend = perpendicular
            && bend.every((value, axis) => (value - start[axis]) * sourceDirection[axis] >= 0
                && (value - end[axis]) * targetDirection[axis] >= 0);
        const candidate = routeCandidate({ ...line, points: outwardBend ? [start, bend, end] : [start, first, last, end] },
            from, to, positions, graphWidth, graphHeight, routed, segments, segmentCosts, !outwardBend);
        if (!candidate) throw new Error(`Unable to route graph connector from ${sourceSide} to ${targetSide} around cards.`);
        return candidate;
    }
    let best = routeCandidate(line, from, to, positions, graphWidth, graphHeight, routed, segments, segmentCosts);
    let bestCrossings = crossings(best.points);
    let bestOverlap = overlaps(best.points);
    let bestLength = length(best.points);
    if ((!bestCrossings && bestOverlap <= 2) || from === to || to.column <= from.column) return best;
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
    const axis = a[0] === b[0] && c[0] === d[0] && Math.abs(a[0] - c[0]) < connectorSeparation ? 1
        : a[1] === b[1] && c[1] === d[1] && Math.abs(a[1] - c[1]) < connectorSeparation ? 0 : -1;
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
    const blocked = (a, b, obstacles) => obstacles.some(box => segmentIntersectsBox(a, b, box));
    const others = boxes.filter(box => box.point !== from && box.point !== to);
    const samePort = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 10;
    const usedPorts = routed.flatMap(points => [points[0], points.at(-1)]);
    if (!force && !usedPorts.some(point => samePort(line.points[0], point) || samePort(line.points.at(-1), point))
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
            if (usedPorts.some(point => samePort(start, point) || samePort(end, point))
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
    const start = port(line.points[0], line.points[1], from, usedPorts);
    const end = port(line.points.at(-1), line.points.at(-2), to, usedPorts);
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
    const bottomWaypoint = line.style === 'repeat' && line.points.length === 4 && next[0] === first[0] && next[0] === start[0]
        && next[1] > first[1] && !blocked(first, next, boxes);
    if (bottomWaypoint) first = next;
    const coordinates = (axis, limit) => [...new Set([
        first[axis], last[axis], clearance, limit - clearance,
        ...boxes.flatMap(box => axis === 0 ? [box.left, box.right] : [box.top, box.bottom]),
        ...segments.flatMap(([a, b]) => a[axis] === b[axis]
            ? [a[axis] - connectorSeparation, a[axis] + connectorSeparation] : []),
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
        ...line, points: simplified, d: connectorPath(simplified),
        ...(horizontal ? { x: (horizontal[0][0] + horizontal[1][0]) / 2, y: horizontal[0][1] - 10 } : {})
    };
}
