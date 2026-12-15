import assert from 'node:assert/strict';
import test from 'node:test';
import { createSurfaceExit } from '../src/motion.mjs';

test('reopening a surface invalidates its exit without waiting for the old animation', async () => {
    const exit = createSurfaceExit();
    const old = Promise.withResolvers();
    const leaving = exit.wait([{ finished: old.promise }]);
    exit.invalidate();
    assert.equal(await leaving, false);

    const next = Promise.withResolvers();
    const current = exit.wait([{ finished: next.promise }]);
    old.reject(new Error('Cancelled on reopen'));
    next.resolve();
    assert.equal(await current, true);
    assert.equal(await exit.wait([]), true);
});
