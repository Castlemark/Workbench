import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { serveWorkbench } from '../src/server.mjs';

const tuple = { sdkVersion: 'fixture-sdk', runtimeVersion: 'fixture-runtime', pluginVersion: 'fixture-plugin' };
const { privateKey, publicKey } = generateKeyPairSync('ed25519');

async function harness(t, target, makeFixture = () => ({})) {
    const directory = path.resolve('.scratch', `computer-use-fixture-${randomUUID()}`);
    t.after(() => rm(directory, { recursive: true, force: true }));
    await mkdir(directory);
    const asset = Buffer.from(JSON.stringify({ kind: 'workbench-computer-use-fixture', target, ...tuple }));
    const pin = { ...tuple, target, sha256: createHash('sha256').update(asset).digest('hex'),
        publisherKey: publicKey, signature: sign(null, asset, privateKey) };
    let retrievals = 0;
    const fixture = await makeFixture({ pin, asset, directory });
    const live = await serveWorkbench(null, assert.fail, null, null, {
        computerUse: { directory, target, ...tuple, pin, retrieve: ({ signal }) => {
            retrievals++;
            return fixture.retrieve ? fixture.retrieve(signal) : asset;
        }, ...fixture.options }
    });
    t.after(() => live.close());
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    async function request(route, input, auth = token) {
        const response = await fetch(`${live.url}api/settings${route}`, {
            method: input === undefined ? 'GET' : 'POST',
            headers: { 'X-Workbench-Token': auth, ...(input === undefined ? {} : { 'Content-Type': 'application/json' }) },
            body: input === undefined ? undefined : JSON.stringify(input)
        });
        return { status: response.status, ...(await response.json()) };
    }
    return {
        live, request, retrievals: () => retrievals,
        settings: async () => (await request('')).computerUse,
        start: () => request('/computer-use/start', {}),
        answer: (requestId, decision) => request('/computer-use/respond', { requestId, decision })
    };
}

async function untilState(read, expected) {
    for (let i = 0; i < 80; i++) {
        const state = await read();
        if (state.state === expected) return state;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(`Settings did not report ${expected}`);
}

test('Settings acquires the pinned Windows x64 and macOS arm64 fixtures only after consent', async t => {
    for (const target of ['win32-x64', 'darwin-arm64']) {
        await t.test(target, async t => {
            const app = await harness(t, target);
            assert.equal((await app.settings()).state, 'available');
            const { offer } = await app.start();
            assert.match(offer.source, /fixture/i);
            assert.equal(app.retrievals(), 0);
            assert.equal((await app.answer(offer.requestId, 'decline')).status, 200);
            assert.match((await untilState(app.settings, 'available')).message, /declined/i);
            assert.equal(app.retrievals(), 0);
            const retry = (await app.start()).offer;
            assert.equal((await app.answer(offer.requestId, 'approve')).status, 404);
            assert.equal((await app.answer(retry.requestId, 'approve')).status, 200);
            assert.match((await untilState(app.settings, 'installed')).message, /not activated/i);
            assert.equal(app.retrievals(), 1);
        });
    }
});

test('Settings reports failed verification without showing installed guidance', async t => {
    for (const [failure, reason] of [
        ['integrity', /Download failed.*SHA-256/i],
        ['publisher', /Download failed.*publisher/i],
        ['compatibility', /Download failed.*incompatible/i],
        ['retrieval', /Download failed.*fixture asset is missing/i]
    ]) {
        await t.test(failure, async t => {
            const app = await harness(t, 'win32-x64', ({ pin }) => {
                if (failure === 'publisher') pin.publisherKey = generateKeyPairSync('ed25519').publicKey;
                if (failure === 'compatibility') pin.pluginVersion = 'wrong-version';
                return {
                    ...(failure === 'integrity' ? { retrieve: () => Buffer.from('tampered bytes') } : {}),
                    ...(failure === 'retrieval' ? { retrieve: () => { throw new Error('Fixture asset is missing.'); } } : {})
                };
            });
            const { offer } = await app.start();
            await app.answer(offer.requestId, 'approve');
            assert.match((await untilState(app.settings, 'available')).message, reason);
            assert.equal(app.retrievals(), 1);
        });
    }
});

test('Settings will not install without an authorized source or on an unsupported target', async t => {
    const app = await harness(t, 'win32-x64', async ({ pin, asset, directory }) => {
        // Even a valid fixture already in the expected cache cannot authorize a source.
        const cache = path.join(directory, 'computer-use-fixtures');
        await mkdir(cache);
        await writeFile(path.join(cache, `win32-x64-${pin.sha256}.json`), asset);
        return { options: { pin: undefined } };
    });
    assert.match((await app.settings()).message, /no authorized/i);
    assert.equal((await app.start()).status, 400);
    assert.equal((await app.request('/computer-use/start', {}, 'foreign')).status, 403);
    assert.equal(app.retrievals(), 0);
    const unsupported = await harness(t, 'linux-x64');
    assert.equal((await unsupported.settings()).state, 'unavailable');
    assert.equal((await unsupported.start()).status, 400);
    assert.equal(unsupported.retrievals(), 0);
});
