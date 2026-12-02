import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createAgentBrowser, localPage } from '../src/agent-browser.mjs';

const blocked = 'http://127.0.0.1:5000';
const origin = 'http://localhost:3000';
const caller = { sessionId: 'session' };
function harness({ response = 1, editable = true, hit = true } = {}) {
    let browserWindow;
    let intercept;
    const calls = [];
    class Window extends EventEmitter {
        constructor(options) {
            super();
            browserWindow = this;
            calls.push(['window', options]);
            this.webContents = Object.assign(new EventEmitter(), {
                debugger: Object.assign(new EventEmitter(), {
                    attach() {},
                    isAttached: () => true,
                    async sendCommand(...args) {
                        calls.push(args);
                        if (args[0] === 'Page.captureScreenshot') return { data: Buffer.from('browser').toString('base64') };
                        if (args[0] === 'Input.dispatchMouseEvent' && args[1].type === 'mouseMoved' && args[1].buttons === 1 && args[1].x === 7) {
                            this.emit('message', null, 'Input.dragIntercepted', { data: { items: [], dragOperationsMask: 1 } });
                        }
                    }
                }),
                setWindowOpenHandler() {},
                async loadURL(url) { calls.push(['load', url]); },
                isLoading: () => false,
                isDestroyed: () => this.isDestroyed(),
                sendInputEvent(event) { calls.push(['input', event]); },
                async insertText(text) { calls.push(['text', text]); },
                async executeJavaScriptInIsolatedWorld(_world, [{ code }]) {
                    if (code.includes('document.activeElement')) return editable;
                    return { x: 2, y: 3, width: 10, height: 12, scrollX: 0, scrollY: 100, hit };
                }
            });
        }
        isDestroyed() { return this.destroyed === true; }
        focus() {}
        destroy() { this.destroyed = true; this.emit('closed'); }
    }
    const service = createAgentBrowser({
        BrowserWindow: Window,
        blockedOrigin: blocked,
        session: {
            fromPartition: () => Object.assign(new EventEmitter(), {
                webRequest: { onBeforeRequest: handler => { intercept = handler; } },
                setPermissionCheckHandler() {}, setPermissionRequestHandler() {}
            })
        },
        parent: () => null,
        dialog: { showMessageBox: async () => ({ response }) }
    });
    const [browser] = service.tools;
    return {
        service, calls, browser: args => browser.handler(args, caller),
        window: () => browserWindow,
        request: url => new Promise(resolve => intercept({ url }, resolve))
    };
}

test('local browser rejects external, credentialed and Workbench URLs, including loopback aliases', () => {
    for (const url of ['https://example.com', 'file:///local', 'http://user@localhost:3000', blocked, 'http://localhost:5000', 'http://[::1]:5000']) {
        assert.throws(() => localPage(url, null, blocked), /approved origin/);
    }
    assert.equal(localPage(`${origin}/test`, origin, blocked).pathname, '/test');
    assert.throws(() => localPage('http://localhost:3001', origin, blocked), /approved origin/);
});

test('browser capture is gated by consent and scoped to the approved origin and session', async () => {
    const denied = harness({ response: 0 });
    assert.equal((await denied.browser({ action: 'open', url: origin })).resultType, 'denied');
    assert.equal(denied.window(), undefined);
    const allowed = harness();
    assert.equal((await allowed.browser({ action: 'screenshot' })).resultType, 'failure');
    await allowed.browser({ action: 'open', url: origin });
    assert.deepEqual(await allowed.request(`${origin}/style.css`), { cancel: false });
    assert.deepEqual(await allowed.request('http://localhost:3001/image'), { cancel: true });
    const capture = await allowed.browser({ action: 'screenshot', selector: '#element' });
    assert.deepEqual(allowed.calls.at(-1), ['Page.captureScreenshot', {
        format: 'png', fromSurface: true, captureBeyondViewport: false, clip: { x: 2, y: 103, width: 10, height: 12, scale: 1 }
    }]);
    assert.equal(capture.binaryResultsForLlm[0].mimeType, 'image/png');
    assert.equal(Buffer.from(capture.binaryResultsForLlm[0].data, 'base64').toString(), 'browser');
    allowed.service.close(caller.sessionId);
    assert.equal(allowed.window().isDestroyed(), true);
    assert.equal((await allowed.browser({ action: 'screenshot' })).resultType, 'failure');
});

test('browser actions dispatch scoped input and handle pending dialogs', async () => {
    const h = harness();
    await h.browser({ action: 'open', url: origin });
    await h.browser({ action: 'type', selector: '#input', text: 'sample' });
    assert.deepEqual(h.calls.slice(-3).map(([kind, value]) => kind === 'input' ? value.type : value), ['mouseDown', 'mouseUp', 'sample']);
    await h.browser({ action: 'drag', selector: '#source', target: '#destination' });
    assert.deepEqual(h.calls.filter(([kind]) => kind === 'Input.dispatchMouseEvent').map(([, event]) => event.type),
        ['mouseMoved', 'mousePressed', 'mouseMoved', 'mouseMoved', 'mouseReleased']);
    assert.deepEqual(h.calls.filter(([kind]) => kind === 'Input.dispatchDragEvent').map(([, event]) => event.type), ['dragEnter', 'dragOver', 'drop']);
    h.window().webContents.debugger.emit('message', null, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Continue?' });
    assert.equal((await h.browser({ action: 'screenshot' })).resultType, 'failure');
    assert.equal(await h.browser({ action: 'dialog' }), 'confirm: Continue?');
    assert.equal(await h.browser({ action: 'dialog', accept: false }), 'Dismissed the browser dialog.');
    assert.deepEqual(h.calls.at(-1), ['Page.handleJavaScriptDialog', { accept: false }]);
});

test('browser prevents input through an overlay and text insertion into an unrelated focus target', async () => {
    const covered = harness({ hit: false });
    await covered.browser({ action: 'open', url: origin });
    assert.match((await covered.browser({ action: 'click', selector: '#covered' })).textResultForLlm, /covers/);
    assert.ok(!covered.calls.some(([kind]) => kind === 'input'));
    const unfocused = harness({ editable: false });
    await unfocused.browser({ action: 'open', url: origin });
    assert.match((await unfocused.browser({ action: 'type', selector: '#input', text: 'sample' })).textResultForLlm, /did not focus/);
    assert.ok(!unfocused.calls.some(([kind]) => kind === 'text'));
});
