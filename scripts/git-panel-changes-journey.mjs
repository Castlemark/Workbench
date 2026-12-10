import assert from 'node:assert/strict';
import { createGitPanelFixture } from './git-panel-fixture.mjs';

export async function runChangesActions(desktopWindow) {
    const fixture = await createGitPanelFixture(desktopWindow);
    try {
        const initialResponse = fixture.response;
        fixture.response = { ...initialResponse, changes: [{ index: '?', worktree: '?', path: 'new.txt' }] };
        await fixture.openPanel();
        assert.equal(await fixture.evaluate(`document.querySelector('[data-git-pending]:not([data-path])')`), null);
        fixture.preparedResponse = { confirmation: 'fixture repository\nPermanently remove untracked files.\n"new.txt"' };
        await fixture.evaluate(`document.querySelector('[data-git-pending="clean-untracked"][data-path="new.txt"]').click();
            document.querySelector('#git-branch-submit').click();`);
        await fixture.until(`!document.querySelector('#git-branch-confirm').hidden`);
        assert.equal(fixture.preparedAction.action, 'clean-untracked');
        assert.deepEqual(fixture.preparedAction.paths, ['new.txt']);
        assert.match(await fixture.evaluate(`document.querySelector('#git-branch-confirmation').textContent`), /"new.txt"/);
        await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        assert.equal(fixture.executedAction, undefined);
        await fixture.until(`!document.querySelector('[data-git-pending="clean-untracked"][data-path="new.txt"]').disabled`);
        fixture.executeError = new Error('Repository changed. Refresh and retry.');
        await fixture.evaluate(`document.querySelector('[data-git-pending="clean-untracked"][data-path="new.txt"]').click();
            document.querySelector('#git-branch-submit').click();`);
        await fixture.until(`!document.querySelector('#git-branch-confirm').hidden`);
        assert.deepEqual(fixture.preparedAction.paths, ['new.txt']);
        await fixture.evaluate(`document.querySelector('#git-branch-confirm').click()`);
        await fixture.until(`document.querySelector('#git-error-dialog[open] #git-error-message')?.textContent.includes('Repository changed')`);
        await fixture.evaluate(`document.querySelector('#git-error-close').click()`);
        assert.equal(fixture.executedAction.confirmation, fixture.preparedResponse.confirmation);
        fixture.executedAction = undefined;
        fixture.executeError = undefined;
        fixture.preparedResponse = undefined;
        fixture.preparedAction = undefined;
        fixture.response = initialResponse;
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-unstaged-count').textContent === '0'`);
        const stashSelector = scope => `.git-changes-heading:has(#git-${scope}-group) [data-git-action="stash-${scope}"]`;
        for (const scope of ['staged', 'unstaged']) {
            const selector = JSON.stringify(stashSelector(scope));
            assert.ok(await fixture.evaluate(`document.querySelector(${selector})?.querySelector('svg')`));
            fixture.response = { ...fixture.response, operation: { id: `fixture-stash-${scope}`, action: `stash-${scope}`, state: 'running' } };
            await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
            await fixture.until(`document.querySelector(${selector}).getAttribute('aria-busy') === 'true'`);
            assert.equal(await fixture.evaluate(`document.querySelector(${selector} + ' svg').getAnimations().length`), 0);
            await fixture.evaluate(`document.documentElement.dataset.motionPreference = 'system'`);
            await fixture.until(`document.querySelector(${selector} + ' svg').getAnimations().length > 0`);
            await fixture.evaluate(`document.documentElement.dataset.motionPreference = 'reduce'`);
            fixture.response = { ...fixture.response, operation: undefined };
            await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
            await fixture.until(`!document.querySelector(${selector}).hasAttribute('data-git-progress')`);
        }
        assert.ok(await fixture.evaluate(`(() => {
            let previous = document.querySelector('#git-commit').getBoundingClientRect();
            return ['pull', 'push'].every(action => {
                const button = document.querySelector('#git-' + action);
                const box = button.getBoundingClientRect();
                const joined = Math.abs(box.left - previous.right) < 1
                    && Math.abs(box.top - previous.top) < 1 && Math.abs(box.bottom - previous.bottom) < 1;
                previous = box;
                return joined && button.type === 'button' && button.disabled
                    && (action === 'push' ? button.title === 'Push branch' : button.getAttribute('aria-label') === 'Pull')
                    && button.querySelector('svg')
                    && button.closest('#git-commit-form');
            });
        })()`), 'Commit, Pull and Push form a joined action group without submitting network actions');
        for (const action of ['push', 'pull']) {
            fixture.response = { ...fixture.response, operation: { id: `fixture-${action}`, action, state: 'running' } };
            await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
            await fixture.until(`document.querySelector('#git-${action}').hasAttribute('data-git-progress')`);
            assert.equal(await fixture.evaluate(`document.querySelector('#git-${action}').getAttribute('aria-busy')`), 'true');
            assert.equal(await fixture.evaluate(`document.querySelector('#git-${action} svg').getAnimations().length`), 0);
            await fixture.evaluate(`document.documentElement.dataset.motionPreference = 'system'`);
            await fixture.until(`document.querySelector('#git-${action} svg').getAnimations().length > 0`);
            await fixture.evaluate(`document.documentElement.dataset.motionPreference = 'reduce'`);
            fixture.response = { ...fixture.response, operation: undefined };
            await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
            await fixture.until(`!document.querySelector('#git-${action}').hasAttribute('data-git-progress')`);
            assert.equal(await fixture.evaluate(`document.querySelector('#git-${action}').disabled`), true);
        }
        fixture.response = { ...fixture.response, version: 'mixed-tree', changes: [{ index: 'M', worktree: 'M', path: 'mixed.txt' },
            { index: '?', worktree: '?', path: 'new.txt' }, { index: 'U', worktree: 'U', path: 'conflict.txt' }] };
        fixture.repositoryFiles = [
            { path: 'readme.md', kind: 'file' },
            { path: 'external.txt', kind: 'file', index: ' ', worktree: 'M' },
            { path: 'mixed.txt', kind: 'file', index: 'M', worktree: 'M' },
            { path: 'new.txt', kind: 'file', index: '?', worktree: '?' },
            { path: 'conflict.txt', kind: 'file', index: 'U', worktree: 'U' }
        ];
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-unstaged')?.textContent.includes('mixed.txt')`);
        const longName = 'long-file-name-'.repeat(12) + '.txt';
        const mixedResponse = fixture.response;
        fixture.response = { ...fixture.response, version: 'long-filename', changes: [{ index: 'M', worktree: 'M', path: longName }] };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-unstaged .git-change-label')?.textContent.includes('long-file-name')`);
        for (const scope of ['staged', 'unstaged']) {
            await fixture.evaluate(`document.querySelector(${JSON.stringify(stashSelector(scope))}).click()`);
            assert.ok(await fixture.evaluate(`document.querySelector('#git-branch-dialog').open`));
            assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-stash-untracked-field').hidden`), scope === 'staged');
            assert.equal(await fixture.evaluate(`document.querySelector('#git-branch-stash-untracked').checked`), false);
            await fixture.evaluate(`document.querySelector('#git-branch-cancel').click()`);
        }
        assert.ok(await fixture.evaluate(`['#git-staged', '#git-unstaged'].every(selector => {
            const label = document.querySelector(selector + ' .git-change-label');
            const name = label.querySelector('.git-tree-name');
            const style = getComputedStyle(name);
            return name.scrollWidth > name.clientWidth && style.textOverflow === 'ellipsis'
                && style.whiteSpace === 'nowrap' && label.getAttribute('aria-label').includes('long-file-name');
        })`), 'Long staged and unstaged file names truncate without losing their accessible labels');
        fixture.response = mixedResponse;
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-unstaged')?.textContent.includes('mixed.txt')`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-commit-form').compareDocumentPosition(
            document.querySelector('#git-staged-group')) & Node.DOCUMENT_POSITION_FOLLOWING`));
        assert.equal(await fixture.evaluate(`document.querySelector('#git-message').type`), 'text');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-message').getAttribute('aria-label')`), 'Commit message');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-message').getBoundingClientRect().height <= 44`), true);
        assert.ok(await fixture.evaluate(`Math.abs(document.querySelector('#git-message').getBoundingClientRect().bottom
            - document.querySelector('#git-commit').getBoundingClientRect().top) < 1`));
        assert.equal(await fixture.evaluate(`document.querySelector('#git-changes-group').open`), true);
        await fixture.evaluate(`document.querySelector('#git-message').value = 'Draft';
            document.querySelector('#git-changes-group > summary').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-message').checkVisibility()`), false);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-staged').checkVisibility()`), false);
        assert.ok(await fixture.evaluate(`['#git-push', '#git-pull'].every(selector => !document.querySelector(selector).checkVisibility())`),
            'Push and pull collapse together with Commit');
        await fixture.evaluate(`document.querySelector('#git-changes-group > summary').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-message').value`), 'Draft');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-message').checkVisibility()`), true);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-staged-group').open`), true);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-unstaged-group').open`), true);
        const rowActions = `#git-unstaged li:first-child .git-file-actions`;
        fixture.contents.debugger.attach('1.3');
        await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
        await fixture.evaluate(`document.activeElement?.blur()`);
        await fixture.until(`[...document.querySelectorAll('.git-stash-scope')].every(button => {
            const style = getComputedStyle(button);
            return style.opacity === '0' && style.pointerEvents === 'none';
        })`);
        for (const scope of ['staged', 'unstaged']) {
            const selector = JSON.stringify(stashSelector(scope));
            const point = await fixture.evaluate(`(() => {
                const { left, top, height } = document.querySelector('#git-${scope}-group > summary').getBoundingClientRect();
                return { x: left + 8, y: top + height / 2 };
            })()`);
            await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
            await fixture.until(`getComputedStyle(document.querySelector(${selector})).opacity === '1'`);
            assert.ok(await fixture.evaluate(`(() => {
                const button = document.querySelector(${selector});
                const box = button.getBoundingClientRect();
                const icon = button.querySelector('svg').getBoundingClientRect();
                return Math.abs(box.left + box.width / 2 - icon.left - icon.width / 2) < 1
                    && Math.abs(box.top + box.height / 2 - icon.top - icon.height / 2) < 1;
            })()`), 'The stash icon is centered on both axes');
        }
        await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
        await fixture.evaluate(`document.querySelector('#git-staged-group > summary').focus()`);
        await fixture.until(`getComputedStyle(document.querySelector(${JSON.stringify(stashSelector('staged'))})).opacity === '1'`);
        await fixture.evaluate(`document.activeElement.blur()`);
        assert.ok(await fixture.evaluate(`matchMedia('(hover: hover) and (pointer: fine)').matches`));
        assert.ok(await fixture.evaluate(`[...document.querySelectorAll(${JSON.stringify(rowActions)})]
            .every(actions => getComputedStyle(actions).opacity === '0' && getComputedStyle(actions).pointerEvents === 'none')`),
        'Idle file actions are hidden without removing them from keyboard navigation');
        assert.ok(await fixture.evaluate(`[...document.querySelectorAll('.git-file-list li')].every(row => {
            const name = row.querySelector('.git-tree-name').getBoundingClientRect();
            const badge = row.querySelector('.git-tree-file-status').getBoundingClientRect();
            const label = row.querySelector('.git-change-label');
            return badge.left - label.getBoundingClientRect().right <= 8 && name.right <= badge.left;
        })`), 'Idle filenames can extend up to the status slot without reserving hidden action space');
        const rowBox = await fixture.evaluate(`(() => {
            const box = document.querySelector('#git-unstaged li').getBoundingClientRect();
            return { x: box.left + 5, y: box.top + box.height / 2, width: box.width, height: box.height };
        })()`);
        await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rowBox.x, y: rowBox.y });
        await fixture.until(`[...document.querySelectorAll(${JSON.stringify(rowActions)})]
            .every(actions => getComputedStyle(actions).opacity === '1')`);
        assert.ok(await fixture.evaluate(`(() => {
            const row = document.querySelector('#git-unstaged li');
            const external = document.querySelector('#git-unstaged li .git-file-external');
            const stage = document.querySelector('#git-unstaged li [data-git-action="stage"]');
            const a = external.getBoundingClientRect(), b = stage.getBoundingClientRect();
            return row.querySelector('.git-file-actions')?.contains(external)
                && row.querySelector('.git-file-actions')?.contains(stage)
                && a.width === b.width && a.height === b.height && a.width === a.height
                && Math.abs(b.left - a.right) < 1
                && getComputedStyle(external).borderTopRightRadius === '0px'
                && getComputedStyle(stage).borderTopLeftRadius === '0px'
                && getComputedStyle(external).borderRightWidth === '0px'
                && external.querySelector('svg[aria-hidden="true"]')
                && external.title === external.getAttribute('aria-label')
                && external.title.includes('default application');
        })()`), 'External open and stage form an equal-sized segmented control with one divider');
        const actionSegments = await fixture.evaluate(`[...document.querySelectorAll('#git-unstaged li:first-child .git-file-actions button')]
            .map(button => {
                const { x, y, width, height } = button.getBoundingClientRect();
                return { x: x + width / 2, y: y + height / 2, disabled: button.disabled };
            })`);
        const segmentColors = () => fixture.evaluate(`(() => {
            const row = document.querySelector('#git-unstaged li');
            const painter = document.createElement('canvas').getContext('2d');
            return [...row.querySelectorAll('.git-file-actions button')].map(button => {
                painter.clearRect(0, 0, 1, 1);
                for (const element of [row, button]) {
                    painter.fillStyle = getComputedStyle(element).backgroundColor;
                    painter.fillRect(0, 0, 1, 1);
                }
                return [...painter.getImageData(0, 0, 1, 1).data].slice(0, 3);
            });
        })()`);
        const normalColors = await segmentColors();
        for (const [index, { x, y, disabled }] of actionSegments.entries()) {
            await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
            await fixture.until(`document.querySelectorAll('#git-unstaged li:first-child .git-file-actions button')[${index}].matches(':hover')`);
            const colors = await segmentColors();
            const difference = Math.max(...colors[index].map((channel, i) => Math.abs(channel - normalColors[index][i])));
            if (disabled) assert.equal(difference, 0, 'Disabled actions do not highlight');
            else assert.ok(difference >= 24, `The hovered action stands out: ${normalColors[index]} -> ${colors[index]}`);
            assert.deepEqual(colors.filter((_, i) => i !== index), normalColors.filter((_, i) => i !== index),
                'Hover only highlights the pointed-to segment');
        }
        await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rowBox.x, y: rowBox.y });
        assert.ok(await fixture.evaluate(`[document.querySelector('#git-unstaged li')].every(row => {
                const badge = row.querySelector('.git-tree-file-status').getBoundingClientRect();
                const diff = row.querySelector('.git-file-external').getBoundingClientRect();
                const stage = row.querySelector('[data-git-action="stage"]')?.getBoundingClientRect();
                const actions = row.querySelector('.git-file-actions')?.getBoundingClientRect();
                const box = row.getBoundingClientRect();
                return actions && actions.right <= box.right && badge.right <= box.right
                    && diff.right <= (stage?.left ?? badge.left)
                    && actions.right <= badge.left
                    && (!stage || stage.right <= badge.left);
            })`), 'Status letters stay at the right edge, after the right-aligned external-open and stage actions');
        assert.ok(await fixture.evaluate(`(() => {
            const box = document.querySelector('#git-unstaged li').getBoundingClientRect();
            return box.width === ${rowBox.width} && box.height === ${rowBox.height};
        })()`), 'Revealing file actions does not resize the row');
        if (!await fixture.evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`)) {
            await fixture.evaluate(`document.documentElement.dataset.motionPreference = 'system'`);
            const positions = await fixture.evaluate(`[...document.querySelectorAll(${JSON.stringify(rowActions)})]
                .map(actions => actions.getBoundingClientRect().left)`);
            const nextRow = await fixture.evaluate(`(() => {
                const box = document.querySelector('#git-unstaged li:nth-child(2)').getBoundingClientRect();
                return { x: box.left + 5, y: box.top + box.height / 2 };
            })()`);
            await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: nextRow.x, y: nextRow.y });
            assert.ok(await fixture.evaluate(`(() => {
                const actions = [...document.querySelectorAll(${JSON.stringify(rowActions)})];
                for (const group of actions) {
                    const fade = group.getAnimations()[0];
                    if (!fade) return false;
                    fade.pause();
                    fade.currentTime = 80;
                }
                const boxes = actions.map(group => group.getBoundingClientRect());
                const group = actions[0];
                const row = group.closest('li');
                const badge = row.querySelector('.git-tree-file-status').getBoundingClientRect();
                const [external, stage] = [...group.querySelectorAll('button')]
                    .map(button => button.getBoundingClientRect());
                return boxes.every((box, index) => Math.abs(box.left - ${JSON.stringify(positions)}[index]) < 1)
                    && boxes.every(box => box.right <= badge.left)
                    && external.right <= stage.left
                    && Number(getComputedStyle(group).opacity) > 0;
            })()`), 'Previous row actions fade out in their original positions without overlapping');
            await fixture.evaluate(`document.documentElement.dataset.motionPreference = 'reduce'`);
        }
        await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
        await fixture.evaluate(`document.querySelector('#git-unstaged .git-file-external').focus()`);
        assert.ok(await fixture.evaluate(`[...document.querySelectorAll(${JSON.stringify(rowActions)})]
            .every(actions => getComputedStyle(actions).opacity === '1')`), 'Keyboard focus reveals file actions');
        await fixture.evaluate(`document.activeElement.blur()`);
        await fixture.contents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true });
        assert.ok(await fixture.evaluate(`[...document.querySelectorAll(${JSON.stringify(rowActions)})]
            .every(actions => getComputedStyle(actions).opacity === '1')`), 'Touch keeps file actions available');
        await fixture.contents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false });
        fixture.contents.debugger.detach();
        assert.ok(await fixture.evaluate(`['#git-staged-group', '#git-unstaged-group'].every(selector => {
            const group = document.querySelector(selector).parentElement;
            const style = getComputedStyle(group);
            return style.backgroundColor !== 'rgba(0, 0, 0, 0)'
                && style.backgroundColor !== getComputedStyle(document.querySelector('#git-panel')).backgroundColor
                && group.contains(document.querySelector(selector + ' summary'))
                && group.contains(document.querySelector(selector + ' ul'));
        })`));
        assert.equal(await fixture.evaluate(`document.querySelector('#git-staged-count').textContent`), '2');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-unstaged-count').textContent`), '3');
        assert.ok(await fixture.evaluate(`['git-staged-group', 'git-unstaged-group'].every((id, index) => {
            const group = document.querySelector('#' + id);
            const action = document.querySelector(index ? '#git-stage-all' : '#git-unstage-all');
            return Math.abs(action.getBoundingClientRect().top -
                group.querySelector('summary').getBoundingClientRect().top) <= 4;
        })`));
        await fixture.evaluate(`document.querySelector('#git-staged-group > summary').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-staged-group').open`), false);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-unstage-all').disabled`), false);
        await fixture.evaluate(`document.querySelector('#git-staged-group > summary').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-staged-group').open`), true);
        await fixture.evaluate(`document.querySelector('#git-unstaged-group > summary').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-unstaged-group').open`), false);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-stage-all').disabled`), false);
        await fixture.evaluate(`document.querySelector('#git-unstaged-group > summary').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-unstaged-group').open`), true);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-staged').textContent.includes('mixed.txt')`));
        await fixture.until(`document.querySelector('#git-unstaged .git-change-label img')?.naturalWidth > 0`);
        assert.ok(await fixture.evaluate(`(() => {
            const rows = [...document.querySelectorAll('#git-unstaged .git-change-label')];
            const untracked = rows.find(row => row.getAttribute('aria-label').includes('new.txt'));
            const conflict = rows.find(row => row.getAttribute('aria-label').includes('conflict.txt'));
            return untracked.closest('li').querySelector('.git-tree-file-status').textContent === 'U'
                && conflict.closest('li').querySelector('.git-tree-file-status').textContent === '!'
                && untracked.title.includes('Untracked') && conflict.title.includes('Conflicted')
                && conflict.getAttribute('aria-description') === 'Status: Conflicted'
                && rows.every(row => row.querySelector('img')?.naturalWidth > 0);
        })()`), 'Changes use themed icons and visible status badges');
        const savedFiles = fixture.repositoryFiles;
        const savedResponse = fixture.response;
        const statuses = [
            { path: 'added.txt', index: 'A', worktree: ' ' },
            { path: 'deleted.txt', index: ' ', worktree: 'D' },
            { path: 'untracked.txt', index: '?', worktree: '?' },
            { path: 'replaced.txt', index: 'D', worktree: 'M' },
            { path: 'renamed.txt', index: 'R', worktree: ' ' },
            { path: 'type.txt', index: ' ', worktree: 'T' },
            ...['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].map(pair =>
                ({ path: `conflict-${pair}.txt`, index: pair[0], worktree: pair[1] }))
        ];
        fixture.response = { ...fixture.response, version: 'status-colors', changes: statuses };
        fixture.repositoryFiles = [...statuses.map(file => ({ ...file, kind: 'file' })), { path: 'module', kind: 'submodule' }];
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-unstaged [data-git-diff="untracked.txt"]')`);
        await fixture.until(`document.querySelector('#git-files [data-git-file="replaced.txt"]')`);
        assert.ok(await fixture.evaluate(`(() => {
            const expected = [
                ['#git-staged', 'added.txt', 'A', 'added'],
                ['#git-unstaged', 'deleted.txt', 'D', 'deleted'],
                ['#git-unstaged', 'untracked.txt', 'U', 'untracked'],
                ['#git-staged', 'replaced.txt', 'D', 'deleted'],
                ['#git-unstaged', 'replaced.txt', 'M', 'modified'],
                ['#git-staged', 'renamed.txt', 'R', 'renamed'],
                ['#git-unstaged', 'type.txt', 'T', 'modified'],
                ...['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']
                    .map(pair => ['#git-unstaged', 'conflict-' + pair + '.txt', '!', 'conflicting']),
                ['#git-files', 'replaced.txt', 'M', 'modified'],
                ['#git-files', 'conflict-AA.txt', '!', 'conflicting'],
                ['#git-files', 'module', 'S', 'submodule']
            ];
            return expected.every(([group, path, letter, color]) => {
                const row = group === '#git-files'
                    ? document.querySelector(group + ' [data-git-file="' + path + '"]')
                    : document.querySelector(group + ' [data-git-diff="' + path + '"]');
                const badge = row?.closest('li').querySelector('.git-tree-file-status');
                return row?.dataset.gitStatus === color && badge?.textContent === letter
                    && getComputedStyle(row.querySelector('.git-tree-name')).color
                        === getComputedStyle(badge).color;
            });
        })()`), 'Git status badges and colors distinguish each change and staged/unstaged side');
        fixture.response = savedResponse;
        fixture.repositoryFiles = savedFiles;
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-unstaged [data-git-diff="mixed.txt"]')`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-staged button[aria-label="Unstage conflict.txt"]')`), null);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-staged button[aria-label="Unstage mixed.txt"] span').textContent`), '\u2212');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-unstaged button[aria-label="Stage mixed.txt"] span').textContent`), '+');
        assert.ok(await fixture.evaluate(`[
            ['#git-staged', 'Unstage mixed.txt'],
            ['#git-unstaged', 'Stage mixed.txt']
        ].every(([group, label]) => {
            const button = document.querySelector(group + ' button[aria-label="' + label + '"]');
            button.focus();
            const row = button.closest('li');
            const badge = row.querySelector('.git-tree-file-status').getBoundingClientRect();
            const actions = row.querySelector('.git-file-actions').getBoundingClientRect();
            const buttonBox = button.getBoundingClientRect();
            return actions.right <= badge.left && buttonBox.left >= actions.left && buttonBox.right <= actions.right;
        })`), 'Status letters occupy the right-edge slot, with per-file actions to their left');
        for (const side of ['staged', 'unstaged']) {
            await fixture.evaluate(`document.querySelector('#git-${side} [data-git-diff="mixed.txt"]').click()`);
            await fixture.until(`document.querySelector('#git-file-title').textContent === 'mixed.txt — ${side} diff'
                && document.querySelector('#git-file-content').textContent.includes('+changed')`);
        }
        assert.deepEqual(fixture.openedFiles, [], 'Clicking a changed file opens a diff, not an external app');
        await fixture.evaluate(`document.querySelector('#git-file-close').click();
            document.querySelector('#git-unstaged .git-file-external').click()`);
        await fixture.waitForOpen('mixed.txt');
        assert.deepEqual(fixture.openedFiles, ['mixed.txt']);
        assert.equal(fixture.preparedAction, undefined);
        assert.ok(await fixture.evaluate(`(() => {
            const file = document.querySelector('#git-unstaged .git-change-label');
            file.focus();
            return getComputedStyle(file.parentElement).backgroundColor !== 'rgba(0, 0, 0, 0)';
        })()`), 'Changed-file rows highlight during keyboard interaction as well as hover');
        fixture.openError = 'Fixture application unavailable';
        await fixture.evaluate(`document.querySelector('#git-unstaged .git-file-external').click()`);
        await fixture.until(`document.querySelector('#git-error-dialog[open] #git-error-message')?.textContent.includes('Fixture application unavailable')`);
        await fixture.evaluate(`document.querySelector('#git-error-close').click()`);
        fixture.openError = undefined;
        assert.ok(await fixture.evaluate(`[
            '#git-unstage-all', '#git-stage-all',
            '#git-staged button[aria-label="Unstage mixed.txt"]',
            '#git-unstaged button[aria-label="Stage mixed.txt"]'
        ].every(selector => {
            const button = document.querySelector(selector);
            const icon = button.querySelector('span');
            const buttonBefore = button.getBoundingClientRect();
            const stroke = getComputedStyle(icon, '::before');
            const centered = Math.abs(parseFloat(stroke.left) - button.clientWidth / 2) < 1
                && Math.abs(parseFloat(stroke.top) - button.clientHeight / 2) < 1
                && stroke.width === '8px';
            const square = buttonBefore.width === buttonBefore.height;
            return centered && square;
        })`), 'Stage and unstage icons remain centered and action buttons remain square');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-unstage-all').getAttribute('aria-label')`), 'Unstage all');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-stage-all').getAttribute('aria-label')`), 'Stage all');
        await fixture.evaluate(`document.querySelector('#git-message').value = 'Keep draft';
            document.querySelector('#git-message').dispatchEvent(new Event('input'))`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-commit').disabled`), true);
        fixture.response = { ...fixture.response, version: 'mixed-restored', changes: [{ index: ' ', worktree: 'M', path: 'mixed.txt' }] };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`!document.querySelector('#git-stage-all').disabled`);
        const checkStageProgress = async (selector, action) => {
            const target = `document.querySelector(${JSON.stringify(selector)})`;
            assert.equal(await fixture.evaluate(`getComputedStyle(${target}, '::before').content`), 'none',
                'Stage actions do not add a spinner outside the button');
            assert.equal(await fixture.evaluate(`${target}.querySelector('.symbol-icon').getAnimations().length`), 0);
            if (!await fixture.evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`)) {
                await fixture.evaluate(`document.documentElement.dataset.motionPreference = 'system'`);
                await fixture.until(`${target}.querySelector('.symbol-icon').getAnimations().length > 0`);
                assert.ok(await fixture.evaluate(`(() => {
                    const button = ${target};
                    const icon = button.querySelector('.symbol-icon');
                    const animation = icon.getAnimations()[0];
                    animation.pause();
                    return [0, 200, 400, 600, 800].every(time => {
                        animation.currentTime = time;
                        const a = icon.getBoundingClientRect(), b = button.getBoundingClientRect();
                        return a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;
                    });
                })()`), 'Animated icons stay inside their button and away from adjacent actions');
                await fixture.evaluate(`document.documentElement.dataset.motionPreference = 'reduce'`);
            }
        };
        fixture.operationStarted = Promise.withResolvers();
        await fixture.evaluate(`document.querySelector('#git-unstaged button[aria-label="Stage mixed.txt"]').click()`);
        await fixture.operationStarted.promise;
        await fixture.until(`!document.querySelector('#git-panel').hasAttribute('aria-busy') && document.querySelector('#git-stage-all').disabled`);
        await fixture.until(`document.querySelector('#git-unstaged button[aria-label="Stage mixed.txt"]').getAttribute('aria-busy') === 'true'`);
        assert.equal(await fixture.evaluate(`getComputedStyle(document.querySelector('#git-unstaged button[aria-label="Stage mixed.txt"]')
            .closest('.git-file-actions')).opacity`), '1',
            'A running file action remains visible without hover or focus');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-stage-all').hasAttribute('aria-busy')`), false);
        await checkStageProgress('#git-unstaged button[aria-label="Stage mixed.txt"]', 'stage');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-operation-status').textContent`), '');
        fixture.completeAction();
        await fixture.until(`document.querySelector('#git-staged').textContent.includes('mixed.txt')`);
        await fixture.until(`document.querySelector('#git-operation-status').textContent === ''`);
        assert.equal(await fixture.evaluate(`document.querySelector('[data-git-progress]')`), null);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-staged-count').textContent`), '1');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-unstaged-count').textContent`), '0');
        assert.deepEqual(fixture.preparedAction.paths, ['mixed.txt']);
        for (const [selector, destination] of [
            ['#git-staged button[aria-label="Unstage mixed.txt"]', '#git-unstaged'],
            ['#git-stage-all', '#git-staged'],
            ['#git-unstage-all', '#git-unstaged'],
            ['#git-unstaged button[aria-label="Stage mixed.txt"]', '#git-staged']
        ]) {
            fixture.operationStarted = Promise.withResolvers();
            await fixture.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
            await fixture.operationStarted.promise;
            await fixture.until(`document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-busy') === 'true'`);
            assert.equal(await fixture.evaluate(`document.querySelectorAll('[data-git-progress]').length`), 1);
            await checkStageProgress(selector, destination === '#git-staged' ? 'stage' : 'unstage');
            fixture.completeAction();
            await fixture.until(`document.querySelector(${JSON.stringify(destination)}).textContent.includes('mixed.txt')
                && !document.querySelector('[data-git-progress]')`);
        }
        await fixture.until(`!document.querySelector('#git-commit').disabled`);
        fixture.operationStarted = Promise.withResolvers();
        await fixture.evaluate(`document.querySelector('#git-commit').click()`);
        await fixture.operationStarted.promise;
        await fixture.until(`!document.querySelector('#git-panel').hasAttribute('aria-busy') && document.querySelector('#git-commit').disabled`);
        await fixture.until(`document.querySelector('#git-commit').getAttribute('aria-busy') === 'true'`);
        await fixture.evaluate(`document.querySelector('#git-close').click(); document.querySelector('#project-branch').click()`);
        await fixture.until(`document.querySelector('#git-commit').getAttribute('aria-busy') === 'true'
            && !document.querySelector('#git-panel').hasAttribute('aria-busy')`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-operation-status').textContent`), '');
        fixture.completeAction('Fixture hook rejected');
        await fixture.until(`document.querySelector('#git-error-dialog[open] #git-error-message')?.textContent.includes('Fixture hook rejected')`);
        await fixture.evaluate(`document.querySelector('#git-error-close').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-message').value`), 'Keep draft');
        await fixture.reload();
        await fixture.until(`document.querySelector('#project-branch')?.hidden === false`);
        await fixture.evaluate(`document.querySelector('#project-branch').click()`);
        await fixture.until(`document.querySelector('#git-message').value === 'Keep draft'`);
        await fixture.evaluate(`if (document.querySelector('#git-error-dialog').open)
            document.querySelector('#git-error-close').click()`);
        await fixture.until(`!document.querySelector('#git-commit').disabled`);
        const preparing = Promise.withResolvers();
        const preparation = Promise.withResolvers();
        fixture.preparationGate = { started: preparing.resolve, result: preparation.promise };
        await fixture.evaluate(`document.querySelector('#git-commit').click()`);
        await preparing.promise;
        assert.equal(await fixture.evaluate(`document.querySelector('#git-commit').getAttribute('aria-busy')`), 'true');
        await fixture.evaluate(`document.querySelector('#git-close').click(); document.querySelector('#project-branch').click()`);
        await fixture.until(`!document.querySelector('#git-panel').hasAttribute('aria-busy')`);
        fixture.operationStarted = Promise.withResolvers();
        preparation.resolve();
        await fixture.operationStarted.promise;
        await fixture.until(`!document.querySelector('#git-panel').hasAttribute('aria-busy')
            && document.querySelector('#git-commit').disabled && document.querySelector('#git-operation-status').textContent === ''`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-operation-status').textContent`), '');
        fixture.completeAction();
        await fixture.until(`document.querySelector('#git-message').value === ''`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-operation-status').textContent`), '');
    } finally {
        await fixture.close();
    }
}
