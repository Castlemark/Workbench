import assert from 'node:assert/strict';
import test from 'node:test';
import { createRoadmapReview, createWorkflowCompletion } from '../src/workflow-completion.mjs';

test('retrying a failed push only resumes delivery', async () => {
    const calls = [];
    const failure = new Error('Push failed');
    const completion = createWorkflowCompletion({
        isCompleted: () => false,
        hasBranch: true,
        finish: async () => calls.push('finish'),
        deliver: async method => {
            calls.push(method);
            if (method === 'pr') {
                if (calls.length === 3) throw failure;
                return 'compare link';
            }
        }
    });
    const progress = () => {};
    assert.deepEqual(await completion.run('pr', progress), { status: 'failed', phase: 'delivery', error: failure });
    assert.deepEqual(await completion.run('pr', progress), { status: 'delivered', result: 'compare link' });
    assert.deepEqual(calls, ['finish', 'commit', 'pr', 'pr']);
});

test('finish only commits without delivery, even if a refresh confirmed a lost finish response', async () => {
    let completed = false;
    const calls = [];
    const failure = new Error('Connection interrupted');
    const completion = createWorkflowCompletion({
        isCompleted: () => completed,
        hasBranch: true,
        finish: async () => {
            calls.push('finish');
            completed = true;
            throw failure;
        },
        deliver: async method => calls.push(method)
    });

    const progress = () => {};
    assert.deepEqual(await completion.run(undefined, progress), { status: 'failed', phase: 'finish', error: failure });
    assert.deepEqual(await completion.run(undefined, progress), { status: 'complete', recordsCommitted: true });
    assert.deepEqual(calls, ['finish', 'commit']);
});

test('roadmap review retries saving with the originally reviewed delivery method', async () => {
    const nodes = new Map([
        ['#finish-roadmap-option', {}], ['#finish-roadmap-toggle', {}],
        ['#finish-roadmap-review', {}], ['#finish-roadmap-entries', { focus() {} }],
        ['#complete-workflow-description', {}], ['#finish-workflow-only', {}], ['#finish-and-deliver', {}]
    ]);
    let saves = 0;
    const review = createRoadmapReview({
        dialog: { querySelector: selector => nodes.get(selector) }, enabled: true,
        propose: async () => ({ entries: '## Entry\nDetails.' }),
        save: async () => { if (++saves === 1) throw new Error('Try again'); }
    });
    nodes.get('#finish-roadmap-toggle').checked = true;
    assert.deepEqual(await review.prepare('merge', () => {}), { ready: false });
    await assert.rejects(review.prepare(undefined, () => {}), /Try again/);
    assert.equal(review.phase, 'review');
    assert.deepEqual(await review.prepare(undefined, () => {}), { ready: true, method: 'merge' });
    assert.deepEqual(await review.prepare(undefined, () => {}), { ready: true, method: 'merge' });
    assert.equal(saves, 2);
});
