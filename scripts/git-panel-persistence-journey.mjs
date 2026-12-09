import assert from 'node:assert/strict';
import { createGitPanelFixture } from './git-panel-fixture.mjs';

export async function runPersistenceLifecycle(desktopWindow) {
    const fixture = await createGitPanelFixture(desktopWindow);
    try {
        assert.equal(await fixture.evaluate(`document.querySelector('#git-panel').hidden`), true);
        assert.ok(await fixture.evaluate(`(() => {
            const branch = document.querySelector('#project-branch');
            const project = document.querySelector('#project-button');
            const a = getComputedStyle(branch), b = getComputedStyle(project);
            return branch.querySelector('.eyebrow').textContent === 'GIT'
                && !branch.querySelector('.project-chevron') && branch.querySelector('.git-branch-icon')
                && a.backgroundColor === b.backgroundColor && a.borderColor === b.borderColor
                && a.borderRadius === b.borderRadius && a.minHeight === b.minHeight;
        })()`), 'Git button shares picker styling with a label and no chevron');
        await fixture.evaluate(`document.querySelector('#project-branch').click()`);
        await fixture.until(`document.querySelector('#git-panel')?.hidden === false`);
        await fixture.until(`document.querySelector('#git-checkout')?.textContent === ${JSON.stringify(fixture.root)}`);
        await fixture.waitForVisibility(true);
        assert.equal(fixture.savedGitPanelOpen, true, 'Opening Git saves the project preference');
        await fixture.evaluate(`document.querySelector('#git-maximize').click()`);
        await fixture.reload();
        await fixture.until(`!document.querySelector('#git-panel').hidden
            && document.querySelector('#git-checkout').textContent === ${JSON.stringify(fixture.root)}`);
        assert.ok(await fixture.evaluate(`!document.querySelector('#dashboard').hasAttribute('data-git-expanded')
            && document.activeElement.id !== 'git-heading'`),
        'Restoring Git opens in side mode without stealing focus');
        assert.equal(fixture.savedGitPanelOpen, true, 'Restoring does not overwrite the saved preference');
        await fixture.evaluate(`(() => {
            const link = document.createElement('a');
            link.href = '/ticket.html#file=fixture.txt';
            link.textContent = 'fixture.txt';
            document.querySelector('#dashboard').append(link);
            link.click();
        })()`);
        await fixture.until(`document.querySelector('#document-view').checkVisibility()
            && document.querySelector('#ticket-contents').textContent.includes('Fullscreen fixture')`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-panel').checkVisibility()`), false,
            'The Git panel does not cover the fullscreen file');
        await fixture.evaluate(`document.querySelector('#document-back').click()`);
        await fixture.until(`location.pathname === '/' && !document.querySelector('#dashboard').hidden`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-panel').checkVisibility()`), true,
            'Returning from a fullscreen file keeps the Git panel open');
        assert.equal(fixture.savedGitPanelOpen, true, 'Document navigation does not save a panel close');
        await fixture.evaluate(`document.querySelector('#git-close').click()`);
        await fixture.waitForVisibility(false);
        assert.equal(fixture.savedGitPanelOpen, false, 'Closing Git saves the project preference');
        await fixture.reload();
        await fixture.until(`document.querySelector('#project-branch')?.hidden === false`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-panel').hidden`), true, 'Closed Git stays closed after reload');
        await fixture.evaluate(`void Object.defineProperty(document, 'hidden', { configurable: true, value: false });
            document.querySelector('#project-branch').click()`);
        await fixture.until(`document.querySelector('#git-checkout')?.textContent === ${JSON.stringify(fixture.root)}`);
        assert.ok(await fixture.evaluate(`document.querySelector('#project-branch').getAttribute('aria-expanded') === 'true'
            && getComputedStyle(document.querySelector('#project-branch')).borderColor
                !== getComputedStyle(document.querySelector('#project-button')).borderColor`),
        'The Git button visibly indicates the open panel');
        if (!await fixture.evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`)) {
            await fixture.evaluate(`document.documentElement.dataset.motionPreference = 'system';
                document.querySelector('#git-refresh').click()`);
            await fixture.until(`document.querySelector('#project-branch').getAnimations().length > 0`);
            await fixture.until(`!document.querySelector('#git-panel').hasAttribute('aria-busy')`);
            await fixture.until(`!document.querySelector('#project-branch').hasAttribute('data-shine')`);
            fixture.response = { ...fixture.response, head: { ...fixture.response.head, branch: 'other-branch' } };
            await fixture.until(`document.querySelector('#project-branch-name').textContent === 'other-branch'`);
            await fixture.until(`document.querySelector('#project-branch').getAnimations().length > 0`);
            fixture.response = { ...fixture.response, head: { ...fixture.response.head, branch: 'main' } };
            await fixture.evaluate(`document.documentElement.dataset.motionPreference = 'reduce';
                document.querySelector('#git-refresh').click()`);
            await fixture.until(`!document.querySelector('#git-panel').hasAttribute('aria-busy')`);
            assert.equal(await fixture.evaluate(`document.querySelector('#project-branch').getAnimations().length`), 0,
            'Reduced motion disables the branch refresh shine');
        }
        assert.equal(await fixture.evaluate(`document.activeElement.id`), 'git-heading');
        assert.ok(await fixture.evaluate(`['#git-staged-group', '#git-unstaged-group'].every(selector => {
            const group = document.querySelector(selector);
            const box = group.parentElement.getBoundingClientRect();
            const summary = group.querySelector('summary').getBoundingClientRect();
            return group.open && !group.querySelector('li')
                && Math.abs((summary.top - box.top) - (box.bottom - summary.bottom)) < 1;
        })`), 'Empty expanded change groups have balanced top and bottom spacing');
    } finally {
        await fixture.close();
    }
}
