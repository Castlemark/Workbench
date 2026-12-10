import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { app, BrowserWindow } from 'electron';
import { createWorkbench } from '../src/store.mjs';
import { serveWorkbench } from '../src/server.mjs';

app.on('window-all-closed', () => {});

async function withHistoryFixture(name, setup, run) {
    const markup = await readFile(new URL('../src/index.html', import.meta.url), 'utf8');
    const history = markup.match(/<details id="git-history-group"[\s\S]*?<\/details>/)[0];
    const options = markup.match(/<dialog id="git-history-options-dialog"[\s\S]*?<\/dialog>/)[0];
    const server = createServer(async (request, response) => {
        if (['/git-history.mjs', '/git-history-graph.mjs', '/link-target.mjs', '/git-open-file.mjs',
            '/motion.mjs', '/git-file-icons.mjs', '/git-status.mjs', '/git-history-display.mjs', '/git-panel-layout.mjs'].includes(request.url)) {
            response.setHeader('Content-Type', 'text/javascript');
            response.end(await readFile(new URL(`../src${request.url}`, import.meta.url)));
        } else if (request.url === '/') {
            response.setHeader('Content-Type', 'text/html');
            response.end(`<!doctype html><meta charset="utf-8">
                ${history}${options}
                <details id="git-changes-group"></details><input id="git-message">
                <script type="module">
                    import { installGitHistory } from '/git-history.mjs';
                    ${setup}
                    window.historyController = installGitHistory(window.fixtureRequest);
                    window.beginHistory = checkout => window.historyController.refresh({
                        state: 'available', checkout, changes: []
                    });
                    window.ready = true;
                </script>`);
        } else {
            response.writeHead(404).end();
        }
    });
    let window;
    try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        window = new BrowserWindow({ show: false, width: 800, height: 600,
            webPreferences: { backgroundThrottling: false } });
        await window.loadURL(`http://127.0.0.1:${server.address().port}`);
        const evaluate = source => window.webContents.executeJavaScript(source);
        const until = expression => evaluate(`new Promise((resolve, reject) => {
            const deadline = Date.now() + 5000;
            const check = () => (${expression}) ? resolve() : Date.now() > deadline
                ? reject(new Error(${JSON.stringify(name)} + ' timed out: ' + JSON.stringify({
                    expression: ${JSON.stringify(expression)},
                    status: document.querySelector('#git-history-status')?.textContent,
                    rows: Array.from(document.querySelectorAll('#git-history [data-commit]'), row => row.dataset.commit)
                })))
                : setTimeout(check, 10);
            check();
        })`);
        await until('window.ready');
        await run({ evaluate, until });
    } finally {
        window?.destroy();
        server.close();
    }
}

async function queuedRetryProof() {
    const initial = {
        checkout: 'fixture', version: 'unchanged', head: { oid: 'one', branch: 'main' },
        refs: [{ name: 'refs/heads/main', oid: 'one' }], stashes: [], complete: false,
        next: { offset: 1, version: 'unchanged' },
        commits: [{ id: 'one', parents: [], subject: 'Initial commit' }]
    };
    await withHistoryFixture('Queued retry proof', `
        window.metadataCalls = 0;
        window.fixtureRequest = route => {
            if (route.startsWith('repository/history?')) {
                return Promise.reject(new Error('Synthetic pagination failure'));
            }
            window.metadataCalls++;
            if (window.metadataCalls === 1) return Promise.resolve(${JSON.stringify(initial)});
            if (window.metadataCalls === 2) return new Promise(resolve => { window.releaseFirst = resolve; });
            if (window.metadataCalls === 3) return new Promise(resolve => { window.releaseSecond = resolve; });
            throw new Error('Unexpected history request');
        };
    `, async ({ evaluate, until }) => {
        await evaluate(`window.beginHistory('fixture')`);
        await until(`document.querySelector('#git-history [data-commit="one"]')`);
        await evaluate(`document.querySelector('#git-history [data-commit="one"]').click();
            document.querySelector('#git-history-more').click()`);
        await until(`document.querySelector('#git-history-status').textContent.includes('History incomplete')`);
        await evaluate(`document.querySelector('#git-history-retry').click();
            document.querySelector('#git-history-retry').click()`);
        await until('typeof window.releaseFirst === "function"');
        await evaluate(`window.releaseFirst(${JSON.stringify(initial)})`);
        await until('typeof window.releaseSecond === "function"');
        const refreshed = { ...initial,
            refs: [...initial.refs, { name: 'refs/heads/extra', oid: 'one' }] };
        await evaluate(`window.releaseSecond(${JSON.stringify(refreshed)})`);
        await until(`Array.from(document.querySelectorAll('#git-history [data-commit="one"] .git-history-ref-name'),
            label => label.textContent).includes('extra')`);
        assert.equal(await evaluate(`document.querySelector('#git-history [aria-selected="true"]')?.dataset.commit`), 'one',
            'A queued forced retry refreshes metadata while retaining selection');
    });
}

async function staleHistoryRepliesProof() {
    const result = (checkout, version, ids, next) => ({
        checkout, version, head: { oid: ids[0], branch: 'main' },
        refs: [{ name: 'refs/heads/main', oid: ids[0] }, { name: 'refs/heads/extra', oid: ids[0] }],
        stashes: [], complete: !next, next,
        commits: ids.map(id => ({ id, parents: [], subject: id }))
    });
    const initial = result('first', 'initial', ['seed'], { offset: 1, version: 'initial' });
    await withHistoryFixture('Stale History reply proof', `
        let historyRequests = 0;
        window.pendingHistory = {};
        window.fixtureRequest = () => {
            const index = historyRequests++;
            if (index === 0) return Promise.resolve(${JSON.stringify(initial)});
            return new Promise(resolve => { window.pendingHistory[index] = resolve; });
        };
        window.resolveHistory = (index, value) => window.pendingHistory[index](value);
    `, async ({ evaluate, until }) => {
        const row = id => `document.querySelector('#git-history [data-commit="${id}"]')`;
        await evaluate(`window.beginHistory('first')`);
        await until(row('seed'));

        await evaluate(`window.historyController.toggleBranch('refs/heads/main')`);
        await until('window.pendingHistory[1]');
        await evaluate(`window.historyController.toggleBranch('refs/heads/main')`);
        await until('window.pendingHistory[2]');
        await evaluate(`window.resolveHistory(2, ${JSON.stringify(result(
            'first', 'new-scope', ['new-scope'], { offset: 1, version: 'new-scope' }))})`);
        await until(row('new-scope'));
        await evaluate(`window.resolveHistory(1, ${JSON.stringify(result(
            'first', 'stale-scope', ['stale-scope'], { offset: 1, version: 'stale-scope' }))})`);
        await until(`!${row('stale-scope')}`);
        assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('#git-history [data-commit]'), node => node.dataset.commit)`),
            ['new-scope'], 'A late scope reply cannot replace the selected scope');

        await evaluate(`document.querySelector('#git-history-more').click()`);
        await until('window.pendingHistory[3]');
        await evaluate(`window.resolveHistory(3, ${JSON.stringify(result(
            'first', 'new-scope', ['older-scope'], { offset: 2, version: 'new-scope' }))})`);
        await until(row('older-scope'));
        assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('#git-history [data-commit]'), node => node.dataset.commit)`),
            ['new-scope', 'older-scope'], 'Loading the current scope continuation appends older rows');

        await evaluate(`document.querySelector('#git-history-more').click()`);
        await until('window.pendingHistory[4]');
        await evaluate(`window.beginHistory('second')`);
        await until('window.pendingHistory[5]');
        await evaluate(`window.resolveHistory(5, ${JSON.stringify(result(
            'second', 'second-checkout', ['second-checkout'], { offset: 1, version: 'second-checkout' }))})`);
        await until(row('second-checkout'));
        await evaluate(`window.resolveHistory(4, ${JSON.stringify(result(
            'first', 'stale-checkout', ['stale-checkout'], { offset: 3, version: 'stale-checkout' }))})`);
        await until(`!${row('stale-checkout')}`);
        assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('#git-history [data-commit]'), node => node.dataset.commit)`),
            ['second-checkout'], 'A late reply from the previous checkout cannot overwrite the new view');

        await evaluate(`document.querySelector('#git-history-more').click()`);
        await until('window.pendingHistory[6]');
        await evaluate(`window.historyController.close()`);
        await evaluate(`window.resolveHistory(6, ${JSON.stringify(result(
            'second', 'stale-close', ['stale-close'], { offset: 2, version: 'stale-close' }))})`);
        await until(`!${row('stale-close')}`);
        assert.equal(await evaluate(`Boolean(${row('second-checkout')})`), true);
        assert.equal(await evaluate(row('stale-close')), null,
            'A late reply after History closes cannot add rows to the inactive view');
    });
}

async function olderPageNavigationProof() {
    const metadata = {
        checkout: 'fixture', version: 'history', head: { oid: 'head', branch: 'main' },
        refs: [{ name: 'refs/heads/main', oid: 'head' }],
        stashes: [{ oid: 'stash', name: 'stash@{0}' }]
    };
    const pages = {
        'repository/history': {
            ...metadata, complete: false, next: { offset: 1, version: 'history' },
            commits: [{ id: 'newer', parents: ['head'], subject: 'Newer commit' }]
        },
        'repository/history?offset=1&version=history': {
            ...metadata, complete: false, next: { offset: 2, version: 'history' },
            commits: [{ id: 'head', parents: [], subject: 'HEAD commit' }]
        },
        'repository/history?offset=2&version=history': {
            ...metadata, complete: true,
            commits: [{ id: 'stash', parents: [], subject: 'Older stash', stash: true }]
        }
    };
    await withHistoryFixture('Older-page navigation proof', `
        document.documentElement.dataset.motionPreference = 'reduce';
        const pages = ${JSON.stringify(pages)};
        window.fixtureRequest = async route => {
            if (Object.hasOwn(pages, route)) return pages[route];
            const [path, query] = route.split('?');
            if (path === 'repository/revision') {
                const params = new URLSearchParams(query);
                if (params.get('view') === 'annotations') return { checkout: 'fixture', refs: [], stashes: [] };
                const id = params.get('oid');
                return { checkout: 'fixture', commit: { id, parents: [], message: id }, files: [] };
            }
            throw new Error('Unexpected request: ' + route);
        };
    `, async ({ evaluate, until }) => {
        await evaluate(`window.beginHistory('fixture')`);
        await until(`document.querySelector('#git-history [data-commit="newer"]')`);
        for (const [control, target] of [['head', 'head'], ['next-stash', 'stash']]) {
            const row = `document.querySelector('#git-history [data-commit="${target}"]')`;
            assert.equal(await evaluate(`Boolean(${row})`), false, `${target} must not be loaded before navigation`);
            await evaluate(`document.querySelector('#git-history-${control}').click()`);
            await until(`${row}?.getAttribute('aria-selected') === 'true'
                && document.activeElement === ${row}`);
        }
    });
}

async function run(desktopWindow) {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'workbench-history-renderer-')));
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
        await git('remote', 'add', 'origin', 'https://example.invalid/repository');
        await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
        await git('branch', '--set-upstream-to=origin/main', 'main');
        await git('update-ref', 'refs/remotes/origin/other', topic);
        await git('branch', '--set-upstream-to=origin/other', 'topic');
        await git('update-ref', 'refs/heads/lonely', merge);
        await git('update-ref', 'refs/remotes/origin/lonely', merge);
        await git('tag', '-a', 'v1', '-m', 'First version', merge);
        const agentTree = await git('rev-parse', 'HEAD^{tree}');
        const agentCommit = await git('commit-tree', agentTree, '-m', 'Agent host session checkpoint');
        await git('update-ref', 'refs/agents/test-session/checkpoints/turn/0', agentCommit);
        await writeFile(path.join(root, 'pending.txt'), 'pending');
        await git('stash', 'push', '-uqm', 'History stash');
        const stash = await git('rev-parse', 'stash@{0}');
        await writeFile(path.join(root, 'pending.txt'), 'pending');
        const errors = [];
        const board = createWorkbench(path.join(root, '.git', 'workbench-state.json'), assert.fail, { projectRoot: root });
        server = await serveWorkbench(board, error => errors.push(error), undefined, undefined, {
            desktopWindow, motionPreference: { load: async () => 'reduce' },
            checkSetup: async () => ({ ready: true, authenticated: true, missingSkills: [] })
        });
        const displays = new Map();
        server.setProject(board, undefined, undefined, {
            load: async () => false,
            save: async () => {},
            loadGraph: async key => displays.get(key),
            saveGraph: async (key, display) => { displays.set(key, display); }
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
        await until(`document.querySelector('#git-history-status').textContent.includes('251 commits loaded')`);
        assert.ok(await evaluate(`(() => {
            const graph = document.querySelector('#git-history').getBoundingClientRect();
            const controls = document.querySelector('.git-history-navigation').getBoundingClientRect();
            const panel = document.querySelector('#git-panel').getBoundingClientRect();
            const above = controls.top - graph.bottom;
            const below = panel.bottom - controls.bottom;
            return above > 0 && Math.abs(above - below) < 1;
        })()`), 'History footer controls have equal space above and below');
        await evaluate(`(() => {
            document.documentElement.dataset.motionPreference = 'full';
            const fetchOriginal = window.fetch;
            window.fetch = async (url, ...args) => {
                const query = new URL(url, location.href);
                if (query.pathname === '/api/repository/revision' && query.searchParams.get('view') === 'details'
                    && query.searchParams.get('oid') === '${merge}') {
                    await new Promise(resolve => { window.releaseRevisionDetails = resolve; });
                }
                if (query.pathname === '/api/repository/revision' && query.searchParams.get('view') === 'annotations'
                    && query.searchParams.get('oid') === '${merge}') {
                    await new Promise(resolve => { window.releaseAnnotations = resolve; });
                }
                return fetchOriginal(url, ...args);
            };
            window.restoreFetch = () => { window.fetch = fetchOriginal; };
        })()`);
        await evaluate(`document.querySelector('#git-history [data-commit="${merge}"]').click()`);
        await until(`typeof window.releaseRevisionDetails === 'function'`);
        assert.ok(await evaluate(`(() => {
            const detail = document.querySelector('#git-revision-detail');
            window.pendingRevisionReveal = detail.getAnimations().find(animation => animation.animationName === 'surface-reveal');
            window.pendingRevisionReveal?.pause();
            return detail.textContent.includes('Loading revision: Merge work') && !!window.pendingRevisionReveal;
        })()`), 'Revision details start revealing the subject before the details response');
        await evaluate(`window.releaseRevisionDetails()`);
        await until(`typeof window.releaseAnnotations === 'function'
            && document.querySelector('.git-revision-message')?.textContent.includes('Merge work')
            && document.querySelector('.git-revision-files')`);
        assert.ok(await evaluate(`(() => {
            const detail = document.querySelector('#git-revision-detail');
            const reveal = detail.getAnimations().find(animation => animation.animationName === 'surface-reveal');
            const uninterrupted = reveal === window.pendingRevisionReveal && reveal.playState === 'paused';
            document.documentElement.dataset.motionPreference = 'reduce';
            delete window.pendingRevisionReveal;
            return uninterrupted;
        })()`), 'The details render without waiting for or restarting the reveal');
        assert.equal(await evaluate(`document.querySelector('#git-revision-detail').textContent.includes('First version')`), false);
        await evaluate(`window.restoreFetch(); window.releaseAnnotations();`);
        await until(`document.querySelector('#git-revision-detail')?.textContent.includes('First version')`);
        assert.ok(await evaluate(`document.querySelector('#git-revision-detail').textContent.includes('Merge work')`),
            'Selecting a graph commit shows its message and annotated tag');
        const commitDetails = await evaluate(`(() => {
            const details = document.querySelector('#git-revision-detail [aria-label="Commit details"]');
            const metadata = details.querySelector('dl');
            return {
                labels: Array.from(metadata.querySelectorAll('dt'), term => term.textContent),
                values: Array.from(metadata.querySelectorAll('dd'), definition => definition.textContent),
                message: metadata.nextElementSibling.textContent.trim()
            };
        })()`);
        assert.deepEqual(commitDetails.labels, ['Commit:', 'Parents:', 'Children:', 'Author:', 'Committer:', 'Date:']);
        assert.deepEqual(commitDetails.values.slice(0, 5), [merge, `${main}, ${topic}`, 'None in this view',
            'Test <test@example.com>', 'Test <test@example.com>']);
        assert.match(commitDetails.values[5], /GMT[+-]\d{4}/);
        assert.equal(commitDetails.message, 'Merge work');
        assert.equal(await evaluate(`document.querySelector('[aria-label="Commit details"]').textContent.includes('HEAD ancestry')
            || Boolean(document.querySelector('[aria-label="Commit details"] [data-copy="ref"]'))
            || document.querySelector('[aria-label="Commit details"]').textContent.includes('refs/')`), false);
        await evaluate(`document.querySelector('#git-revision-detail a[href="#${topic}"]').click()`);
        await until(`document.querySelector('#git-history [aria-selected="true"]')?.dataset.commit === '${topic}'
            && document.querySelector('.git-revision-message')?.textContent.includes('Topic work')`);
        await evaluate(`document.querySelector('#git-history [data-commit="${merge}"]').click()`);
        await until(`document.querySelector('.git-revision-message')?.textContent.includes('Merge work')`);
        assert.ok(await evaluate(`(() => {
            const hint = document.querySelector('#git-history-selection');
            const status = document.querySelector('#git-history-status');
            return hint.parentElement === status.parentElement && hint.textContent === 'Ctrl+click to compare commits';
        })()`));
        await until(`document.querySelector('#git-files [data-git-file="pending.txt"]')`);
        await evaluate(`document.querySelector('#git-browse-toggle').click()`);
        assert.ok(await evaluate(`(() => {
            const file = document.querySelector('#git-files [data-git-file="pending.txt"]');
            return file.offsetHeight > 0 && file.offsetHeight <= 22;
        })()`), 'The Files tree uses compact rows');
        await evaluate(`document.querySelector('#git-files [data-git-file="pending.txt"]').click()`);
        await until(`document.querySelector('#git-file-content').textContent.includes('pending')`);
        await evaluate(`document.querySelector('#git-browse-toggle').click()`);
        await evaluate(`document.querySelector('#git-unstaged [data-git-diff="pending.txt"]').focus();
            document.querySelector('#git-unstaged [data-git-diff="pending.txt"]').click()`);
        await until(`document.querySelector('#git-file-content').textContent.includes('+pending')`);
        await git('add', 'pending.txt');
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-staged [data-git-diff="pending.txt"]')`);
        await evaluate(`document.querySelector('#git-staged [data-git-diff="pending.txt"]').click()`);
        await until(`document.querySelector('#git-file-title').textContent.includes('staged diff')
            && document.querySelector('#git-file-content').textContent.includes('+pending')`);
        await git('reset', '-q', 'HEAD', '--', 'pending.txt');
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-unstaged [data-git-diff="pending.txt"]')`);
        await evaluate(`document.querySelector('#git-file-close').click()`);
        assert.ok(await evaluate(`document.querySelector('#git-history [data-working-changes]')?.textContent.includes('Uncommitted Changes (1)')`),
            'Working changes appear as a graph row');
        assert.ok(await evaluate(`document.querySelector('#git-history path[data-working-head="${merge}"]')`),
            'Working changes connect to HEAD');
        assert.ok(await evaluate(`(() => {
            const graph = document.querySelector('#git-history');
            return graph.querySelector('.git-history-working-marker[r="4"]')
                && !graph.querySelector('circle.git-history-head')
                && Array.from(graph.querySelectorAll('circle[data-vertex]')).every(circle => circle.getAttribute('r') === '4');
        })()`), 'Dirty history marks only the working tree as the latest local state');
        await evaluate(`document.querySelector('#git-history [data-working-changes]').click()`);
        assert.equal(await evaluate(`document.activeElement.id`), 'git-message');
        assert.equal(await evaluate(`document.querySelector('#git-history [data-working-changes]').getAttribute('aria-selected')`), 'true');
        await writeFile(path.join(root, 'second-pending.txt'), 'pending');
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-history [data-working-changes]')?.textContent.includes('(2)')`);
        assert.equal(await evaluate(`document.querySelector('#git-history [data-working-changes]').getAttribute('aria-selected')`), 'true');
        await git('add', 'second-pending.txt');
        await git('add', 'pending.txt');
        await git('commit', '-qm', 'Commit pending file', '-m',
            'See https://example.com/details <script>alert(1)</script> https://user:pass@example.com/secret');
        const pendingCommit = await git('rev-parse', 'HEAD');
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`!document.querySelector('#git-history [data-working-changes]')`);
        await until(`document.querySelector('#git-history [data-commit="${pendingCommit}"]')`);
        await evaluate(`document.querySelector('#git-history [data-commit="${pendingCommit}"]').click()`);
        await until(`document.querySelector('#git-revision-detail [data-revision-diff="pending.txt"]')`);
        const stackedRevision = `(() => {
            const [commit, files] = document.querySelectorAll('.git-revision-columns > section');
            if (!commit || !files) return false;
            const first = commit.getBoundingClientRect();
            const second = files.getBoundingClientRect();
            const style = getComputedStyle(files);
            return Math.abs(first.left - second.left) < 1 && second.top >= first.bottom
                && parseFloat(style.borderTopWidth) > 0 && parseFloat(style.borderLeftWidth) === 0;
        })()`;
        await until(stackedRevision);
        await evaluate(`document.querySelector('#git-maximize').click()`);
        window.setSize(1060, 900);
        await until(`innerWidth <= 1060 && document.querySelector('#git-maximize').getAttribute('aria-pressed') === 'true'
            && ${stackedRevision}`);
        window.setSize(1400, 900);
        await until(`innerWidth > 1060 && !${stackedRevision}`);
        assert.ok(await evaluate(`(() => {
            const commit = document.querySelector('#git-revision-detail [aria-label="Commit details"]');
            const files = document.querySelector('#git-revision-detail [aria-label="Changed files and comparisons"]');
            if (!commit || !files) return false;
            const left = commit.getBoundingClientRect();
            const right = files.getBoundingClientRect();
            return Math.abs(left.top - right.top) < 1 && right.left >= left.right - 1
                && parseFloat(getComputedStyle(files).borderLeftWidth) > 0
                && commit.textContent.includes('Author:') && !commit.querySelector('[data-copy="hash"], [data-copy="subject"]')
                && files.querySelector('[data-revision-diff="pending.txt"]') && !files.querySelector('#git-comparison-base');
        })()`), 'Commit details and changed files occupy separate, side-by-side columns');
        await evaluate(`document.querySelector('#git-maximize').click()`);
        await until(stackedRevision);
        await until(`(() => {
            const graph = document.querySelector('#git-history');
            const detail = graph.querySelector('#git-revision-detail');
            const selected = graph.querySelector('[data-commit="${pendingCommit}"]');
            const next = selected?.nextElementSibling;
            const lane = next && graph.querySelector('[data-vertex="' + next.dataset.commit + '"]');
            return detail && next && lane
                && Math.abs(detail.getBoundingClientRect().top - selected.getBoundingClientRect().bottom) < 2
                && Math.abs(detail.getBoundingClientRect().left - selected.getBoundingClientRect().left) < 2
                && Math.abs(next.getBoundingClientRect().top - detail.getBoundingClientRect().bottom) < 2
                && next.offsetHeight === 24
                && Number(lane.getAttribute('cy')) === next.offsetTop + next.offsetHeight / 2;
        })()`);
        assert.equal(await evaluate(`document.querySelector('#git-revision-detail').textContent.includes('Editor integration is unavailable')`), false);
        await until(`(() => {
            const label = document.querySelector('.git-file-list [data-revision-diff="pending.txt"]');
            const row = label?.closest('li');
            if (!row || !label.querySelector('.git-tree-icon')) return false;
            const actions = Array.from(row.querySelectorAll('.git-file-actions button'));
            return row.querySelector('.git-tree-file-status')?.textContent === 'A'
                && actions.length === 4 && actions.every(button => button.getAttribute('aria-label')
                    && button.title && !button.textContent && button.querySelector('svg use'))
                && actions.some(button => button.getAttribute('aria-label') === 'Open in default application');
        })()`);
        assert.ok(await evaluate(`document.querySelector('#git-revision-detail a[href="https://example.com/details"]')`));
        assert.equal(await evaluate(`document.querySelectorAll('#git-revision-detail script, #git-revision-detail a[href*="user:pass"]').length`), 0);
        await evaluate(`Object.defineProperty(navigator, 'clipboard', { configurable: true,
            value: { writeText: async text => { window.gitCopied = text; } } })`);
        await evaluate(`document.querySelector('[data-commit="${pendingCommit}"] .git-history-subject')
            .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 240, clientY: 180 }))`);
        await evaluate(`document.querySelector('#git-branch-menu [data-copy="hash"]').click()`);
        await until(`window.gitCopied === ${JSON.stringify(pendingCommit)}`);
        await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'F10', shiftKey: true }))`);
        await evaluate(`document.querySelector('#git-branch-menu [data-copy="subject"]').click()`);
        await until(`window.gitCopied === 'Commit pending file'`);
        await evaluate(`document.querySelector('#git-revision-detail [data-copy="absolute-path"]').click()`);
        await until(`window.gitCopied === ${JSON.stringify(path.join(root, 'pending.txt'))}`);
        await evaluate(`document.querySelector('#git-revision-detail [data-revision-diff="pending.txt"]').click()`);
        await until(`document.querySelector('#git-revision-detail #git-revision-preview-content')?.textContent.includes('+pending')`);
        assert.ok(await evaluate(`document.querySelector('#git-revision-preview-content')
            .closest('[aria-label="Changed files and comparisons"]')`));
        assert.ok(await evaluate(`document.querySelector('#git-file-preview').hidden`));
        assert.equal(await evaluate(`document.querySelector('#git-revision-preview-close')`), null);
        assert.ok(await evaluate(`(() => {
            document.documentElement.dataset.motionPreference = 'full';
            const preview = document.querySelector('.git-revision-preview');
            document.querySelector('#git-revision-detail [data-revision-diff="pending.txt"]').click();
            const collapse = preview.getAnimations().find(animation => animation.effect.getKeyframes().at(-1).blockSize === '0px');
            if (!collapse || !preview.inert) return false;
            collapse.finish();
            document.documentElement.dataset.motionPreference = 'reduce';
            return true;
        })()`), 'Closing the inline diff fades and collapses it');
        await until(`!document.querySelector('#git-revision-preview-content')
            && document.querySelector('[data-revision-diff="pending.txt"]').getAttribute('aria-expanded') === 'false'`);
        assert.ok(await evaluate(`document.querySelector('[data-revision-diff="pending.txt"]').closest('li').offsetHeight <= 24`));
        await evaluate(`document.querySelector('#git-revision-detail [data-revision-diff="pending.txt"]').click()`);
        await until(`document.querySelector('#git-revision-preview-content')?.textContent.includes('+pending')`);
        await evaluate(`document.querySelector('#git-revision-detail [data-revision-content="pending.txt"]').click()`);
        await until(`document.querySelector('#git-revision-preview-content')?.textContent.includes('pending')`);
        await evaluate(`document.querySelector('#git-revision-preview-close').click()`);
        await evaluate(`document.querySelector('#git-history [data-commit="${merge}"]').click();
            document.querySelector('#git-history').scrollTop = 0;`);
        await until(`document.querySelector('#git-history [data-commit="${pendingCommit}"]')`);
        await evaluate(`document.querySelector('#git-history [data-commit="${pendingCommit}"]').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))`);
        await until(`document.querySelector('#git-revision-detail [data-comparison-diff="pending.txt"]')`);
        assert.equal(await evaluate(`document.querySelector('#git-history [aria-selected="true"]').dataset.commit`), merge);
        await evaluate(`document.querySelector('#git-revision-detail [data-comparison-diff="pending.txt"]').click()`);
        await until(`document.querySelector('#git-revision-preview-content')?.textContent.includes('+pending')`);
        await evaluate(`document.querySelector('#git-revision-detail [data-comparison-diff="pending.txt"]').click()`);
        await until(`!document.querySelector('#git-revision-preview-content')`);
        await until(`document.querySelector('#git-history circle.git-history-head')?.getAttribute('r') === '4'`);
        assert.equal(await evaluate(`document.querySelectorAll('#git-history circle.git-history-head').length`), 1);
        await git('reset', '--soft', merge);
        await git('reset', '-q', 'HEAD', '--', 'pending.txt', 'second-pending.txt');
        await rm(path.join(root, 'second-pending.txt'));
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-history [data-working-changes]')?.textContent.includes('Uncommitted Changes (1)')`);
        await evaluate(`document.querySelector('#git-history [data-working-changes]').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true }))`);
        await until(`document.querySelector('#git-revision-detail [data-comparison-diff="pending.txt"]')`);
        await evaluate(`document.querySelector('#git-revision-detail [data-comparison-diff="pending.txt"]').click()`);
        await until(`document.querySelector('#git-revision-preview-content')?.textContent.includes('+pending')`);
        await evaluate(`document.querySelector('#git-revision-detail [data-comparison-diff="pending.txt"]').click()`);
        await writeFile(path.join(root, 'external-comparison.txt'), 'external\n');
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-revision-detail [data-comparison-diff="external-comparison.txt"]')`);
        await rm(path.join(root, 'external-comparison.txt'));
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`!document.querySelector('#git-revision-detail [data-comparison-diff="external-comparison.txt"]')`);
        assert.ok(await evaluate(`document.querySelector('#git-history [role="listbox"][aria-label="Commit history"]')`));
        assert.ok(await evaluate(`!document.querySelector('#git-revision-detail').closest('[role="listbox"]')`));
        assert.equal(await evaluate(`getComputedStyle(document.querySelector('#git-history')).maskImage`), 'none',
            'Commit history remains unmasked while scrolling');
        assert.ok(await evaluate(`(() => {
            const row = document.querySelector('#git-history [aria-selected="true"]');
            const surface = row.closest('.git-history-canvas');
            const canvas = surface.getBoundingClientRect();
            const box = row.getBoundingClientRect();
            const graph = surface.querySelector(':scope > svg');
            return Math.abs(box.left - canvas.left) < 1 && Math.abs(box.width - canvas.width) < 1
                && Number(getComputedStyle(graph).zIndex) > 0;
        })()`), 'Commit selection spans the graph lanes and full canvas width');
        await evaluate(`document.querySelector('#git-history').scrollTop = 0`);
        await until(`document.querySelector('#git-history [data-commit="${merge}"]')`);
        await evaluate(`document.querySelector('#git-history [data-commit="${merge}"]').click()`);
        await until(`document.querySelector('#git-revision-detail').hidden
            && document.activeElement.dataset.commit === '${merge}'`);
        await evaluate(`document.activeElement.click()`);
        await until(`!document.querySelector('#git-revision-detail').hidden
            && document.querySelector('#git-revision-detail').textContent.includes('Merge work')`);
        assert.ok(await evaluate(`(() => {
            document.documentElement.dataset.motionPreference = 'full';
            const detail = document.querySelector('#git-revision-detail');
            document.activeElement.click();
            const animations = detail.getAnimations();
            const collapse = animations.find(animation => animation.effect.getKeyframes().at(-1).blockSize === '0px');
            if (!collapse || !detail.inert || detail.hidden) return false;
            if (animations.some(animation => animation.animationName === 'surface-reveal')) return false;
            collapse.finish();
            document.documentElement.dataset.motionPreference = 'reduce';
            return true;
        })()`), 'Closing revision details collapses them inline before removing them');
        await until(`document.querySelector('#git-revision-detail').hidden`);
        await evaluate(`document.querySelector('#git-history').scrollTop = 0`);
        await evaluate(`document.querySelector('#git-changes-group > summary').click()`);
        assert.ok(await evaluate(`!document.querySelector('#git-changes-group').open`), 'Changes is folded before maximization');
        await evaluate(`document.querySelector('#git-maximize').click()`);
        const expandedLayout = await evaluate(`(() => {
            const changes = document.querySelector('#git-changes').getBoundingClientRect();
            const history = document.querySelector('#git-history-group').getBoundingClientRect();
            const graph = document.querySelector('#git-history').getBoundingClientRect();
            const scroll = document.querySelector('#git-scroll').getBoundingClientRect();
            return { changesWidth: changes.width, changesHeight: changes.height, historyWidth: history.width,
                historyLeft: history.left, changesRight: changes.right, graphHeight: graph.height, availableHeight: scroll.height };
        })()`);
        assert.ok(expandedLayout.changesWidth <= 480 && expandedLayout.changesWidth >= 400, JSON.stringify(expandedLayout));
        assert.ok(expandedLayout.historyLeft >= expandedLayout.changesRight && expandedLayout.historyWidth > expandedLayout.changesWidth,
            JSON.stringify(expandedLayout));
        assert.ok(expandedLayout.changesHeight > expandedLayout.availableHeight * 0.8
            && expandedLayout.graphHeight > expandedLayout.availableHeight * 0.65, JSON.stringify(expandedLayout));
        const centeredHistoryToolbar = `(() => {
            const toolbar = document.querySelector('.git-history-toolbar').getBoundingClientRect();
            const branches = document.querySelector('.git-history-branch-control').getBoundingClientRect();
            const actions = document.querySelector('.git-history-toolbar-actions').getBoundingClientRect();
            return Math.abs(branches.left + branches.right - toolbar.left - toolbar.right) < 2
                && Math.abs(actions.right - toolbar.right) < 1
                && branches.width > 0 && actions.left > branches.right && actions.top < branches.bottom;
        })()`;
        await until(centeredHistoryToolbar);
        const longBranch = 'feature/branch-picker-fits-the-widest-branch-without-wrapping';
        const initialPickerWidth = await evaluate(`document.querySelector('#git-history-branches').getBoundingClientRect().width`);
        await git('branch', longBranch, merge);
        await evaluate(`document.querySelector('#git-history-branches').click()`);
        await until(`(() => {
            const label = document.querySelector('[data-branch="refs/heads/${longBranch}"] span');
            if (!label) return false;
            const trigger = document.querySelector('#git-history-branches');
            const range = document.createRange();
            range.selectNodeContents(label);
            return trigger.getBoundingClientRect().width > ${initialPickerWidth}
                && label.scrollWidth <= label.clientWidth
                && range.getClientRects().length === 1
                && trigger.clientWidth - 32 >= range.getBoundingClientRect().width - 1;
        })()`);
        assert.ok(await evaluate(`(() => {
            const search = document.querySelector('#git-history-branch-search');
            const picker = document.querySelector('#git-history-branch-picker');
            const width = picker.getBoundingClientRect().width;
            search.value = 'no such branch';
            search.dispatchEvent(new Event('input', { bubbles: true }));
            return picker.getBoundingClientRect().width === width;
        })()`), 'Filtering does not resize the dropdown');
        await evaluate(`document.querySelector('#git-history-branch-picker').hidePopover()`);
        await evaluate(`(() => {
            const actions = document.querySelector('.git-history-toolbar-actions');
            actions.style.columnGap = '40px';
            document.querySelector('#git-history-branches').focus();
        })()`);
        await until(centeredHistoryToolbar);
        assert.equal(await evaluate('document.activeElement.id'), 'git-history-branches',
            'Resizing the action group leaves keyboard focus on the centered picker');
        await evaluate(`document.querySelector('.git-history-toolbar-actions').style.removeProperty('column-gap')`);
        await git('branch', '-D', longBranch);
        await until(`!document.querySelector('[data-git-ref="refs/heads/${longBranch}"]')
            && document.querySelector('#git-history-branches').getBoundingClientRect().width <= ${initialPickerWidth}`);
        const historyActionGaps = `buttons => buttons.slice(1).map((button, index) => button.left - buttons[index].right)`;
        const maximizedActionGaps = await evaluate(`(${historyActionGaps})(
            [...document.querySelectorAll('.git-history-toolbar-actions button')].map(button => button.getBoundingClientRect()))`);
        await evaluate(`document.querySelector('#git-history-group > summary').click();
            document.querySelector('#git-changes-group > summary').click()`);
        assert.ok(await evaluate(`document.querySelector('#git-history-group').open
            && document.querySelector('#git-changes-group').open
            && document.querySelector('#git-history-group > summary').getAttribute('role') === 'heading'`),
        'Maximized column headings do not collapse');
        const beforeResize = await evaluate(`document.querySelector('#git-changes').getBoundingClientRect().width`);
        await evaluate(`document.querySelector('#git-resize-changes').focus();
            document.querySelector('#git-resize-changes').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
        assert.ok(await evaluate(`document.querySelector('#git-changes').getBoundingClientRect().width`) > beforeResize + 8,
            'Keyboard resizing adjusts the adjacent columns');
        assert.ok(await evaluate(`Number(document.querySelector('#git-resize-changes').getAttribute('aria-valuenow')) > 0`));
        await until(`document.querySelectorAll('#git-history [role="option"]').length
            >= Math.ceil(document.querySelector('#git-history').clientHeight / 24)`);
        assert.ok(await evaluate(`(() => {
            const changes = document.querySelector('#git-changes');
            const graph = document.querySelector('#git-history');
            const extra = document.createElement('div');
            extra.style.height = '2000px';
            changes.append(extra);
            changes.scrollTop = 100;
            graph.scrollTop = 160;
            const independent = changes.scrollTop > 0 && graph.scrollTop > 0
                && document.querySelector('#git-scroll').scrollTop === 0;
            extra.remove();
            graph.scrollTop = 0;
            return independent;
        })()`), 'Changes and history scroll independently when maximized');
        window.setSize(800, 900);
        await until(`innerWidth <= 999 && !document.querySelector('#git-changes-group').open`);
        await evaluate(`document.querySelector('#git-changes-group > summary').click()`);
        assert.ok(await evaluate(`(() => {
            const changes = document.querySelector('#git-changes').getBoundingClientRect();
            const history = document.querySelector('#git-history-group').getBoundingClientRect();
            return history.top >= changes.bottom && Math.abs(history.left - changes.left) < 1;
        })()`), 'Narrow layouts retain stacked Changes and History');
        await evaluate(`document.querySelector('#git-unstaged [data-git-diff="pending.txt"]').focus();
            document.querySelector('#git-unstaged [data-git-diff="pending.txt"]').click()`);
        await until(`document.querySelector('#git-file-content').textContent.includes('+pending')`);
        assert.ok(await evaluate(`document.querySelector('#git-file-preview').checkVisibility()
            && !document.querySelector('#git-changes').checkVisibility()
            && !document.querySelector('#git-history-group').checkVisibility()
            && document.activeElement.id === 'git-file-close'`), 'Narrow preview replaces the active view and receives focus');
        assert.ok(await evaluate(`(() => {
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
        })()`), 'Narrow preview keeps its header fixed while contents scroll');
        await evaluate(`document.querySelector('#git-file-close').click()`);
        assert.ok(await evaluate(`document.querySelector('#git-changes').checkVisibility()
            && document.querySelector('#git-history-group').checkVisibility()`));
        assert.equal(await evaluate(`document.activeElement.dataset.gitDiff`), 'pending.txt');
        window.setSize(1400, 900);
        await until(`innerWidth > 999`);
        assert.equal(await evaluate(`document.querySelector('#git-maximize').getAttribute('aria-pressed')`), 'true',
            'Closing a preview preserves an independently maximized panel');
        await evaluate(`document.querySelector('#git-maximize').click();
            document.querySelector('#git-history').scrollTop = 0`);
        const compactToolbar = `(() => {
            const toolbar = document.querySelector('.git-history-toolbar');
            const bounds = toolbar.getBoundingClientRect();
            const [first, ...buttons] = [...toolbar.querySelectorAll('.git-history-branch-control, .git-history-toolbar-actions button')]
                .map(item => item.getBoundingClientRect());
            const center = rect => (rect.top + rect.bottom) / 2;
            const gaps = (${historyActionGaps})(buttons);
            return first.width > 0 && buttons.length > 0
                && buttons.every(button => button.width > 0 && Math.abs(center(button) - center(first)) < 1)
                && gaps.every((gap, index) => Math.abs(gap - ${JSON.stringify(maximizedActionGaps)}[index]) < 1)
                && buttons[0].left > first.right
                && first.left >= bounds.left && buttons.at(-1).right <= bounds.right;
        })()`;
        await until(compactToolbar);
        await until(`document.querySelector('#git-history [data-commit="${merge}"]')`);
        const top = await evaluate(`document.querySelector('#git-history [data-commit="${merge}"]').getAttribute('aria-label')`);
        assert.ok(top.includes('Merge work') && top.includes('HEAD: main') && top.includes('tags/v1') && top.includes('remotes/origin/main'), top);
        const branches = await evaluate(`Array.from(document.querySelectorAll('#git-history [data-commit="${merge}"] .git-history-ref-branch'),
            badge => ({ text: badge.textContent, remote: badge.querySelector('.git-history-ref-remote')?.textContent ?? null,
                icon: badge.querySelector('use')?.getAttribute('href'),
                current: badge.classList.contains('git-history-ref-current') }))`);
        assert.deepEqual(branches, [
            { text: 'lonely', remote: null, icon: '#git-branch-icon', current: false },
            { text: 'mainorigin', remote: 'origin', icon: '#git-branch-icon', current: true },
            { text: 'origin/HEAD', remote: null, icon: '#git-branch-icon', current: false },
            { text: 'origin/lonely', remote: null, icon: '#git-branch-icon', current: false }
        ]);
        assert.ok(await evaluate(`document.querySelector('#git-history [data-commit="${topic}"] .git-history-ref-remote')?.textContent === 'origin/other'`));
        const headMarker = await evaluate(`(() => {
            const head = document.querySelector('#git-history circle[data-vertex="${merge}"]');
            const other = document.querySelector('#git-history circle[data-vertex="${topic}"]');
            const marker = document.querySelector('#git-history [data-commit="${merge}"] .git-history-head-marker');
            return { headRadius: Number(head.getAttribute('r')), otherRadius: Number(other.getAttribute('r')),
                headColor: getComputedStyle(head).fill,
                markerBeforeBranch: marker?.nextElementSibling?.classList.contains('git-history-ref'),
                markerColor: marker && getComputedStyle(marker).borderTopColor,
                hidden: marker?.getAttribute('aria-hidden') };
        })()`);
        assert.equal(headMarker.headRadius, headMarker.otherRadius);
        assert.equal(headMarker.markerBeforeBranch, true);
        assert.equal(headMarker.markerColor, headMarker.headColor);
        assert.equal(headMarker.hidden, 'true');
        assert.equal(await evaluate(`document.querySelectorAll('#git-history .git-history-head-marker').length`), 1);
        assert.equal(await evaluate(`document.querySelector('#git-history [data-commit="${merge}"] [data-git-ref="refs/tags/v1"]').textContent`), 'v1');
        assert.ok(!(await evaluate(`document.querySelector('#git-history').textContent.includes('refs/agents/')`)));
        assert.ok(await evaluate(`(() => {
            const graph = document.querySelector('#git-history');
            const row = graph.querySelector('[data-commit="${stash}"]');
            const badge = row?.querySelector('[data-git-stash="stash@{0}"]');
            const stashNode = graph.querySelector('circle[data-vertex="${stash}"]');
            const stashDot = stashNode?.nextElementSibling;
            const baseNode = graph.querySelector('circle[data-vertex="${merge}"]');
            const edges = [...graph.querySelectorAll('path[data-from="${stash}"]')];
            return badge?.textContent === 'stash@{0}' && Boolean(badge.querySelector('svg'))
                && row.querySelector('.git-history-subject').textContent.endsWith('History stash')
                && row.nextElementSibling?.dataset.commit === '${merge}'
                && Number(stashNode.getAttribute('cx')) > Number(baseNode.getAttribute('cx'))
                && stashDot?.matches('circle.git-history-stash-dot')
                && ['cx', 'cy'].every(axis => stashNode.getAttribute(axis) === stashDot.getAttribute(axis))
                && Number(stashDot.getAttribute('r')) < Number(stashNode.getAttribute('r'))
                && getComputedStyle(stashDot).fill === getComputedStyle(stashNode).stroke
                && edges.length === 1 && edges[0].dataset.to === '${merge}';
        })()`), 'A stash has its own side lane, one base edge, and a selector-only badge');
        assert.ok(await evaluate(`document.querySelector('#git-history').scrollWidth > document.querySelector('#git-history').clientWidth`));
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
                        const foreground = luminance(circle.matches('.git-history-head, .git-history-stash-marker') ? style.stroke : style.fill);
                        return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
                    });
                })()`);
                assert.ok(colorContrast.length > 1 && colorContrast.every(value => value >= 3),
                    `${appearance}/${contrast} graph contrast: ${colorContrast}`);
            }
        }
        await git('branch', '--unset-upstream', 'main');
        await until(`Array.from(document.querySelectorAll('#git-history [data-commit="${merge}"] .git-history-ref-branch'))
            .some(badge => badge.textContent === 'origin/main')`);
        assert.ok(await evaluate(`document.querySelector('#git-history [data-commit="${merge}"] .git-history-head-marker')`),
            'HEAD remains marked without an upstream');
        await git('branch', '--set-upstream-to=origin/main', 'main');
        await until(`document.querySelector('#git-history [data-commit="${merge}"] .git-history-ref-current .git-history-ref-remote')?.textContent === 'origin'`);
        await git('update-ref', 'refs/remotes/origin/main', main);
        await until(`document.querySelector('#git-history [data-commit="${main}"] .git-history-ref-branch')?.textContent === 'origin/HEAD'
            && !document.querySelector('#git-history [data-commit="${merge}"] .git-history-ref-current .git-history-ref-remote')`);
        assert.ok(await evaluate(`document.querySelector('#git-history [data-commit="${merge}"] .git-history-head-marker')
            && !document.querySelector('#git-history [data-commit="${main}"] .git-history-head-marker')`),
            'Marker follows HEAD rather than the diverged upstream');
        assert.ok(await evaluate(`Array.from(document.querySelectorAll('#git-history [data-commit="${main}"] .git-history-ref-branch'))
            .some(badge => badge.textContent === 'origin/main')`));
        await git('remote', 'add', 'fork', 'https://example.invalid/fork');
        await git('update-ref', 'refs/remotes/fork/main', main);
        await git('branch', 'mirror', main);
        await git('branch', '--set-upstream-to=fork/main', 'mirror');
        await git('branch', '--set-upstream-to=fork/main', 'main');
        await until(`document.querySelector('#git-history [data-commit="${main}"] .git-history-ref-remote')?.textContent === 'fork/main'`);
        assert.ok(await evaluate(`document.querySelector('#git-history [data-commit="${merge}"] .git-history-head-marker')
            && !document.querySelector('#git-history [data-commit="${main}"] .git-history-head-marker')`),
            'HEAD remains marked when a non-origin upstream is grouped with another local branch');
        assert.equal(await evaluate(`document.querySelectorAll('#git-history .git-history-head-marker').length`), 1);
        await git('branch', '--set-upstream-to=origin/main', 'main');
        await git('branch', '-D', 'mirror');
        await git('update-ref', '-d', 'refs/remotes/fork/main');
        await git('remote', 'remove', 'fork');
        await git('update-ref', 'refs/remotes/origin/main', merge);
        await until(`document.querySelector('#git-history [data-commit="${merge}"] .git-history-ref-current .git-history-ref-remote')?.textContent === 'origin'`);
        await until(`document.querySelector('#git-history-find-toggle')`);
        assert.deepEqual(await evaluate(`(() => {
            document.documentElement.dataset.motionPreference = 'full';
            const toggle = document.querySelector('#git-history-find-toggle');
            const bar = document.querySelector('#git-history-find-bar');
            const fold = () => bar.getAnimations().find(animation => animation.effect.getKeyframes()[0].blockSize);
            toggle.click();
            const opening = fold();
            opening?.finish();
            toggle.click();
            const closing = fold();
            const inert = bar.inert && document.activeElement === toggle;
            toggle.click();
            const reopened = !bar.hidden && !bar.inert && document.activeElement.id === 'git-history-find';
            document.documentElement.dataset.motionPreference = 'reduce';
            toggle.click();
            return [Boolean(opening), Boolean(closing), inert, reopened, bar.hidden];
        })()`), [true, true, true, true, true], 'Find folds in both directions, can reopen mid-close, and closes instantly with reduced motion');
        await evaluate(`document.querySelector('#git-history-find-toggle').click();
            const find = document.querySelector('#git-history-find');
            find.value = 'Commit 0'; find.dispatchEvent(new Event('input', { bubbles: true }));`);
        await until(`document.querySelector('#git-history-find-status').textContent.includes('Older history not searched')`);
        assert.match(await evaluate(`document.querySelector('#git-history-find-status').textContent`), /^0 matches/);
        await evaluate(`document.querySelector('#git-history-find').dispatchEvent(new KeyboardEvent('keydown',
            {key: 'Escape', bubbles: true, cancelable: true}))`);
        assert.equal(await evaluate(`document.activeElement.id`), 'git-history-find-toggle');
        assert.deepEqual(await evaluate(`(async () => {
            const root = document.documentElement;
            const preference = root.dataset.motionPreference;
            const trigger = document.querySelector('#git-history-branches');
            const picker = document.querySelector('#git-history-branch-picker');
            const indicator = trigger.querySelector('.picker-section-chevron');
            const turn = async (open) => {
                const chevron = () => getComputedStyle(indicator).transform;
                const before = chevron();
                const toggled = new Promise(resolve => picker.addEventListener('toggle', resolve, { once: true }));
                if (open) trigger.click();
                else picker.hidePopover();
                await toggled;
                chevron();
                const transitions = trigger.getAnimations({ subtree: true }).filter(animation => animation.transitionProperty === 'transform');
                for (const animation of transitions) animation.finish();
                return [transitions.length > 0, chevron() !== before];
            };
            try {
                root.dataset.motionPreference = 'full';
                const opening = await turn(true);
                const closing = await turn(false);
                root.dataset.motionPreference = 'reduce';
                const reduced = await turn(true);
                await turn(false);
                return [opening, closing, reduced];
            } finally {
                if (preference === undefined) delete root.dataset.motionPreference;
                else root.dataset.motionPreference = preference;
            }
        })()`), [[true, true], [true, true], [false, true]], 'Branches chevron animates both ways unless motion is reduced');
        await evaluate(`document.querySelector('#git-history-branches').click()`);
        await until(`document.activeElement.id === 'git-history-branch-search'`);
        assert.ok(await evaluate(`(() => {
            const trigger = document.querySelector('#git-history-branches');
            const picker = document.querySelector('#git-history-branch-picker');
            trigger.style.flex = '0 0 100px';
            try {
                const width = picker.getBoundingClientRect().width;
                return width >= 122 && width <= 124;
            } finally {
                trigger.style.removeProperty('flex');
            }
        })()`), 'The dropdown uses its narrower minimum when the trigger is smaller');
        await evaluate(`{ const search = document.querySelector('#git-history-branch-search');
            search.value = 'TOPIC'; search.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('[data-branch="refs/heads/topic"]').click(); }`);
        await until(`document.querySelector('#git-history-branch-picker').matches(':popover-open')
            && document.querySelector('#git-history-branch-value').textContent === 'topic'
            && document.querySelector('#git-history [data-commit="${topic}"]')
            && !document.querySelector('#git-history [data-commit="${merge}"]')`);
        await evaluate(`{ const search = document.querySelector('#git-history-branch-search');
            search.value = ''; search.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('[data-branch="refs/heads/main"]').click(); }`);
        assert.ok(await evaluate(`(() => {
            const picker = document.querySelector('#git-history-branch-picker');
            const search = document.querySelector('#git-history-branch-search');
            const list = document.querySelector('#git-history-branch-list');
            const rows = [...list.querySelectorAll('button')];
            if (rows.slice(0, 2).map(row => row.textContent).sort().join(',') !== 'main,topic'
                || !rows.slice(0, 2).every(row => row.getAttribute('aria-pressed') === 'true')
                || rows[2]?.textContent !== 'Show All'
                || getComputedStyle(rows[0]).borderTopWidth !== '0px') return false;
            picker.style.maxBlockSize = '110px';
            try {
                const { top, left, width } = search.getBoundingClientRect();
                list.scrollTop = list.scrollHeight;
                return list.scrollTop > 0 && search.getBoundingClientRect().top === top
                    && !document.elementFromPoint(left + width / 2, top - 2)?.closest('[data-branch]');
            } finally {
                picker.style.removeProperty('max-block-size');
            }
        })()`), 'Selected branches precede Show All, rows have no borders, and only results scroll');
        assert.ok(await evaluate(`(() => {
            const toggle = document.querySelector('#git-history-show-remotes');
            return toggle.title === 'Show Remote Branches'
                && toggle.getAttribute('aria-label') === toggle.title
                && toggle.getAttribute('aria-pressed') === 'true'
                && toggle.querySelector('svg').checkVisibility() && !toggle.textContent.trim();
        })()`), 'The remote toggle is a labeled icon with hover text and a visible pressed state');
        await evaluate(`{ const search = document.querySelector('#git-history-branch-search');
            document.querySelector('[data-branch=""]').click();
            search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            document.querySelector('#git-history-show-remotes').click(); }`);
        await until(`document.querySelector('#git-history [data-commit="${merge}"]')
            && !document.querySelector('#git-history [data-git-ref^="refs/remotes/"]')`);
        assert.equal(await evaluate(`document.querySelector('#git-history-show-remotes').getAttribute('aria-pressed')`), 'false');
        assert.match(await evaluate(`document.querySelector('#git-history-columns').textContent`), /GraphDescriptionDateAuthorCommit/);
        assert.ok(await evaluate(`(() => {
            const label = document.querySelector('#git-history-branches-label');
            const headings = document.querySelector('#git-history-columns .git-history-column-labels');
            const picker = document.querySelector('#git-history-branches');
            return getComputedStyle(label).fontSize === getComputedStyle(headings).fontSize
                && picker.getBoundingClientRect().width <= 384;
        })()`));
        await evaluate(`document.querySelector('#git-history-show-remotes').click()`);
        await until(`document.querySelector('#git-history [data-git-ref="refs/remotes/origin/main"]')`);
        assert.equal(await evaluate(`document.querySelector('#git-history-show-remotes').getAttribute('aria-pressed')`), 'true');
        await evaluate(`document.querySelector('#git-history-options').click()`);
        assert.ok(await evaluate(`(() => {
            const options = document.querySelector('#git-history-options-dialog');
            const checkbox = options.querySelector('[name="author"]');
            const label = checkbox.closest('label').getBoundingClientRect();
            const box = checkbox.getBoundingClientRect();
            const width = options.querySelector('[name="author-width"]').getBoundingClientRect();
            const center = rect => rect.top + rect.height / 2;
            return box.width < label.width / 2 && Math.abs(center(box) - center(label)) < 1
                && Math.abs(center(box) - center(width)) < 1;
        })()`), 'Graph options places the checkbox, label and width input on one line');
        await evaluate(`
            const options = document.querySelector('#git-history-options-dialog');
            options.querySelector('[name="hash"]').click();
            const width = options.querySelector('[name="author-width"]');
            width.value = '150'; width.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('#git-history-pattern').value = 'topic';
            options.querySelector('[value="apply"]').click();`);
        await until(`!document.querySelector('#git-history-group').hasAttribute('aria-busy')
            && document.querySelector('#git-history [data-commit="${topic}"] .git-history-author')?.textContent === 'Test'`);
        assert.equal(await evaluate(`Boolean(document.querySelector('#git-history [data-commit="${merge}"]'))`), false);
        assert.equal(await evaluate(`document.querySelector('.git-history-author').getBoundingClientRect().width`), 150);
        assert.match(await evaluate(`document.querySelector('#git-history [data-commit="${topic}"]').getAttribute('aria-description')`), /Author: Test/);
        await evaluate(`document.querySelector('#git-maximize').click()`);
        await until(`document.querySelector('[aria-label="Resize Author column"]').checkVisibility()`);
        assert.ok(await evaluate(`(() => {
            const view = document.querySelector('#git-history');
            const handle = view.querySelector('[aria-label="Resize Author column"]');
            handle.focus({ preventScroll: true });
            handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
            return document.activeElement === handle && view.querySelector('.git-history-author').getBoundingClientRect().width === 160;
        })()`), 'A focused divider inside the graph resizes its column without losing focus');
        const divider = await evaluate(`(() => {
            const view = document.querySelector('#git-history');
            view.scrollLeft = 0;
            const box = view.querySelector('[aria-label="Resize Graph column"]').getBoundingClientRect();
            return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2),
                width: box.right - view.querySelector('[data-column="graph"]').getBoundingClientRect().left };
        })()`);
        window.webContents.debugger.attach();
        try {
            const mouse = (type, x, button, buttons) => window.webContents.debugger.sendCommand('Input.dispatchMouseEvent',
                { type, x, y: divider.y, button, buttons, clickCount: 1 });
            await mouse('mousePressed', divider.x, 'left', 1);
            await mouse('mouseMoved', divider.x + 30, 'left', 1);
            await mouse('mouseReleased', divider.x + 30, 'left', 0);
            const dragged = await evaluate(`document.querySelector('#git-history-columns [data-column="graph"]').getBoundingClientRect().width`);
            assert.ok(Math.abs(dragged - divider.width - 30) < 1, `Expected a 30px drag, got ${dragged - divider.width}px`);
            await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [
                { name: 'forced-colors', value: 'active' }, { name: 'prefers-reduced-motion', value: 'reduce' }
            ] });
            assert.equal(await evaluate(`matchMedia('(forced-colors: active)').matches
                && matchMedia('(prefers-reduced-motion: reduce)').matches
                && document.querySelector('#git-history [data-commit="${topic}"] .git-history-author').checkVisibility()`), true);
        } finally {
            await window.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
            window.webContents.debugger.detach();
        }
        await evaluate(`document.querySelector('#git-maximize').click()`);
        await until(`document.querySelector('.git-history-author')?.getBoundingClientRect().width === 120`);
        assert.ok(await evaluate(`(() => {
            const view = document.querySelector('#git-history');
            view.scrollLeft = 50;
            const header = view.querySelector('[data-column="author"]').getBoundingClientRect();
            const body = view.querySelector('.git-history-author').getBoundingClientRect();
            return view.scrollLeft > 0 && Math.abs(header.left - body.left) < 1
                && !view.querySelector('[data-column="hash"], .git-history-hash');
        })()`), 'Restoring resets widths, keeps hidden columns hidden, and keeps headings aligned while scrolling');
        await evaluate(`document.querySelector('#git-history').scrollLeft = 0`);
        await evaluate(`document.querySelector('#git-history-options').click();
            document.querySelector('#git-history-pattern').value = '';
            document.querySelector('#git-history-options-dialog [value="apply"]').click();`);
        await until(`document.querySelector('#git-history [data-commit="${merge}"]')`);
        const joinedNavigation = (hasMore) => `(() => {
            const group = document.querySelector('[role="group"][aria-label="History navigation"]');
            const buttons = group ? [...group.querySelectorAll('button')].filter(button => button.checkVisibility()) : [];
            const labels = buttons.map(button => button.getAttribute('aria-label') ?? button.textContent);
            const expected = ${JSON.stringify([...(hasMore ? ['Load older commits'] : []), 'HEAD', 'Previous stash', 'Next stash'])};
            if (labels.join('|') !== expected.join('|')) return false;
            const boxes = buttons.map(button => button.getBoundingClientRect());
            return boxes.slice(1).every((box, index) => Math.abs(box.left - boxes[index].right) < 1
                && Math.abs(box.top - boxes[0].top) < 1 && Math.abs(box.bottom - boxes[0].bottom) < 1)
                && parseFloat(getComputedStyle(buttons[0]).borderStartStartRadius) > 0;
        })()`;
        await until(joinedNavigation(true));
        await evaluate(`document.querySelector('#git-history-next-stash').click()`);
        await until(`document.activeElement.dataset.commit === '${stash}'`);
        await evaluate(`document.querySelector('#git-history-head').click()`);
        await until(`document.activeElement.dataset.commit === '${merge}'`);
        await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
            {key: 'ArrowDown', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true}))`);
        await until(`document.activeElement.dataset.commit === '${topic}'`);
        await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
            {key: 'Escape', bubbles: true, cancelable: true}))`);
        await until(`document.querySelector('#git-revision-detail').hidden`);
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
        await until(`document.querySelector('#git-revision-detail a[href^="#"]')`);
        const parent = await evaluate(`document.querySelector('#git-revision-detail a[href^="#"]').hash.slice(1)`);
        assert.equal(await evaluate(`document.querySelector('#git-history [data-commit="${parent}"]')`), null);
        await evaluate(`document.querySelector('#git-revision-detail a[href="#${parent}"]').click()`);
        await until(`document.querySelector('#git-history-status').textContent.includes('All history loaded')`);
        await until(joinedNavigation(false));
        await until(`document.activeElement.dataset.commit === '${parent}'
            && document.querySelector('.git-revision-metadata dd')?.textContent === '${parent}'`);
        await evaluate(`document.querySelector('#git-history-find-toggle').click()`);
        await until(`document.querySelector('#git-history-find-status').textContent.includes('All history in this view searched')`);
        assert.match(await evaluate(`document.querySelector('#git-history-find-status').textContent`), /^1 matches/);
        await evaluate(`document.querySelector('#git-history-find-toggle').click()`);
        await evaluate(`document.querySelector('#git-history [aria-selected="true"]').focus({ preventScroll: true })`);
        const selected = parent;
        assert.ok(await evaluate(`document.querySelectorAll('#git-history [role="option"]').length <= 80`));
        await evaluate(`document.querySelector('#git-maximize').click(); document.querySelector('#git-maximize').click()`);
        await until(`(() => {
            const view = document.querySelector('#git-history');
            const row = view.querySelector('[aria-selected="true"][data-commit="${selected}"]')?.getBoundingClientRect();
            const bounds = view.getBoundingClientRect();
            return row && row.bottom > bounds.top && row.top < bounds.bottom;
        })()`);
        const position = await evaluate(`document.querySelector('#git-history').scrollTop`);
        await git('commit', '--allow-empty', '-qm', 'External refresh commit');
        await until(`document.querySelector('#git-history-status').textContent.includes('pagination restarted')`);
        await until(`document.querySelector('#git-history [aria-selected="true"]')?.dataset.commit === '${selected}'`);
        assert.equal(await evaluate(`document.querySelector('#git-history [aria-selected="true"]').dataset.commit`), selected);
        assert.equal(await evaluate(`document.querySelector('#git-history').scrollTop`), position);
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`!document.querySelector('#git-panel').hasAttribute('aria-busy')`);
        assert.equal(await evaluate(`document.querySelector('#git-history').scrollTop`), position);
        await until(`!document.querySelector('#git-history-group').hasAttribute('aria-busy')`);
        await evaluate(`document.querySelector('#git-history [aria-selected="true"]').dispatchEvent(
            new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))`);
        await until(`document.querySelector('.git-revision-message')?.textContent.includes('Commit 0')`);
        await until(`(() => {
            const view = document.querySelector('#git-history');
            const header = view.querySelector('#git-history-columns').getBoundingClientRect();
            const row = view.querySelector('[aria-selected="true"]').getBoundingClientRect();
            return view.scrollTop > 0 && Math.abs(header.top - view.getBoundingClientRect().top) <= 2
                && row.top >= header.bottom && row.top < view.getBoundingClientRect().bottom;
        })()`);
        assert.ok(await evaluate(`(() => {
            const view = document.querySelector('#git-history');
            const selected = view.querySelector('[aria-selected="true"]');
            const header = view.querySelector('#git-history-columns').getBoundingClientRect();
            const row = selected.getBoundingClientRect();
            const edge = view.getBoundingClientRect().left + parseFloat(getComputedStyle(view).borderLeftWidth);
            const style = getComputedStyle(selected);
            return Math.abs(header.left + view.scrollLeft - edge) < 1
                && Math.abs(row.left - header.left) < 1 && Math.abs(row.right - header.right) < 1
                && style.boxShadow === 'none' && style.borderTopLeftRadius === '0px';
        })()`), 'The sticky header and neutral row highlight reach the graph edge');
        await evaluate(`document.querySelector('#git-history [aria-selected="true"]').previousElementSibling
            .dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))`);
        await until(`document.querySelector('#git-revision-detail').textContent.includes('0 changed files')`);
        await evaluate(`document.querySelector('#git-close').click()`);
        await git('checkout', '--orphan', 'replacement');
        await git('commit', '--allow-empty', '-qm', 'Replacement history');
        await git('branch', '-D', 'main', 'topic', 'lonely', 'new-badge');
        await git('tag', '-d', 'v1');
        await git('stash', 'clear');
        await git('update-ref', '-d', 'refs/remotes/origin/main');
        await git('update-ref', '-d', 'refs/remotes/origin/other');
        await git('update-ref', '-d', 'refs/remotes/origin/lonely');
        await evaluate(`document.querySelector('#project-branch').click()`);
        await until(`document.querySelector('#git-history-selection').textContent.includes('Selected commit is no longer')`);
        assert.equal(await evaluate(`document.querySelector('#git-history-status').textContent.includes('1 commits')`), true);
        window.setSize(600, 900);
        await until(`document.querySelector('#git-panel').getBoundingClientRect().width === document.documentElement.clientWidth`);
        await until(compactToolbar);
        await git('checkout', '--detach', '-q');
        await until(`document.querySelector('#git-history [data-commit]')?.getAttribute('aria-label').includes('HEAD (detached)')`);
        assert.ok(await evaluate(`document.querySelector('#git-history .git-history-working-marker') !== null`));
        assert.equal(await evaluate(`document.querySelectorAll('#git-history [data-commit] .git-history-head-marker').length`), 1);
        await window.loadURL(server.url);
        await until(`!document.querySelector('#project-branch').hidden`);
        await evaluate(`document.querySelector('#project-branch').click()`);
        await until(`document.querySelector('.git-history-author')?.getBoundingClientRect().width === 150`);
        const linked = path.join(root, '.git', 'history-linked');
        await git('worktree', 'add', '-q', '-b', 'linked-history', linked);
        server.setProject(createWorkbench(path.join(root, '.git', 'linked-state.json'), assert.fail, { projectRoot: linked }));
        await window.loadURL(server.url);
        await until(`!document.querySelector('#project-branch').hidden`);
        await evaluate(`document.querySelector('#project-branch').click()`);
        await until(`document.querySelector('#git-history [data-commit]')?.getAttribute('aria-label').includes('HEAD: linked-history')`);
        assert.equal(await evaluate(`document.querySelector('#git-history-selection').textContent`), '');
        const sparse = path.join(root, '.git', 'sparse-history');
        await git('init', '-q', '-b', 'main', sparse);
        await git('-C', sparse, 'config', 'user.name', 'Test');
        await git('-C', sparse, 'config', 'user.email', 'test@example.com');
        await git('-C', sparse, 'config', 'commit.gpgsign', 'false');
        await mkdir(path.join(sparse, 'included'));
        await mkdir(path.join(sparse, 'omitted'));
        await writeFile(path.join(sparse, 'included', 'a.txt'), 'a\n');
        await writeFile(path.join(sparse, 'omitted', 'b.txt'), 'old\n');
        await git('-C', sparse, 'add', '.');
        await git('-C', sparse, 'commit', '-qm', 'Sparse base');
        const sparseBase = await git('-C', sparse, 'rev-parse', 'HEAD');
        await writeFile(path.join(sparse, 'omitted', 'b.txt'), 'new\n');
        await git('-C', sparse, 'commit', '-qam', 'Sparse update');
        await git('-C', sparse, 'sparse-checkout', 'set', 'included');
        await writeFile(path.join(sparse, 'included', 'a.txt'), 'dirty\n');
        server.setProject(createWorkbench(path.join(root, '.git', 'sparse-state.json'), assert.fail, { projectRoot: sparse }));
        await window.loadURL(server.url);
        await until(`!document.querySelector('#project-branch').hidden`);
        await evaluate(`document.querySelector('#project-branch').click()`);
        await until(`document.querySelector('#git-history [data-commit="${sparseBase}"]')`);
        await evaluate(`document.querySelector('#git-history [data-commit="${sparseBase}"]').click()`);
        await until(`document.querySelector('#git-history [data-working-changes]')`);
        await evaluate(`document.querySelector('#git-history [data-working-changes]').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))`);
        await until(`document.querySelector('#git-revision-detail [data-comparison-diff="omitted/b.txt"]')?.textContent.includes('sparse index')`);
        await evaluate(`document.querySelector('#git-revision-detail [data-comparison-diff="omitted/b.txt"]').click()`);
        await until(`document.querySelector('#git-revision-preview-status')?.textContent.includes('showing index content')`);
        assert.ok(await evaluate(`document.querySelector('#git-revision-preview-content').textContent.includes('+new')`));
        const unborn = path.join(root, '.git', 'unborn-history');
        await git('init', '-q', '-b', 'unborn', unborn);
        await writeFile(path.join(unborn, 'new.txt'), 'uncommitted');
        server.setProject(createWorkbench(path.join(root, '.git', 'unborn-state.json'), assert.fail, { projectRoot: unborn }));
        await window.loadURL(server.url);
        await until(`!document.querySelector('#project-branch').hidden`);
        await evaluate(`document.querySelector('#project-branch').click()`);
        await until(`document.querySelector('#git-history [data-working-changes]')?.textContent.includes('(1)')`);
        await until(`!document.querySelector('#git-panel').hasAttribute('aria-busy')
            && !document.querySelector('#git-history-group').hasAttribute('aria-busy')`);
        assert.equal(await evaluate(`document.querySelector('#git-history path[data-working-head]')`), null);
        assert.ok(await evaluate(`document.querySelector('#git-history circle.git-history-working-marker[r="4"]')`));
        assert.equal(await evaluate(`document.querySelectorAll('#git-history .git-history-head-marker').length`), 0);
        await evaluate(`document.querySelector('#git-history [data-working-changes]').click()`);
        assert.equal(await evaluate(`document.activeElement.id`), 'git-message');
        assert.equal(errors.length, 0, errors.map(error => error.message).join('\n'));
        console.log(`Real Git history journey passed: ${desktopWindow ? 'desktop' : 'side tab'}`);
    } finally {
        window?.destroy();
        await server?.close();
        await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}

app.whenReady().then(async () => {
    await queuedRetryProof();
    await staleHistoryRepliesProof();
    await olderPageNavigationProof();
    await run(true);
    await run(false);
})
    .catch(error => { console.error(error); process.exitCode = 1; })
    .finally(() => app.exit(process.exitCode ?? 0));
