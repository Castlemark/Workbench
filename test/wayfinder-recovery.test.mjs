import test from 'node:test';
import assert from 'node:assert/strict';
import { configureWayfinderRecovery } from '../src/wayfinder-recovery.mjs';

test('a late recovery inspection cannot update a different work item', async () => {
    const nodes = new Map([
        ['#chat-wayfinder-recovery', {}],
        ['#chat-wayfinder-recovery-result', {}],
        ['#chat-wayfinder-inspect-recovery', {}],
        ['#chat-wayfinder-clear-journal', {}],
        ['#chat-wayfinder-recover-claim', {}]
    ]);
    const recovery = nodes.get('#chat-wayfinder-recovery');
    recovery.querySelector = selector => nodes.get(selector);
    const dialog = { open: true, querySelector: selector => nodes.get(selector) };
    const work = { trackerFolder: '.scratch/first' };
    const workflow = { id: 'wayfinder' };
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const errors = [];
    configureWayfinderRecovery(dialog, work, workflow, { inspect: () => pending }, error => errors.push(error));
    const inspecting = nodes.get('#chat-wayfinder-inspect-recovery').onclick();
    configureWayfinderRecovery(dialog, { trackerFolder: '.scratch/second' }, workflow,
        { inspect: async () => ({ journal: { status: 'none' }, claims: [] }) }, error => errors.push(error));
    await nodes.get('#chat-wayfinder-inspect-recovery').onclick();
    finish({ journal: { status: 'rolled-back', fingerprint: 'old' }, claims: [] });
    await inspecting;
    assert.match(nodes.get('#chat-wayfinder-recovery-result').textContent, /No recovery journal found/);
    assert.equal(nodes.get('#chat-wayfinder-clear-journal').hidden, true);
    assert.deepEqual(errors, []);
});
