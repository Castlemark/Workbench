import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutHistoryRows } from '../src/git-history-graph.mjs';

test('keeps the selected branch on one lane when another branch is listed first', () => {
    const commits = [
        { id: 'release-tip', parents: ['fork'] },
        { id: 'trunk-tip', parents: ['fork'] },
        { id: 'fork', parents: ['root'] },
        { id: 'root', parents: [] }
    ];

    const layout = layoutHistoryRows(commits, 'trunk-tip', ['trunk-tip', 'release-tip']);
    const lanes = new Map(layout.rows.map(row => [row.id, row.lane]));

    assert.equal(lanes.get('trunk-tip'), 0);
    assert.equal(lanes.get('fork'), 0);
    assert.equal(lanes.get('root'), 0);
    assert.equal(lanes.get('release-tip'), 1);
    assert.equal(layout.rows[0].parents[0].joins, true);
});

test('anchors branch-scoped history to a selected branch when HEAD is outside the view', () => {
    const commits = [
        { id: 'release-tip', parents: ['fork'] },
        { id: 'trunk-tip', parents: ['fork'] },
        { id: 'fork', parents: ['root'] },
        { id: 'root', parents: [] }
    ];

    const layout = layoutHistoryRows(commits, 'outside-view', ['release-tip', 'trunk-tip']);
    const lanes = new Map(layout.rows.map(row => [row.id, row.lane]));

    assert.equal(lanes.get('release-tip'), 0);
    assert.equal(lanes.get('fork'), 0);
    assert.equal(lanes.get('root'), 0);
    assert.equal(lanes.get('trunk-tip'), 1);
});

test('routes a merge commit through the selected branch lane and starts its side path separately', () => {
    const commits = [
        { id: 'merge', parents: ['trunk-tip', 'release-tip'] },
        { id: 'release-tip', parents: ['fork'] },
        { id: 'trunk-tip', parents: ['fork'] },
        { id: 'fork', parents: ['root'] },
        { id: 'root', parents: [] }
    ];

    const layout = layoutHistoryRows(commits, 'merge', ['merge', 'trunk-tip', 'release-tip']);
    const rows = new Map(layout.rows.map(row => [row.id, row]));

    assert.equal(rows.get('merge').lane, 0);
    assert.equal(rows.get('trunk-tip').lane, 0);
    assert.equal(rows.get('fork').lane, 0);
    assert.equal(rows.get('release-tip').lane, 1);
    assert.equal(rows.get('merge').parents[1].joins, false);
    assert.equal(rows.get('release-tip').parents[0].joins, true);
});

test('reassigns a newly loaded side parent without splitting the anchor path', () => {
    const firstPage = [
        { id: 'merge', parents: ['trunk-tip', 'release-tip'] },
        { id: 'trunk-tip', parents: ['fork'] },
        { id: 'fork', parents: ['root'] },
        { id: 'root', parents: [] }
    ];
    const secondPage = [{ id: 'release-tip', parents: ['fork'] }];

    const initial = layoutHistoryRows(firstPage, 'merge', ['merge', 'release-tip']);
    assert.equal(initial.rows[0].parents[1].lane, 0);

    const layout = layoutHistoryRows([...firstPage, ...secondPage], 'merge', ['merge', 'release-tip']);
    const rows = new Map(layout.rows.map(row => [row.id, row]));

    assert.equal(rows.get('merge').lane, 0);
    assert.equal(rows.get('trunk-tip').lane, 0);
    assert.equal(rows.get('fork').lane, 0);
    assert.equal(rows.get('release-tip').lane, 1);
    assert.equal(rows.get('merge').parents[1].lane, 1);
});

test('places a stash on a side lane and joins it to its base', () => {
    const commits = [
        { id: 'head', parents: ['base'] },
        { id: 'stash', parents: ['head'], stash: true },
        { id: 'base', parents: [] }
    ];

    const layout = layoutHistoryRows(commits, 'head', ['head']);
    const stash = layout.rows.find(row => row.id === 'stash');

    assert.equal(stash.lane, 1);
    assert.deepEqual(stash.parents, [{ id: 'head', lane: 0, joins: true, colorLane: 1 }]);
});

test('allocates side lanes from the top of the history so higher branches stay nearer the anchor', () => {
    const commits = [
        { id: 'upper-tip', parents: ['base'] },
        { id: 'head', parents: ['base'] },
        { id: 'lower-tip', parents: ['base'] },
        { id: 'base', parents: [] }
    ];

    const layout = layoutHistoryRows(commits, 'head', ['head', 'lower-tip', 'upper-tip']);
    const lanes = new Map(layout.rows.map(row => [row.id, row.lane]));

    assert.equal(lanes.get('upper-tip'), 1);
    assert.equal(lanes.get('lower-tip'), 2);
});

test('keeps a lane open for a branch whose parent is not loaded yet', () => {
    const commits = [
        { id: 'head', parents: ['base', 'unloaded-side'] },
        { id: 'old-branch-tip', parents: ['unloaded-fork'] },
        { id: 'late-tip', parents: ['base'] },
        { id: 'base', parents: [] }
    ];

    const layout = layoutHistoryRows(commits, 'head', ['head', 'old-branch-tip', 'late-tip']);
    const rows = new Map(layout.rows.map(row => [row.id, row]));

    assert.notEqual(rows.get('late-tip').lane, rows.get('old-branch-tip').lane);
    assert.equal(rows.get('old-branch-tip').parents[0].lane, rows.get('old-branch-tip').lane);
    assert.equal(rows.get('head').parents[1].unloaded, true);
    assert.equal(layout.lanes, 3);
});
