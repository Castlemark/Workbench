import test from 'node:test';
import assert from 'node:assert/strict';
import { createGitPanelRefresh } from '../src/git-panel-refresh.mjs';

function fixture() {
    const pending = [];
    const applied = [];
    const errors = [];
    const loading = [];
    let open = true;
    const refresh = createGitPanelRefresh({
        read() {
            const result = Promise.withResolvers();
            pending.push(result);
            return result.promise;
        },
        canRead: () => open,
        apply: snapshot => applied.push(snapshot),
        onError: error => errors.push(error),
        onLoading: value => loading.push(value)
    });
    return { refresh, pending, applied, errors, loading, close() { open = false; refresh.invalidate(); } };
}

test('panel refresh shares foreground reads and ignores superseded background responses', async () => {
    const { refresh, pending, applied, loading } = fixture();
    const background = refresh.refresh({ background: true });
    const foreground = refresh.refresh();
    assert.equal(refresh.refresh(), foreground);
    pending[1].resolve({ version: 'current' });
    await foreground;
    pending[0].resolve({ version: 'stale' });
    await background;
    assert.deepEqual(applied, [{ version: 'current' }]);
    assert.equal(loading.at(-1), false);
});

test('invalidating a read releases the next view without displaying late failures', async () => {
    const { refresh, pending, applied, errors } = fixture();
    const before = refresh.refresh();
    refresh.invalidate();
    const after = refresh.refresh();
    pending[0].reject(new Error('Old checkout failed'));
    pending[1].resolve({ version: 'reopened' });
    await Promise.all([before, after]);
    assert.deepEqual(applied, [{ version: 'reopened' }]);
    assert.deepEqual(errors, []);
});

test('running operations refresh until completion and closing stops further polling', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { refresh, pending, applied, close } = fixture();
    const first = refresh.refresh();
    pending[0].resolve({ operation: { state: 'running' } });
    await first;
    t.mock.timers.tick(500);
    assert.equal(pending.length, 2);
    pending[1].resolve({ operation: { state: 'succeeded' } });
    await refresh.refresh();
    t.mock.timers.tick(500);
    assert.equal(pending.length, 2);
    assert.equal(applied.at(-1).operation.state, 'succeeded');
    const runningAgain = refresh.refresh();
    pending[2].resolve({ operation: { state: 'running' } });
    await runningAgain;
    close();
    t.mock.timers.tick(500);
    await refresh.refresh();
    assert.equal(pending.length, 3);
});

test('current refresh failures are reported and a later refresh can recover', async () => {
    const { refresh, pending, applied, errors, loading } = fixture();
    const failed = refresh.refresh();
    pending[0].reject(new Error('Repository unavailable'));
    await failed;
    assert.equal(errors[0].message, 'Repository unavailable');
    assert.equal(loading.at(-1), false);
    const retry = refresh.refresh();
    pending[1].resolve({ version: 'recovered' });
    await retry;
    assert.deepEqual(applied, [{ version: 'recovered' }]);
});
