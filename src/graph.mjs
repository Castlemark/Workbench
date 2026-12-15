import { hasStepDelivery } from './step-state.mjs';
import { blockerText, isDoneStatus, readyWayfinderTickets, ticketLabel, ticketNumberPrefix, ticketStatuses, wayfinderFinishBlocker, workflowDisplayName } from './insights.mjs';
import { documentHref } from './markdown.mjs';
import { createMotionVisibilityObserver, foldTiming, motionAllowed } from './motion.mjs';
import { height, rowGap, arrowheadRefX, arrowheadTipX, route, routeAroundCards, routeIntersectsBox } from './graph-routing.mjs';

const width = 148;
const columnGap = 48;
const workflowLoopClearance = 52;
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

const ticketStateLabels = {
    ready: 'To do', blocked: 'To do (blocked)', active: 'Doing',
    failed: 'Failed / interrupted', done: 'Done', dropped: 'Closed'
};

function ticketPresentation({ ticket, status: state, waitingOn }, { legacyList = false } = {}) {
    return {
        state,
        label: legacyList && !ticket.wayfinder ? ticket.status : ticketStateLabels[state],
        description: state === 'blocked' ? blockerText({ ...ticket, waitingOn }) : ticket.status
    };
}

function paintTicketStatus(status, { state, label, description }) {
    const icon = svgElement('svg', { viewBox: '0 0 14 14', 'aria-hidden': 'true' });
    icon.append(svgElement('path', { d: ticketStatePaths[state] }));
    status.dataset.ticketState = state;
    status.title = description;
    status.setAttribute('aria-label', label === description ? label : `${label}: ${description}`);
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

function svgText(className, x, y, text) {
    const node = svgElement('text', { class: className, x, y });
    node.textContent = text;
    return node;
}

function pickaxeViewport() {
    return svgElement('svg', { viewBox: '0 0 40 32', width: 40, height: 32, 'aria-hidden': 'true' });
}

function pickaxeLayer(className, node) {
    const layer = document.createElement('span');
    layer.className = className;
    layer.setAttribute('aria-hidden', 'true');
    const drawing = pickaxeViewport();
    drawing.append(node);
    layer.append(drawing);
    return layer;
}

// A logo-styled pickaxe and rock whose animation shows the session's state.
export function pickaxe(state) {
    const icon = document.createElement('span');
    icon.className = 'pickaxe';
    icon.setAttribute('aria-hidden', 'true');
    if (state) icon.dataset.motion = state;
    const drawing = pickaxeViewport();
    icon.append(drawing);
    const rockShape = 'M 19 31 L 22 22 L 29 18 L 37 21 L 39 31 Z';
    const rock = svgElement('g', { class: 'pickaxe-rock' });
    rock.append(
        svgElement('path', { class: 'pickaxe-rock-shape', d: rockShape }),
        svgElement('path', { class: 'pickaxe-rock-facet', d: 'M 22 22 L 29 31 L 29 18 M 29 31 L 37 21' })
    );
    drawing.append(rock, svgElement('path', { class: 'pickaxe-shine', d: rockShape, pathLength: 60 }));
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
    drawing.append(sparks, tool, bubble, pause, stop, lock, dots);
    if (state !== 'next') {
        const idleTool = tool.cloneNode(true);
        idleTool.removeAttribute('class');
        const sleep = document.createElement('span');
        sleep.className = 'pickaxe-sleep';
        sleep.append(...Array.from({ length: 3 }, () => pickaxeLayer('pickaxe-z', svgText('pickaxe-z-glyph', 31, 15, 'z'))));
        icon.append(pickaxeLayer('pickaxe-idle-tool', idleTool), sleep);
    }
    return icon;
}

function sessionPickaxe(state) {
    const icon = pickaxe(state);
    if (state !== 'next') return [icon];
    // Let the compositor rotate the tool without animating inside the rock SVG.
    const tool = icon.querySelector('.pickaxe-tool');
    tool.classList.remove('pickaxe-tool');
    return [icon, pickaxeLayer('ready-pickaxe-tool', tool)];
}

const activityText = {
    busy: 'Working…',
    waiting: 'Needs your input in the chat',
    idle: 'Agent finished its turn. Open the chat to review and complete the step.',
    stopped: 'Turn stopped. Open the chat to continue.',
    offline: 'Session paused. Open the chat to resume it.',
    loading: 'Checking the agent session…'
};

function graphLabelLines(caption) {
    const lines = [''];
    for (const word of caption.split(' ')) {
        if (`${lines.at(-1)} ${word}`.trim().length > 15) lines.push(word);
        else lines[lines.length - 1] = `${lines.at(-1)} ${word}`.trim();
    }
    return lines;
}

function graphLabelWidth(caption) {
    return Math.max(...graphLabelLines(caption).map(line => line.length * 7)) + 8;
}

function graphLabelBounds(caption, x, y) {
    const lines = graphLabelLines(caption);
    const width = graphLabelWidth(caption);
    return {
        left: x - width / 2, right: x + width / 2,
        top: y - (lines.length - 1) * 12 - 8, bottom: y + 2
    };
}

function positionEdgeLabels(edges, positions, graphWidth, graphHeight) {
    const cards = [...positions.values()].map(point => ({
        left: point.x, right: point.x + point.width,
        top: point.top ?? point.y, bottom: point.y + point.height
    }));
    const collides = (first, second, padding = 0) => first.left < second.right + padding
        && first.right + padding > second.left && first.top < second.bottom + padding
        && first.bottom + padding > second.top;
    const intersectsArrow = bounds => {
        const padded = { left: bounds.left - 6, right: bounds.right + 6, top: bounds.top - 6, bottom: bounds.bottom + 6 };
        return edges.some(edge => routeIntersectsBox(edge.line, padded));
    };
    const plans = edges.filter(edge => edge.label).map(edge => {
        const { line, label } = edge;
        const width = graphLabelWidth(label);
        const lineCount = graphLabelLines(label).length;
        const height = lineCount * 12;
        const candidates = new Map();
        const distanceToRoute = bounds => Math.min(...line.points.slice(1).map((end, index) => {
            const start = line.points[index];
            const dx = Math.max(bounds.left - Math.max(start[0], end[0]), 0,
                Math.min(start[0], end[0]) - bounds.right);
            const dy = Math.max(bounds.top - Math.max(start[1], end[1]), 0,
                Math.min(start[1], end[1]) - bounds.bottom);
            return Math.hypot(dx, dy);
        }));
        const add = (x, y) => {
            const bounds = graphLabelBounds(label, x, y);
            if (bounds.left < 4 || bounds.right > graphWidth - 4 || bounds.top < 4 || bounds.bottom > graphHeight - 4
                || cards.some(card => collides(bounds, card, 4)) || intersectsArrow(bounds)) return;
            candidates.set(`${x},${y}`, { x, y, bounds, distance: distanceToRoute(bounds) });
        };
        add(line.x, line.y);
        for (const [start, end] of line.points.slice(1).map((point, index) => [line.points[index], point])) {
            if (start[1] === end[1] && Math.abs(end[0] - start[0]) >= width + 12) {
                const low = Math.min(start[0], end[0]) + width / 2 + 6;
                const high = Math.max(start[0], end[0]) - width / 2 - 6;
                for (let x = low; x <= high; x += 16) {
                    add(x, start[1] - 8);
                    add(x, start[1] + height + 8);
                }
                add((low + high) / 2, start[1] - 8);
                add((low + high) / 2, start[1] + height + 8);
            } else if (start[0] === end[0] && Math.abs(end[1] - start[1]) >= height + 12) {
                const low = Math.min(start[1], end[1]) + height / 2 + 6;
                const high = Math.max(start[1], end[1]) - height / 2 - 6;
                for (let y = low; y <= high; y += 16) {
                    const baseline = y + (lineCount - 1) * 6 + 3;
                    add(start[0], baseline);
                    add(start[0] + width / 2 + 8, baseline);
                    add(start[0] - width / 2 - 8, baseline);
                }
            }
        }
        return { edge, candidates: [...candidates.values()].sort((a, b) =>
            a.distance - b.distance || Math.hypot(a.x - line.x, a.y - line.y) - Math.hypot(b.x - line.x, b.y - line.y)) };
    }).sort((a, b) => a.candidates.length - b.candidates.length || b.edge.label.length - a.edge.label.length);
    const placed = [];
    for (const { edge, candidates } of plans) {
        let point = candidates.find(candidate => placed.every(other => !collides(candidate.bounds, other.bounds, 12)));
        if (!point) {
            const offsets = [0, ...Array.from({ length: 12 }, (_, index) => (index + 1) * 16)
                .flatMap(offset => [-offset, offset])];
            outer: for (const dy of offsets) {
                for (const dx of offsets) {
                    const x = edge.line.x + dx;
                    const y = edge.line.y + dy;
                    const bounds = graphLabelBounds(edge.label, x, y);
                    if (bounds.left < 4 || bounds.right > graphWidth - 4 || bounds.top < 4 || bounds.bottom > graphHeight - 4
                        || cards.some(card => collides(bounds, card, 4))
                        || intersectsArrow(bounds)
                        || placed.some(other => collides(bounds, other.bounds, 12))) continue;
                    point = { x, y, bounds };
                    break outer;
                }
            }
        }
        if (point) {
            edge.line.labelPoint = { x: point.x, y: point.y };
            placed.push(point);
        }
    }
}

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

function layoutGraph(nodes, { headed, nodeWidth, extraHeight, verticalGap = rowGap, horizontalGap = columnGap, topPadding = 64, bottomPadding = 80 }) {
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
        x: 20 + Array.from({ length: step.column }, (_, index) => (columns[index] ?? width) + horizontalGap).reduce((sum, size) => sum + size, 0),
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
    const { closed, status, currentStepId, sessionId, history, inferredHistory, pendingOutcome, project, trackerFolder } = work;
    return JSON.stringify([workflow, closed, status, currentStepId, sessionId, history, inferredHistory, pendingOutcome?.inferred,
        project?.source, project?.tickets, trackerFolder, workflow.id === 'wayfinder' && wayfinderFinishBlocker(work)]);
}

let cachedWorkflowGeometry;

export function projectGraph(workflow, work) {
    const nodes = [...workflow.steps, { id: '$complete', ...workflow.end }];
    const open = Boolean(work && !work.closed);
    const sessionStepId = open && hasStepDelivery(work.status) ? work.currentStepId : null;
    const decisionsReady = workflow.id !== 'wayfinder' || readyWayfinderTickets(work?.project?.tickets).length > 0;
    const outgoing = open ? workflow.edges.filter(edge => edge.from === work.currentStepId
        && (decisionsReady || !['one', 'parallel'].includes(edge.to))
        && !(workflow.id === 'wayfinder' && edge.to === null && wayfinderFinishBlocker(work))) : [];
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
    const graphColumns = new Map([
        ...workflow.steps.map(step => [step.id, step.column]),
        ['$complete', workflow.end.column]
    ]);
    const labelColumnGap = Math.max(columnGap, ...workflow.edges
        .filter(edge => edge.label && Math.abs(graphColumns.get(edge.to ?? '$complete') - graphColumns.get(edge.from)) === 1)
        .map(edge => graphLabelWidth(edge.label) + 16));
    const { positions, graphWidth, graphHeight } = layoutGraph(nodes, {
        headed, nodeWidth, extraHeight,
        horizontalGap: workflow.id === 'wayfinder' ? labelColumnGap : Math.max(columnGap, labelColumnGap / 2)
    });
    const skipped = new Set();
    if (work) {
        const chosen = reachable(workflow, work.currentStepId);
        for (const entry of [...work.history, ...(work.inferredHistory ?? [])]) chosen.add(entry.stepId);
        for (const step of workflow.steps) {
            if (!chosen.has(step.id)) skipped.add(step.id);
        }
    }
    const geometryKey = JSON.stringify([workflow.edges, [...positions], graphWidth, graphHeight]);
    if (cachedWorkflowGeometry?.key !== geometryKey) {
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
            const line = routeAroundCards(route(source, target, edge.from === edge.to, loopBottom, edge),
                source, target, positions, graphWidth, graphHeight, routed, edge);
            routed.push(line.points);
            return { ...edge, to, line };
        });
        positionEdgeLabels(edges, positions, graphWidth, graphHeight);
        cachedWorkflowGeometry = { key: geometryKey, edges };
    }
    const edges = cachedWorkflowGeometry.edges.map(edge => {
        const { to } = edge;
        const line = structuredClone(edge.line);
        const taken = work?.history.some(entry => entry.stepId === edge.from && entry.nextStepId === (to === '$complete' ? null : to));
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
            action: choices.has(step.id) ? 'choose' : !current || work.status === 'choosing' ? null
                : work.status === 'ready' ? 'start' : work.sessionId ? 'resume' : null,
            choice: choices.get(step.id) ?? 'Next',
            artifact: showsTickets(step) ? 'tickets' : showsSpec(step) ? 'spec' : null
        };
    });
    return {
        graphWidth, graphHeight, edges, steps, tickets, specSource, choosing: open && work.status === 'choosing',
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
            const point = line.labelPoint ?? line;
            const label = svgElement('text', { x: point.x, y: point.y, 'text-anchor': 'middle' });
            const lines = graphLabelLines(caption);
            for (const [index, text] of lines.entries()) {
                const span = svgElement('tspan', { x: point.x, dy: index === 0 ? -(lines.length - 1) * 12 : 12 });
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
    const verticalSpan = ({ from, to }) => Math.abs(layout.positions.get(from).y - layout.positions.get(to).y);
    const edges = [...connections].sort((left, right) =>
        Math.abs(columns.get(left.to) - columns.get(left.from)) - Math.abs(columns.get(right.to) - columns.get(right.from))
        || verticalSpan(left) - verticalSpan(right))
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

function ticketGraphResizeHandle(panel, viewport) {
    const handle = document.createElement('div');
    handle.className = 'ticket-graph-resize';
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-label', 'Resize ticket graph');
    handle.setAttribute('aria-orientation', 'horizontal');
    if (panel.id) {
        viewport.id = `${panel.id}-viewport`;
        handle.setAttribute('aria-controls', viewport.id);
    }
    const min = 15, max = 90;
    const dialogHeight = () => panel.closest('dialog').clientHeight;
    const currentSize = () => 100 * panel.offsetHeight / dialogHeight();
    const resize = size => {
        const value = Math.max(min, Math.min(max, size));
        panel.style.setProperty('--tickets-resized-height', `${value}cqb`);
        handle.setAttribute('aria-valuenow', String(Math.round(value)));
    };
    handle.setAttribute('aria-valuemin', String(min));
    handle.setAttribute('aria-valuemax', String(max));
    handle.setAttribute('aria-valuenow', panel.style.getPropertyValue('--tickets-resized-height')
        ? String(Math.round(parseFloat(panel.style.getPropertyValue('--tickets-resized-height')))) : '33');
    let drag;
    handle.addEventListener('pointerdown', event => {
        if (event.button !== 0 || drag) return;
        event.preventDefault();
        handle.focus({ preventScroll: true });
        drag = { y: event.clientY, size: currentSize() };
        handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointermove', event => {
        if (drag && handle.hasPointerCapture(event.pointerId)) {
            resize(drag.size + 100 * (event.clientY - drag.y) / dialogHeight());
        }
    });
    handle.addEventListener('lostpointercapture', () => { drag = undefined; });
    handle.addEventListener('keydown', event => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        resize(event.key === 'Home' ? min : event.key === 'End' ? max
            : currentSize() + (event.key === 'ArrowUp' ? -1 : 1) * (event.shiftKey ? 10 : 2));
    });
    return handle;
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
                attachPreview(source, status);
                nodes.set(source, { node, link, status, worktree, sessionButton });
            }
            frame = document.createElement('div');
            frame.className = 'ticket-graph-frame';
            frame.append(viewport, ticketGraphResizeHandle(panel, viewport));
            panel.append(frame);
            stopMotion = observeWorkflowMotion(viewport);
            viewport.scrollTo(...scroll);
        }
        for (const { ticket, status: state, waitingOn } of ticketStatuses(tickets)) {
            const entry = nodes.get(ticket.source);
            const { node, link, status, worktree, sessionButton } = entry;
            const presentation = ticketPresentation({ ticket, status: state, waitingOn });
            const previous = node.dataset.state;
            if (previous !== state) {
                entry.stateAnimation?.cancel();
                entry.stateAnimation = undefined;
                node.dataset.state = state;
                node.classList.toggle('current', state === 'active');
                node.classList.toggle('done', state === 'done' || state === 'dropped');
                node.classList.toggle('locked', !['active', 'done', 'dropped'].includes(state));
                paintTicketStatus(status, presentation);
                if (live && panel.open && previous && motionAllowed()) {
                    entry.stateAnimation = node.animate([{ opacity: .55 }, { opacity: 1 }], foldTiming(node));
                }
            }
            const prefix = ticketNumberPrefix(ticket.title, ticket.number);
            const title = Number.isInteger(ticket.number)
                ? [ticketLabel(ticket.number), ticket.title.slice(prefix.length)].filter(Boolean).join(' ')
                : ticket.title;
            if (link.title !== title) link.textContent = link.title = title;
            status.title = presentation.description;
            status.setAttribute('aria-label', presentation.label === presentation.description
                ? presentation.label : `${presentation.label}: ${presentation.description}`);
            const location = ticket.parallelActivity
                ? `Decision agent: ${ticket.parallelActivity.status}${ticket.parallelActivity.error ? ` — ${ticket.parallelActivity.error}` : ''}`
                : ticket.worktree ? `Worktree: ${ticket.worktree}` : 'Worktree: Not recorded';
            worktree.hidden = Boolean(ticket.wayfinder && !ticket.parallelActivity && !ticket.worktree);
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
    const statuses = ticketStatuses(tickets);
    const { viewport, graph } = graphCanvas(model, `${workflowDisplayName(workflow)} workflow chart; scroll horizontally to inspect branches and loops`, onChoose);
    if (work) graph.dataset.workId = work.id;
    const place = ({ headed, next, point }, element) => {
        if (!headed) {
            graph.append(element);
            return;
        }
        const box = document.createElement('div');
        box.className = 'graph-node session-node';
        const bounds = {
            left: `${point.x}px`, top: `${point.y - sessionHeadHeight}px`,
            width: `${point.width}px`, height: `${point.height + sessionHeadHeight}px`
        };
        Object.assign(box.style, bounds);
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
        head.append(state, summary, ...sessionPickaxe(head.dataset.state));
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
        if (next?.kind === 'next') {
            const glow = document.createElement('div');
            glow.className = 'session-ready-glow';
            Object.assign(glow.style, bounds);
            graph.append(glow);
        }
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
                    ? `${statuses.filter(entry => entry.status === 'done').length}/${tickets.length} done / ${statuses.filter(entry => entry.status === 'dropped').length} closed`
                    : `${tickets.filter(ticket => isDoneStatus(ticket.status)).length}/${tickets.length} done / ${tickets.filter(ticket => ticket.status === "won't do").length} won't do`;
            node.append(summary);
            if (tickets.length) {
                const list = document.createElement('ul');
                list.className = 'node-tickets';
                list.style.maxHeight = `${Math.min(tickets.length * ticketRowHeight, ticketListHeight)}px`;
                list.setAttribute('aria-label', `${step.title} ticket status`);
                for (const { ticket, status: state, waitingOn } of statuses) {
                    const item = document.createElement('li');
                    item.dataset.source = ticket.source;
                    item.className = state === 'done' ? 'ticket-done' : state === 'dropped' ? 'ticket-closed' : '';
                    const status = document.createElement('span');
                    status.className = 'ticket-state';
                    paintTicketStatus(status, ticketPresentation({ ticket, status: state, waitingOn }, { legacyList: true }));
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
