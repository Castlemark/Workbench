import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { disposeRendererFixture } from './renderer-diagnostics.mjs';
import { serveWorkbench } from '../src/server.mjs';
import { workflowCatalog } from '../src/workflows.mjs';

app.on('window-all-closed', () => {});

export async function createGitPanelFixture(desktopWindow, { width = 1400, height = 900 } = {}) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-panel-renderer-'));
    const fixture = {
        root,
        response: {
            state: 'available',
            version: 'v1',
            checkout: root,
            commonDirectory: path.join(root, '.git'),
            head: { kind: 'branch', branch: 'main', oid: 'abc123' },
            refs: [],
            changes: []
        },
        readError: undefined,
        delayedRead: undefined,
        preparedAction: undefined,
        preparationGate: undefined,
        executionGate: undefined,
        completeAction: undefined,
        operationStarted: undefined,
        openedFiles: [],
        openError: undefined,
        repositoryReads: 0,
        repositoryFiles: [],
        repositoryFileVersion: undefined,
        diffIsBinary: false,
        errors: [],
        savedGitPanelOpen: false
    };
    let server, window;

    fixture.waitForOpen = async file => {
        const deadline = Date.now() + 5000;
        while (!fixture.openedFiles.includes(file) && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        if (!fixture.openedFiles.includes(file)) throw new Error(`Expected ${file} to be sent to the OS opener`);
    };
    fixture.waitForVisibility = async expected => {
        const deadline = Date.now() + 5000;
        while (fixture.savedGitPanelOpen !== expected && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        if (fixture.savedGitPanelOpen !== expected) {
            throw new Error(`Expected saved Git panel visibility to be ${expected}`);
        }
    };

    const board = {
        getProjectAttachment: async () => ({ bytes: Buffer.from('Fullscreen fixture\n'), mimeType: 'text/plain' }),
        getRepositoryHistory: async () => ({
            checkout: fixture.response.checkout,
            version: 'fixture-history',
            commits: fixture.historyCommits ?? [],
            refs: fixture.historyRefs?.() ?? fixture.response.refs,
            stashes: fixture.response.stashes ?? [],
            head: fixture.response.head,
            complete: true,
            next: null
        }),
        getRepositoryRevision: async ({ oid }) => ({
            checkout: fixture.response.checkout,
            refs: fixture.revisionRefs ?? [],
            stashes: [],
            commit: { id: oid, subject: 'Older commit', message: 'Older commit', parents: [],
                author: { name: 'Fixture', email: 'fixture@example.test', date: '2026-01-01T00:00:00Z' },
                committer: { name: 'Fixture', email: 'fixture@example.test', date: '2026-01-01T00:00:00Z' } },
            files: []
        }),
        getRepositoryFiles: async () => ({
            checkout: fixture.response.checkout,
            version: fixture.repositoryFileVersion ?? fixture.response.version,
            files: fixture.repositoryFiles
        }),
        getRepositoryContent: async input => ({ checkout: fixture.response.checkout, path: input.path, text: 'preview content\n' }),
        getRepositoryDiff: async input => ({
            checkout: fixture.response.checkout,
            path: input.path,
            side: input.side,
            text: `diff --git a/${input.path} b/${input.path}\n+changed\n${`+${'x'.repeat(1000)}\n`.repeat(100)}`,
            binary: fixture.diffIsBinary
        }),
        getRepositoryFileToOpen: async input => {
            fixture.openedFiles.push(input.path);
            return path.join(root, input.path);
        },
        saveRepositoryArchive: async (input, choose) => {
            fixture.archiveInput = input;
            const saved = Boolean(await choose('fixture.zip'));
            if (saved) await fixture.archiveWrite;
            return { saved };
        },
        getState: async () => ({
            revision: 1,
            items: [],
            workflows: workflowCatalog,
            projectWorkflows: [],
            references: {},
            currentBranch: 'main'
        }),
        prepareRepositoryAction: async input => {
            if (input.action === 'rebase-preview') return { commits: fixture.rebaseCommits };
            fixture.preparedAction = input;
            if (fixture.preparationGate) {
                fixture.preparationGate.started();
                await fixture.preparationGate.result;
                fixture.preparationGate = undefined;
            }
            return { id: 'fixture-preparation', action: input.action, target: input.target,
                ...fixture.preparedResponse };
        },
        executeRepositoryAction: async input => {
            fixture.executedAction = input;
            if (fixture.executeError) throw fixture.executeError;
            const { action, target, paths } = fixture.preparedAction;
            const indexAction = action === 'stage' || action === 'unstage';
            const operation = {
                id: `operation-${fixture.response.version}`,
                action,
                state: 'running',
                ...(target && { target }),
                ...(indexAction && { scope: paths ? 'files' : 'all', paths: paths ?? [] })
            };
            fixture.response = {
                ...fixture.response,
                operation,
                commitDraft: action === 'commit' ? fixture.preparedAction.message : fixture.response.commitDraft
            };
            fixture.completeAction = error => {
                fixture.response = {
                    ...fixture.response,
                    version: `${fixture.response.version}-next`,
                    commitDraft: action === 'commit' && !error ? '' : fixture.response.commitDraft,
                    operation: { ...operation, state: error ? 'failed' : 'succeeded', message: error ?? 'Completed.' },
                    refs: action === 'delete-branch' && !error
                        ? fixture.response.refs.filter(ref => ref.name !== target) : fixture.response.refs,
                    changes: error || !indexAction && action !== 'commit'
                        ? fixture.response.changes : action === 'commit' ? [] : fixture.response.changes.map(change =>
                        !fixture.preparedAction.paths || fixture.preparedAction.paths.includes(change.path)
                            ? action === 'stage' ? { ...change, index: 'M', worktree: ' ' }
                                : { ...change, index: ' ', worktree: 'M' } : change)
                };
            };
            fixture.operationStarted?.resolve();
            if (fixture.executionGate) {
                const gate = fixture.executionGate;
                fixture.executionGate = undefined;
                gate.started();
                await gate.result;
            }
            return operation;
        },
        getRepositorySnapshot: async () => {
            fixture.repositoryReads++;
            if (fixture.delayedRead) {
                const read = fixture.delayedRead;
                fixture.delayedRead = undefined;
                read.started();
                return read.result;
            }
            if (fixture.readError) throw fixture.readError;
            return fixture.response;
        }
    };

    try {
        server = await serveWorkbench(
            board,
            error => fixture.errors.push(error),
            undefined,
            { list: async () => ({ current: root, projects: [{ path: root, name: 'Fixture', available: true }] }) },
            {
                desktopWindow,
                openPath: async () => fixture.openError ?? '',
                chooseArchive: async () => fixture.archiveDestination,
                motionPreference: { load: async () => 'reduce' },
                checkSetup: async () => ({ ready: true, authenticated: true, missingSkills: [] })
            }
        );
        server.setProject(board, undefined, undefined, {
            load: async () => fixture.savedGitPanelOpen,
            save: async open => { fixture.savedGitPanelOpen = open; }
        });
        window = new BrowserWindow({ show: false, width, height, webPreferences: { backgroundThrottling: false } });
        fixture.window = window;
        fixture.contents = window.webContents;
        fixture.contents.on('console-message', event => {
            if (event.level === 'error') console.error(event.message);
        });
        fixture.contents.on('did-fail-load', (_event, code, description, url) => {
            console.error(`Git panel fixture failed to load ${url}: ${description} (${code})`);
        });
        fixture.server = server;
        fixture.evaluate = source => fixture.contents.executeJavaScript(source);
        fixture.until = expression => fixture.evaluate(`new Promise((resolve, reject) => {
            const deadline = Date.now() + 5000;
            const check = () => (${expression}) ? resolve() : Date.now() > deadline
                ? reject(new Error(JSON.stringify({
                    expected: ${JSON.stringify(expression)},
                    branchHidden: document.querySelector('#project-branch')?.hidden,
                    status: document.querySelector('#git-status')?.textContent,
                    error: document.querySelector('#error')?.textContent,
                    body: document.body.innerText.slice(0, 500),
                    serverErrors: ${JSON.stringify(fixture.errors.map(error => error.message))}
                }))) : setTimeout(check, 20);
            check();
        })`);
        fixture.reload = async () => {
            await window.loadURL(server.url);
            await fixture.evaluate(`void Object.defineProperty(document, 'hidden', { configurable: true, value: false })`);
            await fixture.until(`document.querySelector('#project-branch')?.hidden === false`);
        };
        fixture.openPanel = async () => {
            await fixture.until(`document.querySelector('#project-branch')?.hidden === false`);
            await fixture.evaluate(`document.querySelector('#project-branch').click()`);
            await fixture.until(`!document.querySelector('#git-panel').hidden
                && document.querySelector('#git-checkout')?.textContent === ${JSON.stringify(root)}`);
        };
        fixture.run = async (journey, release) => {
            try {
                await Promise.resolve().then(journey).finally(release);
            } catch (error) {
                await disposeRendererFixture({ window, server, root }, error);
                throw error;
            }
            await disposeRendererFixture({ window, server, root });
        };

        await fixture.reload();
        return fixture;
    } catch (error) {
        await disposeRendererFixture({ window, server, root }, error);
        throw error;
    }
}
