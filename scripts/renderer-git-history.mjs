import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { app, BrowserWindow } from 'electron';
import { createWorkbench } from '../src/store.mjs';
import { serveWorkbench } from '../src/server.mjs';

app.on('window-all-closed', () => {});

async function run(desktopWindow) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-history-renderer-'));
    let window, server;
    try {
        const git = async (...args) => (await promisify(execFile)('git', args, { cwd: root })).stdout.trim();
        await git('init', '-q', '-b', 'main');
        await git('config', 'user.name', 'Test');
        await git('config', 'user.email', 'test@example.com');
        await git('config', 'commit.gpgsign', 'false');
        const imports = Array.from({ length: 260 }, (_, index) =>
            `commit refs/heads/main\nmark :${index + 1}\ncommitter Test <test@example.com> ${1700000000 + index} +0000\ndata ${`Commit ${index}`.length}\nCommit ${index}\n${index ? `from :${index}\n` : ''}\n`).join('');
        await new Promise((resolve, reject) => {
            const child = execFile('git', ['fast-import', '--quiet'], { cwd: root }, error => error ? reject(error) : resolve());
            child.stdin.end(imports);
        });
        const base = await git('rev-parse', 'HEAD');
        const tree = await git('rev-parse', 'HEAD^{tree}');
        const topic = await git('commit-tree', tree, '-p', base, '-m', 'Topic work');
        const main = await git('commit-tree', tree, '-p', base, '-m', 'Main work');
        const merge = await git('commit-tree', tree, '-p', main, '-p', topic, '-m', 'Merge work');
        await git('update-ref', 'refs/heads/main', merge);
        await git('update-ref', 'refs/heads/topic', topic);
        await git('update-ref', 'refs/remotes/origin/main', merge);
        await git('tag', '-a', 'v1', '-m', 'First version', merge);
        const agentTree = await git('rev-parse', 'HEAD^{tree}');
        const agentCommit = await git('commit-tree', agentTree, '-m', 'Agent host session checkpoint');
        await git('update-ref', 'refs/agents/test-session/checkpoints/turn/0', agentCommit);
        await writeFile(path.join(root, 'pending.txt'), 'pending');
        await git('stash', 'push', '-uqm', 'History stash');
        await writeFile(path.join(root, 'pending.txt'), 'pending');
        const errors = [];
        const board = createWorkbench(path.join(root, '.git', 'workbench-state.json'), assert.fail, { projectRoot: root });
        server = await serveWorkbench(board, error => errors.push(error), undefined, undefined, {
            desktopWindow, motionPreference: { load: async () => 'reduce' },
            checkSetup: async () => ({ ready: true, authenticated: true, missingSkills: [] })
        });
        window = new BrowserWindow({ show: false, width: 1400, height: 900,
            webPreferences: { backgroundThrottling: false } });
        window.webContents.on('console-message', event => {
            if (event.level === 'error') console.error(event.message);
        });
        const evaluate = async source => {
            try { return await window.webContents.executeJavaScript(source); }
            catch (error) { throw new Error(`Renderer expression failed: ${source}`, { cause: error }); }
        };
        const until = expression => evaluate(`new Promise((resolve, reject) => {
            const deadline = Date.now() + 15000;
            const check = () => (${expression}) ? resolve() : Date.now() > deadline
                ? (console.error(${JSON.stringify(expression)} + ': ' + JSON.stringify({
                    status: document.querySelector('#git-history-status')?.textContent,
                    selection: document.querySelector('#git-history-selection')?.textContent,
                    scroll: document.querySelector('#git-history')?.scrollTop,
                    rows: Array.from(document.querySelectorAll('#git-history [role="option"]'), row => row.getAttribute('aria-posinset'))
                })), reject(new Error('Timed out')))
                : setTimeout(check, 25);
            check();
        })`);
        await window.loadURL(server.url);
        await evaluate(`void Object.defineProperty(document, 'hidden', { configurable: true, value: false })`);
        await until(`!document.querySelector('#project-branch').hidden`);
        await evaluate(`document.querySelector('#project-branch').click()`);
        await until(`document.querySelector('#git-history-status').textContent.includes('250 commits loaded')`);
        assert.ok(await evaluate(`document.querySelector('#git-history').getAttribute('aria-label') === 'Commit history'`));
        const top = await evaluate(`document.querySelector('#git-history [data-commit="${merge}"]').getAttribute('aria-label')`);
        assert.ok(top.includes('Merge work') && top.includes('HEAD: main') && top.includes('tags/v1') && top.includes('remotes/origin/main'), top);
        const branches = await evaluate(`Array.from(document.querySelectorAll('#git-history [data-commit="${merge}"] .git-history-ref-branch'),
            badge => ({ text: badge.textContent, icon: badge.querySelector('use')?.getAttribute('href'),
                current: badge.classList.contains('git-history-ref-current') }))`);
        assert.deepEqual(branches, [
            { text: 'main', icon: '#git-branch-icon', current: true },
            { text: 'origin/main', icon: '#git-branch-icon', current: false }
        ]);
        const headMarker = await evaluate(`(() => {
            const head = document.querySelector('#git-history circle[data-vertex="${merge}"]');
            const other = document.querySelector('#git-history circle[data-vertex="${topic}"]');
            const marker = document.querySelector('#git-history [data-commit="${merge}"] .git-history-head-marker');
            return { headRadius: Number(head.getAttribute('r')), otherRadius: Number(other.getAttribute('r')),
                headFill: getComputedStyle(head).fill, headStroke: getComputedStyle(head).stroke,
                markerBeforeBranch: marker?.nextElementSibling?.classList.contains('git-history-ref-current'),
                markerColor: marker && getComputedStyle(marker).borderTopColor,
                hidden: marker?.getAttribute('aria-hidden') };
        })()`);
        assert.ok(headMarker.headRadius > headMarker.otherRadius);
        assert.notEqual(headMarker.headFill, headMarker.headStroke);
        assert.equal(headMarker.markerBeforeBranch, true);
        assert.equal(headMarker.markerColor, headMarker.headStroke);
        assert.equal(headMarker.hidden, 'true');
        assert.equal(await evaluate(`document.querySelectorAll('#git-history .git-history-head-marker').length`), 1);
        assert.ok(await evaluate(`document.querySelector('#git-history [data-commit="${merge}"]').textContent.includes('tags/v1')`));
        assert.ok(!(await evaluate(`document.querySelector('#git-history').textContent.includes('refs/agents/')`)));
        assert.ok(await evaluate(`document.querySelector('#git-history').textContent.includes('stash@{0}:')`));
        assert.ok(await evaluate(`document.querySelector('#git-history').scrollWidth > document.querySelector('#git-history').clientWidth`));
        assert.equal(await evaluate(`document.querySelector('#git-history-pending').hidden`), false);
        assert.equal(await evaluate(`document.querySelector('#git-history [role="option"]').getAttribute('aria-setsize')`), '-1');
        assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('#git-history path[data-from="${merge}"]'), edge => edge.dataset.to)`), [main, topic]);
        for (const appearance of ['light', 'dark']) {
            for (const contrast of ['normal', 'high']) {
                await evaluate(`document.documentElement.dataset.appearance = '${appearance}';
                    document.documentElement.dataset.contrast = '${contrast}'`);
                const colorContrast = await evaluate(`(() => {
                    const canvas = document.createElement('canvas');
                    canvas.width = canvas.height = 1;
                    const context = canvas.getContext('2d', { willReadFrequently: true });
                    const luminance = color => {
                        context.fillStyle = color;
                        context.fillRect(0, 0, 1, 1);
                        const channels = Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3)
                            .map(value => value / 255)
                            .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
                        return .2126 * channels[0] + .7152 * channels[1] + .0722 * channels[2];
                    };
                    const background = luminance(getComputedStyle(document.querySelector('#git-history')).backgroundColor);
                    return Array.from(document.querySelectorAll('#git-history circle[data-vertex]'), circle => {
                        const style = getComputedStyle(circle);
                        const foreground = luminance(circle.classList.contains('git-history-head') ? style.stroke : style.fill);
                        return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
                    });
                })()`);
                assert.ok(colorContrast.length > 1 && colorContrast.every(value => value >= 3),
                    `${appearance}/${contrast} graph contrast: ${colorContrast}`);
            }
        }
        await git('branch', 'new-badge');
        await evaluate(`document.querySelector('#git-history-more').click()`);
        await until(`document.querySelector('#git-history-status').textContent.includes('History incomplete')`);
        assert.equal(await evaluate(`document.querySelector('#git-history-more').disabled`), true);
        await evaluate(`document.querySelector('#git-history-group').open = false;
            document.querySelector('#git-history-retry').click()`);
        await until(`document.querySelector('#git-history-retry').hidden && !document.querySelector('#git-history-group').hasAttribute('aria-busy')`);
        await evaluate(`document.querySelector('#git-history-group').open = true`);
        await until(`document.querySelectorAll('#git-history [role="option"]').length >= 16`);
        await evaluate(`document.querySelector('#git-history [data-commit]').click();
            document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))`);
        const selected = await evaluate(`document.activeElement.dataset.commit`);
        const position = await evaluate(`document.querySelector('#git-history').scrollTop`);
        await evaluate(`document.querySelector('#git-history-more').click()`);
        await until(`document.querySelector('#git-history-status').textContent.includes('All history loaded')`);
        assert.equal(await evaluate(`document.querySelector('#git-history [aria-selected="true"]').dataset.commit`), selected);
        assert.equal(await evaluate(`document.querySelector('#git-history').scrollTop`), position);
        assert.ok(await evaluate(`document.querySelectorAll('#git-history [role="option"]').length <= 80`));
        await evaluate(`document.querySelector('#git-maximize').click(); document.querySelector('#git-maximize').click()`);
        assert.equal(await evaluate(`document.querySelector('#git-history').scrollTop`), position);
        await git('commit', '--allow-empty', '-qm', 'External refresh commit');
        await until(`document.querySelector('#git-history-status').textContent.includes('pagination restarted')`);
        await until(`document.querySelector('#git-history [aria-selected="true"]')?.dataset.commit === '${selected}'`);
        assert.equal(await evaluate(`document.querySelector('#git-history [aria-selected="true"]').dataset.commit`), selected);
        assert.equal(await evaluate(`document.querySelector('#git-history').scrollTop`), position);
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`!document.querySelector('#git-panel').hasAttribute('aria-busy')`);
        assert.equal(await evaluate(`document.querySelector('#git-history').scrollTop`), position);
        await until(`!document.querySelector('#git-history-group').hasAttribute('aria-busy')`);
        await evaluate(`document.querySelector('#git-close').click()`);
        await git('checkout', '--orphan', 'replacement');
        await git('commit', '--allow-empty', '-qm', 'Replacement history');
        await git('branch', '-D', 'main', 'topic', 'new-badge');
        await git('tag', '-d', 'v1');
        await git('stash', 'clear');
        await git('update-ref', '-d', 'refs/remotes/origin/main');
        await evaluate(`document.querySelector('#project-branch').click()`);
        await until(`document.querySelector('#git-history-selection').textContent.includes('Selected commit is no longer')`);
        assert.equal(await evaluate(`document.querySelector('#git-history-status').textContent.includes('1 commits')`), true);
        window.setSize(600, 900);
        await until(`document.querySelector('#git-panel').getBoundingClientRect().width === document.documentElement.clientWidth`);
        await git('checkout', '--detach', '-q');
        await until(`document.querySelector('#git-history [role="option"]').getAttribute('aria-label').includes('HEAD (detached)')`);
        assert.ok(await evaluate(`document.querySelector('#git-history circle[data-vertex].git-history-head') !== null`));
        assert.equal(await evaluate(`document.querySelectorAll('#git-history .git-history-head-marker').length`), 1);
        const linked = path.join(root, '.git', 'history-linked');
        await git('worktree', 'add', '-q', '-b', 'linked-history', linked);
        server.setProject(createWorkbench(path.join(root, '.git', 'linked-state.json'), assert.fail, { projectRoot: linked }));
        await window.loadURL(server.url);
        await until(`!document.querySelector('#project-branch').hidden`);
        await evaluate(`document.querySelector('#project-branch').click()`);
        await until(`document.querySelector('#git-history [role="option"]')?.getAttribute('aria-label').includes('HEAD: linked-history')`);
        assert.equal(await evaluate(`document.querySelector('#git-history-selection').textContent`), '');
        assert.equal(errors.length, 0, errors.map(error => error.message).join('\n'));
        console.log(`Real Git history journey passed: ${desktopWindow ? 'desktop' : 'side tab'}`);
    } finally {
        window?.destroy();
        await server?.close();
        await rm(root, { recursive: true, force: true });
    }
}

app.whenReady().then(async () => { await run(true); await run(false); })
    .catch(error => { console.error(error); process.exitCode = 1; })
    .finally(() => app.exit(process.exitCode ?? 0));
