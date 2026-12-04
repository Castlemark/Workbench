import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkflowCompletion } from '../src/workflow-completion.mjs';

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
