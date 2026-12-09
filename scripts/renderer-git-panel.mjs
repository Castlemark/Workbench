import assert from 'node:assert/strict';
import { app, BrowserWindow } from 'electron';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { serveWorkbench } from '../src/server.mjs';
import { workflowCatalog } from '../src/workflows.mjs';

app.on('window-all-closed', () => {});

async function run(desktopWindow) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-panel-renderer-'));
    let window, server;
    try {
        let response = { state: 'available', version: 'v1', checkout: root,
            commonDirectory: path.join(root, '.git'), head: { kind: 'branch', branch: 'main', oid: 'abc123' },
            refs: [], changes: [] };
        let readError;
        let delayedRead;
        let preparedAction;
        let preparationGate;
        let completeAction;
        let operationStarted;
        const openedFiles = [];
        let openError;
        let repositoryReads = 0;
        let repositoryFiles = [];
        let repositoryFileVersion;
        let diffIsBinary = false;
        const waitForOpen = async file => {
            const end = Date.now() + 5000;
            while (!openedFiles.includes(file) && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20));
            assert.ok(openedFiles.includes(file), `Expected ${file} to be sent to the OS opener`);
        };
        const board = {
            getRepositoryHistory: async () => ({ checkout: response.checkout, version: 'fixture-history',
                commits: [], refs: [], stashes: [], head: response.head, complete: true, next: null }),
            getRepositoryFiles: async () => ({ checkout: response.checkout,
                version: repositoryFileVersion ?? response.version, files: repositoryFiles }),
            getRepositoryContent: async input => ({ checkout: response.checkout, path: input.path, text: 'preview content\n' }),
            getRepositoryDiff: async input => ({ checkout: response.checkout, path: input.path, side: input.side,
                text: `diff --git a/${input.path} b/${input.path}\n+changed\n${`+${'x'.repeat(1000)}\n`.repeat(100)}`, binary: diffIsBinary }),
            getRepositoryFileToOpen: async input => {
                openedFiles.push(input.path);
                return path.join(root, input.path);
            },
            getState: async () => ({ revision: 1, items: [], workflows: workflowCatalog,
                projectWorkflows: [], references: {}, currentBranch: 'main' }),
            prepareRepositoryAction: async input => {
                preparedAction = input;
                if (preparationGate) {
                    preparationGate.started();
                    await preparationGate.result;
                    preparationGate = undefined;
                }
                return { id: 'fixture-preparation' };
            },
            executeRepositoryAction: async () => {
                const action = preparedAction.action;
                const operation = { id: `operation-${response.version}`, action, state: 'running',
                    ...(action !== 'commit' && { scope: preparedAction.paths ? 'files' : 'all', paths: preparedAction.paths ?? [] }) };
                response = { ...response, operation,
                    commitDraft: action === 'commit' ? preparedAction.message : response.commitDraft };
                completeAction = error => {
                    response = { ...response, version: `${response.version}-next`,
                        commitDraft: action === 'commit' && !error ? '' : response.commitDraft,
                        operation: { ...operation, state: error ? 'failed' : 'succeeded', message: error ?? 'Completed.' },
                        changes: error ? response.changes : action === 'commit' ? [] : response.changes.map(change =>
                            !preparedAction.paths || preparedAction.paths.includes(change.path)
                                ? action === 'stage' ? { ...change, index: 'M', worktree: ' ' }
                                    : { ...change, index: ' ', worktree: 'M' } : change) };
                };
                operationStarted?.resolve();
                return operation;
            },
            getRepositorySnapshot: async () => {
                repositoryReads++;
                if (delayedRead) {
                    const read = delayedRead;
                    delayedRead = undefined;
                    read.started();
                    return read.result;
                }
                if (readError) throw readError;
                return response;
            }
        };
        const errors = [];
        server = await serveWorkbench(board, error => { errors.push(error); }, undefined,
            { list: async () => ({ current: root, projects: [{ path: root, name: 'Fixture', available: true }] }) },
            { desktopWindow, openPath: async () => openError ?? '', motionPreference: { load: async () => 'reduce' },
                checkSetup: async () => ({ ready: true, authenticated: true, missingSkills: [] }) });
        let savedGitPanelOpen = false;
        const waitForVisibility = async expected => {
            const end = Date.now() + 5000;
            while (savedGitPanelOpen !== expected && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20));
            assert.equal(savedGitPanelOpen, expected);
        };
        server.setProject(board, undefined, undefined, {
            load: async () => savedGitPanelOpen,
            save: async open => { savedGitPanelOpen = open; }
        });
        window = new BrowserWindow({ show: false, width: 1400, height: 900,
            webPreferences: { backgroundThrottling: false } });
        const contents = window.webContents;
        const evaluate = source => contents.executeJavaScript(source);
        const until = expression => evaluate(`new Promise((resolve, reject) => {
            const end = Date.now() + 5000;
            const poll = () => (${expression}) ? resolve() : Date.now() > end
                ? reject(new Error(JSON.stringify({ expected: ${JSON.stringify(expression)},
                    branchHidden: document.querySelector('#project-branch')?.hidden,
                    error: document.querySelector('#error')?.textContent,
                    body: document.body.innerText.slice(0, 500) }))) : setTimeout(poll, 20);
            poll();
        })`);
        await window.loadURL(server.url);
        await evaluate(`void Object.defineProperty(document, 'hidden', { configurable: true, value: false })`);
        await until(`document.querySelector('#project-branch')?.hidden === false`);
        assert.equal(await evaluate(`document.querySelector('#git-panel').hidden`), true);
        assert.ok(await evaluate(`(() => {
            const branch = document.querySelector('#project-branch');
            const project = document.querySelector('#project-button');
            const a = getComputedStyle(branch), b = getComputedStyle(project);
            return branch.querySelector('.eyebrow').textContent === 'GIT'
                && !branch.querySelector('.project-chevron') && branch.querySelector('.git-branch-icon')
                && a.backgroundColor === b.backgroundColor && a.borderColor === b.borderColor
                && a.borderRadius === b.borderRadius && a.minHeight === b.minHeight;
        })()`), 'Git button shares picker styling with a label and no chevron');
        await evaluate(`document.querySelector('#project-branch').click()`);
        await until(`document.querySelector('#git-panel')?.hidden === false`);
        await until(`document.querySelector('#git-checkout')?.textContent === ${JSON.stringify(root)}`);
        await waitForVisibility(true);
        assert.equal(savedGitPanelOpen, true, 'Opening Git saves the project preference');
        await evaluate(`document.querySelector('#git-maximize').click()`);
        await window.loadURL(server.url);
        await until(`!document.querySelector('#git-panel').hidden
            && document.querySelector('#git-checkout').textContent === ${JSON.stringify(root)}`);
        assert.ok(await evaluate(`!document.querySelector('#dashboard').hasAttribute('data-git-expanded')
            && document.activeElement.id !== 'git-heading'`),
        'Restoring Git opens in side mode without stealing focus');
        assert.equal(savedGitPanelOpen, true, 'Restoring does not overwrite the saved preference');
        await evaluate(`document.dispatchEvent(new Event('workbench:navigate'))`);
        assert.equal(savedGitPanelOpen, true, 'Project navigation does not save a panel close');
        await window.loadURL(server.url);
        await until(`!document.querySelector('#git-panel').hidden
            && document.querySelector('#git-checkout').textContent === ${JSON.stringify(root)}`);
        await evaluate(`document.querySelector('#git-close').click()`);
        await waitForVisibility(false);
        assert.equal(savedGitPanelOpen, false, 'Closing Git saves the project preference');
        await window.loadURL(server.url);
        await until(`document.querySelector('#project-branch')?.hidden === false`);
        assert.equal(await evaluate(`document.querySelector('#git-panel').hidden`), true, 'Closed Git stays closed after reload');
        await evaluate(`void Object.defineProperty(document, 'hidden', { configurable: true, value: false });
            document.querySelector('#project-branch').click()`);
        await until(`document.querySelector('#git-checkout')?.textContent === ${JSON.stringify(root)}`);
        assert.ok(await evaluate(`document.querySelector('#project-branch').getAttribute('aria-expanded') === 'true'
            && getComputedStyle(document.querySelector('#project-branch')).borderColor
                !== getComputedStyle(document.querySelector('#project-button')).borderColor`),
        'The Git button visibly indicates the open panel');
        if (!await evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`)) {
            await evaluate(`document.documentElement.dataset.motionPreference = 'system';
                document.querySelector('#git-refresh').click()`);
            await until(`document.querySelector('#project-branch').getAnimations().some(animation => animation.animationName === 'accent-wipe')`);
            await until(`!document.querySelector('#git-panel').hasAttribute('aria-busy')`);
            await until(`!document.querySelector('#project-branch').hasAttribute('data-shine')`);
            response = { ...response, head: { ...response.head, branch: 'other-branch' } };
            await until(`document.querySelector('#project-branch-name').textContent === 'other-branch'`);
            await until(`document.querySelector('#project-branch').getAnimations().some(animation => animation.animationName === 'accent-wipe')`);
            response = { ...response, head: { ...response.head, branch: 'main' } };
            await evaluate(`document.documentElement.dataset.motionPreference = 'reduce';
                document.querySelector('#git-refresh').click()`);
            await until(`!document.querySelector('#git-panel').hasAttribute('aria-busy')`);
            assert.equal(await evaluate(`document.querySelector('#project-branch').getAnimations()
                .some(animation => animation.animationName === 'accent-wipe')`), false,
            'Reduced motion disables the branch refresh shine');
        }
        assert.equal(await evaluate(`document.activeElement.id`), 'git-heading');
        assert.ok(await evaluate(`['#git-staged-group', '#git-unstaged-group'].every(selector => {
            const group = document.querySelector(selector);
            const box = group.parentElement.getBoundingClientRect();
            const summary = group.querySelector('summary').getBoundingClientRect();
            return group.open && !group.querySelector('li')
                && Math.abs((summary.top - box.top) - (box.bottom - summary.bottom)) < 1;
        })`), 'Empty expanded change groups have balanced top and bottom spacing');
        assert.ok(await evaluate(`!document.querySelector('#git-browse-view').checkVisibility()
            && document.querySelector('#git-changes').checkVisibility()
            && document.querySelector('#git-history-group').checkVisibility()`));
        await evaluate(`document.querySelector('#git-browse-toggle').click()`);
        assert.ok(await evaluate(`document.querySelector('#git-browse-view').checkVisibility()
            && !document.querySelector('#git-changes').checkVisibility()
            && !document.querySelector('#git-history-group').checkVisibility()
            && document.querySelector('#git-browse-toggle').getAttribute('aria-pressed') === 'true'`));
        repositoryFiles = Array.from({ length: 205 }, (_, index) => ({ path: `file-${index}.txt`, kind: 'file' }));
        response = { ...response, version: 'tree-pages' };
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-files .quiet')`);
        assert.equal(await evaluate(`document.querySelectorAll('#git-files [data-git-file]').length`), 200);
        assert.ok(await evaluate(`document.querySelector('#git-files .quiet').textContent.includes('200 of 205')`));
        await evaluate(`document.querySelector('#git-files .quiet').click()`);
        assert.equal(await evaluate(`document.querySelectorAll('#git-files [data-git-file]').length`), 205);
        await evaluate(`document.querySelector('#git-browse-toggle').click(); document.querySelector('#git-browse-toggle').click()`);
        assert.equal(await evaluate(`document.querySelectorAll('#git-files [data-git-file]').length`), 205,
            'Switching views preserves the expanded file list');
        repositoryFiles = [];
        response = { ...response, version: 'tree-empty' };
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-files-status').textContent === 'No repository files.'`);
        repositoryFiles = [{ path: 'stale.txt', kind: 'file' }];
        repositoryFileVersion = 'stale-listing';
        response = { ...response, version: 'tree-stale' };
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-files-status').textContent ===
            'Repository changed while loading files. Refresh to try again.'`);
        repositoryFileVersion = undefined;
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-files [data-git-file="stale.txt"]')`);
        await evaluate(`document.querySelector('#git-browse-toggle').click()`);
        assert.ok(await evaluate(`(() => {
            let previous = document.querySelector('#git-commit').getBoundingClientRect();
            return ['pull', 'push'].every(action => {
                const button = document.querySelector('#git-' + action);
                const box = button.getBoundingClientRect();
                const joined = Math.abs(box.left - previous.right) < 1
                    && Math.abs(box.top - previous.top) < 1 && Math.abs(box.bottom - previous.bottom) < 1;
                previous = box;
                return joined && button.type === 'button' && button.disabled
                    && button.title.includes('not yet available') && button.querySelector('svg')
                    && button.closest('#git-commit-form');
            });
        })()`), 'Commit, Pull and Push form a joined action group without submitting network actions');
        for (const action of ['push', 'pull']) {
            response = { ...response, operation: { id: `fixture-${action}`, action, state: 'running' } };
            await evaluate(`document.querySelector('#git-refresh').click()`);
            await until(`document.querySelector('#git-${action}').hasAttribute('data-git-progress')`);
            assert.equal(await evaluate(`document.querySelector('#git-${action}').getAttribute('aria-busy')`), 'true');
            assert.equal(await evaluate(`getComputedStyle(document.querySelector('#git-${action} svg')).animationName`), 'none');
            await evaluate(`document.documentElement.dataset.motionPreference = 'system'`);
            assert.equal(await evaluate(`getComputedStyle(document.querySelector('#git-${action} svg')).animationName`),
                `git-${action}-progress`);
            await evaluate(`document.documentElement.dataset.motionPreference = 'reduce'`);
            response = { ...response, operation: undefined };
            await evaluate(`document.querySelector('#git-refresh').click()`);
            await until(`!document.querySelector('#git-${action}').hasAttribute('data-git-progress')`);
            assert.equal(await evaluate(`document.querySelector('#git-${action}').disabled`), true);
        }
        assert.equal(await evaluate(`document.querySelector('#git-details').checkVisibility()`), false);
        await evaluate(`document.querySelector('#git-maximize').click()`);
        const detailsLayout = await evaluate(`(() => {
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
        await evaluate(`document.querySelector('#git-maximize').click()`);
        assert.equal(await evaluate(`document.querySelector('#project-branch').getAttribute('aria-expanded')`), 'true');
        await evaluate(`document.querySelector('#git-message').value = 'Auto refresh draft';
            document.querySelector('#git-message').focus()`);
        response = { ...response, version: 'external-change', changes: [{ index: ' ', worktree: 'M', path: 'external.txt' }] };
        repositoryFiles = [{ path: 'external.txt', kind: 'file', index: ' ', worktree: 'M' }];
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-unstaged').textContent.includes('external.txt')`);
        await until(`document.querySelector('#git-files [data-git-file="external.txt"]')`);
        repositoryFiles = [
            { path: 'readme.md', kind: 'file' },
            { path: '.github/dependabot.yml', kind: 'file', index: ' ', worktree: 'M' },
            { path: 'folder/child.txt', kind: 'file' },
            { path: 'folder/nested/leaf.txt', kind: 'file' },
            { path: 'script.mjs', kind: 'file' },
            { path: 'constructor', kind: 'file' },
            ...repositoryFiles
        ];
        response = { ...response, version: 'external-file-tree' };
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-files [data-git-file="readme.md"]')`);
        await evaluate(`document.querySelector('#git-browse-toggle').click()`);
        assert.ok(await evaluate(`getComputedStyle(document.querySelector('#git-files summary')).fontSize
            === getComputedStyle(document.querySelector('#git-files [data-git-file="readme.md"]')).fontSize`),
        'Directory and file names use the same size');
        assert.ok(await evaluate(`getComputedStyle(document.querySelector('#git-files')).backgroundColor
            === getComputedStyle(document.querySelector('#git-history')).backgroundColor`),
        'The file tree uses the same canvas background as the graph');
        await until(`Array.from(document.querySelectorAll('#git-files img')).every(icon => icon.complete && icon.naturalWidth > 0)`);
        assert.ok(await evaluate(`document.querySelector('#git-files [data-git-file="script.mjs"] img').src.endsWith('/javascript.svg')
            && document.querySelector('#git-files [data-git-file="constructor"] img').src.endsWith('/file.svg')`),
        'File extensions and unknown file names use the theme icons');
        assert.ok(await evaluate(`(() => {
            const folder = [...document.querySelectorAll('#git-files details')].find(item => item.querySelector('summary').title === '.github');
            const icon = folder.querySelector('summary img');
            const closed = icon.src.endsWith('/folder-github.svg');
            const marked = folder.querySelector('.git-tree-directory-status')?.getAttribute('aria-label') === 'Contains changes';
            folder.querySelector('summary').click();
            return closed && marked;
        })()`), 'Changed folders use a named icon and indicator');
        await until(`document.querySelector('#git-files [data-git-file=".github/dependabot.yml"] img')?.complete
            && document.querySelector('#git-files [data-git-file=".github/dependabot.yml"] img')?.naturalWidth > 0`);
        contents.debugger.attach('1.3');
        await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
        await evaluate(`document.activeElement?.blur()`);
        const inactiveGuideColor = await evaluate(`(() => {
            const folder = [...document.querySelectorAll('#git-files details')]
                .find(item => item.querySelector('summary').title === '.github');
            return getComputedStyle(folder.querySelector('ul'), '::before').borderLeftColor;
        })()`);
        assert.deepEqual(await evaluate(`(() => {
            const list = document.querySelector('#git-files details[open] > ul');
            const guide = getComputedStyle(list, '::before');
            return { thinLine: parseFloat(guide.borderLeftWidth) > 0 && parseFloat(guide.borderLeftWidth) <= 1, pointerEvents: guide.pointerEvents,
                position: guide.position, opacity: guide.opacity };
        })()`), { thinLine: true, pointerEvents: 'none', position: 'absolute', opacity: '0' });
        const treePoint = await evaluate(`(() => {
            const box = document.querySelector('#git-files').getBoundingClientRect();
            return { x: box.left + 2, y: box.top + 2 };
        })()`);
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...treePoint });
        await until(`getComputedStyle(document.querySelector('#git-files details[open] > ul'), '::before').opacity === '1'`);
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
        await until(`getComputedStyle(document.querySelector('#git-files details[open] > ul'), '::before').opacity === '0'`);
        await evaluate(`[...document.querySelectorAll('#git-files summary')]
            .find(summary => summary.title === '.github').focus()`);
        assert.deepEqual(await evaluate(`(() => {
            const folder = [...document.querySelectorAll('#git-files details')]
                .find(item => item.querySelector('summary').title === '.github');
            const guide = getComputedStyle(folder.querySelector('ul'), '::before');
            return { focused: folder.querySelector('summary').matches(':focus'),
                visible: guide.opacity, active: guide.borderLeftColor !== ${JSON.stringify(inactiveGuideColor)} };
        })()`), { focused: true, visible: '1', active: true });
        await evaluate(`[...document.querySelectorAll('#git-files summary')]
            .find(summary => summary.title === 'folder').click()`);
        await until(`document.querySelector('#git-files summary[title="folder/nested"]')`);
        await evaluate(`document.querySelector('#git-files summary[title="folder/nested"]').click()`);
        await until(`document.querySelector('#git-files [data-git-file="folder/nested/leaf.txt"]')`);
        assert.ok(await evaluate(`(() => {
            const outer = document.querySelector('#git-files summary[title="folder"]').nextElementSibling;
            const inner = document.querySelector('#git-files summary[title="folder/nested"]').nextElementSibling;
            const guide = getComputedStyle(inner, '::before');
            return inner.getBoundingClientRect().left - outer.getBoundingClientRect().left === 16
                && guide.top === '0px' && guide.bottom === '0px';
        })()`), 'Each expanded hierarchy level has a guide bounded to its descendants');
        await evaluate(`document.querySelector('#git-files [data-git-file="folder/nested/leaf.txt"]').focus()`);
        assert.ok(await evaluate(`(() => {
            const inner = document.querySelector('#git-files summary[title="folder/nested"]').nextElementSibling;
            const outer = document.querySelector('#git-files summary[title="folder"]').nextElementSibling;
            return getComputedStyle(inner, '::before').borderLeftColor
                !== getComputedStyle(outer, '::before').borderLeftColor;
        })()`), 'Keyboard focus highlights only the immediate parent guide');
        await evaluate(`document.querySelector('#git-files summary[title="folder"]').click()`);
        await until(`!document.querySelector('#git-files [data-git-file="folder/nested/leaf.txt"]')`);
        await evaluate(`document.querySelector('#git-message').focus()`);
        await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false });
        contents.debugger.detach();
        assert.ok(await evaluate(`document.querySelector('#git-files [data-git-file=".github/dependabot.yml"] img').src.endsWith('/dependabot.svg')
            && document.querySelector('#git-files [data-git-file=".github/dependabot.yml"] .git-tree-file-status').textContent === 'M'
            && [...document.querySelectorAll('#git-files details')].find(item => item.querySelector('summary').title === '.github')
                .querySelector('summary img').src.endsWith('/folder-github-open.svg')`),
        'Expanded folders and changed files show themed icons and status');
        await evaluate(`document.documentElement.dataset.motionPreference = 'system'`);
        await evaluate(`document.querySelector('#git-files [data-git-file="readme.md"]').click()`);
        assert.ok(await evaluate(`document.querySelector('#git-files [data-git-file="readme.md"]').getAttribute('aria-current') === 'true'
            && getComputedStyle(document.querySelector('#git-files [data-git-file="readme.md"]')).backgroundColor
                !== getComputedStyle(document.querySelector('#git-files [data-git-file="constructor"]')).backgroundColor`),
        'The selected file is visibly highlighted');
        await until(`getComputedStyle(document.querySelector('#git-file-preview')).animationName === 'surface-reveal'`);
        await until(`Math.abs(document.querySelector('#git-panel').getBoundingClientRect().width - innerWidth) < 1`);
        assert.ok(await evaluate(`document.querySelector('#dashboard').hasAttribute('data-git-expanded')
            && document.querySelector('#git-browse-view').checkVisibility()
            && document.querySelector('#git-file-preview').checkVisibility()
            && document.querySelector('#git-changes').checkVisibility()
            && document.querySelector('#git-history-group').checkVisibility()`));
        assert.ok(await evaluate(`(() => {
            const boxes = ['#git-changes', '#git-browse-view', '#git-file-preview', '#git-history-group']
                .map(selector => document.querySelector(selector).getBoundingClientRect());
            return boxes.every((box, index) => box.width > 0 && (!index || box.left >= boxes[index - 1].right));
        })()`), 'Maximized columns are Changes, Files, Content and History');
        assert.ok(await evaluate(`Math.abs(document.querySelector('#git-browse-view').getBoundingClientRect().width - 330) < 1`),
            'Default Files width is 330 pixels with a preview');
        await until(`document.querySelector('#git-file-content').textContent.includes('preview content')`);
        assert.ok(await evaluate(`Math.abs(document.querySelector('#git-files').getBoundingClientRect().top
            - document.querySelector('#git-file-content').getBoundingClientRect().top) < 1`),
        'Files and preview content start at the same height beneath their headers');
        assert.ok(await evaluate(`(() => {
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
        await evaluate(`document.querySelector('#git-files-group > summary').click()`);
        assert.ok(await evaluate(`document.querySelector('#git-files-group').open`), 'Files heading cannot fold while maximized');
        const disclosureStates = await evaluate(`[
            document.querySelector('#git-staged-group').open, document.querySelector('#git-files details').open
        ]`);
        await evaluate(`document.querySelector('#git-staged-group > summary').click();
            document.querySelector('#git-files details > summary').click()`);
        assert.deepEqual(await evaluate(`[
            document.querySelector('#git-staged-group').open, document.querySelector('#git-files details').open
        ]`), disclosureStates.map(open => !open), 'Staged and folders remain foldable');
        await evaluate(`document.querySelector('#git-staged-group > summary').click();
            document.querySelector('#git-files details > summary').click()`);
        for (const [handle, column] of [
            ['git-resize-changes', 'git-changes'], ['git-resize-browse', 'git-browse-view'],
            ['git-resize-preview', 'git-file-preview']
        ]) {
            const before = await evaluate(`document.getElementById(${JSON.stringify(column)}).getBoundingClientRect().width`);
            await evaluate(`document.getElementById(${JSON.stringify(handle)}).dispatchEvent(
                new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
            const after = await evaluate(`document.getElementById(${JSON.stringify(column)}).getBoundingClientRect().width`);
            assert.ok(after > before + 8, `${handle} resizes its column`);
        }
        const pointerStart = await evaluate(`(() => {
            const box = document.querySelector('#git-resize-browse').getBoundingClientRect();
            return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + 50),
                width: document.querySelector('#git-browse-view').getBoundingClientRect().width };
        })()`);
        contents.debugger.attach('1.3');
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pointerStart.x, y: pointerStart.y });
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: pointerStart.x, y: pointerStart.y, button: 'left', buttons: 1, clickCount: 1 });
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pointerStart.x + 30, y: pointerStart.y, button: 'left', buttons: 1 });
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pointerStart.x + 30, y: pointerStart.y, button: 'left', buttons: 0, clickCount: 1 });
        contents.debugger.detach();
        await until(`document.querySelector('#git-browse-view').getBoundingClientRect().width > ${pointerStart.width + 20}`);
        await evaluate(`document.querySelector('#git-resize-browse').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))`);
        assert.ok(await evaluate(`document.querySelector('#git-file-preview').getBoundingClientRect().width >= 119`),
            'Resizing preserves the adjacent column minimum');
        window.setSize(1050, 900);
        await until(`innerWidth >= 1000 && innerWidth < 1050`);
        assert.ok(await evaluate(`['#git-changes', '#git-browse-view', '#git-file-preview', '#git-history-group']
            .every(selector => document.querySelector(selector).getBoundingClientRect().width >= 119)`),
        'Resized columns remain usable when the window narrows');
        await until(`Math.abs(Number(document.querySelector('#git-resize-browse').getAttribute('aria-valuenow'))
            - document.querySelector('#git-browse-view').getBoundingClientRect().width) <= 1`);
        window.setSize(1400, 900);
        await until(`innerWidth > 1300`);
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
        })()`), 'Preview contents scroll without moving the header');
        const savedBrowseWidth = await evaluate(`document.querySelector('#git-browse-view').getBoundingClientRect().width`);
        await evaluate(`document.querySelector('#git-file-close').click();
            document.querySelector('#git-files [data-git-file="readme.md"]').click()`);
        assert.ok(Math.abs(await evaluate(`document.querySelector('#git-browse-view').getBoundingClientRect().width`) - savedBrowseWidth) < 2,
            'Reopening the preview restores the widths of its column combination');
        await evaluate(`document.querySelector('#git-file-close').click()`);
        await evaluate(`document.querySelector('#git-maximize').click()`);
        assert.ok(await evaluate(`(() => {
            const boxes = ['#git-changes', '#git-browse-view', '#git-history-group']
                .map(selector => document.querySelector(selector).getBoundingClientRect());
            return document.querySelector('#git-file-preview').hidden
                && boxes.every((box, index) => box.width > 0 && (!index || box.left >= boxes[index - 1].right));
        })()`), 'Changes and History remain visible with Files alone toggled on');
        assert.ok(await evaluate(`Math.abs(document.querySelector('#git-browse-view').getBoundingClientRect().width - 390) < 1`),
            'Default Files width is 390 pixels without a preview');
        await evaluate(`document.querySelector('#git-maximize').click();
            document.querySelector('#git-files [data-git-file="readme.md"]').click()`);
        await until(`document.querySelector('#git-file-open') && !document.querySelector('#git-file-open').hidden`);
        assert.ok(await evaluate(`(() => {
            const title = document.querySelector('#git-file-title').getBoundingClientRect();
            const open = document.querySelector('#git-file-open');
            const box = open.getBoundingClientRect();
            const close = document.querySelector('#git-file-close').getBoundingClientRect();
            return open.parentElement.classList.contains('git-file-preview-heading')
                && box.left >= title.right && box.right <= close.left
                && box.width === box.height && open.getAttribute('aria-label') === 'Open in editor'
                && open.querySelector('use').getAttribute('href') === '#git-external-open-icon'
                && Math.abs((box.top + box.bottom) / 2 - (title.top + title.bottom) / 2) < 1;
        })()`), 'Open in editor uses the shared icon in the preview header');
        await evaluate(`document.querySelector('#git-file-open').click()`);
        await waitForOpen('readme.md');
        await until(`document.querySelector('#git-file-status').textContent.includes('Opened')`);
        assert.ok(await evaluate(`document.querySelector('#git-file-status').textContent.includes('readme.md')`));
        await evaluate(`document.documentElement.dataset.motionPreference = 'reduce'`);
        await evaluate(`document.querySelector('#git-files [data-git-file="external.txt"]').click()`);
        await until(`document.querySelector('#git-file-content').textContent.includes('preview content')`);
        assert.ok(await evaluate(`(() => {
            const preview = getComputedStyle(document.querySelector('#git-file-content'));
            const files = getComputedStyle(document.querySelector('#git-files'));
            return preview.backgroundColor === files.backgroundColor
                && preview.borderColor === files.borderColor && preview.borderRadius === files.borderRadius;
        })()`), 'File content uses the Files panel surface');
        assert.equal(await evaluate(`getComputedStyle(document.querySelector('#git-file-preview')).animationName`), 'none');
        await evaluate(`document.querySelector('#git-browse-toggle').click()`);
        await evaluate(`document.querySelector('#git-unstaged [data-git-diff="external.txt"]').click()`);
        await until(`document.querySelector('#git-file-content').textContent.includes('+changed')`);
        assert.ok(await evaluate(`(() => {
            const content = document.querySelector('#git-file-content');
            const preview = getComputedStyle(content);
            const files = getComputedStyle(document.querySelector('#git-files'));
            return document.querySelector('#git-file-open').hidden
                && preview.backgroundColor === files.backgroundColor && preview.borderColor === files.borderColor
                && preview.borderRadius === files.borderRadius
                && getComputedStyle(content.querySelector('.file-change')).borderTopWidth === '0px';
        })()`), 'Diff uses the same panel surface without a nested border');
        assert.ok(await evaluate(`document.querySelector('#git-file-title').checkVisibility()`),
            'The diff title is visible while maximized');
        await evaluate(`document.querySelector('#git-maximize').click()`);
        assert.ok(await evaluate(`document.querySelector('#git-file-preview').hidden
            && !document.querySelector('#git-file-close').checkVisibility()`),
        'Restoring side mode closes the diff and removes its close button');
        await evaluate(`document.querySelector('#git-unstaged [data-git-diff="external.txt"]').click()`);
        await until(`document.querySelector('#git-file-content').textContent.includes('+changed')`);
        assert.ok(await evaluate(`(() => {
            const content = document.querySelector('#git-file-content');
            const pre = content.querySelector('.file-change pre');
            const header = document.querySelector('#git-file-title');
            const top = header.getBoundingClientRect().top;
            content.scrollTop = 500;
            pre.scrollLeft = 300;
            return content.scrollTop > 0 && pre.scrollLeft > 0 && header.getBoundingClientRect().top === top;
        })()`), 'Diff contents scroll vertically and horizontally without moving the header');
        assert.ok(await evaluate(`(() => {
            const changes = document.querySelector('#git-changes').getBoundingClientRect();
            const preview = document.querySelector('#git-file-preview').getBoundingClientRect();
            const history = document.querySelector('#git-history-group').getBoundingClientRect();
            return preview.left >= changes.right && history.left >= preview.right && preview.width > 0 && history.width > 0;
        })()`), 'Changes, diff and history appear in separate columns');
        diffIsBinary = true;
        await evaluate(`document.querySelector('#git-unstaged [data-git-diff="external.txt"]').click()`);
        await until(`document.querySelector('#git-file-status').textContent.includes('Binary diff')`);
        diffIsBinary = false;
        await evaluate(`document.querySelector('#git-file-close').focus();
            document.querySelector('#git-file-close').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        assert.ok(await evaluate(`!document.querySelector('#dashboard').hasAttribute('data-git-expanded')
            && document.querySelector('#git-file-preview').hidden && !document.querySelector('#git-panel').hidden`),
        'Escape closes an auto-expanded preview and restores side mode without closing the panel');
        assert.equal(await evaluate(`document.querySelector('#git-message').value`), 'Auto refresh draft');
        await evaluate(`document.querySelector('#git-unstaged .git-change-label').focus()`);
        response = { ...response, changes: [...response.changes, { index: ' ', worktree: 'M', path: 'second.txt' }] };
        await until(`document.querySelector('#git-unstaged').textContent.includes('second.txt')`);
        assert.equal(await evaluate(`document.activeElement.getAttribute('aria-label')`),
            'View unstaged diff for external.txt');
        await evaluate(`void Object.defineProperty(document, 'hidden', { configurable: true, value: true })`);
        const readsWhileHidden = repositoryReads;
        await new Promise(resolve => setTimeout(resolve, 3200));
        assert.equal(repositoryReads, readsWhileHidden);
        await evaluate(`void Object.defineProperty(document, 'hidden', { configurable: true, value: false })`);
        const statusPlacement = await evaluate(`(() => {
            const heading = document.querySelector('#git-heading').getBoundingClientRect();
            const status = document.querySelector('#git-status').getBoundingClientRect();
            return { sameRow: heading.top < status.bottom && status.top < heading.bottom,
                statusRightOfHeading: status.left >= heading.right,
                heading: heading.toJSON(), status: status.toJSON() };
        })()`);
        assert.ok(statusPlacement.sameRow && statusPlacement.statusRightOfHeading,
            `Repository status is beside the Git heading: ${JSON.stringify(statusPlacement)}`);
        response = { ...response, version: 'mixed-tree', changes: [{ index: 'M', worktree: 'M', path: 'mixed.txt' },
            { index: '?', worktree: '?', path: 'new.txt' }, { index: 'U', worktree: 'U', path: 'conflict.txt' }] };
        repositoryFiles = [
            { path: 'readme.md', kind: 'file' },
            { path: 'external.txt', kind: 'file', index: ' ', worktree: 'M' },
            { path: 'mixed.txt', kind: 'file', index: 'M', worktree: 'M' },
            { path: 'new.txt', kind: 'file', index: '?', worktree: '?' },
            { path: 'conflict.txt', kind: 'file', index: 'U', worktree: 'U' }
        ];
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-unstaged')?.textContent.includes('mixed.txt')`);
        const longName = 'long-file-name-'.repeat(12) + '.txt';
        const mixedResponse = response;
        response = { ...response, changes: [{ index: 'M', worktree: 'M', path: longName }] };
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-unstaged .git-change-label')?.textContent.includes('long-file-name')`);
        assert.ok(await evaluate(`['#git-staged', '#git-unstaged'].every(selector => {
            const label = document.querySelector(selector + ' .git-change-label');
            const name = label.querySelector('.git-tree-name');
            const style = getComputedStyle(name);
            return name.scrollWidth > name.clientWidth && style.textOverflow === 'ellipsis'
                && style.whiteSpace === 'nowrap' && label.getAttribute('aria-label').includes('long-file-name');
        })`), 'Long staged and unstaged file names truncate without losing their accessible labels');
        response = mixedResponse;
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-unstaged')?.textContent.includes('mixed.txt')`);
        assert.ok(await evaluate(`document.querySelector('#git-commit-form').compareDocumentPosition(
            document.querySelector('#git-staged-group')) & Node.DOCUMENT_POSITION_FOLLOWING`));
        assert.equal(await evaluate(`document.querySelector('#git-message').type`), 'text');
        assert.equal(await evaluate(`document.querySelector('#git-message').getAttribute('aria-label')`), 'Commit message');
        assert.equal(await evaluate(`document.querySelector('#git-message').getBoundingClientRect().height <= 44`), true);
        assert.ok(await evaluate(`Math.abs(document.querySelector('#git-message').getBoundingClientRect().bottom
            - document.querySelector('#git-commit').getBoundingClientRect().top) < 1`));
        assert.equal(await evaluate(`document.querySelector('#git-changes-group').open`), true);
        await evaluate(`document.querySelector('#git-message').value = 'Draft';
            document.querySelector('#git-changes-group > summary').click()`);
        assert.equal(await evaluate(`document.querySelector('#git-message').checkVisibility()`), false);
        assert.equal(await evaluate(`document.querySelector('#git-staged').checkVisibility()`), false);
        assert.ok(await evaluate(`['#git-push', '#git-pull'].every(selector => !document.querySelector(selector).checkVisibility())`),
            'Push and pull collapse together with Commit');
        await evaluate(`document.querySelector('#git-changes-group > summary').click()`);
        assert.equal(await evaluate(`document.querySelector('#git-message').value`), 'Draft');
        assert.equal(await evaluate(`document.querySelector('#git-message').checkVisibility()`), true);
        assert.equal(await evaluate(`document.querySelector('#git-staged-group').open`), true);
        assert.equal(await evaluate(`document.querySelector('#git-unstaged-group').open`), true);
        const rowActions = `#git-unstaged li:first-child > :is(.git-file-external, .symbol-button)`;
        contents.debugger.attach('1.3');
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
        await evaluate(`document.activeElement?.blur()`);
        assert.ok(await evaluate(`matchMedia('(hover: hover) and (pointer: fine)').matches`));
        assert.ok(await evaluate(`[...document.querySelectorAll(${JSON.stringify(rowActions)})]
            .every(button => getComputedStyle(button).opacity === '0' && getComputedStyle(button).pointerEvents === 'none')`),
        'Idle file actions are hidden without removing them from keyboard navigation');
        assert.ok(await evaluate(`[...document.querySelectorAll('.git-file-list li')].every(row => {
            const name = row.querySelector('.git-tree-name').getBoundingClientRect();
            const badge = row.querySelector('.git-tree-file-status').getBoundingClientRect();
            const label = row.querySelector('.git-change-label');
            return badge.left - label.getBoundingClientRect().right <= 8 && name.right <= badge.left;
        })`), 'Idle filenames can extend up to the status slot without reserving hidden action space');
        const rowBox = await evaluate(`(() => {
            const box = document.querySelector('#git-unstaged li').getBoundingClientRect();
            return { x: box.left + 5, y: box.top + box.height / 2, width: box.width, height: box.height };
        })()`);
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rowBox.x, y: rowBox.y });
        await until(`[...document.querySelectorAll(${JSON.stringify(rowActions)})].every(button => getComputedStyle(button).opacity === '1')`);
        assert.ok(await evaluate(`(() => {
            const external = document.querySelector('#git-unstaged li .git-file-external');
            const stage = document.querySelector('#git-unstaged li .symbol-button');
            const a = external.getBoundingClientRect(), b = stage.getBoundingClientRect();
            return a.width === b.width && a.height === b.height && a.width === a.height
                && Math.abs(b.left - a.right) < 1
                && getComputedStyle(external).borderTopRightRadius === '0px'
                && getComputedStyle(stage).borderTopLeftRadius === '0px'
                && getComputedStyle(external).borderRightWidth === '0px'
                && external.querySelector('svg[aria-hidden="true"]')
                && external.title === external.getAttribute('aria-label')
                && external.title.includes('default application');
        })()`), 'External open and stage form an equal-sized segmented control with one divider');
        assert.ok(await evaluate(`[document.querySelector('#git-unstaged li')].every(row => {
                const badge = row.querySelector('.git-tree-file-status').getBoundingClientRect();
                const diff = row.querySelector('.git-file-external').getBoundingClientRect();
                const stage = row.querySelector('.symbol-button')?.getBoundingClientRect();
                const box = row.getBoundingClientRect();
                return Math.abs(box.right - badge.right - 4) < 1
                    && diff.right <= (stage?.left ?? badge.left)
                    && (!stage || stage.right <= badge.left);
            })`), 'Status letters stay at the right edge, after the right-aligned external-open and stage actions');
        assert.ok(await evaluate(`(() => {
            const box = document.querySelector('#git-unstaged li').getBoundingClientRect();
            return box.width === ${rowBox.width} && box.height === ${rowBox.height};
        })()`), 'Revealing file actions does not resize the row');
        if (!await evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`)) {
            await evaluate(`document.documentElement.dataset.motionPreference = 'system'`);
            const positions = await evaluate(`[...document.querySelectorAll(${JSON.stringify(rowActions)})]
                .map(button => button.getBoundingClientRect().left)`);
            const nextRow = await evaluate(`(() => {
                const box = document.querySelector('#git-unstaged li:nth-child(2)').getBoundingClientRect();
                return { x: box.left + 5, y: box.top + box.height / 2 };
            })()`);
            await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: nextRow.x, y: nextRow.y });
            assert.ok(await evaluate(`(() => {
                const buttons = [...document.querySelectorAll(${JSON.stringify(rowActions)})];
                for (const button of buttons) {
                    const fade = button.getAnimations().find(animation => animation.transitionProperty === 'opacity');
                    if (!fade) return false;
                    fade.pause();
                    fade.currentTime = 80;
                }
                const boxes = buttons.map(button => button.getBoundingClientRect());
                return boxes.every((box, index) => Math.abs(box.left - ${JSON.stringify(positions)}[index]) < 1)
                    && boxes[0].right <= boxes[1].left
                    && buttons.every(button => Number(getComputedStyle(button).opacity) > 0);
            })()`), 'Previous row actions fade out in their original positions without overlapping');
            await evaluate(`document.documentElement.dataset.motionPreference = 'reduce'`);
        }
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
        await evaluate(`document.querySelector('#git-unstaged .git-file-external').focus()`);
        assert.ok(await evaluate(`[...document.querySelectorAll(${JSON.stringify(rowActions)})]
            .every(button => getComputedStyle(button).opacity === '1')`), 'Keyboard focus reveals file actions');
        await evaluate(`document.activeElement.blur()`);
        await contents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true });
        assert.ok(await evaluate(`[...document.querySelectorAll(${JSON.stringify(rowActions)})]
            .every(button => getComputedStyle(button).opacity === '1')`), 'Touch keeps file actions available');
        await contents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false });
        contents.debugger.detach();
        assert.ok(await evaluate(`['#git-staged-group', '#git-unstaged-group'].every(selector => {
            const group = document.querySelector(selector).parentElement;
            const style = getComputedStyle(group);
            return style.backgroundColor !== 'rgba(0, 0, 0, 0)'
                && style.backgroundColor !== getComputedStyle(document.querySelector('#git-panel')).backgroundColor
                && group.contains(document.querySelector(selector + ' summary'))
                && group.contains(document.querySelector(selector + ' ul'));
        })`));
        assert.equal(await evaluate(`document.querySelector('#git-staged-count').textContent`), '2');
        assert.equal(await evaluate(`document.querySelector('#git-unstaged-count').textContent`), '3');
        assert.ok(await evaluate(`['git-staged-group', 'git-unstaged-group'].every((id, index) => {
            const group = document.querySelector('#' + id);
            const action = document.querySelector(index ? '#git-stage-all' : '#git-unstage-all');
            return Math.abs(action.getBoundingClientRect().top -
                group.querySelector('summary').getBoundingClientRect().top) <= 4;
        })`));
        await evaluate(`document.querySelector('#git-staged-group > summary').click()`);
        assert.equal(await evaluate(`document.querySelector('#git-staged-group').open`), false);
        assert.equal(await evaluate(`document.querySelector('#git-unstage-all').disabled`), false);
        await evaluate(`document.querySelector('#git-staged-group > summary').click()`);
        assert.equal(await evaluate(`document.querySelector('#git-staged-group').open`), true);
        await evaluate(`document.querySelector('#git-unstaged-group > summary').click()`);
        assert.equal(await evaluate(`document.querySelector('#git-unstaged-group').open`), false);
        assert.equal(await evaluate(`document.querySelector('#git-stage-all').disabled`), false);
        await evaluate(`document.querySelector('#git-unstaged-group > summary').click()`);
        assert.equal(await evaluate(`document.querySelector('#git-unstaged-group').open`), true);
        assert.ok(await evaluate(`document.querySelector('#git-staged').textContent.includes('mixed.txt')`));
        await until(`document.querySelector('#git-unstaged .git-change-label img')?.naturalWidth > 0`);
        assert.ok(await evaluate(`(() => {
            const rows = [...document.querySelectorAll('#git-unstaged .git-change-label')];
            const untracked = rows.find(row => row.getAttribute('aria-label').includes('new.txt'));
            const conflict = rows.find(row => row.getAttribute('aria-label').includes('conflict.txt'));
            return untracked.querySelector('.git-tree-file-status').textContent === 'U'
                && conflict.querySelector('.git-tree-file-status').textContent === '!'
                && untracked.title.includes('Untracked') && conflict.title.includes('Conflicted')
                && conflict.getAttribute('aria-description') === 'Status: Conflicted'
                && rows.every(row => row.querySelector('img')?.naturalWidth > 0);
        })()`), 'Changes use themed icons and visible status badges');
        const savedFiles = repositoryFiles;
        const savedResponse = response;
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
        response = { ...response, version: 'status-colors', changes: statuses };
        repositoryFiles = [...statuses.map(file => ({ ...file, kind: 'file' })), { path: 'module', kind: 'submodule' }];
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-unstaged [data-git-diff="untracked.txt"]')`);
        await until(`document.querySelector('#git-files [data-git-file="replaced.txt"]')`);
        assert.ok(await evaluate(`(() => {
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
                return row?.dataset.gitStatus === color && row.querySelector('.git-tree-file-status').textContent === letter
                    && getComputedStyle(row.querySelector('.git-tree-name')).color
                        === getComputedStyle(row.querySelector('.git-tree-file-status')).color;
            });
        })()`), 'Git status badges and colors distinguish each change and staged/unstaged side');
        response = savedResponse;
        repositoryFiles = savedFiles;
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-unstaged [data-git-diff="mixed.txt"]')`);
        assert.equal(await evaluate(`document.querySelector('#git-staged button[aria-label="Unstage conflict.txt"]')`), null);
        assert.equal(await evaluate(`document.querySelector('#git-staged button[aria-label="Unstage mixed.txt"] span').textContent`), '\u2212');
        assert.equal(await evaluate(`document.querySelector('#git-unstaged button[aria-label="Stage mixed.txt"] span').textContent`), '+');
        assert.ok(await evaluate(`[
            ['#git-staged-group', '#git-unstage-all', 'Unstage mixed.txt'],
            ['#git-unstaged-group', '#git-stage-all', 'Stage mixed.txt']
        ].every(([group, all, label]) => {
            const button = document.querySelector(group + ' button[aria-label="' + label + '"]');
            const allButton = document.querySelector(all);
            button.focus();
            const badge = button.closest('li').querySelector('.git-tree-file-status');
            return Math.abs(badge.getBoundingClientRect().right - allButton.getBoundingClientRect().right + 4) < 1
                && button.getBoundingClientRect().right <= badge.getBoundingClientRect().left;
        })`), 'Status letters occupy the right-edge slot, with per-file actions to their left');
        for (const side of ['staged', 'unstaged']) {
            await evaluate(`document.querySelector('#git-${side} [data-git-diff="mixed.txt"]').click()`);
            await until(`document.querySelector('#git-file-title').textContent === 'mixed.txt — ${side} diff'
                && document.querySelector('#git-file-content').textContent.includes('+changed')`);
        }
        assert.deepEqual(openedFiles, ['readme.md'], 'Clicking a changed file opens a diff, not an external app');
        await evaluate(`document.querySelector('#git-file-close').click();
            document.querySelector('#git-unstaged .git-file-external').click()`);
        await waitForOpen('mixed.txt');
        assert.deepEqual(openedFiles, ['readme.md', 'mixed.txt']);
        assert.equal(preparedAction, undefined);
        assert.ok(await evaluate(`(() => {
            const file = document.querySelector('#git-unstaged .git-change-label');
            file.focus();
            return getComputedStyle(file.parentElement).backgroundColor !== 'rgba(0, 0, 0, 0)';
        })()`), 'Changed-file rows highlight during keyboard interaction as well as hover');
        openError = 'Fixture application unavailable';
        await evaluate(`document.querySelector('#git-unstaged .git-file-external').click()`);
        await until(`document.querySelector('#git-operation-status').textContent.includes('Fixture application unavailable')`);
        openError = undefined;
        assert.ok(await evaluate(`[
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
        assert.deepEqual(await evaluate(`(() => {
            const style = selector => getComputedStyle(document.querySelector(selector));
            return [style('#git-panel').rowGap, style('#git-commit-form').rowGap,
                style('#git-commit').marginTop, style('.git-changes-heading').marginTop,
                style('.git-file-list').marginTop, style('.git-file-list li').paddingTop,
                style('#git-details').rowGap, style('#git-details').paddingTop];
        })()`), ['6px', 'normal', '0px', '9px', '4px', '1px', '3px', '6px']);
        assert.equal(await evaluate(`document.querySelector('#git-unstage-all').getAttribute('aria-label')`), 'Unstage all');
        assert.equal(await evaluate(`document.querySelector('#git-stage-all').getAttribute('aria-label')`), 'Stage all');
        await evaluate(`document.querySelector('#git-message').value = 'Keep draft';
            document.querySelector('#git-message').dispatchEvent(new Event('input'))`);
        assert.equal(await evaluate(`document.querySelector('#git-commit').disabled`), true);
        response = { ...response, changes: [{ index: ' ', worktree: 'M', path: 'mixed.txt' }] };
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`!document.querySelector('#git-stage-all').disabled`);
        const checkStageProgress = async (selector, action) => {
            const target = `document.querySelector(${JSON.stringify(selector)})`;
            assert.equal(await evaluate(`getComputedStyle(${target}, '::before').content`), 'none',
                'Stage actions do not add a spinner outside the button');
            assert.equal(await evaluate(`getComputedStyle(${target}.querySelector('.symbol-icon')).animationName`), 'none');
            if (!await evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`)) {
                await evaluate(`document.documentElement.dataset.motionPreference = 'system'`);
                await until(`getComputedStyle(${target}.querySelector('.symbol-icon')).animationName === 'git-${action}-progress'`);
                assert.ok(await evaluate(`(() => {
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
                await evaluate(`document.documentElement.dataset.motionPreference = 'reduce'`);
            }
        };
        operationStarted = Promise.withResolvers();
        await evaluate(`document.querySelector('#git-unstaged .symbol-button').click()`);
        await operationStarted.promise;
        await until(`!document.querySelector('#git-panel').hasAttribute('aria-busy') && document.querySelector('#git-stage-all').disabled`);
        await until(`document.querySelector('#git-unstaged button[aria-label="Stage mixed.txt"]').getAttribute('aria-busy') === 'true'`);
        assert.equal(await evaluate(`getComputedStyle(document.querySelector('#git-unstaged button[aria-label="Stage mixed.txt"]')).opacity`), '1',
            'A running file action remains visible without hover or focus');
        assert.equal(await evaluate(`document.querySelector('#git-stage-all').hasAttribute('aria-busy')`), false);
        await checkStageProgress('#git-unstaged button[aria-label="Stage mixed.txt"]', 'stage');
        assert.equal(await evaluate(`document.querySelector('#git-operation-status').textContent`), '');
        completeAction();
        await until(`document.querySelector('#git-staged').textContent.includes('mixed.txt')`);
        await until(`document.querySelector('#git-operation-status').textContent === ''`);
        assert.equal(await evaluate(`document.querySelector('[data-git-progress]')`), null);
        assert.equal(await evaluate(`document.querySelector('#git-staged-count').textContent`), '1');
        assert.equal(await evaluate(`document.querySelector('#git-unstaged-count').textContent`), '0');
        assert.deepEqual(preparedAction.paths, ['mixed.txt']);
        for (const [selector, destination] of [
            ['#git-staged button[aria-label="Unstage mixed.txt"]', '#git-unstaged'],
            ['#git-stage-all', '#git-staged'],
            ['#git-unstage-all', '#git-unstaged'],
            ['#git-unstaged button[aria-label="Stage mixed.txt"]', '#git-staged']
        ]) {
            operationStarted = Promise.withResolvers();
            await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
            await operationStarted.promise;
            await until(`document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-busy') === 'true'`);
            assert.equal(await evaluate(`document.querySelectorAll('[data-git-progress]').length`), 1);
            await checkStageProgress(selector, destination === '#git-staged' ? 'stage' : 'unstage');
            completeAction();
            await until(`document.querySelector(${JSON.stringify(destination)}).textContent.includes('mixed.txt')
                && !document.querySelector('[data-git-progress]')`);
        }
        await until(`!document.querySelector('#git-commit').disabled`);
        operationStarted = Promise.withResolvers();
        await evaluate(`document.querySelector('#git-commit').click()`);
        await operationStarted.promise;
        await until(`!document.querySelector('#git-panel').hasAttribute('aria-busy') && document.querySelector('#git-commit').disabled`);
        await until(`document.querySelector('#git-commit').getAttribute('aria-busy') === 'true'`);
        await evaluate(`document.querySelector('#git-close').click(); document.querySelector('#project-branch').click()`);
        await until(`document.querySelector('#git-commit').getAttribute('aria-busy') === 'true'
            && !document.querySelector('#git-panel').hasAttribute('aria-busy')`);
        assert.equal(await evaluate(`document.querySelector('#git-operation-status').textContent`), '');
        completeAction('Fixture hook rejected');
        await until(`document.querySelector('#git-operation-status').textContent.includes('Fixture hook rejected')`);
        assert.equal(await evaluate(`document.querySelector('#git-message').value`), 'Keep draft');
        await window.loadURL(server.url);
        await until(`document.querySelector('#project-branch')?.hidden === false`);
        await evaluate(`document.querySelector('#project-branch').click()`);
        await until(`document.querySelector('#git-message').value === 'Keep draft'`);
        await until(`!document.querySelector('#git-commit').disabled`);
        const preparing = Promise.withResolvers();
        const preparation = Promise.withResolvers();
        preparationGate = { started: preparing.resolve, result: preparation.promise };
        await evaluate(`document.querySelector('#git-commit').click()`);
        await preparing.promise;
        assert.equal(await evaluate(`document.querySelector('#git-commit').getAttribute('aria-busy')`), 'true');
        await evaluate(`document.querySelector('#git-close').click(); document.querySelector('#project-branch').click()`);
        await until(`!document.querySelector('#git-panel').hasAttribute('aria-busy')`);
        operationStarted = Promise.withResolvers();
        preparation.resolve();
        await operationStarted.promise;
        await until(`!document.querySelector('#git-panel').hasAttribute('aria-busy')
            && document.querySelector('#git-commit').disabled && document.querySelector('#git-operation-status').textContent === ''`);
        assert.equal(await evaluate(`document.querySelector('#git-operation-status').textContent`), '');
        completeAction();
        await until(`document.querySelector('#git-message').value === ''`);
        assert.equal(await evaluate(`document.querySelector('#git-operation-status').textContent`), '');
        const bounds = await evaluate(`(() => {
            const panel = document.querySelector('#git-panel').getBoundingClientRect();
            return { width: panel.width, top: panel.top, headerBottom: document.querySelector('header').getBoundingClientRect().bottom };
        })()`);
        assert.equal(bounds.width, 480);
        assert.ok(await evaluate(`(() => {
            const panel = document.querySelector('#git-panel').getBoundingClientRect();
            const scroll = document.querySelector('#git-scroll').getBoundingClientRect();
            return Math.abs(panel.right - scroll.right) < 1;
        })()`), 'The repository scrollbar reaches the right edge of the Git panel');
        assert.ok(await evaluate(`(() => {
            const panel = document.querySelector('#git-panel').getBoundingClientRect();
            const workspace = document.querySelector('.workspace').getBoundingClientRect();
            return Math.abs(panel.left - workspace.right - 8) < 1;
        })()`), 'The dashboard and Git panel have an 8-pixel gutter');
        assert.ok(bounds.top >= bounds.headerBottom);
        await evaluate(`document.querySelector('#git-maximize').click()`);
        assert.equal(await evaluate(`document.querySelector('#git-maximize').getAttribute('aria-label')`), 'Restore');
        assert.equal(await evaluate(`getComputedStyle(document.querySelector('#git-maximize .git-restore-icon')).opacity`), '1');
        assert.equal(await evaluate(`getComputedStyle(document.querySelector('#git-maximize .git-maximize-icon')).opacity`), '0');
        assert.equal(await evaluate(`document.querySelector('#git-maximize .git-restore-icon').getAnimations().length`), 0);
        assert.ok(await evaluate(`document.querySelector('#git-panel').getBoundingClientRect().width === document.documentElement.clientWidth`));
        await evaluate(`document.querySelector('#git-maximize').click()`);
        assert.equal(await evaluate(`document.querySelector('#git-panel').getBoundingClientRect().width`), 480);
        const context = await evaluate(`(() => {
            const workspace = document.querySelector('.workspace');
            workspace.dataset.fixtureSelection = 'preserve-me';
            const scroll = document.querySelector('#git-changes');
            const content = document.createElement('p');
            content.textContent = 'Details '.repeat(4000);
            scroll.append(content); scroll.scrollTop = scroll.scrollHeight;
            return scroll.scrollTop;
        })()`);
        assert.ok(context > 0, 'Changes scrolls independently');
        assert.equal(await evaluate(`document.querySelector('#git-scroll').scrollTop`), 0);
        assert.ok(await evaluate(`(() => {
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
        await evaluate(`document.querySelector('#git-maximize').click()`);
        await until(`document.querySelector('#git-panel').getBoundingClientRect().width === document.documentElement.clientWidth`);
        await evaluate(`document.querySelector('#git-maximize').click()`);
        assert.ok(await evaluate(`document.querySelector('#git-changes').scrollTop > 0`),
            'Changes retains scroll context within the resized viewport');
        assert.equal(await evaluate(`document.querySelector('.workspace').dataset.fixtureSelection`), 'preserve-me');
        readError = new Error('Fixture disk unavailable');
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-status').textContent.includes('Fixture disk unavailable')`);
        assert.equal(await evaluate(`document.querySelector('#git-details').hidden`), true);
        readError = undefined;
        response = { state: 'unavailable', reason: 'missing-git', message: 'Git is not installed or is not available on PATH.' };
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-status').textContent.includes('Git is not installed')`);
        response = { state: 'available', version: 'v2', checkout: root,
            commonDirectory: path.join(root, '.git'), head: { kind: 'unborn', branch: 'topic', oid: null } };
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-head').textContent === 'topic (no commits yet)'`);
        assert.equal(await evaluate(`document.querySelector('#git-details').hidden`), false);
        assert.equal(errors.length, 2);
        const motionStarted = Promise.withResolvers();
        const motionRead = Promise.withResolvers();
        delayedRead = { started: motionStarted.resolve, result: motionRead.promise };
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await motionStarted.promise;
        assert.equal(await evaluate(`document.querySelector('#git-refresh svg').getAnimations().length`), 0);
        await evaluate(`document.documentElement.dataset.motionPreference = 'system'`);
        if (!await evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`)) {
            await until(`document.querySelector('#git-refresh svg').getAnimations().some(animation => animation.animationName === 'spin')`);
            await evaluate(`document.querySelector('#git-maximize').click()`);
            await until(`document.querySelector('#git-maximize .git-restore-icon').getAnimations().some(animation => animation.transitionProperty === 'opacity')`);
            await until(`document.querySelector('#git-panel').getBoundingClientRect().width === document.documentElement.clientWidth`);
            await evaluate(`document.querySelector('#git-maximize').click()`);
            await until(`document.querySelector('#git-panel').getBoundingClientRect().width === 480`);
        }
        motionRead.resolve(response);
        await until(`!document.querySelector('#git-refresh').disabled`);
        assert.equal(await evaluate(`document.querySelector('#git-refresh svg').getAnimations().length`), 0);
        await evaluate(`document.documentElement.dataset.motionPreference = 'reduce'`);
        await evaluate(`(() => {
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
        delayedRead = { started: started.resolve, result: delayed.promise };
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await started.promise;
        await evaluate(`document.querySelector('#git-close').click(); document.querySelector('#project-branch').click()`);
        delayed.resolve({ ...response, head: { kind: 'branch', branch: 'stale-branch', oid: 'old' } });
        await until(`window.pendingRequests === 0`);
        await until(`document.querySelector('#git-status').textContent === 'Repository ready.'`);
        assert.equal(await evaluate(`document.querySelector('#git-head').textContent`), 'topic (no commits yet)');
        assert.equal(await evaluate(`window.observedHeads.includes('stale-branch')`), false);
        await evaluate(`document.querySelector('#git-close').click()`);
        assert.equal(await evaluate(`document.querySelector('#git-panel').hidden`), true);
        assert.equal(await evaluate(`document.activeElement.id`), 'project-branch');
        assert.ok(await evaluate(`document.querySelector('#project-branch').getAttribute('aria-expanded') === 'false'
            && getComputedStyle(document.querySelector('#project-branch')).borderColor
                === getComputedStyle(document.querySelector('#project-button')).borderColor`),
        'Closing the panel clears the Git button selected style');
        await evaluate(`void Object.defineProperty(document, 'hidden', { configurable: true, value: false })`);
        const readsWhileClosed = repositoryReads;
        await new Promise(resolve => setTimeout(resolve, 3200));
        assert.equal(repositoryReads, readsWhileClosed);
        window.setSize(600, 900);
        await evaluate(`document.querySelector('#project-branch').click()`);
        await until(`document.querySelector('#git-panel').getBoundingClientRect().width === document.documentElement.clientWidth`);
        assert.equal(await evaluate(`document.querySelector('#git-maximize').hidden`), true);
        assert.equal(await evaluate(`document.querySelector('.workspace').inert`), true);
        for (const appearance of ['light', 'dark']) {
            for (const contrast of ['system', 'high']) {
                await evaluate(`document.documentElement.dataset.appearance = '${appearance}';
                    document.documentElement.dataset.contrast = '${contrast}'`);
                const ratio = await evaluate(`(() => {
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
        window.setSize(360, 800);
        await until(`document.querySelector('#git-panel').getBoundingClientRect().width === document.documentElement.clientWidth`);
        assert.equal(await evaluate(`(() => {
            const panel = document.querySelector('#git-panel').getBoundingClientRect();
            return ['git-refresh', 'git-close'].every(id => {
                const button = document.getElementById(id).getBoundingClientRect();
                return button.left >= panel.left && button.right <= panel.right;
            });
        })()`), true);
        await evaluate(`document.querySelector('#git-panel').dispatchEvent(new KeyboardEvent('keydown',
            { key: 'Escape', bubbles: true, cancelable: true }))`);
        assert.equal(await evaluate(`document.querySelector('#git-panel').hidden`), true);
        await evaluate(`document.documentElement.dataset.motionPreference = 'system';
            document.querySelector('#project-branch').click()`);
        await until(`!document.querySelector('#git-panel').hidden`);
        await evaluate(`document.querySelector('#git-close').click()`);
        await until(`document.querySelector('#git-panel').hidden`);
        console.log(`Git panel journey passed: ${desktopWindow ? 'desktop' : 'side tab'}`);
    } finally {
        window?.destroy();
        await server?.close();
        await rm(root, { recursive: true, force: true });
    }
}

app.whenReady().then(async () => {
    for (const desktop of [true, false]) await run(desktop);
}).catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => app.exit(process.exitCode ?? 0));
