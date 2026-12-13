import assert from 'node:assert/strict';
import path from 'node:path';
import { createGitPanelFixture } from './git-panel-fixture.mjs';

async function checkExpansionLayout(fixture) {
    const cdp = fixture.contents.debugger;
    const settle = `new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve))))`;
    const metrics = async () => Object.fromEntries((await cdp.sendCommand('Performance.getMetrics')).metrics
        .map(({ name, value }) => [name, value]));
    const results = [];
    await fixture.until(`document.querySelectorAll('#git-history [data-commit]').length >= 10`);
    cdp.attach();
    try {
        await cdp.sendCommand('Performance.enable');
        await fixture.evaluate(settle);
        for (let i = 0; i < 3; i++) {
            for (const expanded of [true, false]) {
                const before = await metrics();
                const keptRow = await fixture.evaluate(`(async () => {
                    const row = document.querySelector('#git-history [data-commit="abc123"]');
                    const toggle = document.querySelector('#git-maximize');
                    toggle.click();
                    await ${settle};
                    if (toggle.getAttribute('aria-pressed') !== '${expanded}') throw new Error('Git panel did not toggle');
                    return row === document.querySelector('#git-history [data-commit="abc123"]');
                })()`);
                const after = await metrics();
                results.push({
                    expanded, keptRow,
                    layouts: after.LayoutCount - before.LayoutCount,
                    styles: after.RecalcStyleCount - before.RecalcStyleCount,
                    renderingMs: Math.round(1000 * (after.LayoutDuration - before.LayoutDuration
                        + after.RecalcStyleDuration - before.RecalcStyleDuration))
                });
            }
        }
    } finally {
        cdp.detach();
    }
    console.log(`Git expansion rendering: ${JSON.stringify(results)}`);
    assert.ok(results.filter(result => !result.expanded).every(result => result.keptRow),
        'Restoring the panel reuses commit rows that still cover the viewport');
    assert.ok(results.every(result => result.layouts <= 3 && result.styles <= 5),
        'Expansion and restore avoid repeated forced style and layout passes');
}

async function checkScrollbarPointerBatch(fixture) {
    const result = await fixture.evaluate(`(async () => {
        const scroll = document.createElement('div');
        scroll.style.cssText = 'position:fixed;inset:100px auto auto 50px;width:120px;height:80px;overflow:auto;z-index:100';
        const child = scroll.appendChild(document.createElement('div'));
        child.style.height = '240px';
        document.body.append(scroll);
        const { right, left, top } = scroll.getBoundingClientRect();
        const readWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth').get;
        const reads = { scroll: 0, child: 0 };
        for (const [node, name] of [[scroll, 'scroll'], [child, 'child']]) {
            Object.defineProperty(node, 'offsetWidth', { get() { reads[name]++; return readWidth.call(this); } });
        }
        const move = x => child.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, composed: true, pointerType: 'mouse', clientX: x, clientY: top + 8
        }));
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        try {
            for (let i = 0; i < 12; i++) move(i === 11 ? right - 3 : left + 10);
            const immediate = { ...reads };
            await frame();
            const revealed = scroll.hasAttribute('data-scrollbar-hover');
            const measured = { ...reads };
            move(right - 3);
            child.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, composed: true, pointerType: 'mouse' }));
            await frame();
            return { immediate, measured, revealed, exited: !scroll.hasAttribute('data-scrollbar-hover') };
        } finally {
            scroll.remove();
        }
    })()`);
    assert.deepEqual(result, {
        immediate: { scroll: 0, child: 0 }, measured: { scroll: 1, child: 0 }, revealed: true, exited: true
    }, 'Pointer bursts measure only the latest position, never ordinary child boxes, and cancel on exit');
}

export async function runLayoutMotionAccessibility(desktopWindow) {
    const fixture = await createGitPanelFixture(desktopWindow);
    try {
        const commitCount = 600;
        const commitId = index => index === 0 ? fixture.response.head.oid : `fixture-${index}`;
        fixture.historyCommits = Array.from({ length: commitCount }, (_, index) => ({
            id: commitId(index), subject: `Commit ${index}`, parents: index + 1 < commitCount ? [commitId(index + 1)] : []
        }));
        await fixture.openPanel();
        await checkExpansionLayout(fixture);
        fixture.contents.debugger.attach();
        const hoverStyles = [];
        for (const selector of ['#git-refresh', '#git-close', '#git-commit']) {
            const button = `document.querySelector('${selector}')`;
            const before = await fixture.evaluate(`(() => {
                const { x, y, width, height } = ${button}.getBoundingClientRect();
                const { backgroundColor, borderColor, color } = getComputedStyle(${button});
                return { point: { x: x + width / 2, y: y + height / 2 }, backgroundColor, borderColor, color };
            })()`);
            await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...before.point });
            await fixture.until(`${button}.matches(':hover')`);
            const after = await fixture.evaluate(`(() => {
                const { backgroundColor, borderColor, color } = getComputedStyle(${button});
                return { backgroundColor, borderColor, color, disabled: ${button}.disabled };
            })()`);
            assert.equal(after.borderColor, before.borderColor, `${selector} keeps its border color on hover`);
            assert.equal(after.color, before.color, `${selector} keeps its foreground on hover`);
            if (after.disabled) assert.equal(after.backgroundColor, before.backgroundColor);
            else {
                assert.notEqual(after.backgroundColor, before.backgroundColor, `${selector} highlights on hover`);
                hoverStyles.push(after.backgroundColor);
            }
        }
        assert.equal(hoverStyles.length, 2);
        assert.equal(hoverStyles[0], hoverStyles[1], 'Refresh and Close use the same hover highlight');
        await fixture.contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
        fixture.contents.debugger.detach();
        const bounds = await fixture.evaluate(`(() => {
            const panel = document.querySelector('#git-panel').getBoundingClientRect();
            return { width: panel.width, top: panel.top, headerBottom: document.querySelector('header').getBoundingClientRect().bottom };
        })()`);
        assert.equal(bounds.width, 480);
        assert.ok(await fixture.evaluate(`(() => {
            const panel = document.querySelector('#git-panel').getBoundingClientRect();
            const scroll = document.querySelector('#git-scroll').getBoundingClientRect();
            return Math.abs(panel.right - scroll.right) < 1;
        })()`), 'The repository scroll area reaches the right edge of the Git panel');
        assert.ok(await fixture.evaluate(`(() => {
            const panel = document.querySelector('#git-panel').getBoundingClientRect();
            const workspace = document.querySelector('.workspace').getBoundingClientRect();
            return Math.abs(panel.left - workspace.right - 8) < 1;
        })()`), 'The dashboard and Git panel have an 8-pixel gutter');
        assert.ok(bounds.top >= bounds.headerBottom);
        await fixture.evaluate(`document.querySelector('#git-maximize').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-maximize').getAttribute('aria-label')`), 'Restore');
        assert.equal(await fixture.evaluate(`getComputedStyle(document.querySelector('#git-maximize .git-restore-icon')).opacity`), '1');
        assert.equal(await fixture.evaluate(`getComputedStyle(document.querySelector('#git-maximize .git-maximize-icon')).opacity`), '0');
        assert.ok(await fixture.evaluate(`document.querySelector('#git-panel').getBoundingClientRect().width === document.documentElement.clientWidth`));
        await fixture.evaluate(`(async () => {
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const separator = document.querySelector('#git-resize-changes');
            const changes = document.querySelector('#git-changes');
            const readBounds = changes.getBoundingClientRect;
            window.pollSizing = { reads: 0, writes: 0 };
            changes.getBoundingClientRect = function () {
                window.pollSizing.reads++;
                return readBounds.call(this);
            };
            const observer = new MutationObserver(records => window.pollSizing.writes += records.length);
            observer.observe(separator, { attributeFilter: ['aria-valuenow'] });
            window.pollSizing.stop = () => {
                observer.disconnect();
                delete changes.getBoundingClientRect;
                const { reads, writes } = window.pollSizing;
                delete window.pollSizing;
                return { reads, writes };
            };
            Object.defineProperty(document, 'hidden', { configurable: true, value: false });
        })()`);
        fixture.response = { ...fixture.response, head: { ...fixture.response.head, branch: 'background-change' } };
        await fixture.until(`document.querySelector('#git-head').textContent === 'background-change'`);
        assert.deepEqual(await fixture.evaluate(`window.pollSizing.stop()`), { reads: 0, writes: 0 },
            'A background snapshot updates the branch without remeasuring unchanged columns');
        await checkScrollbarPointerBatch(fixture);
        await fixture.evaluate(`document.querySelector('#git-maximize').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-panel').getBoundingClientRect().width`), 480);
        const context = await fixture.evaluate(`(() => {
            const workspace = document.querySelector('.workspace');
            workspace.dataset.fixtureSelection = 'preserve-me';
            const scroll = document.querySelector('#git-changes');
            const content = document.createElement('p');
            content.textContent = 'Details '.repeat(4000);
            scroll.append(content); scroll.scrollTop = scroll.scrollHeight;
            return scroll.scrollTop;
        })()`);
        assert.ok(context > 0, 'Changes scrolls independently');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-scroll').scrollTop`), 0);
        assert.ok(await fixture.evaluate(`(() => {
            const scroll = document.querySelector('#git-scroll');
            const history = document.querySelector('#git-history').getBoundingClientRect();
            const panel = document.querySelector('#git-panel').getBoundingClientRect();
            const changes = document.querySelector('#git-changes').getBoundingClientRect();
            const pagination = document.querySelector('.git-history-pagination').getBoundingClientRect();
            return scroll.scrollHeight <= scroll.clientHeight + 1
                && history.height > 0 && history.top >= changes.bottom
                && pagination.bottom <= panel.bottom
                && getComputedStyle(scroll).overflowY === 'hidden';
        })()`), 'Overflowing Changes leaves History and its pagination accessible without scrolling the outer panel');
        await fixture.evaluate(`document.querySelector('#git-maximize').click()`);
        await fixture.until(`document.querySelector('#git-panel').getBoundingClientRect().width === document.documentElement.clientWidth`);
        await fixture.evaluate(`document.querySelector('#git-maximize').click()`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-changes').scrollTop > 0`),
            'Changes retains scroll context within the resized viewport');
        assert.equal(await fixture.evaluate(`document.querySelector('.workspace').dataset.fixtureSelection`), 'preserve-me');
        fixture.readError = new Error('Fixture disk unavailable');
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-status').textContent.includes('Fixture disk unavailable')`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-details').hidden`), true);
        fixture.readError = undefined;
        fixture.response = { state: 'unavailable', reason: 'missing-git', message: 'Git is not installed or is not available on PATH.' };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-status').textContent.includes('Git is not installed')`);
        fixture.response = { state: 'available', version: 'v2', checkout: fixture.root,
            commonDirectory: path.join(fixture.root, '.git'), head: { kind: 'unborn', branch: 'topic', oid: null } };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-head').textContent === 'topic (no commits yet)'`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-details').hidden`), false);
        assert.ok(fixture.errors.length > 0, 'Repository read failures are reported to the host');
        const refreshStarted = Promise.withResolvers();
        const refreshRead = Promise.withResolvers();
        fixture.delayedRead = { started: refreshStarted.resolve, result: refreshRead.promise };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await refreshStarted.promise;
        await fixture.until(`document.querySelector('#git-refresh').disabled && document.querySelector('#git-panel').hasAttribute('aria-busy')`);
        await fixture.evaluate(`document.querySelector('#git-maximize').click()`);
        await fixture.until(`document.querySelector('#git-panel').getBoundingClientRect().width === document.documentElement.clientWidth`);
        await fixture.evaluate(`document.querySelector('#git-maximize').click()`);
        await fixture.until(`document.querySelector('#git-panel').getBoundingClientRect().width === 480`);
        refreshRead.resolve(fixture.response);
        await fixture.until(`!document.querySelector('#git-refresh').disabled && !document.querySelector('#git-panel').hasAttribute('aria-busy')`);
        await fixture.evaluate(`(() => {
            const fetch = window.fetch;
            window.pendingRequests = 0;
            window.observedHeads = [];
            new MutationObserver(() => window.observedHeads.push(document.querySelector('#git-head').textContent))
                .observe(document.querySelector('#git-head'), { childList: true });
            window.fetch = async (...args) => {
                window.pendingRequests++;
                try { return await fetch(...args); } finally { window.pendingRequests--; }
            };
        })()`);
        const started = Promise.withResolvers();
        const delayed = Promise.withResolvers();
        fixture.delayedRead = { started: started.resolve, result: delayed.promise };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await started.promise;
        await fixture.evaluate(`document.querySelector('#git-close').click(); document.querySelector('#project-branch').click()`);
        delayed.resolve({ ...fixture.response, head: { kind: 'branch', branch: 'stale-branch', oid: 'old' } });
        await fixture.until(`window.pendingRequests === 0`);
        await fixture.until(`document.querySelector('#git-status').textContent === 'Repository ready.'`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-head').textContent`), 'topic (no commits yet)');
        assert.equal(await fixture.evaluate(`window.observedHeads.includes('stale-branch')`), false);
        await fixture.evaluate(`document.querySelector('#git-close').click()`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-panel').hidden`), true);
        assert.equal(await fixture.evaluate(`document.activeElement.id`), 'project-branch');
        assert.ok(await fixture.evaluate(`document.querySelector('#project-branch').getAttribute('aria-expanded') === 'false'
            && getComputedStyle(document.querySelector('#project-branch')).borderColor
                === getComputedStyle(document.querySelector('#project-button')).borderColor`),
        'Closing the panel clears the Git button selected style');
        await fixture.evaluate(`void Object.defineProperty(document, 'hidden', { configurable: true, value: false })`);
        const readsWhileClosed = fixture.repositoryReads;
        await new Promise(resolve => setTimeout(resolve, 3200));
        assert.equal(fixture.repositoryReads, readsWhileClosed);
        fixture.window.setSize(600, 900);
        await fixture.evaluate(`document.querySelector('#project-branch').click()`);
        await fixture.until(`document.querySelector('#git-panel').getBoundingClientRect().width === document.documentElement.clientWidth`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-maximize').hidden`), true);
        assert.equal(await fixture.evaluate(`document.querySelector('.workspace').inert`), true);
        for (const appearance of ['light', 'dark']) {
            for (const contrast of ['system', 'high']) {
                await fixture.evaluate(`document.documentElement.dataset.appearance = '${appearance}';
                    document.documentElement.dataset.contrast = '${contrast}'`);
                const ratio = await fixture.evaluate(`(() => {
                    const luminance = color => {
                        const rgb = color.match(/[\\d.]+/g).slice(0, 3).map(Number).map(value => value / 255)
                            .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
                        return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
                    };
                    const text = luminance(getComputedStyle(document.querySelector('#git-status')).color);
                    const background = luminance(getComputedStyle(document.querySelector('#git-panel')).backgroundColor);
                    return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
                })()`);
                assert.ok(ratio >= 4.5, `${appearance}/${contrast} status contrast ${ratio}`);
            }

        }
        fixture.window.setSize(800, 900);
        await fixture.until(`innerWidth < 1000`);
        await fixture.until(`document.querySelector('#git-panel').getBoundingClientRect().width === document.documentElement.clientWidth`);
        fixture.response = { ...fixture.response, version: 'narrow-preview', changes: [{ index: ' ', worktree: 'M', path: 'narrow.txt' }] };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`document.querySelector('#git-unstaged [data-git-diff="narrow.txt"]')`);
        await fixture.evaluate(`document.querySelector('#git-unstaged [data-git-diff="narrow.txt"]').focus();
            document.querySelector('#git-unstaged [data-git-diff="narrow.txt"]').click()`);
        await fixture.until(`document.querySelector('#git-file-preview').checkVisibility()`);
        assert.ok(await fixture.evaluate(`!document.querySelector('#git-changes').checkVisibility()
            && !document.querySelector('#git-history-group').checkVisibility()
            && document.activeElement.id === 'git-file-close'`),
        'Narrow preview takes focus and replaces the repository view');
        await fixture.evaluate(`document.querySelector('#git-file-close').click()`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-changes').checkVisibility()
            && document.querySelector('#git-history-group').checkVisibility()
            && document.activeElement.dataset.gitDiff === 'narrow.txt'`),
        'Closing a narrow preview restores the view and focus to its trigger');
        fixture.window.setSize(360, 800);
        await fixture.until(`innerWidth < 400`);
        await fixture.until(`document.querySelector('#git-panel').getBoundingClientRect().width === document.documentElement.clientWidth`);
        assert.equal(await fixture.evaluate(`(() => {
            const panel = document.querySelector('#git-panel').getBoundingClientRect();
            return ['git-refresh', 'git-close'].every(id => {
                const button = document.getElementById(id).getBoundingClientRect();
                return button.left >= panel.left && button.right <= panel.right;
            });
        })()`), true);
        await fixture.evaluate(`document.querySelector('#git-panel').dispatchEvent(new KeyboardEvent('keydown',
            { key: 'Escape', bubbles: true, cancelable: true }))`);
        assert.equal(await fixture.evaluate(`document.querySelector('#git-panel').hidden`), true);
        await fixture.evaluate(`document.querySelector('#project-branch').click()`);
        await fixture.until(`!document.querySelector('#git-panel').hidden`);
        await fixture.evaluate(`document.querySelector('#git-close').click()`);
        await fixture.until(`document.querySelector('#git-panel').hidden`);
    } finally {
        await fixture.close();
    }
}
