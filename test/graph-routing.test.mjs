import test from 'node:test';
import assert from 'node:assert/strict';
import { graphRenderKey, projectGraph, ticketLayout } from '../src/graph.mjs';
import { workflows } from '../src/workflows.mjs';

function pathPoints(d) {
    const commands = [...d.matchAll(/([MLQ]) ([^MLQ]+)/g)];
    let current;
    const points = [];
    for (const [, command, value] of commands) {
        const numbers = value.trim().split(/\s+/).map(Number);
        const end = numbers.slice(-2);
        if (command === 'M') {
            current = end;
            points.push(end);
            continue;
        }
        const start = current;
        const control = command === 'Q' ? numbers.slice(0, 2) : null;
        const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
        const samples = Math.ceil(length * 2) + 1;
        for (let index = 1; index <= samples; index++) {
            const t = index / samples;
            points.push(control
                ? start.map((coordinate, axis) => (1 - t) ** 2 * coordinate + 2 * (1 - t) * t * control[axis] + t ** 2 * end[axis])
                : start.map((coordinate, axis) => coordinate + t * (end[axis] - coordinate)));
        }
        current = end;
    }
    return points;
}

function assertAvoidsCards(edges, positions) {
    for (const edge of edges) {
        const points = pathPoints(edge.line.d);
        for (const [id, card] of positions) {
            if (id === edge.from || id === edge.to) continue;
            assert.ok(!points.some(([x, y]) =>
                x > card.x && x < card.x + card.width && y > (card.top ?? card.y) && y < card.y + card.height),
            `${edge.from} -> ${edge.to} crosses ${id}`);
        }
    }
}

test('ticket arrows avoid intervening cards in the Wayfinder dependency graph', () => {
    const blockers = [[], [1], [1, 2], [2], [1], [2, 3, 4, 5]];
    const graph = ticketLayout(blockers.map((blockedBy, index) => ({
        source: `${index + 1}`, number: index + 1, blockedBy
    })));
    assertAvoidsCards(graph.edges.filter(edge => edge.from === '5' && edge.to === '6'), graph.positions);
    assertAvoidsCards(graph.edges, graph.positions);
});

test('the resumed Wayfinder graph hides completion for mapped work but keeps the no-map path', () => {
    const wayfinder = workflows.find(workflow => workflow.id === 'wayfinder');
    const work = {
        workflow: 'wayfinder', trackerFolder: '.scratch/route', status: 'choosing', currentStepId: 'chart',
        pendingOutcome: { inferred: true }, history: [], inferredHistory: [],
        project: { source: '.scratch/route/map.md', tickets: [{ number: 1, status: 'open', blockedBy: [] }] }
    };
    const unfinished = projectGraph(wayfinder, work);
    assert.equal(unfinished.steps.find(({ step }) => step.id === 'chart').status, 'From artifacts');
    assert.deepEqual(unfinished.steps.filter(step => step.action === 'choose').map(({ step }) => step.id), ['one', 'parallel']);
    assert.equal(unfinished.end.choice, null, 'A mapped route cannot finish during charting');

    const noMap = projectGraph(wayfinder, { ...work, trackerFolder: undefined, project: undefined, pendingOutcome: {} });
    assert.equal(noMap.end.choice, 'Clear route; no map needed');
});

test('Wayfinder enables decision paths only when a ticket is ready and unblocked', () => {
    const workflow = workflows.find(item => item.id === 'wayfinder');
    const work = { workflow: 'wayfinder', trackerFolder: '.scratch/route', status: 'choosing', currentStepId: 'one',
        pendingOutcome: {}, history: [], project: { source: '.scratch/route/map.md', wayfinderRouteClear: true,
            tickets: [{ number: 1, status: 'resolved', blockedBy: [] }] } };
    const choices = value => projectGraph(workflow, value).steps.filter(step => step.action === 'choose').map(({ step }) => step.id);
    assert.deepEqual(choices(work), ['chart']);
    assert.notEqual(projectGraph(workflow, work).end.choice, null);
    for (const ticket of [
        { number: 2, status: 'claimed', blockedBy: [] },
        { number: 2, status: 'open', blockedBy: [3] },
        { number: 2, status: 'open', blockedBy: [], dependencyError: 'Invalid dependency' }
    ]) {
        assert.deepEqual(choices({ ...work, project: { ...work.project, tickets: [...work.project.tickets, ticket] } }), ['chart']);
    }
    const ready = { ...work, project: { ...work.project, wayfinderRouteClear: false,
        tickets: [...work.project.tickets, { number: 2, status: 'ready-for-human', blockedBy: [1] }] } };
    assert.deepEqual(choices(ready), ['chart', 'one', 'parallel']);
    assert.equal(projectGraph(workflow, ready).end.choice, null);
    assert.notEqual(graphRenderKey(workflow, work), graphRenderKey(workflow, ready));
    const blockedChart = { ...work, currentStepId: 'chart', project: { ...work.project, wayfinderRouteClear: false } };
    assert.equal(projectGraph(workflow, blockedChart).steps.find(({ step }) => step.id === 'chart').action, null);
    assert.deepEqual(choices(blockedChart), []);
});

test('Wayfinder graph cache changes when route clarity or research changes the finish choice', () => {
    const workflow = workflows.find(item => item.id === 'wayfinder');
    const work = { workflow: 'wayfinder', trackerFolder: '.scratch/route', status: 'choosing', currentStepId: 'chart',
        pendingOutcome: {}, history: [], project: { source: '.scratch/route/map.md', tickets: [], wayfinderRouteClear: false } };
    const clear = { ...work, project: { ...work.project, wayfinderRouteClear: true } };
    const researching = { ...clear, wayfinderResearch: [{ source: 'research', status: 'running' }] };
    assert.equal(projectGraph(workflow, work).end.choice, null);
    assert.notEqual(projectGraph(workflow, clear).end.choice, null);
    assert.equal(projectGraph(workflow, researching).end.choice, null);
    assert.notEqual(graphRenderKey(workflow, work), graphRenderKey(workflow, clear));
    assert.notEqual(graphRenderKey(workflow, clear), graphRenderKey(workflow, researching));
    const claimed = { ...clear, wayfinderClaim: { source: 'decision' } };
    assert.equal(projectGraph(workflow, claimed).end.choice, null);
    assert.notEqual(graphRenderKey(workflow, clear), graphRenderKey(workflow, claimed));
});

test('editing a projected graph does not corrupt later projections', () => {
    const workflow = workflows.find(item => item.id === 'wayfinder');
    const work = { workflow: 'wayfinder', status: 'choosing', currentStepId: 'chart', history: [], pendingOutcome: {} };
    const first = projectGraph(workflow, work);
    const original = first.edges[0].line.points[0][0];
    first.edges[0].line.points[0][0] = -999;
    assert.equal(projectGraph(workflow, work).edges[0].line.points[0][0], original);
});

function crossingCount(edges) {
    let crossings = 0;
    for (const [index, first] of edges.entries()) {
        for (const second of edges.slice(index + 1)) {
            for (let a = 1; a < first.line.points.length; a++) {
                for (let b = 1; b < second.line.points.length; b++) {
                    const p = first.line.points[a - 1], q = first.line.points[a];
                    const r = second.line.points[b - 1], s = second.line.points[b];
                    const horizontal = p[1] === q[1] && r[0] === s[0] ? [p, q, r, s]
                        : p[0] === q[0] && r[1] === s[1] ? [r, s, p, q] : null;
                    if (!horizontal) continue;
                    const [h1, h2, v1, v2] = horizontal;
                    if (v1[0] > Math.min(h1[0], h2[0]) && v1[0] < Math.max(h1[0], h2[0])
                        && h1[1] > Math.min(v1[1], v2[1]) && h1[1] < Math.max(v1[1], v2[1])) crossings++;
                }
            }
        }
    }
    return crossings;
}

test('a long ticket connector uses a bottom exit instead of crowding short links', () => {
    const blockers = [[], [], [], [1], [1], [2], [1], [4], [5], [6], [7]];
    const graph = ticketLayout(blockers.map((blockedBy, index) => ({
        source: `${index + 1}`, number: index + 1, blockedBy
    })));
    const long = graph.edges.find(edge => edge.from === '1' && edge.to === '7');
    const source = graph.positions.get(long.from);
    assert.equal(long.line.points[0][1], source.y + source.height);
    assert.equal(crossingCount(graph.edges), 0);
    assertAvoidsCards(graph.edges, graph.positions);
    for (const edge of graph.edges.filter(({ to }) => Number(to) >= 8)) {
        assert.equal(edge.line.points.length, 2, 'Aligned outgoing links stay straight');
    }
});

test('the Wayfinder dependency graph minimizes connector crossings', () => {
    const blockers = [[], [1], [1, 2], [2], [1], [2, 3, 4, 5]];
    const graph = ticketLayout(blockers.map((blockedBy, index) => ({
        source: `${index + 1}`, number: index + 1, blockedBy
    })));
    assert.deepEqual(graph.edges.map(({ from, to }) => `${from}->${to}`).sort(),
        ['1->2', '1->3', '1->5', '2->3', '2->4', '2->6', '3->6', '4->6', '5->6']);
    assert.equal(crossingCount(graph.edges), 0);
    assertAvoidsCards(graph.edges, graph.positions);
    const edge = graph.edges.find(item => item.from === '5' && item.to === '6');
    const from = graph.positions.get('5');
    const to = graph.positions.get('6');
    assert.equal(edge.line.points[0][1], from.y + from.height, 'The connector can leave the bottom of its source');
    assert.equal(edge.line.points.at(-1)[1], to.y + to.height, 'The connector can enter the bottom of its target');
});

test('Wayfinder arrow labels do not overlap step cards or other labels', () => {
    const wayfinder = workflows.find(workflow => workflow.id === 'wayfinder');
    const cases = [
        { status: 'choosing', currentStepId: 'chart' },
        { status: 'ready', currentStepId: 'chart' },
        { status: 'ready', currentStepId: 'one' },
        { status: 'ready', currentStepId: 'parallel' },
        { status: 'choosing', currentStepId: 'one' },
        { status: 'choosing', currentStepId: 'parallel' }
    ];
    for (const state of cases) {
        const graph = projectGraph(wayfinder, {
            workflow: 'wayfinder', ...state, history: [], inferredHistory: [],
            project: { source: '.scratch/route/map.md', tickets: [], wayfinderRouteClear: false }
        });
        const cards = [...graph.steps.map(({ step, point }) => [step.id, point]), ['$complete', graph.end.point]];
        const labels = graph.edges.filter(edge => edge.label).map(edge => {
            assert.ok(edge.line.labelPoint, `${edge.label} has a collision-free placement`);
            const lines = [''];
            for (const word of edge.label.split(' ')) {
                if (`${lines.at(-1)} ${word}`.trim().length > 15) lines.push(word);
                else lines[lines.length - 1] = `${lines.at(-1)} ${word}`.trim();
            }
            const width = Math.max(...lines.map(line => line.length * 7)) + 8;
            const point = edge.line.labelPoint;
            const top = point.y - (lines.length - 1) * 12 - 8;
            return { edge, left: point.x - width / 2, right: point.x + width / 2, top, bottom: point.y + 2 };
        });
        const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        for (const [id, point] of cards) {
            const card = { left: point.x, right: point.x + point.width, top: point.top ?? point.y, bottom: point.y + point.height };
            for (const label of labels) assert.ok(!overlaps(label, card), `${label.edge.label} overlaps ${id}`);
        }
        for (const [index, label] of labels.entries()) {
            for (const other of labels.slice(index + 1))
                assert.ok(!overlaps(label, other), `${label.edge.label} overlaps ${other.edge.label}`);
        }
    }
});

test('Wayfinder switch and repeat labels stay close to their arrows', () => {
    const workflow = workflows.find(item => item.id === 'wayfinder');
    const graph = projectGraph(workflow, {
        workflow: 'wayfinder', currentStepId: 'chart', status: 'ready', history: [], inferredHistory: []
    });
    for (const [from, to] of [['one', 'parallel'], ['parallel', 'one'], ['parallel', 'parallel']]) {
        const edge = graph.edges.find(item => item.from === from && item.to === to);
        const lines = [''];
        for (const word of edge.label.split(' ')) {
            if (`${lines.at(-1)} ${word}`.trim().length > 15) lines.push(word);
            else lines[lines.length - 1] = `${lines.at(-1)} ${word}`.trim();
        }
        const point = edge.line.labelPoint;
        const halfWidth = Math.max(...lines.map(line => line.length * 7)) / 2 + 4;
        const bounds = { left: point.x - halfWidth, right: point.x + halfWidth,
            top: point.y - (lines.length - 1) * 12 - 8, bottom: point.y + 2 };
        const distance = Math.min(...pathPoints(edge.line.d).map(([x, y]) =>
            Math.hypot(Math.max(bounds.left - x, 0, x - bounds.right),
                Math.max(bounds.top - y, 0, y - bounds.bottom))));
        assert.ok(distance <= 24, `${edge.label} is ${distance.toFixed(1)}px from its arrow`);
    }
});

test('Wayfinder chart paths use the requested card sides', () => {
    const workflow = workflows.find(item => item.id === 'wayfinder');
    for (const [currentStepId, status] of [
        ['chart', 'ready'], ['one', 'ready'], ['parallel', 'ready'],
        ['chart', 'choosing'], ['one', 'choosing'], ['parallel', 'choosing']
    ]) {
        const graph = projectGraph(workflow, {
            workflow: 'wayfinder', currentStepId, status, history: [], inferredHistory: []
        });
        const positions = new Map(graph.steps.map(({ step, point }) => [step.id, point]));
        for (const [from, to, sourceSide, targetSide] of [
            ['chart', 'one', 'top', 'left'],
            ['chart', 'parallel', 'bottom', 'left'],
            ['one', 'chart', 'left', 'top'],
            ['parallel', 'chart', 'left', 'bottom']
        ]) {
            const edge = graph.edges.find(edge => edge.from === from && edge.to === to);
            if (from === 'chart') {
                assert.equal(edge.line.points.length, 3, `${from} -> ${to} has one bend, mirroring the other branch`);
            }
            for (const [id, point, adjacent, side] of [
                [from, edge.line.points[0], edge.line.points[1], sourceSide],
                [to, edge.line.points.at(-1), edge.line.points.at(-2), targetSide]
            ]) {
                const card = positions.get(id);
                if (side === 'left') {
                    assert.equal(point[0], card.x, `${from} -> ${to} uses ${id}'s left side`);
                    assert.ok(adjacent[0] < point[0] && adjacent[1] === point[1]);
                } else {
                    assert.equal(point[1], side === 'top' ? card.top : card.y + card.height,
                        `${from} -> ${to} uses ${id}'s ${side}`);
                    assert.ok(adjacent[0] === point[0] && (side === 'top' ? adjacent[1] < point[1] : adjacent[1] > point[1]));
                }
            }
        }
        const outgoing = graph.edges.find(edge => edge.from === 'chart' && edge.to === 'parallel');
        const returning = graph.edges.find(edge => edge.from === 'parallel' && edge.to === 'chart');
        const upperOutgoing = graph.edges.find(edge => edge.from === 'chart' && edge.to === 'one');
        const upperReturning = graph.edges.find(edge => edge.from === 'one' && edge.to === 'chart');
        for (const [incoming, returnEdge] of [[upperOutgoing, upperReturning], [outgoing, returning]]) {
            assert.equal(Math.abs(incoming.line.points.at(-1)[1] - returnEdge.line.points[0][1]), 48,
                'Decision card left ports match the feature workflow branch spacing');
        }
        assert.equal(Math.abs(outgoing.line.points[0][0] - returning.line.points.at(-1)[0]), 48,
            'Chart bottom ports match the feature workflow branch spacing');
        assert.equal(Math.abs(upperOutgoing.line.points[0][0] - upperReturning.line.points.at(-1)[0]), 48,
            'Chart top ports match the feature workflow branch spacing');
        assert.equal(returning.line.points.length, 3, 'Parallel review route has only one bend');
        assert.equal(crossingCount([outgoing, returning]), 0, 'Parallel review route does not cross the outgoing path');
        assertAvoidsCards(graph.edges, positions);
    }
});

test('Wayfinder review arrows use the full-size corner when space permits', () => {
    const workflow = workflows.find(item => item.id === 'wayfinder');
    const graph = projectGraph(workflow, {
        workflow: 'wayfinder', currentStepId: 'chart', status: 'ready', history: [], inferredHistory: []
    });
    for (const from of ['one', 'parallel']) {
        const edge = graph.edges.find(item => item.from === from && item.to === 'chart');
        const commands = [...edge.line.d.matchAll(/([MLQ]) ([^MLQ]+)/g)];
        const curve = commands.findIndex(([, command]) => command === 'Q');
        assert.ok(curve > 0);
        const before = commands[curve - 1][2].trim().split(/\s+/).map(Number).slice(-2);
        const control = commands[curve][2].trim().split(/\s+/).map(Number).slice(0, 2);
        assert.equal(Math.hypot(before[0] - control[0], before[1] - control[1]), 20,
            `${from} review arrow uses the larger corner`);
    }
});

test('other workflows use half-length straight arrows without changing Wayfinder', () => {
    for (const [workflowId, from, to] of [
        ['feature', 'shape', 'spec'],
        ['optimization', 'baseline', 'approach'],
        ['simplification', 'identify', 'scope'],
        ['architecture', 'survey', 'design']
    ]) {
        const workflow = workflows.find(item => item.id === workflowId);
        const graph = projectGraph(workflow, null);
        const edge = graph.edges.find(item => item.from === from && item.to === to);
        assert.equal(edge.line.points.length, 2, `${workflowId} retains a straight connector`);
        assert.equal(edge.line.points[1][0] - edge.line.points[0][0], 64.5,
            `${workflowId} connector is half its previous 129px length`);
    }
    const graph = projectGraph(workflows.find(item => item.id === 'wayfinder'), null);
    const decision = graph.steps.find(item => item.step.id === 'one').point;
    assert.equal(graph.end.point.x - (decision.x + decision.width), 129, 'Wayfinder spacing is unchanged');
});

test('Wayfinder completion sits close to the decision cards', () => {
    const workflow = workflows.find(item => item.id === 'wayfinder');
    for (const currentStepId of ['chart', 'one', 'parallel']) {
        const graph = projectGraph(workflow, {
            workflow: 'wayfinder', currentStepId, status: 'ready', history: [], inferredHistory: []
        });
        const right = Math.max(...graph.steps.filter(item => ['one', 'parallel'].includes(item.step.id))
            .map(({ point }) => point.x + point.width));
        const gap = graph.end.point.x - right;
        assert.ok(gap > 0 && gap <= 160, `Completion is ${gap}px from the decision cards`);
    }
});

test('Wayfinder finish arrows leave right and enter completion with one bend', () => {
    const workflow = workflows.find(item => item.id === 'wayfinder');
    for (const [currentStepId, status] of [
        ['chart', 'ready'], ['one', 'ready'], ['parallel', 'ready'],
        ['chart', 'choosing'], ['one', 'choosing'], ['parallel', 'choosing']
    ]) {
        const graph = projectGraph(workflow, {
            workflow: 'wayfinder', currentStepId, status, history: [], inferredHistory: []
        });
        for (const [from, side] of [['one', 'top'], ['parallel', 'bottom']]) {
            const edge = graph.edges.find(item => item.from === from && item.to === '$complete');
            const card = graph.steps.find(item => item.step.id === from).point;
            const end = graph.end.point;
            const [start, bend, tip] = edge.line.points;
            assert.equal(edge.line.points.length, 3, `${from} finish arrow has one bend`);
            assert.equal(start[0], card.x + card.width, `${from} finish arrow leaves the right side`);
            assert.equal(bend[1], start[1]);
            assert.ok(bend[0] > start[0]);
            assert.equal(tip[0], bend[0]);
            assert.equal(tip[1], side === 'top' ? end.top : end.y + end.height);
            assert.ok(side === 'top' ? bend[1] < tip[1] : bend[1] > tip[1]);
            const loop = graph.edges.find(item => item.from === from && item.to === from);
            assert.equal(Math.abs(start[1] - loop.line.points.at(-1)[1]), 48,
                `${from} finish and repeat arrows use 48px port spacing`);
        }
    }
});

test('Wayfinder switch and loop connectors remain distinct', () => {
    const workflow = workflows.find(item => item.id === 'wayfinder');
    for (const [currentStepId, status] of [
        ['chart', 'ready'], ['one', 'ready'], ['parallel', 'ready'],
        ['chart', 'choosing'], ['one', 'choosing'], ['parallel', 'choosing']
    ]) {
        const graph = projectGraph(workflow, {
            workflow: 'wayfinder', currentStepId, status, history: [], inferredHistory: []
        });
        const positions = new Map(graph.steps.map(({ step, point }) => [step.id, point]));
        const down = graph.edges.find(edge => edge.from === 'one' && edge.to === 'parallel');
        const up = graph.edges.find(edge => edge.from === 'parallel' && edge.to === 'one');
        const upper = positions.get('one');
        const lower = positions.get('parallel');
        assert.equal(down.line.points[0][1], upper.y + upper.height);
        assert.equal(down.line.points.at(-1)[1], lower.top);
        assert.equal(up.line.points[0][1], lower.top);
        assert.equal(up.line.points.at(-1)[1], upper.y + upper.height);
        for (const [first, second] of [[down.line.points[0], up.line.points.at(-1)],
            [down.line.points.at(-1), up.line.points[0]]]) {
            assert.equal(Math.abs(first[0] - second[0]), 48, 'Switch arrow ports match feature workflow branch spacing');
        }
        const loop = graph.edges.find(edge => edge.from === 'parallel' && edge.to === 'parallel');
        for (const point of [down.line.points.at(-1), up.line.points[0]]) {
            assert.ok(Math.abs(loop.line.points[0][0] - point[0]) >= 48,
                'Parallel repeat and switch arrow ports have the same spacing');
        }
        assert.equal(crossingCount([down, up]), 0, 'Switch arrows do not cross');
    }
    const graph = projectGraph(workflow, {
        workflow: 'wayfinder', currentStepId: 'chart', status: 'ready', history: [], inferredHistory: []
    });
    const switchEdge = graph.edges.find(edge => edge.from === 'one' && edge.to === 'parallel');
    const reverseEdge = graph.edges.find(edge => edge.from === 'parallel' && edge.to === 'one');
    const loopEdge = graph.edges.find(edge => edge.from === 'parallel' && edge.to === 'parallel');
    for (const edge of [switchEdge, reverseEdge, loopEdge]) {
        for (const [index, point] of edge.line.points.slice(1).entries()) {
            const previous = edge.line.points[index];
            assert.ok(previous[0] === point[0] || previous[1] === point[1], 'Connector segments remain orthogonal');
        }
    }
    for (const point of [switchEdge.line.points[0], switchEdge.line.points.at(-1)]) {
        for (const other of [reverseEdge.line.points[0], reverseEdge.line.points.at(-1)]) {
            assert.ok(Math.hypot(point[0] - other[0], point[1] - other[1]) >= 10,
                'Opposite switch arrows use separate ports');
        }
    }
    const verticalSegments = edge => edge.line.points.slice(1).map((point, index) => [edge.line.points[index], point])
        .filter(([a, b]) => a[0] === b[0]);
    for (const [a, b] of verticalSegments(switchEdge)) {
        for (const [c, d] of verticalSegments(loopEdge)) {
            const sharedLength = Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1]))
                - Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1]));
            if (sharedLength > 20) {
                assert.ok(Math.abs(a[0] - c[0]) >= 12,
                    `Switch and loop arrows run only ${Math.abs(a[0] - c[0])}px apart for ${sharedLength}px`);
            }
        }
    }
});

test('workflow arrows avoid intervening cards', () => {
    const workflow = {
        steps: [
            { id: 'start', column: 0, row: 1 },
            { id: 'upper', column: 1, row: 0 },
            { id: 'lower', column: 1, row: 1 }
        ],
        end: { column: 2, row: 0 },
        edges: [{ from: 'start', to: null }]
    };
    const graph = projectGraph(workflow, null);
    const positions = new Map(graph.steps.map(({ step, point }) => [step.id, point]));
    positions.set('$complete', graph.end.point);
    assertAvoidsCards(graph.edges, positions);
    const straight = projectGraph({
        ...workflow,
        steps: workflow.steps.map(step => step.id === 'start' ? { ...step, row: 0 } : step)
    }, null);
    const straightPositions = new Map(straight.steps.map(({ step, point }) => [step.id, point]));
    straightPositions.set('$complete', straight.end.point);
    assertAvoidsCards(straight.edges, straightPositions);
});

test('workflow connectors also use alternate card sides to avoid crossings', () => {
    const steps = [['1', 0, 0], ['2', 1, 0], ['5', 1, 1], ['3', 2, 0], ['4', 2, 1], ['6', 3, 0]]
        .map(([id, column, row]) => ({ id, column, row }));
    const edges = [['1', '2'], ['2', '3'], ['2', '4'], ['1', '5'], ['3', '6'], ['4', '6'],
        ['1', '3'], ['2', '6'], ['5', '6']].map(([from, to]) => ({ from, to }));
    const graph = projectGraph({ steps, edges, end: { column: 4, row: 0 } }, null);
    const positions = new Map(graph.steps.map(({ step, point }) => [step.id, point]));
    positions.set('$complete', graph.end.point);
    assert.equal(crossingCount(graph.edges), 0);
    assertAvoidsCards(graph.edges, positions);
    const edge = graph.edges.find(item => item.from === '5' && item.to === '6');
    assert.equal(edge.line.points[0][1], positions.get('5').y + positions.get('5').height);
    assert.equal(edge.line.points.at(-1)[1], positions.get('6').y + positions.get('6').height);
});

test('cyclic ticket arrows clear intervening cards and stay inside the canvas', () => {
    const graph = ticketLayout([[3], [1], [2]].map((blockedBy, index) => ({
        source: `${index + 1}`, number: index + 1, blockedBy
    })));
    assertAvoidsCards(graph.edges, graph.positions);
    for (const edge of graph.edges) {
        assert.ok(pathPoints(edge.line.d).every(([x, y]) =>
            x >= 0 && x <= graph.graphWidth && y >= 0 && y <= graph.graphHeight));
    }
});

test('workflow loop arrows connect outside expanded cards and session headers', () => {
    const workflow = {
        steps: [{ id: 'spec', column: 0, row: 0 }, { id: 'implement-spec', column: 1, row: 0 }],
        end: { column: 2, row: 0 },
        edges: [{ from: 'implement-spec', to: 'spec' }, { from: 'implement-spec', to: 'implement-spec' }]
    };
    const work = {
        status: 'awaiting-confirmation', currentStepId: 'implement-spec', sessionId: 'fixture', history: [],
        project: { source: '.scratch/fixture/spec.md', tickets: [{ status: 'claimed' }] }
    };
    const graph = projectGraph(workflow, work);
    const source = graph.steps.find(({ step }) => step.id === 'implement-spec').point;
    const target = graph.steps.find(({ step }) => step.id === 'spec').point;
    const backward = graph.edges.find(edge => edge.to === 'spec');
    const loop = graph.edges.find(edge => edge.to === 'implement-spec');
    assert.equal(pathPoints(backward.line.d)[0][1], source.y + source.height);
    assert.equal(backward.line.points.at(-1)[1], target.y + target.height);
    assert.equal(pathPoints(loop.line.d)[0][1], source.top);
});

test('ticket arrows do not hide one another along shared routes or at arrowheads', () => {
    const blockers = [[], [1], [1, 2], [2], [1], [2, 3, 4, 5]];
    const graph = ticketLayout(blockers.map((blockedBy, index) => ({
        source: `${index + 1}`, number: index + 1, blockedBy
    })));
    const segments = edge => {
        const commands = [...edge.line.d.matchAll(/([MLQ]) ([^MLQ]+)/g)]
            .map(([, command, value]) => ({ command, point: value.trim().split(/\s+/).map(Number).slice(-2) }));
        return commands.slice(1).flatMap(({ command, point }, index) =>
            command === 'L' ? [[commands[index].point, point]] : []);
    };
    for (const [index, first] of graph.edges.entries()) {
        for (const second of graph.edges.slice(index + 1)) {
            if (first.to === second.to) {
                const end = edge => pathPoints(edge.line.d).at(-1);
                assert.ok(Math.hypot(...end(first).map((value, axis) => value - end(second)[axis])) >= 8,
                    `${first.from} -> ${first.to} shares an arrowhead with ${second.from} -> ${second.to}`);
            }
            for (const [a, b] of segments(first)) {
                for (const [c, d] of segments(second)) {
                    const axis = a[0] === b[0] && c[0] === d[0] && a[0] === c[0] ? 1
                        : a[1] === b[1] && c[1] === d[1] && a[1] === c[1] ? 0 : -1;
                    if (axis < 0) continue;
                    const overlap = Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis]))
                        - Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis]));
                    assert.ok(overlap <= 2, `${first.from} -> ${first.to} overlaps ${second.from} -> ${second.to} by ${overlap}px`);
                }
            }
        }
    }
});

test('aligned ticket arrows stay straight when a free shared port is available', () => {
    const blockers = [[], [1], [1, 2], [2], [1], [2, 3, 4, 5]];
    const graph = ticketLayout(blockers.map((blockedBy, index) => ({
        source: `${index + 1}`, number: index + 1, blockedBy
    })));
    for (const [from, to] of [['2', '3'], ['3', '6']]) {
        const edge = graph.edges.find(edge => edge.from === from && edge.to === to);
        assert.doesNotMatch(edge.line.d, /Q/, `${from} -> ${to} can use a straight, unshared lane`);
    }
});

function assertShaftClearance(graph) {
    for (const edge of graph.edges) {
        const commands = [...edge.line.d.matchAll(/([MLQ]) ([^MLQ]+)/g)]
            .map(([, command, value]) => ({ command, point: value.trim().split(/\s+/).map(Number).slice(-2) }));
        const before = commands.at(-2);
        if (before.command !== 'Q') continue;
        const end = commands.at(-1).point;
        const shaft = Math.hypot(end[0] - before.point[0], end[1] - before.point[1]);
        assert.ok(shaft >= 10, `${edge.from} -> ${edge.to} has only ${shaft}px after its final bend`);
    }
}

test('ticket arrowheads have a clear straight shaft after the final bend', () => {
    const blockers = [[], [1], [1, 2], [2], [1], [2, 3, 4, 5]];
    const graph = ticketLayout(blockers.map((blockedBy, index) => ({
        source: `${index + 1}`, number: index + 1, blockedBy
    })));
    assertShaftClearance(graph);
});

test('cyclic ticket arrows do not reverse into the arrowhead', () => {
    const graph = ticketLayout([[1, 2], [1], [1]].map((blockedBy, index) => ({
        source: `${index + 1}`, number: index + 1, blockedBy
    })));
    assertAvoidsCards(graph.edges, graph.positions);
    assertShaftClearance(graph);
});
