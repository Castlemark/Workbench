import assert from 'node:assert/strict';
import test from 'node:test';
import { createTranscriptRenderer } from '../src/chat-transcript.mjs';

class Element extends EventTarget {
    children = [];
    dataset = {};
    isConnected = true;
    open = false;
    append(...children) { this.children.push(...children); }
    replaceChildren() { this.children.length = 0; }
    setAttribute() {}
    click() {}
}

test('Preview and Download share only in-flight media requests and can retry a failure', async t => {
    const tick = () => new Promise(resolve => setImmediate(resolve));
    const document = new EventTarget();
    document.createElement = () => new Element();
    globalThis.document = document;
    globalThis.ResizeObserver = class { observe() {} };
    t.after(() => {
        delete globalThis.document;
        delete globalThis.ResizeObserver;
    });
    t.mock.method(globalThis, 'setInterval', () => 0);
    t.mock.method(globalThis, 'setTimeout', callback => { callback(); });
    t.mock.method(URL, 'createObjectURL', () => 'blob:fixture');
    const revoke = t.mock.method(URL, 'revokeObjectURL', () => {});

    const first = Promise.withResolvers();
    const retry = Promise.withResolvers();
    const pending = [first.promise, retry.promise];
    const loadMedia = t.mock.fn(() => pending.shift() ?? retry.promise);
    const renderer = createTranscriptRenderer({ log: new Element(), loadMedia });
    const bubble = new Element();
    renderer.appendMessageAttachments(bubble, [{ id: 'media', sessionId: 'owner', name: 'notes.txt', preview: 'text' }]);
    const disclosure = bubble.children[0].children[0].children[0];
    const [download, status, preview] = disclosure.children[1].children;
    const toggle = open => {
        disclosure.open = open;
        disclosure.dispatchEvent(new Event('toggle'));
    };

    toggle(true);
    const downloadResult = download.onclick();
    await tick();
    assert.equal(loadMedia.mock.callCount(), 1);
    first.reject(new Error('Unavailable'));
    await downloadResult;
    assert.equal(status.textContent, 'Attachment is no longer available.');
    assert.equal(download.disabled, false);

    toggle(false);
    toggle(true);
    const retryResult = download.onclick();
    await tick();
    assert.equal(loadMedia.mock.callCount(), 2);
    retry.resolve(new Blob(['hello']));
    await retryResult;
    await tick();
    assert.equal(status.textContent, '');
    assert.equal(preview.children[0].textContent, 'hello');
    assert.equal(revoke.mock.callCount(), 1);
    toggle(false);
    assert.equal(preview.children.length, 0);
    await download.onclick();
    assert.equal(loadMedia.mock.callCount(), 3);
});
