import { app, BrowserWindow, dialog, Menu, nativeTheme, session, shell, systemPreferences } from 'electron';
import { resolveAppearance } from './appearance.mjs';
import { webUrl } from './link-target.mjs';
import { openBrowser } from './open-browser.mjs';
import { appendFile, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';
import { CopilotClient, RuntimeConnection } from '@github/copilot-sdk';
import { createWorkbench, WorkbenchError } from './store.mjs';
import { serveWorkbench } from './server.mjs';
import { createAgentHub } from './agent-hub.mjs';
import { createAgentBrowser } from './agent-browser.mjs';
import { createProjects } from './projects.mjs';
import { activateProject } from './project-activation.mjs';
import { createProjectSkillSetup } from './project-skill-setup.mjs';
import { repositoryJiraUrl } from './git.mjs';
import { createDesktopUpdateNotifications } from './desktop-update-notifications.mjs';
import { createSetupActions, inspectSetup, installMattPocockSkills, requireSetup, signInToCopilot } from './setup.mjs';
import { replaceFileAtomically } from './atomic-file.mjs';

const prefsFile = () => path.join(app.getPath('userData'), 'prefs.json');
const languagePrefsFile = () => path.join(app.getPath('userData'), 'language-adapters.json');
const restartSideTab = process.argv.includes('--restart-side-tab');
const sideTab = restartSideTab || process.argv.includes('--side-tab');
const switchToDesktop = !sideTab && process.argv.includes('--switch-to-desktop');
const dispatchBrowser = url => shell.openExternal(url);
const updates = createDesktopUpdateNotifications({
    version: app.getVersion(), platform: process.platform, arch: process.arch,
    openExternal: url => openBrowser(url, dispatchBrowser), reportError
});
let window;
let appearance = resolveAppearance();
let running;
let quitPending = false;
let readyToQuit = false;
let startup;
let diagnosticFile;
let diagnosticWrites = Promise.resolve();
const activeSessionCount = () => running?.hub?.busyCount() ?? 0;

function recordDiagnostic(event, details = {}) {
    if (!diagnosticFile) return;
    const entry = `${JSON.stringify({ time: new Date().toISOString(), event, ...details })}\n`;
    diagnosticWrites = diagnosticWrites.then(() => appendFile(diagnosticFile, entry))
        .catch(error => console.error('[workbench] Could not write desktop diagnostics:', error));
}

async function readPrefs(file = prefsFile()) {
    try {
        const prefs = JSON.parse(await readFile(file, 'utf8'));
        return prefs && typeof prefs === 'object' && !Array.isArray(prefs) ? prefs : {};
    } catch (error) {
        if (error.code === 'ENOENT') return {};
        if (!(error instanceof SyntaxError)) throw error;
        reportError(error);
        return {};
    }
}

async function writePrefs(prefs, file = prefsFile()) {
    await mkdir(path.dirname(file), { recursive: true });
    await replaceFileAtomically(file, `${JSON.stringify(prefs, null, 2)}\n`);
}

let languagePrefsWrite = Promise.resolve();
const languageAdapters = {
    load: () => readPrefs(languagePrefsFile()),
    set(key, enabled) {
        const write = languagePrefsWrite.then(async () => {
            const settings = { ...await languageAdapters.load(), [key]: enabled };
            await writePrefs(settings, languagePrefsFile());
            return settings;
        });
        languagePrefsWrite = write.catch(() => {});
        return write;
    }
};

let pendingPrefs = Promise.resolve();
function updatePrefs(update) {
    const saved = pendingPrefs.then(async () => writePrefs(update(await readPrefs())));
    pendingPrefs = saved.then(() => {}, () => {});
    return saved;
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
    prefs: { read: readPrefs, update: updatePrefs },
    isRepository,
    choose: chooseRepository,
    switchTo: switchProject,
    current: () => running?.repository ?? null,
    busyCount: activeSessionCount,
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
    recordDiagnostic('error', { name: error.name, code: error.code, message: error.message });
}

async function stopRunning() {
    const current = running;
    running = undefined;
    if (current) {
        await current.cancelSignIn?.();
        await current.server.close().catch(reportError);
        await current.dispose?.().catch(reportError);
    }
}

async function quitWorkbench(switchingToDesktop) {
    if (switchingToDesktop) await startup;
    const count = !sideTab || switchingToDesktop ? activeSessionCount() : 0;
    if (count) {
        const title = switchingToDesktop ? 'Switch to Workbench desktop?' : 'Quit Workbench?';
        const options = {
            type: 'warning',
            title,
            message: title,
            detail: `${count === 1 ? 'An active Copilot session' : `${count} active Copilot sessions`} will be interrupted. Your chat history will be saved, but the current run may not resume.`,
            buttons: ['Keep Workbench open', switchingToDesktop ? 'Switch to desktop' : 'Quit anyway'],
            defaultId: 0,
            cancelId: 0
        };
        const result = await (window && !window.isDestroyed() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
        if (result.response !== 1) return;
    }
    try {
        await stopRunning();
        if (switchingToDesktop) {
            const args = process.argv.slice(1).filter(arg => arg !== '--side-tab' && arg !== '--restart-side-tab');
            app.relaunch({ args });
        }
    } finally {
        readyToQuit = true;
        app.quit();
    }
}

function requestQuit(switchingToDesktop = false) {
    if (quitPending || readyToQuit) return;
    quitPending = true;
    void quitWorkbench(switchingToDesktop).catch(reportError).finally(() => { quitPending = false; });
}

async function computerUseRelease() {
    const release = { directory: app.getPath('userData') };
    const target = `${process.platform}-${process.arch}`;
    const runtimeTargets = {
        'win32-x64': { packageName: '@github/copilot-sdk-win32-x64/package.json', files: ['runtime.node', 'copilot-runtime.exe'] },
        'darwin-arm64': { packageName: '@github/copilot-sdk-darwin-arm64/package.json', files: ['runtime.node', 'copilot-runtime'] }
    };
    const runtimeTarget = runtimeTargets[target];
    if (!runtimeTarget || process.env.COPILOT_CLI_PATH) return release;
    try {
        const sdkEntry = import.meta.resolve('@github/copilot-sdk');
        const sdk = JSON.parse(await readFile(new URL('../package.json', sdkEntry)));
        const require = createRequire(sdkEntry);
        const runtimeManifest = require.resolve(runtimeTarget.packageName);
        const runtime = JSON.parse(await readFile(runtimeManifest));
        const prebuild = path.join(path.dirname(runtimeManifest), 'prebuilds', target);
        if (runtime.version === sdk.version && runtimeTarget.files.every(name => existsSync(path.join(prebuild, name)))) {
            return { ...release, sdkVersion: sdk.version, runtimeVersion: sdk.copilotCliVersion };
        }
    } catch { /* Missing or unrecognized bundled runtime: leave acquisition unavailable. */ }
    return release;
}

function createDesktopComputerUseClient(directory) {
    return new CopilotClient({ logLevel: 'error', connection: RuntimeConnection.forStdio(), builtinPluginDirectories: [directory] });
}

async function startServer() {
    const setup = createSetupActions({
        checkSetup, signIn: signInToCopilot, installSkills: () => withSetupClient(installMattPocockSkills), reportError
    });
    const server = await serveWorkbench(null, reportError, null, projects, {
        ...setup,
        computerUse: {
            release: await computerUseRelease(),
            createProfileClient: createDesktopComputerUseClient
        },
        updates,
        openExternal: dispatchBrowser,
        openPath: file => shell.openPath(file),
        chooseArchive: async defaultPath => {
            const options = { title: 'Save Git archive', defaultPath, filters: [{ name: 'ZIP archive', extensions: ['zip'] }] };
            const result = await (window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options));
            return result.canceled ? undefined : result.filePath;
        },
        languageAdapters,
        motionPreference: {
            load: async () => (await readPrefs()).motion,
            set: mode => updatePrefs(prefs => ({ ...prefs, motion: mode }))
        },
        appearancePreference: {
            load: async () => (await readPrefs()).appearance,
            async set(value) {
                await updatePrefs(prefs => ({ ...prefs, appearance: value }));
                appearance = value;
                syncWindowAppearance();
            }
        },
        desktopWindow: !sideTab,
        desktopZoom: sideTab ? undefined : action => {
            const contents = window.webContents;
            if (action) {
                const zoom = Math.round(contents.getZoomFactor() * 100);
                contents.setZoomFactor(action === 'reset' ? 1 : Math.max(50, Math.min(300, zoom + (action === 'in' ? 10 : -10))) / 100);
            }
            return contents.getZoomFactor();
        },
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
    const { server, dispose, cancelSignIn } = running;
    server.setProject(null, null);
    running = { server, cancelSignIn };
    await dispose?.().catch(reportError);
    window?.setTitle('Workbench');
    await window?.loadURL(server.url);
}

async function openProject(repository) {
    recordDiagnostic('project.prepare');
    const previous = running;
    const { server, cancelSignIn } = previous;
    await activateProject({
        prepare: () => prepareProject(repository, server),
        beforeCommit: async () => {
            await cancelSignIn?.();
            await projects.remember(repository);
            if (running !== previous) throw new Error('Workbench is shutting down.');
        },
        commit: ({ board, hub, dispose, workflowSelection, gitPanelVisibility }) => {
            server.setProject(board, hub, workflowSelection, gitPanelVisibility);
            running = { hub, server, repository, cancelSignIn, dispose };
        },
        reportError
    });
    recordDiagnostic('project.committed');
    const activeProject = running;
    await previous.dispose?.().catch(reportError);
    if (running !== activeProject || !activeProject) return;
    void activeProject.hub.warmClient().catch(reportError);
    recordDiagnostic('project.client-warming');
    window?.setTitle(`Workbench \u2014 ${path.basename(repository)}`);
    recordDiagnostic('window.load-requested');
    await window?.loadURL(server.url);
    recordDiagnostic('window.load-completed');
}

async function prepareProject(repository, server) {
    if (!isRepository(repository)) {
        throw new Error(`The project is no longer a Git repository: ${repository}`);
    }
    const repositoryKey = createHash('sha256').update(await realpath(repository)).digest('hex');
    const attemptFile = path.join(app.getPath('userData'), 'repository-setup', repositoryKey);
    const jiraBase = await repositoryJiraUrl(repository);
    const attachmentDirectory = path.join(app.getPath('userData'), 'attachments', randomUUID());
    const hub = createAgentHub({
        repo: repository, attachmentDirectory,
        desktopProfile: server.desktopProfile,
        isWorkflowChat: sessionId => !board.skillSetup.ownsSession(sessionId),
        submitWayfinderResult: (sessionId, result) => board.submitWayfinderResult(sessionId, result),
        submitWayfinderResearchResult: (sessionId, result) => board.submitWayfinderResearchResult(sessionId, result),
        chartWayfinderResearch: (sessionId, input) => board.chartWayfinderResearch(sessionId, input),
        interruptWayfinderResearch: (sessionId, reason) => board.interruptWayfinderResearch(sessionId, reason),
        languageAdapters: languageAdapters.load,
        roslynDirectory: path.join(app.getPath('userData'), 'roslyn'),
        dotnetScopeFile: path.join(app.getPath('userData'), 'dotnet-scopes', `${repositoryKey}.json`),
        agentBrowser: createAgentBrowser({
            BrowserWindow, dialog, session, parent: () => window,
            blockedOrigin: new URL(server.url).origin
        }),
        createClient: options => new CopilotClient(options),
        preferences: {
            load: async () => (await readPrefs()).chat ?? {},
            save: (chat, { rememberPermissionMode }) => updatePrefs(prefs => ({
                ...prefs, chat: { ...chat, permissionMode: rememberPermissionMode ? chat.permissionMode : prefs.chat?.permissionMode }
            })),
            loadDesktopDefault: async () => (await readPrefs()).desktopComputerUseDefault,
            saveDesktopDefault: enabled => updatePrefs(prefs => ({ ...prefs, desktopComputerUseDefault: enabled }))
        },
        log: message => {
            if (message.startsWith('[DEBUG-chat-delivery] ')) {
                recordDiagnostic('chat.delivery', { source: 'agent', message: message.slice('[DEBUG-chat-delivery] '.length) });
            }
            console.warn('[agent]', message);
        }
    });
    const board = createWorkbench(
        path.join(repository, '.github', 'workbench-dashboard', 'state.json'),
        input => hub.start(input),
        {
            projectRoot: repository,
            reportError,
            researchActivity: research => hub.recoverWayfinderResearch(research),
            jiraBase,
            manageWorkflowBranches: true,
            loadDeliveryMode: async () => (await readPrefs()).workflowDelivery?.[repositoryKey] ?? 'pr',
            saveDeliveryMode: mode => updatePrefs(prefs => ({
                ...prefs, workflowDelivery: { ...prefs.workflowDelivery, [repositoryKey]: mode }
            })),
            release: sessionId => hub.release(sessionId),
            watchWayfinderSession: (sessionId, listener) => hub.subscribe(sessionId, listener, { workflowChat: true }),
            findStepDelivery: checkpoint => hub.findStepDelivery(checkpoint),
            summarize: (sessionId, prompt) => hub.summarize(sessionId, prompt),
            proposeRoadmap: (sessionId, prompt) => hub.proposeRoadmap(sessionId, prompt)
        }
    );
    board.skillSetup = createProjectSkillSetup(repository, hub, attemptFile);
    const dispose = async () => {
        try {
            await board.skillSetup.settle();
            await hub.stop();
        } finally {
            await rm(attachmentDirectory, { recursive: true, force: true });
        }
    };
    try {
        await board.skillSetup.recover();
        await board.initialize();
    } catch (error) {
        await dispose().catch(reportError);
        throw error;
    }
    const workflowSelection = {
        async load() {
            await pendingPrefs;
            const id = (await readPrefs()).lastOpenWorkflow?.[repositoryKey];
            return typeof id === 'string' ? id : null;
        },
        save: workId => updatePrefs(prefs => ({
            ...prefs, lastOpenWorkflow: { ...prefs.lastOpenWorkflow, [repositoryKey]: workId }
        }))
    };
    const gitPanelVisibility = {
        async load() {
            await pendingPrefs;
            return (await readPrefs()).gitPanelOpen?.[repositoryKey] === true;
        },
        save: open => updatePrefs(prefs => ({
            ...prefs, gitPanelOpen: { ...prefs.gitPanelOpen, [repositoryKey]: open }
        })),
        async loadGraph(commonDirectory) {
            await pendingPrefs;
            const key = createHash('sha256').update(commonDirectory).digest('hex');
            return (await readPrefs()).gitHistoryDisplay?.[key];
        },
        saveGraph(commonDirectory, display) {
            const key = createHash('sha256').update(commonDirectory).digest('hex');
            return updatePrefs(prefs => ({ ...prefs, gitHistoryDisplay: { ...prefs.gitHistoryDisplay, [key]: display } }));
        }
    };
    return { board, hub, dispose, workflowSelection, gitPanelVisibility };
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
    if (window && !window.isDestroyed() && !window.isVisible()) window.show();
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

function windowColors() {
    const forced = process.platform === 'win32' && nativeTheme.inForcedColorsMode;
    const dark = appearance.appearance === 'system' ? nativeTheme.shouldUseDarkColors : appearance.appearance === 'dark';
    const high = appearance.contrast === 'high';
    const canvas = forced ? systemPreferences.getColor('window')
        : high ? (dark ? '#000000' : '#ffffff') : (dark ? '#101119' : '#f6f5fa');
    const text = forced ? systemPreferences.getColor('window-text')
        : high ? (dark ? '#ffffff' : '#141414') : (dark ? '#eeedf5' : '#242133');
    return { canvas, overlay: { color: canvas, symbolColor: text, height: 36 } };
}

function syncWindowAppearance() {
    if (!window || window.isDestroyed()) return;
    const { canvas, overlay } = windowColors();
    window.setBackgroundColor(canvas);
    if (process.platform !== 'darwin') window.setTitleBarOverlay(overlay);
}

function createWindow() {
    const icon = fileURLToPath(new URL('../assets/workbench-icon.png', import.meta.url));
    app.dock?.setIcon(icon);
    const { canvas, overlay } = windowColors();
    window = new BrowserWindow({
        show: false,
        width: 1440, height: 960, minWidth: 900, minHeight: 600,
        title: 'Workbench', backgroundColor: canvas, icon,
        titleBarStyle: 'hidden',
        titleBarOverlay: process.platform === 'darwin' ? true : overlay,
        autoHideMenuBar: true,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true, zoomFactor: 1.2 }
    });
    recordDiagnostic('window.created');
    window.once('ready-to-show', () => {
        recordDiagnostic('window.first-frame-ready');
        window.show();
    });
    for (const event of ['did-start-loading', 'dom-ready', 'did-finish-load', 'did-stop-loading']) {
        window.webContents.on(event, () => recordDiagnostic(`renderer.${event}`));
    }
    window.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
        recordDiagnostic('renderer.did-fail-load', { code, description, isMainFrame });
    });
    window.webContents.on('render-process-gone', (_event, { reason, exitCode }) => {
        recordDiagnostic('renderer.gone', { reason, exitCode });
    });
    window.webContents.on('console-message', ({ message }) => {
        if (message.startsWith('[DEBUG-chat-delivery] ')) {
            recordDiagnostic('chat.delivery', { source: 'renderer', message: message.slice('[DEBUG-chat-delivery] '.length) });
        }
    });
    for (const event of ['show', 'unresponsive', 'responsive']) {
        window.on(event, () => recordDiagnostic(`window.${event}`));
    }
    window.on('close', event => {
        if (!readyToQuit && (quitPending || activeSessionCount())) {
            event.preventDefault();
            app.quit();
        }
    });
    const sameOrigin = url => {
        const target = webUrl(url);
        return target && target.origin === webUrl(window.webContents.getURL())?.origin;
    };
    const openOutside = url => {
        if (webUrl(url)) void openBrowser(url, dispatchBrowser).catch(reportError);
    };
    window.webContents.setWindowOpenHandler(({ url }) => {
        if (sameOrigin(url)) return { action: 'allow' };
        openOutside(url);
        return { action: 'deny' };
    });
    window.webContents.on('will-navigate', (event, url) => {
        if (window.webContents.getURL() && !sameOrigin(url)) {
            event.preventDefault();
            openOutside(url);
        }
    });
}

async function startWorkbench() {
    diagnosticFile = path.join(app.getPath('userData'), 'startup-diagnostics.log');
    diagnosticWrites = writeFile(diagnosticFile, '')
        .catch(error => console.error('[workbench] Could not initialize startup diagnostics:', error));
    recordDiagnostic('startup', { pid: process.pid, electron: process.versions.electron, sideTab });
    app.on('child-process-gone', (_event, { type, reason, exitCode }) => {
        recordDiagnostic('child-process.gone', { type, reason, exitCode });
    });
    if (!sideTab) {
        appearance = resolveAppearance((await readPrefs()).appearance);
        buildMenu();
        createWindow();
        nativeTheme.on('updated', syncWindowAppearance);
    }
    const repository = await projects.startupProject();
    recordDiagnostic('startup.project-selected', { hasProject: Boolean(repository) });
    await startServer();
    recordDiagnostic('startup.server-started');
    void updates.launch();
    await (repository ? switchProject(repository) : window?.loadURL(running.server.url));
    recordDiagnostic('startup.completed');
    if (sideTab) {
        console.log(`Workbench: ${running.server.url}`);
    }
}

async function acquireInstance() {
    if (app.requestSingleInstanceLock({ restartSideTab, switchToDesktop })) return true;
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
        if (sideTab && intent?.switchToDesktop === true) {
            // Let Electron acknowledge the second instance before shutting down to relaunch.
            setImmediate(() => requestQuit(true));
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
    startup = app.whenReady().then(startWorkbench);
    void startup.catch(showFatal);
} else if (switchToDesktop) {
    console.log('Requested Workbench desktop. If active work would be interrupted, confirm the switch in Workbench.');
    app.quit();
} else {
    console.error(restartSideTab
        ? 'The running Workbench did not shut down. Close an older Workbench window or all its side tabs, then try the task again.'
        : 'Workbench is already running. Reuse its existing window or side-tab URL.');
    app.quit();
}

app.on('before-quit', event => {
    if (readyToQuit || (!running && !quitPending)) return;
    event.preventDefault();
    requestQuit();
});

app.on('window-all-closed', () => {
    if (!sideTab) {
        app.quit();
    }
});
