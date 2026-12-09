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
                text: `diff --git a/${input.path} b/${input.path}\n+changed\n`, binary: diffIsBinary }),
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
        await evaluate(`document.querySelector('#project-branch').click()`);
        await until(`document.querySelector('#git-panel')?.hidden === false`);
        await until(`document.querySelector('#git-checkout')?.textContent === ${JSON.stringify(root)}`);
        assert.equal(await evaluate(`document.activeElement.id`), 'git-heading');
        repositoryFiles = Array.from({ length: 205 }, (_, index) => ({ path: `file-${index}.txt`, kind: 'file' }));
        response = { ...response, version: 'tree-pages' };
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-files .quiet')`);
        assert.equal(await evaluate(`document.querySelectorAll('#git-files [data-git-file]').length`), 200);
        assert.ok(await evaluate(`document.querySelector('#git-files .quiet').textContent.includes('200 of 205')`));
        await evaluate(`document.querySelector('#git-files .quiet').click()`);
        assert.equal(await evaluate(`document.querySelectorAll('#git-files [data-git-file]').length`), 205);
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
        assert.ok(await evaluate(`(() => {
            const summary = document.querySelector('#git-changes-group > summary').getBoundingClientRect();
            return ['pull', 'push'].every(action => {
                const button = document.querySelector('#git-' + action);
                const box = button.getBoundingClientRect();
                return button.disabled && button.title.includes('not yet available') && button.querySelector('svg')
                    && box.top < summary.bottom && box.bottom > summary.top;
            });
        })()`), 'Unavailable push and pull icons sit beside Changes');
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
        assert.equal(await evaluate(`document.querySelector('#project-branch').getAttribute('aria-expanded')`), 'true');
        await evaluate(`document.querySelector('#git-message').value = 'Auto refresh draft';
            document.querySelector('#git-message').focus()`);
        response = { ...response, version: 'external-change', changes: [{ index: ' ', worktree: 'M', path: 'external.txt' }] };
        repositoryFiles = [{ path: 'external.txt', kind: 'file', index: ' ', worktree: 'M' }];
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-unstaged').textContent.includes('external.txt')`);
        await until(`document.querySelector('#git-files [data-git-file="external.txt"]')`);
        repositoryFiles = [{ path: 'readme.md', kind: 'file' }, ...repositoryFiles];
        response = { ...response, version: 'external-file-tree' };
        await evaluate(`document.querySelector('#git-refresh').click()`);
        await until(`document.querySelector('#git-files [data-git-file="readme.md"]')`);
        await evaluate(`document.documentElement.dataset.motionPreference = 'system'`);
        await evaluate(`document.querySelector('#git-files [data-git-file="readme.md"]').click()`);
        await until(`getComputedStyle(document.querySelector('#git-file-preview')).animationName === 'surface-reveal'`);
        await until(`document.querySelector('#git-file-open') && !document.querySelector('#git-file-open').hidden`);
        await evaluate(`document.querySelector('#git-file-open').click()`);
        await waitForOpen('readme.md');
        await until(`document.querySelector('#git-file-status').textContent.includes('Opened')`);
        assert.ok(await evaluate(`document.querySelector('#git-file-status').textContent.includes('readme.md')`));
        await evaluate(`document.documentElement.dataset.motionPreference = 'reduce'`);
        await evaluate(`document.querySelector('#git-files [data-git-file="external.txt"]').click()`);
        await until(`document.querySelector('#git-file-content').textContent.includes('preview content')`);
        assert.equal(await evaluate(`getComputedStyle(document.querySelector('#git-file-preview')).animationName`), 'none');
        await evaluate(`document.querySelector('#git-unstaged [data-git-diff="external.txt"]').click()`);
        await until(`document.querySelector('#git-file-content').textContent.includes('+changed')`);
        diffIsBinary = true;
        await evaluate(`document.querySelector('#git-unstaged [data-git-diff="external.txt"]').click()`);
        await until(`document.querySelector('#git-file-status').textContent.includes('Binary diff')`);
        diffIsBinary = false;
        assert.equal(await evaluate(`document.querySelector('#git-message').value`), 'Auto refresh draft');
        assert.equal(await evaluate(`document.activeElement.id`), 'git-message');
        await evaluate(`document.querySelector('#git-unstaged .git-file-open').focus()`);
        response = { ...response, changes: [...response.changes, { index: ' ', worktree: 'M', path: 'second.txt' }] };
        await until(`document.querySelector('#git-unstaged').textContent.includes('second.txt')`);
        assert.equal(await evaluate(`document.activeElement.getAttribute('aria-label')`),
            'Open external.txt with the default application');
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
        assert.ok(await evaluate(`['#git-push', '#git-pull'].every(selector => document.querySelector(selector).checkVisibility())`),
            'Push and pull remain beside the collapsed Changes title');
        await evaluate(`document.querySelector('#git-changes-group > summary').click()`);
        assert.equal(await evaluate(`document.querySelector('#git-message').value`), 'Draft');
        assert.equal(await evaluate(`document.querySelector('#git-message').checkVisibility()`), true);
        assert.equal(await evaluate(`document.querySelector('#git-staged-group').open`), true);
        assert.equal(await evaluate(`document.querySelector('#git-unstaged-group').open`), true);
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
        assert.ok(await evaluate(`document.querySelector('#git-unstaged').textContent.includes('Untracked')`));
        assert.ok(await evaluate(`document.querySelector('#git-unstaged').textContent.includes('Conflicted')`));
        assert.equal(await evaluate(`document.querySelector('#git-staged button[aria-label="Unstage conflict.txt"]')`), null);
        assert.equal(await evaluate(`document.querySelector('#git-staged button[aria-label="Unstage mixed.txt"] span').textContent`), '\u2212');
        assert.equal(await evaluate(`document.querySelector('#git-unstaged button[aria-label="Stage mixed.txt"] span').textContent`), '+');
        assert.ok(await evaluate(`[
            ['#git-staged-group', '#git-unstage-all', 'Unstage mixed.txt'],
            ['#git-unstaged-group', '#git-stage-all', 'Stage mixed.txt']
        ].every(([group, all, label]) => {
            const button = document.querySelector(group + ' button[aria-label="' + label + '"]');
            const allButton = document.querySelector(all);
            return Math.abs(button.getBoundingClientRect().right - allButton.getBoundingClientRect().right) < 1;
        })`), 'Per-file actions align with the right edge of their section action');
        await evaluate(`document.querySelector('#git-unstaged .git-file-open').click()`);
        await waitForOpen('mixed.txt');
        assert.deepEqual(openedFiles, ['readme.md', 'mixed.txt']);
        assert.equal(preparedAction, undefined);
        assert.ok(await evaluate(`(() => {
            const file = document.querySelector('#git-unstaged .git-file-open');
            file.focus();
            return getComputedStyle(file.parentElement).backgroundColor !== 'rgba(0, 0, 0, 0)';
        })()`), 'Changed-file rows highlight during keyboard interaction as well as hover');
        openError = 'Fixture application unavailable';
        await evaluate(`document.querySelector('#git-unstaged .git-file-open').click()`);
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
        operationStarted = Promise.withResolvers();
        await evaluate(`document.querySelector('#git-unstaged .symbol-button').click()`);
        await operationStarted.promise;
        await until(`!document.querySelector('#git-panel').hasAttribute('aria-busy') && document.querySelector('#git-stage-all').disabled`);
        await until(`document.querySelector('#git-unstaged button[aria-label="Stage mixed.txt"]').getAttribute('aria-busy') === 'true'`);
        assert.equal(await evaluate(`document.querySelector('#git-stage-all').hasAttribute('aria-busy')`), false);
        assert.equal(await evaluate(`getComputedStyle(document.querySelector('#git-unstaged button[aria-label="Stage mixed.txt"]'), '::before').animationName`), 'none');
        if (!await evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`)) {
            await evaluate(`document.documentElement.dataset.motionPreference = 'system'`);
            await until(`getComputedStyle(document.querySelector('#git-unstaged button[aria-label="Stage mixed.txt"]'), '::before').animationName === 'spin'`);
            await evaluate(`document.documentElement.dataset.motionPreference = 'reduce'`);
        }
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
            assert.equal(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(selector)}), '::before').animationName`), 'none');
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
            const active = getComputedStyle(document.querySelector('#active'));
            return Math.abs(panel.left - workspace.right - parseFloat(active.paddingRight) - 1) < 1;
        })()`), 'Git panel gutter matches the dashboard graph inset');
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
            const scroll = document.querySelector('#git-scroll');
            const content = document.createElement('p');
            content.textContent = 'Details '.repeat(4000);
            scroll.append(content); scroll.scrollTop = scroll.scrollHeight;
            return scroll.scrollTop;
        })()`);
        assert.ok(context > 0, 'Repository details must have a real scroll position to preserve');
        await evaluate(`document.querySelector('#git-maximize').click()`);
        await until(`document.querySelector('#git-panel').getBoundingClientRect().width === document.documentElement.clientWidth`);
        await evaluate(`document.querySelector('#git-maximize').click()`);
        assert.equal(await evaluate(`document.querySelector('#git-scroll').scrollTop`), context);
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
