import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('switching from the side tab gives Electron time to acknowledge the second instance before relaunching', async () => {
    const source = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8');
    const calls = [];
    const app = Object.assign(new EventEmitter(), {
        requestSingleInstanceLock: () => true,
        whenReady: async () => {},
        relaunch: () => calls.push('relaunch'),
        quit: () => calls.push('quit')
    });
    await runInNewContext(`(async () => {
        ${source.slice(source.indexOf('async function stopRunning()'), source.indexOf('async function computerUseRelease()'))}
        ${source.slice(source.indexOf('async function acquireInstance()'))}
    })()`, {
        app, setImmediate, sideTab: true, restartSideTab: false, switchToDesktop: false,
        startup: undefined, quitPending: false, readyToQuit: false,
        running: { server: { close: async () => {} } },
        startWorkbench() {}, activeSessionCount: () => 0, reportError: assert.fail, showFatal: assert.fail,
        process: { argv: ['electron', '.', '--side-tab'] }
    });

    // Electron returns the acknowledgment when the notification callback unwinds, after its JS microtasks.
    const acknowledged = new Promise(resolve => setImmediate(() => {
        calls.push('acknowledge second instance');
        resolve();
    }));
    app.emit('second-instance', {}, [], '', { switchToDesktop: true });
    await acknowledged;
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, ['acknowledge second instance', 'relaunch', 'quit']);
});

test('desktop stays hidden until its first rendered frame is ready', async () => {
    const source = (await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8'))
        .replaceAll('import.meta.url', 'moduleUrl');
    let created;
    const diagnostics = [];
    class BrowserWindow extends EventEmitter {
        constructor(options) {
            super();
            this.options = options;
            this.shows = 0;
            this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });
            created = this;
        }
        show() { this.shows += 1; }
    }
    runInNewContext(`${source.slice(source.indexOf('function createWindow()'), source.indexOf('async function startWorkbench()'))}\ncreateWindow();`, {
        BrowserWindow, app: {}, fileURLToPath: () => 'icon.png', URL,
        moduleUrl: new URL('../src/main.mjs', import.meta.url).href,
        windowColors: () => ({ canvas: '#101119', overlay: {} }),
        recordDiagnostic: (...args) => diagnostics.push(args), process: { platform: 'win32' },
        window: undefined
    });
    assert.equal(created.options.show, false);
    assert.equal(created.shows, 0);
    created.webContents.emit('did-finish-load');
    assert.equal(created.shows, 0, 'Navigation completion is not first-paint readiness');
    created.emit('ready-to-show');
    assert.equal(created.shows, 1);
    created.webContents.emit('console-message', { message: 'Unrelated sensitive console output' });
    created.webContents.emit('console-message', { message: '[DEBUG-chat-delivery] {"stage":"received","elapsedMs":42}' });
    assert.deepEqual(diagnostics.filter(([event]) => event === 'chat.delivery')
        .map(([, data]) => ({ ...data })), [{
        source: 'renderer', message: '{"stage":"received","elapsedMs":42}'
    }], 'Only the explicitly tagged timing checkpoints are persisted');
    created.emit('ready-to-show');
    assert.equal(created.shows, 1);
});

test('startup errors reveal an unpainted desktop before showing its error dialog', async () => {
    const source = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8');
    const calls = [];
    await runInNewContext(`${source.slice(source.indexOf('async function showFatal('), source.indexOf('function buildMenu('))}\nshowFatal(new Error('Startup failed'));`, {
        sideTab: false,
        reportError() {},
        window: { isDestroyed: () => false, isVisible: () => false, show: () => calls.push('show') },
        dialog: { showMessageBox: async () => calls.push('dialog') },
        app: { quit: () => calls.push('quit') }
    });
    assert.deepEqual(calls, ['show', 'dialog', 'quit']);
});
