import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { serveWorkbench } from '../src/server.mjs';
import { macReleaseUrl, macReleaseZip, releaseUrl, releaseZip, validSigner } from '../scripts/fixtures/computer-use-release.mjs';
import { createComputerUseFixture } from '../scripts/fixtures/computer-use-acquisition.mjs';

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
    const { release, profileClient, ...fixtureOptions } = fixture.options ?? {};
    const live = await serveWorkbench(null, assert.fail, null, null, {
        computerUse: release ? { release, profileClient } : { fixture: createComputerUseFixture({ directory, target, ...tuple, pin, retrieve: ({ signal }) => {
            retrievals++;
            return fixture.retrieve ? fixture.retrieve(signal) : asset;
        }, ...fixtureOptions }) }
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

    async function releaseHarness(t, controls = {}) {
        const calls = [];
        const inspected = [];
        const target = controls.environment?.target ?? 'win32-x64';
        let root;
        const app = await harness(t, target, ({ directory }) => {
            root = directory;
            const bytes = controls.bytes ?? (target === 'darwin-arm64' ? macReleaseZip : releaseZip);
            return { options: { pin: undefined, profileClient: controls.profileClient, release: {
                directory, target, sdkVersion: '1.0.34', runtimeVersion: '1.0.112',
                fixturePin: { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length },
                fetch: async (url, options) => {
                    calls.push(String(url));
                    assert.equal(options.redirect, 'manual');
                    return controls.fetch ? controls.fetch(String(url), options) : new Response(bytes);
                },
                signature: async file => {
                    inspected.push(path.basename(file));
                    return controls.signer ?? validSigner;
                },
                ...controls.environment
            } } };
        });
        return { ...app, calls, inspected, directory: root };
    }

    test('Settings acquires the authorized release only after consent and cannot activate it', async t => {
        const app = await releaseHarness(t);
        assert.equal((await app.settings()).state, 'available');
        let { offer } = await app.start();
        assert.equal(offer.source, releaseUrl);
        await app.answer(offer.requestId, 'decline');
        await untilState(app.settings, 'available');
        assert.deepEqual(app.calls, []);
        ({ offer } = await app.start());
        await app.answer(offer.requestId, 'approve');
        const installed = await untilState(app.settings, 'installed');
        assert.match(installed.message, /registration.*not qualified/i);
        assert.equal(installed.experiment, undefined);
        assert.equal((await app.request('/computer-use/opt-in', { enabled: true })).status, 403);
        assert.deepEqual(app.calls, [releaseUrl]);
        assert.deepEqual([...new Set(app.inspected)].sort(), ['a.exe', 'b.exe']);
    });

    test('Settings changes the signed-in profile only on explicit request and blocks managed enablement', async t => {
        let enabled = false;
        let denied = true;
        const changes = [];
        const app = await releaseHarness(t, { profileClient: async (_directory, use) => use({
            managedSettings: { resolve: async () => ({
                account: 'fixture', diagnostics: [], resolved: {
                    source: denied ? 'server' : 'none', failClosed: false,
                    ...(denied && { settings: { features: { computerUse: false } } })
                }
            }) },
            plugins: {
                list: async () => ({ plugins: [{ name: 'computer-use', version: '0.1.102', source: 'builtin', enabled }] }),
                enable: async () => { changes.push(true); enabled = true; },
                disable: async () => { changes.push(false); enabled = false; }
            }
        }) });
        const { offer } = await app.start();
        await app.answer(offer.requestId, 'approve');
        const installed = await untilState(app.settings, 'installed');
        assert.equal(installed.experiment.scope, 'profile');
        assert.equal(installed.experiment.enabled, false);
        assert.equal(installed.experiment.available, false);
        const before = app.inspected.length;
        assert.equal((await app.settings()).experiment.enabled, false);
        assert.deepEqual(app.inspected.slice(before).sort(), ['a.exe', 'b.exe']);
        assert.equal((await app.request('/computer-use/opt-in', { enabled: true })).status, 403);
        assert.deepEqual(changes, []);
        denied = false;
        assert.equal((await app.request('/computer-use/opt-in', { enabled: true })).experiment.enabled, true);
        assert.equal((await app.settings()).experiment.enabled, true);
        denied = true;
        assert.equal((await app.request('/computer-use/opt-in', { enabled: false })).experiment.enabled, false);
        assert.deepEqual(changes, [true, false]);
    });

    test('Settings fails closed when the cached release is changed without downloading again', async t => {
        const app = await releaseHarness(t);
        const { offer } = await app.start();
        await app.answer(offer.requestId, 'approve');
        await untilState(app.settings, 'installed');
        const cache = path.join(app.directory, 'computer-use-releases');
        const [version] = await readdir(cache);
        await writeFile(path.join(cache, version, 'plugin', 'a.exe'), 'changed A');
        assert.match((await untilState(app.settings, 'unavailable')).message, /does not match the pinned archive/i);
        assert.deepEqual(app.calls, [releaseUrl]);
    });

    test('Settings rejects untrusted or invalid releases without leaving staged files', async t => {
        const altered = Buffer.from(releaseZip);
        altered[40] ^= 1;
        const wrongTarget = Buffer.from(releaseZip);
        for (let offset = wrongTarget.indexOf('win32-x64'); offset !== -1; offset = wrongTarget.indexOf('win32-x64', offset + 9)) {
            wrongTarget.write('win32-arm', offset);
        }
        for (const [label, controls, reason] of [
            ['integrity', { fetch: () => new Response(altered) }, /SHA-256/],
            ['archive layout', { bytes: wrongTarget }, /Unsafe plugin archive entry/],
            ['publisher', { signer: { ...validSigner, thumbprint: 'WRONG' } }, /Authenticode publisher/],
            ['redirect', { fetch: () => Response.redirect('https://unapproved.invalid/') }, /unexpected download redirect/]
        ]) {
            await t.test(label, async t => {
                const app = await releaseHarness(t, controls);
                const { offer } = await app.start();
                await app.answer(offer.requestId, 'approve');
                const state = await untilState(app.settings, 'available');
                assert.match(state.message, /Download failed/);
                assert.match(state.message, reason);
                assert.deepEqual(app.calls, [releaseUrl]);
                assert.deepEqual(await readdir(path.join(app.directory, 'computer-use-releases')).catch(error => {
                    if (error.code === 'ENOENT') return [];
                    throw error;
                }), []);
            });
        }
    });

    test('Settings follows only the GitHub release asset redirect after approval', async t => {
        const assetUrl = 'https://release-assets.githubusercontent.com/controlled-fixture';
        const app = await releaseHarness(t, {
            fetch: url => url === releaseUrl ? Response.redirect(assetUrl) : new Response(releaseZip)
        });
        const { offer } = await app.start();
        assert.deepEqual(app.calls, []);
        await app.answer(offer.requestId, 'approve');
        await untilState(app.settings, 'installed');
        assert.deepEqual(app.calls, [releaseUrl, assetUrl]);
    });

    test('Settings acquires the macOS arm64 release only after consent and preserves executable modes', {
        skip: process.platform === 'win32' && 'Windows cannot preserve POSIX executable modes'
    }, async t => {
        let enabled = false;
        const changes = [];
        const app = await releaseHarness(t, {
            environment: { target: 'darwin-arm64' },
            profileClient: async (_directory, use) => use({
                managedSettings: { resolve: async () => ({
                    account: 'fixture', diagnostics: [], resolved: { source: 'none', failClosed: false }
                }) },
                plugins: {
                    list: async () => ({ plugins: [{ name: 'computer-use', version: '0.1.102', source: 'builtin', enabled }] }),
                    enable: async () => { changes.push(true); enabled = true; },
                    disable: async () => { changes.push(false); enabled = false; }
                }
            })
        });
        assert.equal((await app.settings()).state, 'available');
        const { offer } = await app.start();
        assert.equal(offer.source, macReleaseUrl);
        assert.equal(app.calls.length, 0);
        await app.answer(offer.requestId, 'decline');
        await untilState(app.settings, 'available');
        assert.deepEqual(app.calls, []);
        const retry = (await app.start()).offer;
        await app.answer(retry.requestId, 'approve');
        const installed = await untilState(app.settings, 'installed');
        assert.equal(installed.experiment.enabled, false);
        assert.deepEqual(app.inspected, [], 'macOS installs do not invoke Workbench signer verification');
        const cache = path.join(app.directory, 'computer-use-releases');
        const [version] = await readdir(cache);
        const helper = path.join(cache, version, 'plugin', 'computer-use-mcp');
        assert.equal((await lstat(helper)).mode & 0o777, 0o755);
        assert.equal((await app.request('/computer-use/opt-in', { enabled: true })).status, 200);
        assert.equal((await app.settings()).experiment.enabled, true);
        assert.deepEqual(changes, [true]);
        await app.request('/computer-use/opt-in', { enabled: false });
        await chmod(helper, 0o644);
        assert.match((await untilState(app.settings, 'unavailable')).message, /invalid file/i);
        assert.deepEqual(app.calls, [macReleaseUrl]);
    });

    test('Settings rejects unsupported targets and mismatched Windows SDK/runtime', async t => {
        for (const [environment, reason] of [
            [{ target: 'linux-x64' }, /no authorized/i],
            [{ runtimeVersion: 'other' }, /requires the pinned SDK and bundled runtime/]
        ]) {
            const app = await releaseHarness(t, { environment });
            const state = await app.settings();
            assert.equal(state.state, 'unavailable');
            assert.match(state.message, reason);
            assert.equal((await app.start()).status, 400);
            assert.deepEqual(app.calls, []);
        }
    });
