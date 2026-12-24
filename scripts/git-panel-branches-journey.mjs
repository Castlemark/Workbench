import assert from 'node:assert/strict';
import { createGitPanelFixture } from './git-panel-fixture.mjs';

export async function runBranchManagement() {
    const operationRunning = `document.querySelector('#git-message').disabled
        && !document.querySelector('#git-refresh').disabled`;
    const operationSettled = `!document.querySelector('#git-message').disabled`;
    const fixture = await createGitPanelFixture();
    const head = 'a'.repeat(40);
    const older = 'b'.repeat(40);
    const remote = 'refs/remotes/origin/topic';
    const local = 'refs/heads/topic';
    const main = 'refs/heads/main';
    const mainRemote = 'refs/remotes/origin/main';
    const topicUpstream = { target: local, remote: 'origin', branch: 'topic', localRef: remote };
    const mainUpstream = { target: main, remote: 'origin', branch: 'main', localRef: mainRemote };
    const untracked = 'refs/heads/no-upstream';
    const confirmation = 'Delete topic from origin?';
    await fixture.run(async () => {
        const stash = { name: 'stash@{0}', oid: 'c'.repeat(40), subject: 'Saved changes' };
        fixture.historyCommits = [{ id: stash.oid, parents: [head], subject: stash.subject },
            { id: head, parents: [older], subject: 'Current' },
            { id: older, parents: [], subject: 'Older commit' }];
        const refs = [{ name: main, oid: head }, { name: untracked, oid: older },
            { name: local, oid: older }, { name: remote, oid: older }, { name: mainRemote, oid: head },
            { name: 'refs/tags/release', oid: older }];
        fixture.historyRefs = () => fixture.response.refs.map(ref => ref.peeled ? { ...ref, oid: ref.peeled } : ref);
        fixture.response = { ...fixture.response, head: { kind: 'branch', branch: 'main', oid: head },
            refs: refs.map(ref => ref.name === 'refs/tags/release' ? { ...ref, oid: 'd'.repeat(40), peeled: older } : ref),
            pushOptions: { remotes: ['origin'], upstreams: [topicUpstream] },
            stashes: [stash] };
        fixture.revisionRefs = [{ name: 'refs/tags/release', tag: { tagger: 'Fixture Tagger',
            email: 'fixture@example.test', date: '2026-01-01', message: 'Release notes', oid: 'd'.repeat(40) } }];
        await fixture.openPanel();
        await fixture.until(`document.querySelector('[data-git-ref="refs/tags/release"]')`);
        assert.ok(await fixture.evaluate(`(() => {
            const badge = document.querySelector('[data-git-ref="refs/tags/release"]');
            const icon = badge.querySelector('svg');
            return badge.textContent === 'release' && icon?.getBoundingClientRect().width > 0
                && badge.closest('[role="option"]').getAttribute('aria-label').includes('tags/release');
        })()`), 'The tag badge shows its name and icon and labels its option');
        await fixture.evaluate(`document.querySelector('[data-git-ref="refs/tags/release"]').dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }))`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-menu').matches(':popover-open')`), true,
            'Right-clicking an annotated tag opens its menu');
        assert.deepEqual(await fixture.evaluate(`[...document.querySelectorAll('#git-branch-menu button')].map(button => button.textContent)`),
            ['View Details', 'Delete Tag…', 'Push Tag…', 'Create Archive', 'Copy Tag Name to Clipboard']);
        await fixture.evaluate(`document.querySelector('[data-branch-action="tag-details"]').click()`);
        await fixture.until(`document.querySelector('#git-branch-confirmation').textContent.includes('Release notes')`);
        assert.ok(await fixture.evaluate(`getComputedStyle(document.querySelector('#git-branch-confirmation')).fontSize
            === getComputedStyle(document.querySelector('#git-branch-cancel')).fontSize`),
        'Tag details body text matches the Close button font size');
        assert.match(await fixture.evaluate(`document.querySelector('#git-branch-confirmation').textContent`), /Object: d{40}\nCommit: b{40}\nTagger: Fixture Tagger/);
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        const openTagMenu = () => fixture.evaluate(`document.querySelector('[data-git-ref="refs/tags/release"] svg').dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }))`);
        await fixture.evaluate(`Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true,
            value: async text => { window.copiedTag = text; } })`);
        await openTagMenu();
        await fixture.evaluate(`document.querySelector('[data-branch-action="copy-tag"]').click()`);
        assert.equal(await fixture.evaluate('window.copiedTag'), 'release');
        await fixture.evaluate(`delete navigator.clipboard.writeText`);
        await openTagMenu();
        const centeredTagOptions = async count => assert.equal(await fixture.evaluate(`(() => {
            const dialog = document.querySelector('#git-branch-dialog');
            const { left, right } = dialog.getBoundingClientRect();
            const visible = [...dialog.querySelectorAll('#git-branch-push label')].filter(label => label.checkVisibility());
            return visible.filter(label => {
                const boxes = [...label.children].map(child => child.getBoundingClientRect());
                const start = Math.min(...boxes.map(box => box.left));
                const end = Math.max(...boxes.map(box => box.right));
                return Math.abs((start + end) / 2 - (left + right) / 2) < 1;
            }).length;
        })()`), count, 'Visible tag options are centered as label-and-checkbox pairs');
        await fixture.evaluate(`document.querySelector('[data-branch-action="push-tag"]').click()`);
        await centeredTagOptions(2);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-submit').textContent`), 'Push Tag');
        await fixture.evaluate(`document.querySelector('#git-branch-submit').click()`);
        await fixture.until(`!document.querySelector('#git-branch-dialog').open && ${operationRunning}`);
        await fixture.until(`document.querySelector('#git-progress-dialog[open]')?.textContent.includes('Push tag')`);
        assert.deepEqual(fixture.preparedAction.remotes, ['origin']);
        assert.equal(fixture.executedAction.confirmation, undefined);
        fixture.completeAction();
        await fixture.until(operationSettled);
        assert.equal(await fixture.evaluate(`Boolean(document.querySelector('#git-progress-dialog[open]'))`), false);
        fixture.executedAction = undefined;
        await openTagMenu();
        await fixture.evaluate(`document.querySelector('#git-branch-menu [data-branch-action="delete-tag"]').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-heading').textContent`),
            'Are you sure you want to delete the tag release?');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-delete-tag-remote').checked`), false);
        await centeredTagOptions(1);
        await fixture.evaluate(`document.querySelector('#git-branch-delete-tag-remote').click()`);
        await centeredTagOptions(2);
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        const submitArchive = () => fixture.evaluate(`document.querySelector('[data-git-ref="refs/tags/release"]').dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
            document.querySelector('#git-branch-menu [data-branch-action="archive"]').click();
            document.querySelector('#git-branch-submit').click()`);
        await submitArchive();
        const noGitDialog = `document.querySelector('dialog[open]') === null`;
        await fixture.until(noGitDialog);
        assert.equal(fixture.archiveInput.target, 'refs/tags/release');
        fixture.archiveDestination = 'fixture.zip';
        const archiveWrite = Promise.withResolvers();
        fixture.archiveWrite = archiveWrite.promise;
        await submitArchive();
        await fixture.until(`document.querySelector('#git-progress-dialog[open]')?.textContent.includes('Save Git archive')`);
        archiveWrite.resolve();
        await fixture.until(noGitDialog);
        fixture.preparedResponse = { confirmation: 'Delete local refs/tags/release?' };
        for (const alsoRemote of [false, true]) {
            await openTagMenu();
            await fixture.evaluate(`document.querySelector('#git-branch-menu [data-branch-action="delete-tag"]').click()`);
            if (alsoRemote) await fixture.evaluate(`document.querySelector('#git-branch-delete-tag-remote').click()`);
            assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-submit').textContent`), 'Delete Tag');
            await fixture.evaluate(`document.querySelector('#git-branch-submit').click()`);
            await fixture.until(`!document.querySelector('#git-branch-dialog').open
                && document.querySelector('#git-progress-dialog[open]') && ${operationRunning}`);
            assert.deepEqual(fixture.preparedAction.remotes, alsoRemote ? ['origin'] : undefined);
            assert.equal(fixture.preparedAction.target, 'refs/tags/release');
            assert.equal(fixture.executedAction.confirmation, fixture.preparedResponse.confirmation);
            fixture.completeAction();
            await fixture.until(operationSettled);
        }
        assert.equal(await fixture.evaluate(`document.querySelector('#git-operation-status')`), null);
        fixture.preparedResponse = undefined;
        assert.ok(await fixture.evaluate(`document.querySelector('#git-unstage-all')
            && !document.querySelector('[data-git-pending]:not([data-path])')`),
        'Changes keeps Unstage All without bulk reset or clean buttons');
        fixture.response = { ...fixture.response, version: 'push-ready',
            changes: [{ path: 'local.txt', index: 'M', worktree: 'M' }],
            pushOptions: {
                remotes: ['origin', 'backup'], upstreams: [mainUpstream, topicUpstream]
            } };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`!document.querySelector('#git-push').disabled
            && !document.querySelector('#git-history-group').hasAttribute('aria-busy')
            && document.querySelector('#git-history [data-commit="${head}"]')`);
        await fixture.evaluate(`document.querySelector('#git-history [data-commit="${head}"]').dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
            document.querySelector('#git-branch-menu [data-branch-action="create-tag"]').click()`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-branch-heading').textContent === 'Add tag to commit aaaaaaaa:'
            && document.querySelector('#git-branch-tag-type').value === 'annotated'
            && !document.querySelector('#git-branch-tag-push').checked
            && document.querySelector('#git-branch-submit').disabled`), 'The tag dialog opens for the commit with annotated, unpushed defaults and no name');
        await fixture.evaluate(`document.querySelector('#git-branch-tag-type').value = 'lightweight';
            document.querySelector('#git-branch-tag-type').dispatchEvent(new Event('change', { bubbles: true }));
            document.querySelector('#git-branch-tag-push').click();
            const tagName = document.querySelector('#git-branch-name');
            tagName.value = 'release';
            tagName.dispatchEvent(new Event('input', { bubbles: true }));`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-branch-tag-message-field').hidden
            && !document.querySelector('#git-branch-tag-remote-field').hidden
            && document.querySelector('#git-branch-submit').disabled`), 'A lightweight tag hides the message field and shows the remote field');
        await fixture.evaluate(`const remote = document.querySelector('#git-branch-tag-remote');
            remote.value = 'backup';
            remote.dispatchEvent(new Event('change', { bubbles: true }));
            document.querySelector('#git-branch-submit').click();`);
        await fixture.until(`!document.querySelector('#git-branch-dialog').open
            && ${operationRunning}`);
        assert.deepEqual(fixture.preparedAction, { action: 'create-tag', version: 'push-ready',
            target: head, name: 'release', type: 'lightweight', remote: 'backup' });
        fixture.completeAction();
        await fixture.until(operationSettled);
        fixture.response = { ...fixture.response, version: 'push-ready', operation: undefined };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`!document.querySelector('#git-panel').hasAttribute('aria-busy') && !document.querySelector('#git-push').disabled`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-pull').disabled`), false);
        await fixture.evaluate(`document.querySelector('#git-pull').click()`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-branch-dialog').open
            && !document.querySelector('#git-branch-network').hidden
            && !document.querySelector('#git-branch-mode-field').hidden`), 'The branch dialog shows the network and mode fields');
        assert.ok(await fixture.evaluate(`['#git-branch-submit', '#git-branch-cancel'].every(selector =>
            getComputedStyle(document.querySelector(selector)).fontSize
            === getComputedStyle(document.querySelector('#git-branch-target')).fontSize)`),
        'The Pull Branch subtitle matches the action buttons’ font size');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-network-source').value`), mainRemote,
            'Pull in Changes preselects the current branch upstream from the repository snapshot');
        await fixture.evaluate(`(() => {
            const source = document.querySelector('#git-branch-network-source');
            source.value = 'refs/remotes/origin/topic';
            source.dispatchEvent(new Event('change', { bubbles: true }));
            const destination = document.querySelector('#git-branch-network-destination');
            destination.value = 'topic';
            destination.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-submit').disabled`), true);
        await fixture.evaluate(`document.querySelector('#git-branch-network-checkout').click();
            document.querySelector('#git-branch-mode').value = 'squash';
            document.querySelector('#git-branch-submit').click();`);
        await fixture.until(`document.querySelector('#git-pull').getAttribute('aria-busy') === 'true'
            && !document.querySelector('#git-branch-dialog').open`);
        assert.deepEqual(fixture.preparedAction, { action: 'pull', version: 'push-ready',
            target: remote, destination: 'topic', mode: 'squash', checkout: true });
        fixture.completeAction('Checked out topic. Could not verify the fetch.');
        await fixture.until(`document.querySelector('#git-error-dialog[open] #git-error-message')?.textContent.includes('Checked out topic')`);
        await fixture.evaluate(`document.querySelector('#git-error-close').click(); document.querySelector('#git-refresh').click()`);
        await fixture.until(`!document.querySelector('#git-panel').hasAttribute('aria-busy')`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-error-dialog').open`), false);
        await fixture.until(`!document.querySelector('#git-push').disabled`);
        fixture.executedAction = undefined;
        fixture.preparedAction = undefined;
        fixture.preparedResponse = { confirmation: 'Force-push main to origin and backup?' };
        await fixture.evaluate(`document.querySelector('#git-push').click()`);
        assert.ok(await fixture.evaluate(`(() => {
            const group = document.querySelector('#git-branch-push');
            const row = group.querySelector('#git-branch-push-destinations > div');
            const remote = row.querySelector('input[type="checkbox"]').getBoundingClientRect();
            const branch = row.querySelector('input[type="text"]').getBoundingClientRect();
            const option = group.querySelector('#git-branch-push-force');
            const bounds = option.getBoundingClientRect();
            return getComputedStyle(group).borderTopWidth === '0px'
                && getComputedStyle(option).appearance === 'none'
                && Math.abs(remote.top + remote.height / 2 - branch.top - branch.height / 2) < 1
                && Math.abs(bounds.left - branch.left) < 1;
        })()`), 'Push uses borderless, aligned fields and shared Git action checkboxes');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-push-upstream').closest('label').getClientRects().length`), 0,
            'An existing upstream cannot be replaced from the Push dialog');
        await fixture.evaluate(`
            const choices = [...document.querySelectorAll('#git-branch-push-destinations input[type="checkbox"]')];
            if (!choices[0].checked || choices[1].checked) throw new Error('Expected only the upstream selected');
            choices[1].click();
            document.querySelector('#git-branch-push-force').click();
            document.querySelector('#git-branch-submit').click();`);
        await fixture.until(`!document.querySelector('#git-branch-confirm').hidden`);
        assert.deepEqual(fixture.preparedAction.destinations, [
            { remote: 'origin', branch: 'main' }, { remote: 'backup', branch: 'main' }
        ]);
        assert.equal(fixture.preparedAction.force, true);
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        await fixture.until(`document.activeElement.id === 'git-push'`);
        assert.equal(fixture.executedAction, undefined);
        fixture.preparedResponse = { confirmation: 'Force push without a lease can overwrite remote history on origin/main.' };
        await fixture.evaluate(`document.querySelector('#git-push').click();
            document.querySelector('#git-branch-push-without-lease').click();`);
        await fixture.until(`!document.querySelector('#git-branch-confirm').hidden`);
        assert.equal(fixture.preparedAction.force, 'without-lease');
        assert.equal(fixture.executedAction, undefined);
        assert.match(await fixture.evaluate(`document.querySelector('#git-branch-confirmation').textContent`), /overwrite remote history/);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-confirm').textContent`), 'Force Push Without Lease');
        assert.ok(await fixture.evaluate(`(() => {
            const warning = document.querySelector('#git-branch-warning');
            const icon = warning.querySelector('svg');
            return warning.textContent.includes('DESTRUCTIVE ACTION') && icon.getBoundingClientRect().width > 0;
        })()`), 'Unrestricted force confirmation shows a destructive warning with an icon');
        assert.ok(await fixture.evaluate(`(() => {
            const size = selector => getComputedStyle(document.querySelector(selector)).fontSize;
            const details = size('#git-branch-confirmation');
            return details === size('#git-branch-confirm') && details === size('#git-branch-cancel');
        })()`), 'Force push warning details match both button label sizes');
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        await fixture.until(`document.activeElement.id === 'git-push'`);
        assert.equal(fixture.executedAction, undefined);
        fixture.preparedResponse = { confirmation: 'Force-push main to origin with a lease?' };
        await fixture.evaluate(`document.querySelector('#git-push').click();
            document.querySelector('#git-branch-push-force').click();
            document.querySelector('#git-branch-submit').click();`);
        await fixture.until(`!document.querySelector('#git-branch-confirm').hidden`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-warning').getClientRects().length`), 0);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-push').hasAttribute('aria-busy')`), false);
        await fixture.evaluate(`document.querySelector('#git-branch-confirm').click()`);
        await fixture.until(`document.querySelector('#git-push').getAttribute('aria-busy') === 'true'
            && document.querySelector('#git-refresh').disabled === false`);
        await fixture.evaluate(`document.querySelector('#git-close').click(); document.querySelector('#project-branch').click()`);
        await fixture.until(`document.querySelector('#git-push').getAttribute('aria-busy') === 'true'`);
        assert.equal(fixture.executedAction.confirmation, fixture.preparedResponse.confirmation);
        fixture.completeAction();
        await fixture.until(`!document.querySelector('#git-push').disabled
            && !document.querySelector('#git-push').hasAttribute('aria-busy')`);
        fixture.executedAction = undefined;
        fixture.preparedAction = undefined;
        fixture.preparedResponse = undefined;
        assert.ok(await fixture.evaluate(`(() => {
            const button = document.querySelector('#git-fetch-remotes');
            const toolbar = document.querySelector('.git-history-toolbar').getBoundingClientRect();
            const refresh = document.querySelector('#git-history-refresh').getBoundingClientRect();
            const bounds = button.getBoundingClientRect();
            const icon = button.querySelector('svg');
            const drawing = icon.getBBox();
            return button.getAttribute('aria-label') === 'Fetch from Remotes'
                && icon.getBoundingClientRect().width > 0
                && Math.abs(drawing.x + drawing.width / 2 - 8) < .25
                && Math.abs(drawing.y + drawing.height / 2 - 8) < .75
                && bounds.height > 0 && bounds.right <= refresh.left
                && bounds.top >= toolbar.top && bounds.bottom <= toolbar.bottom
                && Math.abs(bounds.top - refresh.top) < 1;
        })()`), 'Fetch icon is in the History toolbar before Refresh');
        await fixture.evaluate(`document.querySelector('#git-fetch-remotes').click()`);
        await fixture.until(`document.querySelector('#git-fetch-remotes').getAttribute('aria-busy') === 'true'
            && !document.querySelector('#git-refresh').disabled`);
        assert.equal(fixture.preparedAction.action, 'remote-fetch');
        assert.equal(fixture.executedAction.confirmation, undefined);
        assert.equal(await fixture.evaluate(`document.querySelector('dialog[open]')?.id === 'git-progress-dialog'
            && document.querySelector('#git-history-group').open
            && document.querySelector('#git-fetch-remotes').disabled`), true);
        assert.equal(await fixture.evaluate(`(() => {
            const popup = document.querySelector('#git-progress-dialog');
            popup.requestClose();
            return popup.open && popup.matches(':modal') && !popup.querySelector('button')
                && popup.textContent.includes('Fetch remotes');
        })()`), true);
        const fetching = fixture.response;
        const unrelatedRead = Promise.withResolvers();
        fixture.delayedRead = { started: unrelatedRead.resolve,
            result: Promise.resolve({ ...fetching, head: { ...fetching.head, branch: 'unrelated-operation' },
                operation: { id: 'unrelated-operation', action: 'stage', state: 'running' } }) };
        await unrelatedRead.promise;
        await fixture.until(`document.querySelector('#git-head').textContent === 'unrelated-operation'`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-progress-dialog[open]')?.textContent.includes('Fetch remotes')`),
            'An unrelated operation does not dismiss the fetch progress');
        fixture.completeAction();
        await fixture.until(`!document.querySelector('#git-fetch-remotes').disabled`);
        assert.equal(await fixture.evaluate(`document.querySelector('dialog[open]') === null
            && !document.querySelector('#git-fetch-remotes').hasAttribute('aria-busy')`), true);
        await fixture.evaluate(`document.querySelector('#git-fetch-remotes').click()`);
        await fixture.until(`document.querySelector('#git-fetch-remotes').getAttribute('aria-busy') === 'true'
            && !document.querySelector('#git-refresh').disabled`);
        fixture.completeAction('origin: could not complete the fetch');
        await fixture.until(`document.querySelector('#git-error-dialog[open] #git-error-message')?.textContent.includes('origin: could not complete the fetch')
            && !document.querySelector('#git-progress-dialog[open]')
            && !document.querySelector('#git-fetch-remotes').disabled`);
        await fixture.evaluate(`document.querySelector('#git-error-close').click()`);
        await fixture.evaluate(`document.querySelector('#git-fetch-remotes').click()`);
        await fixture.until(`document.querySelector('#git-progress-dialog[open]')
            && !document.querySelector('#git-refresh').disabled`);
        fixture.response = { ...fixture.response, version: 'unrelated-terminal',
            operation: { id: 'unrelated-terminal', action: 'commit', state: 'failed', message: 'Unrelated commit failed' } };
        await fixture.until(`!document.querySelector('#git-progress-dialog').open
            && !document.querySelector('#git-fetch-remotes').disabled
            && document.querySelector('#git-error-dialog[open] #git-error-title')?.textContent === 'Could not verify Git operation'`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-status').textContent.includes('Latest repository operation (Commit) failed')
            && !document.querySelector('#git-error-message').textContent.includes('Unrelated commit failed')`),
        'An unrelated terminal failure is repository status; it cannot resolve the fetch');
        await fixture.evaluate(`document.querySelector('#git-error-close').click()`);
        fixture.executeError = new Error('Remote fetch timed out before it could be confirmed.');
        await fixture.evaluate(`document.querySelector('#git-fetch-remotes').click()`);
        await fixture.until(`!document.querySelector('#git-progress-dialog[open]')
            && document.querySelector('#git-error-dialog[open] #git-error-message')?.textContent.includes('timed out')`);
        await fixture.evaluate(`document.querySelector('#git-error-close').click()`);
        await fixture.until(`!document.querySelector('#git-fetch-remotes').disabled`);
        fixture.executeError = undefined;
        fixture.executedAction = undefined;
        fixture.preparedAction = undefined;
        fixture.preparedResponse = undefined;
        assert.ok(await fixture.evaluate(`['#git-refresh', '#git-browse-toggle', '#git-maximize'].every(selector => {
            const { width, height } = document.querySelector(selector).getBoundingClientRect();
            return width > 0 && width === height;
        })`), 'Git toolbar icon buttons are square');
        const menuOpen = `document.querySelector('#git-branch-menu')?.matches(':popover-open')`;
        const openContext = selector => fixture.until(`(() => {
            const target = document.querySelector(${JSON.stringify(selector)});
            if (!target) return false;
            target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 240, clientY: 180 }));
            return true;
        })()`);
        const menuEntries = () => fixture.evaluate(`[...document.querySelector('#git-branch-menu').children]
            .map(entry => entry.tagName === 'HR' && parseFloat(getComputedStyle(entry).borderBlockStartWidth) > 0
                ? 'separator' : entry.textContent)`);
        await openContext(`[data-commit="${head}"] .git-history-subject`);
        assert.deepEqual(await menuEntries(), [
            'Add Tag…', 'Create Branch…', 'separator',
            'Checkout…', 'Cherry Pick…', 'Revert…', 'Drop…', 'separator',
            'Merge into current branch…', 'Rebase current branch on this Commit…', 'Reset current branch to this Commit…', 'separator',
            'Copy Commit Hash to Clipboard', 'Copy Commit Subject to Clipboard'
        ]);
        const mainBadge = `[data-git-ref="${main}"]`;
        await openContext(mainBadge);
        assert.deepEqual((await menuEntries()).slice(-7), [
            'Rename Branch…', 'Push Branch…', 'separator', 'Create Archive',
            'Select in Branches Dropdown', 'separator', 'Copy Branch Name to Clipboard'
        ]);
        await fixture.evaluate(`document.querySelector('[data-branch-action="toggle-branch"]').click()`);
        await fixture.until(`document.querySelector('#git-history-branch-value').textContent === 'main'
            && document.querySelector('${mainBadge}')`);
        await openContext(mainBadge);
        assert.ok((await menuEntries()).includes('Unselect in Branches Dropdown'));
        await fixture.evaluate(`document.querySelector('[data-branch-action="toggle-branch"]').click()`);
        await fixture.until(`document.querySelector('#git-history-branch-value').textContent === 'Show All'
            && document.querySelector('[data-git-ref="${remote}"]')`);
        await fixture.evaluate(`Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true,
            value: async text => { window.copiedBranch = text; } })`);
        for (const [ref, name] of [[local, 'topic'], [remote, 'origin/topic']]) {
            await openContext(`[data-git-ref="${ref}"]`);
            await fixture.evaluate(`document.querySelector('[data-branch-action="copy-branch"]').click()`);
            assert.equal(await fixture.evaluate('window.copiedBranch'), name);
        }
        await fixture.evaluate(`delete navigator.clipboard.writeText`);
        await openContext(`[data-git-ref="${remote}"]`);
        await fixture.evaluate(`document.querySelector('[data-branch-action="fetch-tracking-branch"]').click()`);
        await fixture.until(operationRunning);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-dialog').open`), false);
        assert.equal(fixture.preparedAction.target, remote);
        assert.equal(fixture.preparedAction.destination, 'topic');
        assert.equal(fixture.preparedAction.force, false);
        fixture.completeAction();
        await fixture.until(`!document.querySelector('#git-pull').disabled`);
        fixture.executedAction = undefined;
        fixture.preparedAction = undefined;
        await openContext(`[data-git-ref="${remote}"]`);
        await fixture.evaluate(`document.querySelector('[data-branch-action="fetch-branch"]').click();
            const destination = document.querySelector('#git-branch-network-destination');
            if ([...destination.options].some(option => ['main', 'topic'].includes(option.value))) throw new Error('Unexpected alternative destination');
            document.querySelector('#git-branch-cancel').click();`);
        await openContext(`[data-git-ref="${remote}"]`);
        fixture.preparedResponse = { confirmation: 'Force fetch origin/topic into refs/heads/topic?' };
        await fixture.evaluate(`document.querySelector('[data-branch-action="force-fetch-tracking-branch"]').click()`);
        await fixture.until(`!document.querySelector('#git-branch-confirm').hidden`);
        assert.equal(fixture.preparedAction.target, remote);
        assert.equal(fixture.preparedAction.destination, 'topic');
        assert.equal(fixture.preparedAction.force, true);
        assert.equal(fixture.executedAction, undefined);
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        await fixture.until(`!document.querySelector('#git-pull').disabled`);
        fixture.preparedAction = undefined;
        fixture.preparedResponse = undefined;
        const trackedResponse = fixture.response;
        fixture.response = { ...trackedResponse, version: 'no-tracking',
            pushOptions: { ...trackedResponse.pushOptions, upstreams: [mainUpstream] } };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`!document.querySelector('#git-pull').disabled`);
        await openContext(`[data-git-ref="${remote}"]`);
        assert.equal(await fixture.evaluate(`Boolean(document.querySelector('[data-branch-action="fetch-tracking-branch"]'))`), false);
        await fixture.evaluate(`document.querySelector('[data-branch-action="fetch-branch"]').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-network-destination').value`), '');
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        fixture.response = { ...trackedResponse, version: 'tracking-restored' };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`!document.querySelector('#git-pull').disabled`);
        await fixture.until(`document.querySelector('[data-git-ref="${untracked}"]')`);
        await openContext(`[data-git-ref="${untracked}"]`);
        assert.deepEqual(await fixture.evaluate(`(() => {
            document.querySelector('[data-branch-action="push"]').click();
            const [first, second] = document.querySelectorAll('#git-branch-push-destinations input[type="checkbox"]');
            const upstream = document.querySelector('#git-branch-push-upstream');
            const visible = () => upstream.closest('label').getClientRects().length > 0;
            const states = [visible()];
            first.click();
            states.push(visible());
            upstream.click();
            second.click();
            states.push(visible());
            first.click();
            states.push(visible(), upstream.checked);
            return states;
        })()`), [false, true, false, true, false], 'Upstream setup requires exactly one selected remote');
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        await fixture.until(`document.querySelector('[data-git-stash]')`);
        await openContext('[data-git-stash]');
        await fixture.evaluate(`document.querySelector('[data-branch-action="stash-drop"]').click()`);
        assert.match(await fixture.evaluate(`document.querySelector('#git-branch-target').textContent`),
            /stash@\{0\}.*[Ww]ithout restoring/s);
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        assert.equal(fixture.preparedAction, undefined);
        await openContext('[data-git-stash]');
        fixture.preparedResponse = { confirmation: 'Pop the saved stash?' };
        await fixture.evaluate(`document.querySelector('[data-branch-action="stash-pop"]').click();
            document.querySelector('#git-branch-stash-index').click();
            document.querySelector('#git-branch-submit').click();`);
        await fixture.until(operationRunning);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-dialog').open`), false);
        assert.equal(fixture.preparedAction.target, stash.name);
        assert.equal(fixture.preparedAction.oid, stash.oid);
        assert.equal(fixture.preparedAction.restoreIndex, true);
        fixture.completeAction('Uncertain restore. The saved stash is still present.');
        await fixture.until(`document.querySelector('#git-error-dialog[open] #git-error-message')?.textContent.includes('saved stash is still present')`);
        await fixture.evaluate(`document.querySelector('#git-error-close').click()`);
        assert.equal(await fixture.evaluate(`Boolean(document.querySelector('[data-git-stash]'))`), true);
        const afterStashVersion = fixture.response.version;
        fixture.executedAction = undefined;
        fixture.preparedResponse = undefined;
        fixture.preparedAction = undefined;
        await fixture.until(`document.querySelector('[data-commit="${older}"]')`);
        await openContext(`[data-commit="${older}"] .git-history-subject`);
        await fixture.until(menuOpen);
        assert.equal(await fixture.evaluate(`getComputedStyle(document.querySelector('[data-branch-action="create-branch"]')).borderTopWidth`), '0px');
        await fixture.evaluate(`document.querySelector('[data-branch-action="checkout-commit"]').click()`);
        assert.match(await fixture.evaluate(`document.querySelector('#git-branch-heading').textContent`), /bbbbbbbb.*detached HEAD/);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-submit').textContent`), 'Yes, checkout');
        const branchPopupStyle = `(() => {
            const dialog = document.querySelector('#git-branch-dialog');
            const heading = dialog.querySelector('h2');
            const { fontSize, fontWeight, textAlign } = getComputedStyle(heading);
            return [getComputedStyle(dialog).padding, fontSize, fontWeight, textAlign,
                getComputedStyle(dialog.querySelector('.git-branch-actions')).marginBlockStart];
        })()`;
        const checkoutStyle = await fixture.evaluate(branchPopupStyle);
        const outside = await fixture.evaluate(`(() => {
            const { left, top, height } = document.querySelector('#git-branch-dialog').getBoundingClientRect();
            return { x: Math.floor(left / 2), y: Math.floor(top + height / 2) };
        })()`);
        fixture.contents.debugger.attach('1.3');
        try {
            await fixture.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))`);
            for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]]) {
                await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent',
                    { type, ...outside, button: 'left', buttons, clickCount: 1 });
            }
            await fixture.until(`!document.querySelector('#git-branch-dialog').open`);
        } finally {
            fixture.contents.debugger.detach();
        }
        assert.equal(fixture.preparedAction, undefined, 'Dismissal does not prepare detached checkout');
        await openContext(`[data-commit="${older}"] .git-history-subject`);
        await fixture.evaluate(`document.querySelector('[data-branch-action="create-branch"]').click()`);
        assert.match(await fixture.evaluate(`document.querySelector('#git-branch-heading').textContent`), /Create branch at commit bbbbbbbb/);
        assert.deepEqual(await fixture.evaluate(branchPopupStyle), checkoutStyle, 'Both popups share typography and spacing');
        const spacing = await fixture.evaluate(`(() => {
            const bounds = selector => document.querySelector(selector).getBoundingClientRect();
            const dialog = bounds('#git-branch-dialog');
            const title = bounds('#git-branch-heading');
            const name = bounds('#git-branch-name');
            const actions = bounds('#git-branch-dialog .dialog-actions');
            return { offset: name.top - dialog.top, inset: name.top - title.bottom,
                edges: [title.top - dialog.top, actions.left - dialog.left, dialog.right - name.right,
                    dialog.bottom - actions.bottom] };
        })()`);
        assert.ok(Math.abs(spacing.offset - 57.4) < 1 && spacing.edges.every(gap => Math.abs(gap - spacing.inset) <= 1),
            `Create Branch keeps the textbox offset and balances the surrounding spacing: ${JSON.stringify(spacing)}`);
        assert.ok(await fixture.evaluate(`(() => {
            const checkboxInput = document.querySelector('#git-branch-checkout-after');
            const nameInput = document.querySelector('#git-branch-name');
            const checkbox = checkboxInput.getBoundingClientRect();
            const name = nameInput.getBoundingClientRect();
            return Math.abs(checkbox.left - name.left) < 1
                && checkbox.width >= 24 && checkbox.width < name.width / 2
                && Math.abs(checkbox.width - checkbox.height) < 1
                && getComputedStyle(checkboxInput).appearance === 'none'
                && getComputedStyle(checkboxInput).borderRadius === getComputedStyle(nameInput).borderRadius;
        })()`), 'The checkout checkbox aligns with the name field and matches its rounded corners');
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
        await fixture.until(operationRunning);
        assert.deepEqual(fixture.preparedAction, { action: 'create-branch', version: afterStashVersion, target: older,
            name: 'new-topic', checkout: true });
        fixture.completeAction();
        await fixture.until(operationSettled);

        for (const action of ['cherry-pick', 'revert']) {
            await openContext(`[data-commit="${older}"] .git-history-subject`);
            await fixture.evaluate(`document.querySelector('[data-branch-action="${action}"]').click()`);
            assert.deepEqual(await fixture.evaluate(branchPopupStyle), checkoutStyle, `${action} matches Create Branch styling`);
            assert.ok(await fixture.evaluate(`(() => {
                const dialog = document.querySelector('#git-branch-dialog');
                const popup = dialog.getBoundingClientRect();
                const padding = parseFloat(getComputedStyle(dialog).paddingInlineStart);
                const text = document.createRange();
                text.selectNodeContents(document.querySelector('#git-branch-target'));
                const prompt = text.getBoundingClientRect();
                const settings = document.querySelector('#git-branch-integration');
                const { left, right } = settings.getBoundingClientRect();
                return Math.abs(prompt.left - popup.left - padding) < 2
                    && Math.abs(popup.right - prompt.right - padding) < 2
                    && (!settings.checkVisibility() || Math.abs(left + right - popup.left - popup.right) < 1);
            })()`), `${action} fits its prompt with equal side padding and centers any settings`);
            await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        }
        await openContext(`[data-git-ref="${remote}"]`);
        await fixture.evaluate(`document.querySelector('[data-branch-action="merge"]').click()`);
        assert.deepEqual(await fixture.evaluate(branchPopupStyle), checkoutStyle, 'Merge matches Create Branch styling');
        assert.ok(await fixture.evaluate(`(() => {
            const checkbox = document.querySelector('#git-branch-no-commit');
            const select = document.querySelector('#git-branch-mode');
            return Math.abs(checkbox.getBoundingClientRect().left - select.getBoundingClientRect().left) < 1
                && getComputedStyle(checkbox).appearance === 'none'
                && getComputedStyle(checkbox).borderRadius === getComputedStyle(select).borderRadius;
        })()`), 'Merge controls align and share rounded corners');
        await fixture.evaluate(`
            const mode = document.querySelector('#git-branch-mode');
            mode.value = 'no-fast-forward';
            mode.dispatchEvent(new Event('change'));
            document.querySelector('#git-branch-no-commit').click();
            document.querySelector('#git-branch-form').requestSubmit();`);
        await fixture.until(operationRunning);
        assert.deepEqual(fixture.preparedAction, { action: 'merge', target: remote, oid: older, version: `${afterStashVersion}-next`,
            mode: 'no-fast-forward', noCommit: true });
        fixture.completeAction();
        await fixture.until(operationSettled);

        fixture.preparedResponse = { confirmation };
        await openContext(`[data-git-ref="${remote}"]`);
        await fixture.until(menuOpen);
        await fixture.evaluate(`document.querySelector('[data-branch-action="delete-branch"]').click()`);
        await fixture.until(`document.querySelector('#git-branch-confirmation').textContent === ${JSON.stringify(confirmation)}`);
        assert.equal(fixture.preparedAction.target, remote, 'The combined badge targets its remote portion');
        const previousExecution = fixture.executedAction;
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        await fixture.until(`!document.querySelector('#git-refresh').disabled`);
        assert.equal(fixture.executedAction, previousExecution, 'Cancel does not execute remote deletion');

        await openContext(`[data-git-ref="${remote}"]`);
        await fixture.until(menuOpen);
        await fixture.evaluate(`document.querySelector('[data-branch-action="delete-branch"]').click()`);
        await fixture.until(`document.querySelector('#git-branch-dialog[open] #git-branch-confirmation')
            ?.textContent === ${JSON.stringify(confirmation)}`);
        await fixture.evaluate(`document.dispatchEvent(new Event('workbench:navigate'))`);
        await fixture.until(`!document.querySelector('#git-refresh').disabled && !document.querySelector('dialog[open]')`);
        assert.equal(fixture.executedAction, previousExecution, 'Leaving the originating view does not execute remote deletion');

        for (const [changes, text] of [
            [{ version: 'confirmation-version-changed' }, 'Repository changed. Select a current graph target'],
            [{ checkout: `${fixture.root}-other`, version: 'same-version-other-checkout' }, 'Repository ready']
        ]) {
            await openContext(`[data-git-ref="${remote}"]`);
            await fixture.until(menuOpen);
            await fixture.evaluate(`document.querySelector('[data-branch-action="delete-branch"]').click()`);
            await fixture.until(`document.querySelector('#git-branch-dialog[open] #git-branch-confirmation')
                ?.textContent === ${JSON.stringify(confirmation)}`);
            const current = fixture.response;
            fixture.response = { ...current, ...changes };
            // Deliver a new snapshot while the confirmation remains pending.
            await fixture.evaluate(`document.querySelector('#git-refresh').dispatchEvent(new Event('click'))`);
            await fixture.until(`!document.querySelector('#git-refresh').disabled
                && document.querySelector('#git-status').textContent.includes(${JSON.stringify(text)})
                && !document.querySelector('dialog[open]')`);
            await fixture.evaluate(`document.querySelector('#git-branch-confirm').click()`);
            assert.equal(fixture.executedAction, previousExecution, 'A stale confirmation cannot dispatch');
            fixture.response = current;
            await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
            await fixture.until(`!document.querySelector('#git-refresh').disabled`);
        }
        const openReset = async () => {
            await openContext(`[data-commit="${older}"] .git-history-subject`);
            await fixture.evaluate(`document.querySelector('[data-branch-action="reset-history"]').click()`);
        };
        await openReset();
        assert.ok(await fixture.evaluate(`(() => {
            const dialog = document.querySelector('#git-branch-dialog');
            const bounds = dialog.getBoundingClientRect();
            return dialog.open && dialog.scrollWidth <= dialog.clientWidth
                && ['#git-branch-reset-mode', '#git-branch-cancel', '#git-branch-submit'].every(selector => {
                    const control = dialog.querySelector(selector);
                    const { left, right, top, bottom, width, height } = control.getBoundingClientRect();
                    return width > 0 && height > 0 && left >= Math.max(0, bounds.left)
                        && right <= Math.min(innerWidth, bounds.right) && top >= Math.max(0, bounds.top)
                        && bottom <= Math.min(innerHeight, bounds.bottom)
                        && control.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
                });
        })()`), 'The Reset dialog fits its contents and its controls are reachable');
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        assert.equal(fixture.executedAction, previousExecution, 'Cancel does not reset history');
        await openReset();
        await fixture.evaluate(`{
            const mode = document.querySelector('#git-branch-reset-mode');
            mode.value = 'hard';
            mode.dispatchEvent(new Event('change'));
        }`);
        assert.match(await fixture.evaluate(`document.querySelector('#git-branch-reset-effect').textContent`), /discards tracked file edits/);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-submit.danger').textContent`), 'Reset');
        await fixture.evaluate(`document.querySelector('#git-branch-submit').click()`);
        await fixture.until(operationRunning);
        assert.equal(fixture.preparedAction.action, 'reset-history');
        assert.equal(fixture.preparedAction.mode, 'hard');
        assert.equal(fixture.executedAction.confirmation, confirmation, 'The first Reset click sends the prepared confirmation');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-confirm').hidden`), true,
            'Reset never asks for a second confirmation');
        const resetExecution = fixture.executedAction;
        fixture.completeAction();
        await fixture.until(operationSettled);
        fixture.rebaseCommits = [{ oid: head, subject: 'Current' }];
        await openContext(`[data-commit="${older}"] .git-history-subject`);
        await fixture.evaluate(`document.querySelector('[data-branch-action="rebase"]').click()`);
        const rebaseWidth = await fixture.evaluate(`document.querySelector('#git-branch-dialog').offsetWidth`);
        assert.ok(rebaseWidth < 480, 'Non-interactive rebase fits its contents');
        await fixture.evaluate(`document.querySelector('#git-branch-interactive').click()`);
        await fixture.until(`document.querySelector('#git-branch-plan li[data-oid="${head}"]')`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-branch-dialog').offsetWidth`) > rebaseWidth,
            'The interactive plan has room to expand');
        await fixture.evaluate(`{
            const row = document.querySelector('#git-branch-plan li');
            const action = row.querySelector('select');
            action.value = 'reword';
            action.dispatchEvent(new Event('change'));
            row.querySelector('textarea').value = 'Updated subject';
            document.querySelector('#git-branch-submit').click();
        }`);
        await fixture.until(`!document.querySelector('#git-branch-confirm').hidden`);
        assert.deepEqual(fixture.preparedAction.steps, [{ oid: head, operation: 'reword', message: 'Updated subject' }]);
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        assert.equal(fixture.executedAction, resetExecution, 'Cancel does not run a rebase plan');
        fixture.preparedResponse = undefined;
        await openContext(`[data-commit="${head}"] .git-history-subject`);
        await fixture.evaluate(`document.querySelector('[data-branch-action="revert"]').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-dialog').open`), true,
            'Reverting the latest commit opens a confirmation dialog');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-mainline-field').checkVisibility()`), false,
            'A single-parent commit does not need a mainline choice');
        await fixture.evaluate(`document.querySelector('#git-branch-submit').click()`);
        await fixture.until(operationRunning);
        assert.deepEqual(fixture.preparedAction, { action: 'revert', target: head, oid: head, version: fixture.response.version });
        fixture.completeAction();
        await fixture.until(operationSettled);
        fixture.preparedResponse = { confirmation };
        await openContext(`[data-git-ref="${remote}"]`);
        await fixture.until(menuOpen);
        await fixture.evaluate(`document.querySelector('[data-branch-action="delete-branch"]').click()`);
        await fixture.until(`document.querySelector('#git-branch-confirmation').textContent === ${JSON.stringify(confirmation)}`);
        await fixture.evaluate(`document.querySelector('#git-branch-confirm').click()`);
        await fixture.until(operationRunning);
        assert.deepEqual(fixture.executedAction, { preparation: 'fixture-preparation', confirmation });
        fixture.completeAction();
        await fixture.until(operationSettled);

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
        await fixture.until(operationRunning);
        assert.equal(fixture.preparedAction.action, 'checkout-branch');
        assert.equal(fixture.preparedAction.target, local);
        fixture.completeAction();
        await fixture.until(operationSettled);

        const lastExecution = fixture.executedAction;
        for (const action of ['create-branch', 'checkout-commit']) {
            await openContext(`[data-commit="${older}"] .git-history-subject`);
            await fixture.evaluate(`document.querySelector('[data-branch-action="${action}"]').click()`);
            await fixture.until(`document.querySelector('#git-branch-dialog').matches(':modal')`);
            await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
            await fixture.until(`!document.querySelector('#git-branch-dialog').open
                && !document.querySelector('#git-branch-dialog').checkVisibility()`);
            assert.equal(fixture.executedAction, lastExecution, `Cancel does not execute ${action}`);
        }

        const heldPreparation = Promise.withResolvers();
        const started = Promise.withResolvers();
        fixture.preparationGate = { started: started.resolve, result: heldPreparation.promise };
        try {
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

        fixture.preparationGate = undefined;
        fixture.response = { ...fixture.response, version: 'conflict', activeOperation: 'merge',
            recovery: { actions: ['abort'] }, changes: [{ path: 'conflict.txt', index: 'U', worktree: 'U' }] };
        await fixture.reload();
        if (await fixture.evaluate(`document.querySelector('#git-panel').hidden`)) await fixture.openPanel();
        await fixture.until(`!document.querySelector('#git-recovery').hidden
            && document.querySelector('#git-recovery-status').textContent.includes('Resolve conflicts')`);
        assert.ok(await fixture.evaluate(`document.querySelector('[data-recovery="continue"]').hidden
            && document.querySelector('[data-recovery="skip"]').hidden
            && !document.querySelector('[data-recovery="abort"]').hidden`), 'Recovery offers only Abort');
        await fixture.evaluate(`document.querySelector('[data-recovery="abort"]').click()`);
        assert.match(await fixture.evaluate(`document.querySelector('#git-branch-heading').textContent`), /Abort merge/);
        assert.deepEqual(await fixture.evaluate(branchPopupStyle), checkoutStyle, 'Recovery matches Create Branch styling');
    });
}
