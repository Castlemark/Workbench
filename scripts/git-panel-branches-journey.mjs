import assert from 'node:assert/strict';
import { createGitPanelFixture } from './git-panel-fixture.mjs';

export async function runBranchManagement(desktopWindow) {
    const fixture = await createGitPanelFixture(desktopWindow);
    const head = 'a'.repeat(40);
    const older = 'b'.repeat(40);
    const remote = 'refs/remotes/origin/topic';
    const local = 'refs/heads/topic';
    const confirmation = 'Delete topic from origin?';
    try {
        fixture.historyCommits = [{ id: head, parents: [older], subject: 'Current' },
            { id: older, parents: [], subject: 'Older commit' }];
        const refs = [{ name: 'refs/heads/main', oid: head },
            { name: local, oid: older, upstream: remote, upstreamRemote: 'origin' }, { name: remote, oid: older }];
        fixture.response = { ...fixture.response, head: { kind: 'branch', branch: 'main', oid: head }, refs };
        await fixture.openPanel();
        assert.ok(await fixture.evaluate(`['#git-refresh', '#git-browse-toggle', '#git-maximize'].every(selector => {
            const { width, height } = document.querySelector(selector).getBoundingClientRect();
            return width > 0 && width === height;
        })`), 'Git toolbar icon buttons are square');
        const menuOpen = `document.querySelector('#git-branch-menu')?.matches(':popover-open')`;
        const openContext = selector => fixture.evaluate(`document.querySelector(${JSON.stringify(selector)})
            .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 240, clientY: 180 }))`);
        await fixture.until(`document.querySelector('[data-commit="${older}"]')`);
        await openContext(`[data-commit="${older}"] .git-history-subject`);
        await fixture.until(menuOpen);
        assert.equal(await fixture.evaluate(`getComputedStyle(document.querySelector('[data-branch-action="create-branch"]')).borderTopWidth`), '0px');
        await fixture.evaluate(`document.querySelector('[data-branch-action="checkout-commit"]').click()`);
        assert.match(await fixture.evaluate(`document.querySelector('#git-branch-heading').textContent`), /bbbbbbbb.*detached HEAD/);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-submit').textContent`), 'Yes, checkout');
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        assert.equal(fixture.preparedAction, undefined, 'Cancel does not prepare detached checkout');
        await openContext(`[data-commit="${older}"] .git-history-subject`);
        await fixture.evaluate(`document.querySelector('[data-branch-action="create-branch"]').click()`);
        assert.match(await fixture.evaluate(`document.querySelector('#git-branch-heading').textContent`), /Create branch at commit bbbbbbbb/);
        assert.ok(await fixture.evaluate(`(() => {
            const checkbox = document.querySelector('#git-branch-checkout-after').getBoundingClientRect();
            const name = document.querySelector('#git-branch-name').getBoundingClientRect();
            return Math.abs(checkbox.left - name.left) < 1 && checkbox.width < name.width / 2;
        })()`), 'The checkout checkbox aligns with the name field without stretching');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-submit').disabled`), true);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-force-field').checkVisibility()`), false);
        await fixture.evaluate(`(() => { const name = document.querySelector('#git-branch-name');
            name.value = 'topic';
            name.dispatchEvent(new Event('input'));
        })()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-force-field').checkVisibility()`), true);
        await fixture.evaluate(`(() => { const name = document.querySelector('#git-branch-name');
            name.value = 'new-topic';
            name.dispatchEvent(new Event('input'));
            document.querySelector('#git-branch-checkout-after').click();
            document.querySelector('#git-branch-form').requestSubmit(); })()`);
        await fixture.until(`document.querySelector('#git-operation-status').textContent.includes('Running')`);
        assert.deepEqual(fixture.preparedAction, { action: 'create-branch', version: 'v1', target: older,
            name: 'new-topic', checkout: true });
        fixture.completeAction();
        await fixture.until(`document.querySelector('#git-operation-status').textContent.includes('Completed.')`);

        fixture.preparedResponse = { confirmation };
        await openContext(`[data-git-ref="${remote}"]`);
        await fixture.until(menuOpen);
        await fixture.evaluate(`document.querySelector('[data-branch-action="delete-branch"]').click()`);
        await fixture.until(`document.querySelector('#git-branch-confirmation').textContent === ${JSON.stringify(confirmation)}`);
        assert.equal(fixture.preparedAction.target, remote, 'The combined badge targets its remote portion');
        const previousExecution = fixture.executedAction;
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        assert.equal(fixture.executedAction, previousExecution, 'Cancel does not execute remote deletion');
        await openContext(`[data-git-ref="${remote}"]`);
        await fixture.until(menuOpen);
        await fixture.evaluate(`document.querySelector('[data-branch-action="delete-branch"]').click()`);
        await fixture.until(`document.querySelector('#git-branch-confirmation').textContent === ${JSON.stringify(confirmation)}`);
        await fixture.evaluate(`document.querySelector('#git-branch-confirm').click()`);
        await fixture.until(`document.querySelector('#git-operation-status').textContent.includes('Running')`);
        assert.deepEqual(fixture.executedAction, { preparation: 'fixture-preparation', confirmation });
        fixture.completeAction();
        await fixture.until(`document.querySelector('#git-operation-status').textContent.includes('Completed.')`);

        fixture.preparedResponse = undefined;
        await fixture.evaluate(`const row = document.querySelector('[data-commit="${older}"]');
            row.focus();
            row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));`);
        await fixture.until(menuOpen);
        await fixture.evaluate(`document.querySelector('#git-branch-menu button[data-menu-ref="${local}"]').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('[data-branch-action="rename-branch"]').textContent`), 'Rename Branch…');
        await fixture.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape',
            bubbles: true, cancelable: true }));`);
        await fixture.evaluate(`const badge = document.querySelector('[data-git-ref="${local}"]');
            for (const type of ['click', 'click', 'dblclick']) {
                badge.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 2 }));
            }`);
        await fixture.until(`document.querySelector('#git-operation-status').textContent.includes('Running')`);
        assert.equal(fixture.preparedAction.action, 'checkout-branch');
        assert.equal(fixture.preparedAction.target, local);
        fixture.completeAction();
        await fixture.until(`document.querySelector('#git-operation-status').textContent.includes('Completed.')`);

        const heldPreparation = Promise.withResolvers();
        const started = Promise.withResolvers();
        fixture.preparationGate = { started: started.resolve, result: heldPreparation.promise };
        try {
            const lastExecution = fixture.executedAction;
            await openContext(`[data-commit="${older}"] .git-history-subject`);
            await fixture.evaluate(`document.querySelector('[data-branch-action="checkout-commit"]').click();
                document.querySelector('#git-branch-form').requestSubmit();`);
            await started.promise;
            await fixture.evaluate(`document.querySelector('#git-close').click()`);
            heldPreparation.resolve();
            await fixture.openPanel();
            assert.equal(fixture.executedAction, lastExecution, 'Closing the Git panel cancels a pending graph action');
        } finally {
            heldPreparation.resolve();
        }
    } finally {
        await fixture.close();
    }
}
