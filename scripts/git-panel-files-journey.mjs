import assert from 'node:assert/strict';
import { createGitPanelFixture } from './git-panel-fixture.mjs';

export async function runFilesPreview(desktopWindow) {
    const fixture = await createGitPanelFixture(desktopWindow);
    try {
        await fixture.openPanel();
        assert.ok(await fixture.evaluate(`!document.querySelector('#git-browse-view').checkVisibility()
            && document.querySelector('#git-changes').checkVisibility()
            && document.querySelector('#git-history-group').checkVisibility()`));
        await fixture.evaluate(`document.querySelector('#git-browse-toggle').click()`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-browse-view').checkVisibility()
            && !document.querySelector('#git-changes').checkVisibility()
            && !document.querySelector('#git-history-group').checkVisibility()
            && document.querySelector('#git-browse-toggle').getAttribute('aria-pressed') === 'true'`));
        fixture.repositoryFiles = Array.from({ length: 205 }, (_, index) => ({ path: `file-${index}.txt`, kind: 'file' }));
        fixture.response = { ...fixture.response, version: 'tree-pages' };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-files .quiet')`);
        assert.equal(await fixture.evaluate(`document.querySelectorAll('#git-files [data-git-file]').length`), 200);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-files .quiet').textContent.includes('200 of 205')`));
        await fixture.evaluate(`document.querySelector('#git-files .quiet').click()`);
        assert.equal(await fixture.evaluate(`document.querySelectorAll('#git-files [data-git-file]').length`), 205);
        await fixture.evaluate(`document.querySelector('#git-browse-toggle').click(); document.querySelector('#git-browse-toggle').click()`);
        assert.equal(await fixture.evaluate(`document.querySelectorAll('#git-files [data-git-file]').length`), 205,
            'Switching views preserves the expanded file list');
        fixture.repositoryFiles = [];
        fixture.response = { ...fixture.response, version: 'tree-empty' };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-files-status').textContent === 'No repository files.'`);
        fixture.repositoryFiles = [{ path: 'stale.txt', kind: 'file' }];
        fixture.repositoryFileVersion = 'stale-listing';
        fixture.response = { ...fixture.response, version: 'tree-stale' };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-files-status').textContent ===
            'Repository changed while loading files. Refresh to try again.'`);
        fixture.repositoryFileVersion = undefined;
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-files [data-git-file="stale.txt"]')`);
        await fixture.evaluate(`document.querySelector('#git-browse-toggle').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-details').checkVisibility()`), false);
        await fixture.evaluate(`document.querySelector('#git-maximize').click()`);
        const detailsLayout = await fixture.evaluate(`(() => {
            const details = document.querySelector('#git-details');
            const rows = [...details.querySelectorAll('dt')].map(label => {
                const value = label.nextElementSibling;
                const labelBox = label.getBoundingClientRect();
                const valueBox = value.getBoundingClientRect();
                return { sameLine: labelBox.top === valueBox.top,
                    label: label.textContent, value: value.textContent,
                    labelWidth: labelBox.width, valueWidth: valueBox.width };
            });
            const scroll = document.querySelector('#git-scroll').getBoundingClientRect();
            const box = details.getBoundingClientRect();
            return { rows, bottom: document.querySelector('#git-scroll').scrollHeight
                - (box.bottom - scroll.top + document.querySelector('#git-scroll').scrollTop),
                display: getComputedStyle(details).display };
        })()`);
        assert.equal(detailsLayout.display, 'grid');
        assert.ok(detailsLayout.rows.every(row => row.sameLine));
        assert.ok(detailsLayout.bottom >= -0.5);
        await fixture.evaluate(`document.querySelector('#git-maximize').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#project-branch').getAttribute('aria-expanded')`), 'true');
        await fixture.evaluate(`document.querySelector('#git-message').value = 'Auto refresh draft';
            document.querySelector('#git-message').focus()`);
        fixture.response = { ...fixture.response, version: 'external-change', changes: [{ index: ' ', worktree: 'M', path: 'external.txt' }] };
        fixture.repositoryFiles = [{ path: 'external.txt', kind: 'file', index: ' ', worktree: 'M' }];
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-unstaged').textContent.includes('external.txt')`);
        await fixture.until(`document.querySelector('#git-files [data-git-file="external.txt"]')`);
        fixture.repositoryFiles = [
            { path: 'readme.md', kind: 'file' },
            { path: '.github/dependabot.yml', kind: 'file', index: ' ', worktree: 'M' },
            { path: 'folder/child.txt', kind: 'file' },
            { path: 'folder/nested/leaf.txt', kind: 'file' },
            { path: 'script.mjs', kind: 'file' },
            { path: 'constructor', kind: 'file' },
            ...fixture.repositoryFiles
        ];
        fixture.response = { ...fixture.response, version: 'external-file-tree' };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-files [data-git-file="readme.md"]')`);
        await fixture.evaluate(`document.querySelector('#git-browse-toggle').click()`);
        assert.ok(await fixture.evaluate(`getComputedStyle(document.querySelector('#git-files summary')).fontSize
            === getComputedStyle(document.querySelector('#git-files [data-git-file="readme.md"]')).fontSize`),
        'Directory and file names use the same size');
        assert.ok(await fixture.evaluate(`getComputedStyle(document.querySelector('#git-files')).backgroundColor
            === getComputedStyle(document.querySelector('#git-history')).backgroundColor`),
        'The file tree uses the same canvas background as the graph');
        await fixture.until(`Array.from(document.querySelectorAll('#git-files img')).every(icon => icon.complete && icon.naturalWidth > 0)`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-files [data-git-file="script.mjs"] img').src.endsWith('/javascript.svg')
            && document.querySelector('#git-files [data-git-file="constructor"] img').src.endsWith('/file.svg')`),
        'File extensions and unknown file names use the theme icons');
        assert.ok(await fixture.evaluate(`(() => {
            const folder = [...document.querySelectorAll('#git-files details')].find(item => item.querySelector('summary').title === '.github');
            const icon = folder.querySelector('summary img');
            const closed = icon.src.endsWith('/folder-github.svg');
            const marked = folder.querySelector('.git-tree-directory-status')?.getAttribute('aria-label') === 'Contains changes';
            folder.querySelector('summary').click();
            return closed && marked;
        })()`), 'Changed folders use a named icon and indicator');
        await fixture.until(`document.querySelector('#git-files [data-git-file=".github/dependabot.yml"] img')?.complete
            && document.querySelector('#git-files [data-git-file=".github/dependabot.yml"] img')?.naturalWidth > 0`);
        fixture.contents.debugger.attach('1.3');
        await fixture.contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
        await fixture.evaluate(`document.activeElement?.blur()`);
        const inactiveGuideColor = await fixture.evaluate(`(() => {
            const folder = [...document.querySelectorAll('#git-files details')]
                .find(item => item.querySelector('summary').title === '.github');
            return getComputedStyle(folder.querySelector('ul'), '::before').borderLeftColor;
        })()`);
        assert.deepEqual(await fixture.evaluate(`(() => {
            const list = document.querySelector('#git-files details[open] > ul');
            const guide = getComputedStyle(list, '::before');
            return { thinLine: parseFloat(guide.borderLeftWidth) > 0 && parseFloat(guide.borderLeftWidth) <= 1, pointerEvents: guide.pointerEvents,
                position: guide.position, opacity: guide.opacity };
        })()`), { thinLine: true, pointerEvents: 'none', position: 'absolute', opacity: '0' });
        const treePoint = await fixture.evaluate(`(() => {
            const box = document.querySelector('#git-files').getBoundingClientRect();
            return { x: box.left + 2, y: box.top + 2 };
        })()`);
        await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...treePoint });
        await fixture.until(`getComputedStyle(document.querySelector('#git-files details[open] > ul'), '::before').opacity === '1'`);
        await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
        await fixture.until(`getComputedStyle(document.querySelector('#git-files details[open] > ul'), '::before').opacity === '0'`);
        await fixture.evaluate(`[...document.querySelectorAll('#git-files summary')]
            .find(summary => summary.title === '.github').focus()`);
        assert.deepEqual(await fixture.evaluate(`(() => {
            const folder = [...document.querySelectorAll('#git-files details')]
                .find(item => item.querySelector('summary').title === '.github');
            const guide = getComputedStyle(folder.querySelector('ul'), '::before');
            return { focused: folder.querySelector('summary').matches(':focus'),
                visible: guide.opacity, active: guide.borderLeftColor !== ${JSON.stringify(inactiveGuideColor)} };
        })()`), { focused: true, visible: '1', active: true });
        await fixture.evaluate(`[...document.querySelectorAll('#git-files summary')]
            .find(summary => summary.title === 'folder').click()`);
        await fixture.until(`document.querySelector('#git-files summary[title="folder/nested"]')`);
        await fixture.evaluate(`document.querySelector('#git-files summary[title="folder/nested"]').click()`);
        await fixture.until(`document.querySelector('#git-files [data-git-file="folder/nested/leaf.txt"]')`);
        assert.ok(await fixture.evaluate(`(() => {
            const outer = document.querySelector('#git-files summary[title="folder"]').nextElementSibling;
            const inner = document.querySelector('#git-files summary[title="folder/nested"]').nextElementSibling;
            const guide = getComputedStyle(inner, '::before');
            return inner.getBoundingClientRect().left - outer.getBoundingClientRect().left === 16
                && guide.top === '0px' && guide.bottom === '0px';
        })()`), 'Each expanded hierarchy level has a guide bounded to its descendants');
        await fixture.evaluate(`document.querySelector('#git-files [data-git-file="folder/nested/leaf.txt"]').focus()`);
        assert.ok(await fixture.evaluate(`(() => {
            const inner = document.querySelector('#git-files summary[title="folder/nested"]').nextElementSibling;
            const outer = document.querySelector('#git-files summary[title="folder"]').nextElementSibling;
            return getComputedStyle(inner, '::before').borderLeftColor
                !== getComputedStyle(outer, '::before').borderLeftColor;
        })()`), 'Keyboard focus highlights only the immediate parent guide');
        await fixture.evaluate(`document.querySelector('#git-files summary[title="folder"]').click()`);
        await fixture.until(`!document.querySelector('#git-files [data-git-file="folder/nested/leaf.txt"]')`);
        await fixture.evaluate(`document.querySelector('#git-message').focus()`);
        await fixture.contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false });
        await fixture.contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
        });
        assert.ok(await fixture.evaluate(`document.querySelector('#git-files [data-git-file=".github/dependabot.yml"] img').src.endsWith('/dependabot.svg')
            && document.querySelector('#git-files [data-git-file=".github/dependabot.yml"] .git-tree-file-status').textContent === 'M'
            && [...document.querySelectorAll('#git-files details')].find(item => item.querySelector('summary').title === '.github')
                .querySelector('summary img').src.endsWith('/folder-github-open.svg')`),
        'Expanded folders and changed files show themed icons and status');
        await fixture.evaluate(`document.documentElement.dataset.motionPreference = 'system';
            new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
        assert.ok(await fixture.evaluate(`(() => {
            document.querySelector('#git-files [data-git-file="readme.md"]').click();
            return document.querySelector('#git-file-preview').getAnimations()
                .some(animation => animation.animationName === 'surface-reveal');
        })()`), 'Opening a file reveals its preview when motion is enabled');
        fixture.contents.debugger.detach();
        assert.ok(await fixture.evaluate(`document.querySelector('#git-files [data-git-file="readme.md"]').getAttribute('aria-current') === 'true'
            && getComputedStyle(document.querySelector('#git-files [data-git-file="readme.md"]')).backgroundColor
                !== getComputedStyle(document.querySelector('#git-files [data-git-file="constructor"]')).backgroundColor`),
        'The selected file is visibly highlighted');
        await fixture.until(`Math.abs(document.querySelector('#git-panel').getBoundingClientRect().width - innerWidth) < 1`);
        assert.ok(await fixture.evaluate(`document.querySelector('#dashboard').hasAttribute('data-git-expanded')
            && document.querySelector('#git-browse-view').checkVisibility()
            && document.querySelector('#git-file-preview').checkVisibility()
            && document.querySelector('#git-changes').checkVisibility()
            && document.querySelector('#git-history-group').checkVisibility()`));
        assert.ok(await fixture.evaluate(`(() => {
            const boxes = ['#git-changes', '#git-browse-view', '#git-file-preview', '#git-history-group']
                .map(selector => document.querySelector(selector).getBoundingClientRect());
            return boxes.every((box, index) => box.width > 0 && (!index || box.left >= boxes[index - 1].right));
        })()`), 'Maximized columns are Changes, Files, Content and History');
        assert.ok(await fixture.evaluate(`Math.abs(document.querySelector('#git-browse-view').getBoundingClientRect().width - 330) < 1`),
            'Default Files width is 330 pixels with a preview');
        await fixture.until(`document.querySelector('#git-file-content').textContent.includes('preview content')`);
        assert.ok(await fixture.evaluate(`Math.abs(document.querySelector('#git-files').getBoundingClientRect().top
            - document.querySelector('#git-file-content').getBoundingClientRect().top) < 1`),
        'Files and preview content start at the same height beneath their headers');
        assert.ok(await fixture.evaluate(`(() => {
            const headers = ['#git-changes-group > summary', '#git-files-group > summary', '#git-history-group > summary']
                .map(selector => document.querySelector(selector));
            const title = document.querySelector('#git-file-title');
            const close = document.querySelector('#git-file-close');
            const center = element => { const box = element.getBoundingClientRect(); return (box.top + box.bottom) / 2; };
            const style = getComputedStyle(headers[0]);
            return [...headers.slice(1), title].every(element =>
                getComputedStyle(element).fontSize === style.fontSize
                && getComputedStyle(element).fontWeight === style.fontWeight
                && Math.abs(center(element) - center(headers[0])) < 1)
                && Math.abs(center(title) - center(close)) < 1;
        })()`), 'Maximized column headers share typography and vertical alignment, including the preview close button');
        await fixture.evaluate(`document.querySelector('#git-files-group > summary').click()`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-files-group').open`), 'Files heading cannot fold while maximized');
        const disclosureStates = await fixture.evaluate(`[
            document.querySelector('#git-staged-group').open, document.querySelector('#git-files details').open
        ]`);
        await fixture.evaluate(`document.querySelector('#git-staged-group > summary').click();
            document.querySelector('#git-files details > summary').click()`);
        assert.deepEqual(await fixture.evaluate(`[
            document.querySelector('#git-staged-group').open, document.querySelector('#git-files details').open
        ]`), disclosureStates.map(open => !open), 'Staged and folders remain foldable');
        await fixture.evaluate(`document.querySelector('#git-staged-group > summary').click();
            document.querySelector('#git-files details > summary').click()`);
        for (const [handle, column] of [
            ['git-resize-changes', 'git-changes'], ['git-resize-browse', 'git-browse-view'],
            ['git-resize-preview', 'git-file-preview']
        ]) {
            const before = await fixture.evaluate(`document.getElementById(${JSON.stringify(column)}).getBoundingClientRect().width`);
            await fixture.evaluate(`document.getElementById(${JSON.stringify(handle)}).dispatchEvent(
                new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
            const after = await fixture.evaluate(`document.getElementById(${JSON.stringify(column)}).getBoundingClientRect().width`);
            assert.ok(after > before + 8, `${handle} resizes its column`);
        }
        const pointerStart = await fixture.evaluate(`(() => {
            const box = document.querySelector('#git-resize-browse').getBoundingClientRect();
            return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + 50),
                width: document.querySelector('#git-browse-view').getBoundingClientRect().width };
        })()`);
        fixture.contents.debugger.attach('1.3');
        await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pointerStart.x, y: pointerStart.y });
        await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: pointerStart.x, y: pointerStart.y, button: 'left', buttons: 1, clickCount: 1 });
        await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pointerStart.x + 30, y: pointerStart.y, button: 'left', buttons: 1 });
        await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pointerStart.x + 30, y: pointerStart.y, button: 'left', buttons: 0, clickCount: 1 });
        fixture.contents.debugger.detach();
        await fixture.until(`document.querySelector('#git-browse-view').getBoundingClientRect().width > ${pointerStart.width + 20}`);
        await fixture.evaluate(`document.querySelector('#git-resize-browse').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-file-preview').getBoundingClientRect().width >= 119`),
            'Resizing preserves the adjacent column minimum');
        fixture.window.setSize(1050, 900);
        await fixture.until(`innerWidth >= 1000 && innerWidth < 1050`);
        assert.ok(await fixture.evaluate(`['#git-changes', '#git-browse-view', '#git-file-preview', '#git-history-group']
            .every(selector => document.querySelector(selector).getBoundingClientRect().width >= 119)`),
        'Resized columns remain usable when the window narrows');
        await fixture.until(`Math.abs(Number(document.querySelector('#git-resize-browse').getAttribute('aria-valuenow'))
            - document.querySelector('#git-browse-view').getBoundingClientRect().width) <= 1`);
        fixture.window.setSize(1400, 900);
        await fixture.until(`innerWidth > 1300`);
        assert.ok(await fixture.evaluate(`(() => {
            const content = document.querySelector('#git-file-content');
            const header = document.querySelector('#git-file-title');
            const extra = document.createElement('div');
            extra.style.height = '2000px';
            content.append(extra);
            const top = header.getBoundingClientRect().top;
            content.scrollTop = 500;
            const fixed = content.scrollTop > 0 && header.getBoundingClientRect().top === top;
            extra.remove();
            return fixed;
        })()`), 'Preview contents scroll without moving the header');
        const savedBrowseWidth = await fixture.evaluate(`document.querySelector('#git-browse-view').getBoundingClientRect().width`);
        await fixture.evaluate(`document.querySelector('#git-file-close').click();
            document.querySelector('#git-files [data-git-file="readme.md"]').click()`);
        assert.ok(Math.abs(await fixture.evaluate(`document.querySelector('#git-browse-view').getBoundingClientRect().width`) - savedBrowseWidth) < 2,
            'Reopening the preview restores the widths of its column combination');
        await fixture.evaluate(`document.querySelector('#git-file-close').click()`);
        await fixture.evaluate(`document.querySelector('#git-maximize').click()`);
        assert.ok(await fixture.evaluate(`(() => {
            const boxes = ['#git-changes', '#git-browse-view', '#git-history-group']
                .map(selector => document.querySelector(selector).getBoundingClientRect());
            return document.querySelector('#git-file-preview').hidden
                && boxes.every((box, index) => box.width > 0 && (!index || box.left >= boxes[index - 1].right));
        })()`), 'Changes and History remain visible with Files alone toggled on');
        assert.ok(await fixture.evaluate(`Math.abs(document.querySelector('#git-browse-view').getBoundingClientRect().width - 390) < 1`),
            'Default Files width is 390 pixels without a preview');
        await fixture.evaluate(`document.querySelector('#git-maximize').click();
            document.querySelector('#git-files [data-git-file="readme.md"]').click()`);
        await fixture.until(`document.querySelector('#git-file-open') && !document.querySelector('#git-file-open').hidden`);
        const editorButtonLayout = await fixture.evaluate(`(() => {
            const title = document.querySelector('#git-file-title').getBoundingClientRect();
            const open = document.querySelector('#git-file-open');
            const box = open.getBoundingClientRect();
            const close = document.querySelector('#git-file-close').getBoundingClientRect();
            return { heading: open.parentElement.classList.contains('git-file-preview-heading'),
                betweenTitleAndClose: box.left >= title.right && box.right <= close.left,
                square: Math.abs(box.width - box.height) < 1,
                label: open.getAttribute('aria-label'),
                icon: open.querySelector('use').getAttribute('href'),
                aligned: Math.abs((box.top + box.bottom) / 2 - (title.top + title.bottom) / 2) < 1,
                box: box.toJSON(), title: title.toJSON(), close: close.toJSON() };
        })()`);
        assert.ok(editorButtonLayout.heading && editorButtonLayout.betweenTitleAndClose && editorButtonLayout.square
            && editorButtonLayout.label === 'Open in default application' && editorButtonLayout.icon === '#git-external-open-icon'
            && editorButtonLayout.aligned, `Open in default application uses the shared icon in the preview header: ${JSON.stringify(editorButtonLayout)}`);
        await fixture.evaluate(`document.querySelector('#git-file-open').click()`);
        await fixture.waitForOpen('readme.md');
        await fixture.until(`document.querySelector('#git-file-status').textContent.includes('Opened')`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-file-status').textContent.includes('readme.md')`));
        await fixture.evaluate(`document.documentElement.dataset.motionPreference = 'reduce'`);
        await fixture.evaluate(`document.querySelector('#git-files [data-git-file="external.txt"]').click()`);
        await fixture.until(`document.querySelector('#git-file-content').textContent.includes('preview content')`);
        assert.ok(await fixture.evaluate(`(() => {
            const preview = getComputedStyle(document.querySelector('#git-file-content'));
            const files = getComputedStyle(document.querySelector('#git-files'));
            return preview.backgroundColor === files.backgroundColor
                && preview.borderColor === files.borderColor && preview.borderRadius === files.borderRadius;
        })()`), 'File content uses the Files panel surface');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-file-preview').getAnimations().length`), 0);
        await fixture.evaluate(`document.querySelector('#git-browse-toggle').click()`);
        await fixture.evaluate(`document.querySelector('#git-unstaged [data-git-diff="external.txt"]').click()`);
        await fixture.until(`document.querySelector('#git-file-content').textContent.includes('+changed')`);
        assert.ok(await fixture.evaluate(`(() => {
            const content = document.querySelector('#git-file-content');
            const preview = getComputedStyle(content);
            const files = getComputedStyle(document.querySelector('#git-files'));
            return document.querySelector('#git-file-open').hidden
                && preview.backgroundColor === files.backgroundColor && preview.borderColor === files.borderColor
                && preview.borderRadius === files.borderRadius
                && getComputedStyle(content.querySelector('.file-change')).borderTopWidth === '0px';
        })()`), 'Diff uses the same panel surface without a nested border');
        assert.ok(await fixture.evaluate(`document.querySelector('#git-file-title').checkVisibility()`),
            'The diff title is visible while maximized');
        await fixture.evaluate(`document.querySelector('#git-maximize').click()`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-file-preview').hidden
            && !document.querySelector('#git-file-close').checkVisibility()`),
        'Restoring side mode closes the diff and removes its close button');
        await fixture.evaluate(`document.querySelector('#git-unstaged [data-git-diff="external.txt"]').click()`);
        await fixture.until(`document.querySelector('#git-file-content').textContent.includes('+changed')`);
        assert.ok(await fixture.evaluate(`(() => {
            const content = document.querySelector('#git-file-content');
            const pre = content.querySelector('.file-change pre');
            const header = document.querySelector('#git-file-title');
            const top = header.getBoundingClientRect().top;
            content.scrollTop = 500;
            pre.scrollLeft = 300;
            return content.scrollTop > 0 && pre.scrollLeft > 0 && header.getBoundingClientRect().top === top;
        })()`), 'Diff contents scroll vertically and horizontally without moving the header');
        assert.ok(await fixture.evaluate(`(() => {
            const changes = document.querySelector('#git-changes').getBoundingClientRect();
            const preview = document.querySelector('#git-file-preview').getBoundingClientRect();
            const history = document.querySelector('#git-history-group').getBoundingClientRect();
            return preview.left >= changes.right && history.left >= preview.right && preview.width > 0 && history.width > 0;
        })()`), 'Changes, diff and history appear in separate columns');
        fixture.diffIsBinary = true;
        await fixture.evaluate(`document.querySelector('#git-unstaged [data-git-diff="external.txt"]').click()`);
        await fixture.until(`document.querySelector('#git-file-status').textContent.includes('Binary diff')`);
        fixture.diffIsBinary = false;
        await fixture.evaluate(`document.querySelector('#git-file-close').focus();
            document.querySelector('#git-file-close').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        assert.ok(await fixture.evaluate(`!document.querySelector('#dashboard').hasAttribute('data-git-expanded')
            && document.querySelector('#git-file-preview').hidden && !document.querySelector('#git-panel').hidden`),
        'Escape closes an auto-expanded preview and restores side mode without closing the panel');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-message').value`), 'Auto refresh draft');
        await fixture.evaluate(`document.querySelector('#git-unstaged .git-change-label').focus()`);
        fixture.response = { ...fixture.response, version: 'focus-row-update',
            changes: [...fixture.response.changes, { index: ' ', worktree: 'M', path: 'second.txt' }] };
        await fixture.until(`document.querySelector('#git-unstaged').textContent.includes('second.txt')`);
        assert.equal(await fixture.evaluate(`document.activeElement.getAttribute('aria-label')`),
            'View unstaged diff for external.txt');
        await fixture.evaluate(`void Object.defineProperty(document, 'hidden', { configurable: true, value: true })`);
        const readsWhileHidden = fixture.repositoryReads;
        await new Promise(resolve => setTimeout(resolve, 3200));
        assert.equal(fixture.repositoryReads, readsWhileHidden);
        await fixture.evaluate(`void Object.defineProperty(document, 'hidden', { configurable: true, value: false })`);
        const statusPlacement = await fixture.evaluate(`(() => {
            const heading = document.querySelector('#git-heading').getBoundingClientRect();
            const status = document.querySelector('#git-status').getBoundingClientRect();
            return { sameRow: heading.top < status.bottom && status.top < heading.bottom,
                statusRightOfHeading: status.left >= heading.right,
                heading: heading.toJSON(), status: status.toJSON() };
        })()`);
        assert.ok(statusPlacement.sameRow && statusPlacement.statusRightOfHeading,
            `Repository status is beside the Git heading: ${JSON.stringify(statusPlacement)}`);
    } finally {
        await fixture.close();
    }
}
