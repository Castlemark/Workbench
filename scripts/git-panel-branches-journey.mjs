import assert from 'node:assert/strict';
import { createGitPanelFixture } from './git-panel-fixture.mjs';

export async function runBranchManagement(desktopWindow) {
    const oid = 'a'.repeat(40);
    const older = 'b'.repeat(40);
    const target = 'refs/remotes/origin/topic';
    const confirmation = 'Delete topic from origin? This removes the branch on the remote.';
    async function withFixture(test) {
        const fixture = await createGitPanelFixture(desktopWindow);
        try {
            fixture.response = { ...fixture.response, head: { kind: 'branch', branch: 'main', oid },
                refs: ['refs/heads/main', target, 'refs/remotes/upstream/topic'].map(name => ({ name, oid })) };
            fixture.historyCommits = [{ id: oid, parents: [older], subject: 'Current' },
                { id: older, parents: [], subject: 'Older commit' }];
            await fixture.openPanel();
            await fixture.until(`document.querySelector('#git-branches')?.disabled === false`);
            await test(fixture);
        } finally {
            await fixture.close();
        }
    }
    await withFixture(async fixture => {
        fixture.preparedResponse = { confirmation };
        await fixture.evaluate(`document.querySelector('#git-branches').click();
            const refs = document.querySelector('#git-branch-ref');
            refs.value = ${JSON.stringify(target)};
            refs.dispatchEvent(new Event('change'));
            document.querySelector('#git-branch-delete').click();`);
        await fixture.until(`document.querySelector('#git-branch-confirmation')?.textContent === ${JSON.stringify(confirmation)}`);
        assert.deepEqual(fixture.preparedAction, { action: 'delete-branch', version: 'v1', target });
        assert.equal(fixture.executedAction, undefined);
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        await fixture.until(`!document.querySelector('#git-branch-dialog').open`);
        assert.equal(fixture.executedAction, undefined);

        await fixture.evaluate(`document.querySelector('#git-branches').click();
            const ref = document.querySelector('#git-branch-ref');
            ref.value = ${JSON.stringify(target)};
            ref.dispatchEvent(new Event('change'));
            document.querySelector('#git-branch-delete').click();`);
        await fixture.until(`document.querySelector('#git-branch-confirmation')?.textContent === ${JSON.stringify(confirmation)}`);
        await fixture.evaluate(`document.querySelector('#git-branch-confirm').click()`);
        await fixture.until(`document.querySelector('#git-operation-status').textContent.includes('Running')`);
        assert.deepEqual(fixture.executedAction, { preparation: 'fixture-preparation', confirmation });
        fixture.completeAction();
        await fixture.until(`document.querySelector('#git-operation-status').textContent.includes('Completed.')`);
        await fixture.evaluate(`document.querySelector('#git-branches').click()`);
        assert.deepEqual(await fixture.evaluate(`Array.from(document.querySelector('#git-branch-ref optgroup[label="Remote branches"]').children)
            .map(option => option.value)`), ['refs/remotes/upstream/topic']);
    });

    await withFixture(async fixture => {
        await fixture.until(`document.querySelector('#git-history [aria-label^="Older commit ("]')`);
        await fixture.evaluate(`document.querySelector('#git-history [aria-label^="Older commit ("]').click();
            document.querySelector('#git-branches').click()`);
        await fixture.until(`document.querySelector('#git-branch-start')?.value === ${JSON.stringify(older)}`);
        fixture.preparedResponse = { confirmation: 'Replace refs/heads/topic at the selected commit?' };
        await fixture.evaluate(`const name = document.querySelector('#git-branch-create-name');
            name.value = 'topic';
            name.dispatchEvent(new Event('input'));
            document.querySelector('#git-branch-create-checkout').click();
            document.querySelector('#git-branch-create-force').click();
            document.querySelector('#git-branch-create').click();`);
        await fixture.until(`document.querySelector('#git-branch-confirmation').textContent.startsWith('Replace ')`);
        assert.deepEqual(fixture.preparedAction, { action: 'create-branch', version: 'v1', target: older,
            name: 'topic', checkout: true, force: true });
        await fixture.evaluate(`document.querySelector('#git-branch-confirm').click()`);
        await fixture.until(`document.querySelector('#git-operation-status').textContent.includes('Running')`);
        assert.deepEqual(fixture.executedAction, { preparation: 'fixture-preparation', confirmation: fixture.preparedResponse.confirmation });
        fixture.completeAction();
        await fixture.until(`!document.querySelector('#git-branches').disabled`);
    });

    await withFixture(async fixture => {
        fixture.executeError = new Error('Branch is already checked out in another worktree.');
        await fixture.evaluate(`document.querySelector('#git-branches').click();
            const remotes = document.querySelector('#git-branch-ref');
            remotes.value = 'refs/remotes/upstream/topic';
            remotes.dispatchEvent(new Event('change'));
            document.querySelector('#git-branch-checkout').click();`);
        await fixture.until(`document.querySelector('#git-operation-status').textContent.includes('already checked out in another worktree')`);
        assert.deepEqual(fixture.preparedAction, { action: 'checkout-branch', version: 'v1',
            target: 'refs/remotes/upstream/topic', name: 'topic' });
        assert.deepEqual(fixture.executedAction, { preparation: 'fixture-preparation' });
    });

    await withFixture(async fixture => {
        const heldPreparation = Promise.withResolvers();
        fixture.preparationGate = { started() {}, result: heldPreparation.promise };
        try {
            await fixture.until(`document.querySelector('#git-history [aria-label^="Older commit ("]')`);
            await fixture.evaluate(`document.querySelector('#git-history [aria-label^="Older commit ("]').click();
                document.querySelector('#git-branches').click();
                document.querySelector('#git-branch-detach').click();`);
            const expected = { action: 'checkout-commit', version: 'v1', target: older };
            await fixture.until(`document.querySelector('#git-branch-confirmation').textContent.includes('Preparing')`);
            await fixture.evaluate(`document.querySelector('#git-close').click()`);
            heldPreparation.resolve();
            await fixture.openPanel();
            await fixture.until(`!document.querySelector('#git-branches').disabled`);
            assert.deepEqual(fixture.preparedAction, expected);
            assert.equal(fixture.executedAction, undefined, 'A late preparation does not execute in a reopened panel');
        } finally {
            heldPreparation.resolve();
        }
    });
}
