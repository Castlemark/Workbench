import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { eventNormalizer } from '../src/agent-events.mjs';
import { createChatMediaStore } from '../src/chat-media-store.mjs';

const image = {
    type: 'image', assetId: 'sha256:example', mimeType: 'image/png',
    data: Buffer.from('screenshot fixture').toString('base64')
};

function normalizer(store, sessionId) {
    const normalize = eventNormalizer(new Set(), {
        attachment: (item, name) => store.attachment(sessionId, item, name)
    });
    return (type, data) => normalize({ type, id: type, timestamp: '2026-01-01T00:00:00Z', data });
}

test('inline, binary asset and sent image resolve to the same media across normalization and replay', async () => {
    const store = createChatMediaStore();
    const normalize = normalizer(store, 'session');
    const { assetId, data, ...format } = image;
    const capture = result => normalize('tool.execution_complete', { success: true, toolCallId: 'capture', result }).data;
    const [inline] = capture({ contents: [{ ...format, data }] }).media;
    assert.equal(normalize('session.binary_asset', image), null);
    const [fromRef] = capture({
        contents: [{ ...format, assetId: 'missing' }],
        binaryResultsForLlm: [{ ...format, assetId }]
    }).media;
    const [sent] = normalizer(store, 'session')('user.message', {
        content: '', attachments: [{ type: 'blob', assetId, displayName: 'photo.png' }]
    }).data.attachments;
    assert.deepEqual(fromRef, inline);
    assert.deepEqual(sent, { ...inline, name: 'photo.png' });
    assert.equal((await store.read('session', sent.id)).bytes.toString('base64'), data);
    assert.ok(!JSON.stringify([inline, fromRef, sent]).includes(data));
    assert.equal(store.attachment('other', { ...format, assetId }), null);
    assert.notEqual(store.attachment('other', image).id, inline.id);
    await assert.rejects(store.read('other', inline.id), { code: 'NOT_FOUND' });
});

test('expired image aliases miss and inline bytes restore the same identity', async () => {
    const store = createChatMediaStore();
    const initial = store.attachment('session', image);
    for (let i = 0; i < 256; i++) {
        store.attachment('session', { ...image, assetId: String(i), data: Buffer.from(String(i)).toString('base64') });
    }
    const { data, ...ref } = image;
    assert.equal(store.attachment('session', ref), null);
    await assert.rejects(store.read('session', initial.id), { code: 'NOT_FOUND' });
    assert.equal(store.attachment('session', image).id, initial.id);
    assert.equal(store.attachment('session', ref).id, initial.id);
});

test('session removal invalidates only owned media and deletes only registered copies', async t => {
    const directory = await mkdtemp(path.resolve('test', '.chat-media-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const first = path.join(directory, 'owned.md');
    const other = path.join(directory, 'other.txt');
    await Promise.all([writeFile(first, '# Note'), writeFile(other, 'Other')]);
    const store = createChatMediaStore();
    store.file('one', first, 'owned.md', 'text/markdown');
    store.file('two', other, 'other.txt', 'text/plain');
    const resolve = (session, filename) => store.attachment(session, { type: 'file', path: filename });
    const owned = resolve('one', first);
    const separate = resolve('two', other);
    const inline = store.attachment('one', image);
    assert.equal(owned.preview, 'markdown');
    assert.equal(resolve('two', first), null);
    await assert.rejects(store.read('one', first), { code: 'NOT_FOUND' });
    assert.equal((await store.read('one', owned.id)).bytes.toString(), '# Note');
    await store.remove('one');
    await assert.rejects(readFile(first), { code: 'ENOENT' });
    await assert.rejects(store.read('one', owned.id), { code: 'NOT_FOUND' });
    await assert.rejects(store.read('one', inline.id), { code: 'NOT_FOUND' });
    assert.equal((await store.read('two', separate.id)).bytes.toString(), 'Other');
    store.clear();
    await assert.rejects(store.read('two', separate.id), { code: 'NOT_FOUND' });
    assert.equal(await readFile(other, 'utf8'), 'Other');
});
