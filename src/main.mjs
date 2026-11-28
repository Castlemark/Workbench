import { app, BrowserWindow, desktopCapturer, dialog, Menu, session, shell } from 'electron';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CopilotClient } from '@github/copilot-sdk';
import { createWorkbench, WorkbenchError } from './store.mjs';
import { serveWorkbench } from './server.mjs';
import { createAgentHub } from './agent-hub.mjs';
import { createAgentBrowser } from './agent-browser.mjs';
import { createEditorPairingSetup } from './editor-bridge.mjs';
import { windowsAccessibility } from './windows-accessibility.mjs';
import { createProjects } from './projects.mjs';
import { repositoryJiraUrl } from './git.mjs';
import { createSetupActions, inspectSetup, installMattPocockSkills, requireSetup, signInToCopilot } from './setup.mjs';

const prefsFile = () => path.join(app.getPath('userData'), 'prefs.json');
const restartSideTab = process.argv.includes('--restart-side-tab');
const sideTab = restartSideTab || process.argv.includes('--side-tab');
const editorSetup = createEditorPairingSetup();
let window;
let running;

async function readPrefs() {
    try {
        const prefs = JSON.parse(await readFile(prefsFile(), 'utf8'));
        return prefs && typeof prefs === 'object' && !Array.isArray(prefs) ? prefs : {};
    } catch {
        return {};
    }
}

async function writePrefs(prefs) {
    const temporary = `${prefsFile()}.${process.pid}.tmp`;
    await mkdir(path.dirname(prefsFile()), { recursive: true });
    await writeFile(temporary, `${JSON.stringify(prefs, null, 2)}\n`);
    await rename(temporary, prefsFile());
}

const isRepository = directory => existsSync(path.join(directory, '.git'));

async function chooseRepository() {
    const options = {
        title: 'Add a project',
        properties: ['openDirectory'],
        message: 'Choose the root folder of a git repository.'
    };
    const result = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
    return result.canceled ? null : result.filePaths[0];
}

const projects = createProjects({
    prefs: { read: readPrefs, write: writePrefs },
    isRepository,
    choose: chooseRepository,
    switchTo: switchProject,
    current: () => running?.repository ?? null,
    busyCount: () => running?.hub?.busyCount() ?? 0,
    beforeOpen: async () => {
        if (!running?.repository) {
            await requireSetup(checkSetup);
        }
    }
});

async function withSetupClient(action) {
    const client = new CopilotClient({ logLevel: 'error' });
    try {
        await client.start();
        return await action(client);
    } finally {
        await client.stop();
    }
}

const checkSetup = () => withSetupClient(inspectSetup);

function reportError(error) {
    console.error('[workbench]', error);
}

async function stopRunning() {
    const current = running;
    running = undefined;
    if (current) {
        await current.cancelSignIn?.();
        await current.server.close().catch(reportError);
        await current.hub?.stop().catch(reportError);
    }
}

async function startServer() {
    const setup = createSetupActions({
        checkSetup, signIn: signInToCopilot, installSkills: () => withSetupClient(installMattPocockSkills), reportError
    });
    const server = await serveWorkbench(null, reportError, null, projects, {
        ...setup, editorSetup,
        port: restartSideTab ? 47631 : 0,
        onLastTabClosed: sideTab ? () => app.quit() : undefined
    });
    running = { server, cancelSignIn: setup.cancelSignIn };
}

let switching = false;

async function switchProject(repository) {
    if (switching) {
        throw new WorkbenchError('PROJECT_BUSY', 'A project change is already in progress. Wait for it to finish.');
    }
    switching = true;
    try {
        await (repository === null ? openHome() : openProject(repository));
    } finally {
        switching = false;
    }
}

async function openHome() {
    const { server, hub, cancelSignIn } = running;
    server.setProject(null, null);
    running = { server, cancelSignIn };
    await hub?.stop().catch(reportError);
    window?.setTitle('Workbench');
    await window?.loadURL(server.url);
}

async function openProject(repository) {
    if (!isRepository(repository)) {
        throw new Error(`The project is no longer a Git repository: ${repository}`);
    }
    const jiraBase = await repositoryJiraUrl(repository);
    const attachmentDirectory = path.join(app.getPath('userData'), 'attachments');
    const editorBridge = await editorSetup.forProject(repository);
    const hub = createAgentHub({
        repo: repository, attachmentDirectory, editorBridge,
        agentBrowser: createAgentBrowser({
            BrowserWindow, desktopCapturer, dialog, session, parent: () => window,
            desktopAccessibility: process.platform === 'win32' ? windowsAccessibility : undefined,
            blockedOrigin: new URL(running.server.url).origin
        }),
        createClient: options => new CopilotClient(options),
        preferences: {
            load: async () => (await readPrefs()).chat ?? {},
            save: async chat => writePrefs({ ...await readPrefs(), chat })
        },
        log: message => console.warn('[agent]', message)
    });
    const board = createWorkbench(
        path.join(repository, '.github', 'workbench-dashboard', 'state.json'),
        input => hub.start(input),
        {
            projectRoot: repository,
            jiraBase,
            release: sessionId => hub.release(sessionId)
        }
    );
    await board.initialize();
    const { server, hub: previousHub, cancelSignIn } = running;
    await cancelSignIn?.();
    await previousHub?.stop().catch(reportError);
    await rm(attachmentDirectory, { recursive: true, force: true });
    await projects.remember(repository);
    server.setProject(board, hub, editorBridge);
    running = { hub, server, repository, cancelSignIn };
    window?.setTitle(`Workbench \u2014 ${path.basename(repository)}`);
    await window?.loadURL(server.url);
}

async function addProject() {
    try {
        await projects.add();
    } catch (error) {
        await dialog.showMessageBox(window, { type: 'warning', message: 'Could not add the project.', detail: error.message });
    }
}

async function showFatal(error) {
    reportError(error);
    if (sideTab) {
        app.quit();
        return;
    }
    const options = { type: 'error', message: 'Workbench could not start.', detail: error.message };
    await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
    app.quit();
}

function buildMenu() {
    const isMac = process.platform === 'darwin';
    Menu.setApplicationMenu(Menu.buildFromTemplate([
        ...(isMac ? [{ role: 'appMenu' }] : []),
        {
            label: 'File',
            submenu: [
                { label: 'Add Project\u2026', accelerator: 'CmdOrCtrl+O', click: () => void addProject() },
                { label: 'Reveal Project', click: () => running?.repository && shell.openPath(running.repository) },
                { type: 'separator' },
                isMac ? { role: 'close' } : { role: 'quit' }
            ]
        },
        { role: 'editMenu' },
        { role: 'viewMenu' },
        { role: 'windowMenu' }
    ]));
}

function createWindow() {
    window = new BrowserWindow({
        width: 1440, height: 960, minWidth: 900, minHeight: 600,
        title: 'Workbench', backgroundColor: '#14121f',
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true }
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//.test(url) && !url.startsWith(new URL(window.webContents.getURL()).origin)) {
            void shell.openExternal(url);
            return { action: 'deny' };
        }
        return { action: 'allow' };
    });
    window.webContents.on('will-navigate', (event, url) => {
        const current = window.webContents.getURL();
        if (current && new URL(url).origin !== new URL(current).origin) {
            event.preventDefault();
            void shell.openExternal(url);
        }
    });
}

async function startWorkbench() {
    if (!sideTab) {
        buildMenu();
        createWindow();
    }
    const repository = await projects.startupProject();
    await startServer();
    await (repository ? switchProject(repository) : window?.loadURL(running.server.url));
    if (sideTab) {
        console.log(`Workbench: ${running.server.url}`);
    }
}

async function acquireInstance() {
    if (app.requestSingleInstanceLock({ restartSideTab })) return true;
    if (!restartSideTab) return false;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
        await delay(250);
        if (app.requestSingleInstanceLock()) return true;
    }
    return false;
}

if (await acquireInstance()) {
    app.on('second-instance', (_event, _argv, _directory, intent) => {
        if (intent?.restartSideTab === true) {
            app.quit();
            return;
        }
        if (window && !window.isDestroyed()) {
            if (window.isMinimized()) {
                window.restore();
            }
            window.focus();
        } else if (sideTab && running) {
            console.log(`Workbench is already running: ${running.server.url}`);
        }
    });
    void app.whenReady().then(startWorkbench).catch(showFatal);
} else {
    console.error(restartSideTab
        ? 'The running Workbench did not shut down. Close an older Workbench window or all its side tabs, then try the task again.'
        : 'Workbench is already running. Reuse its existing window or side-tab URL.');
    app.quit();
}

let quitting = false;
app.on('before-quit', event => {
    if (quitting || !running) {
        return;
    }
    event.preventDefault();
    quitting = true;
    void stopRunning().finally(() => app.quit());
});

app.on('window-all-closed', () => {
    if (!sideTab) {
        app.quit();
    }
});
