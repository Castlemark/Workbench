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
        project: { source: '.scratch/route/map.md', tickets: [] }
    };
    const unfinished = projectGraph(wayfinder, work);
    assert.equal(unfinished.steps.find(({ step }) => step.id === 'chart').status, 'From artifacts');
    assert.deepEqual(unfinished.steps.filter(step => step.action === 'choose').map(({ step }) => step.id), ['one', 'parallel']);
    assert.equal(unfinished.end.choice, null, 'A mapped route cannot finish during charting');

    const noMap = projectGraph(wayfinder, { ...work, trackerFolder: undefined, project: undefined, pendingOutcome: {} });
    assert.equal(noMap.end.choice, 'Clear route; no map needed');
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
