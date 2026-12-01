import assert from 'node:assert/strict';
import test from 'node:test';
import { createDesktopUpdateNotifications } from '../src/desktop-update-notifications.mjs';

const release = (tag_name, names, flags = {}) => ({
    tag_name, draft: false, prerelease: false, published_at: '2026-01-01T00:00:00Z',
    assets: names.map(name => ({ name, state: 'uploaded', size: 1024 })), ...flags
});

test('a failed or empty upload does not hide an older available update', async () => {
    const updates = createDesktopUpdateNotifications({
        version: '1.0.0', platform: 'win32', arch: 'x64',
        fetch: async () => Response.json([
            release('v1.3.0', [], { assets: [{ name: 'Workbench-Setup-1.3.0-win-x64.exe', state: 'starter', size: 0 }] }),
            release('v1.2.0', [], { assets: [{ name: 'Workbench-1.2.0-win-x64.zip', state: 'uploaded', size: 0 }] }),
            release('v1.1.0', ['Workbench-Setup-1.1.0-win-x64.exe'])
        ])
    });
    await updates.check();
    assert.deepEqual(updates.state(), { status: 'available', version: '1.1.0', prompt: false });
});

test('a launch check offers the newest compatible stable release without fetching packages', async () => {
    const opened = [];
    const statuses = [];
    const requests = [];
    const updates = createDesktopUpdateNotifications({
        version: '1.2.0', platform: 'linux', arch: 'x64',
        fetch: async url => {
            requests.push(url);
            return Response.json([
                release('v1.9.0', ['Workbench-1.9.0-win-x64.zip']),
                release('v1.11.0', ['Workbench-1.11.0-linux-x86_64.AppImage']),
                release('v1.3.0', ['Workbench-1.3.0-linux-x86_64.AppImage']),
                release('v2.0.0', ['Workbench-2.0.0-linux-x86_64.AppImage'], { prerelease: true })
            ]);
        },
        openExternal: async url => opened.push(url)
    });
    updates.subscribe(state => statuses.push(state.status));
    await updates.launch();
    assert.deepEqual(updates.state(), { status: 'available', version: '1.11.0', prompt: true });
    updates.dismiss();
    await updates.launch();
    assert.equal(updates.state().prompt, false);
    await updates.openRelease();
    assert.deepEqual(opened, ['https://github.com/Castlemark/Workbench/releases/tag/v1.11.0']);
    assert.deepEqual(statuses.slice(0, 2), ['checking', 'available']);
    assert.deepEqual(requests, ['https://api.github.com/repos/Castlemark/Workbench/releases?per_page=100&page=1']);
});

test('launch failures stay quiet; manual failures can be retried without opening a popup', async () => {
    let response = new Response('', { status: 503 });
    const errors = [];
    const updates = createDesktopUpdateNotifications({
        version: '1.2.0', platform: 'darwin', arch: 'arm64',
        fetch: async () => response.clone(), reportError: error => errors.push(error)
    });
    await updates.launch();
    assert.equal(updates.state().status, 'idle');
    await updates.check();
    assert.equal(updates.state().status, 'check-error');
    response = Response.json([release('v1.3.0', ['Workbench-1.3.0-mac-arm64.dmg'])]);
    await updates.check();
    assert.deepEqual(updates.state(), { status: 'available', version: '1.3.0', prompt: false });
    assert.equal(errors.length, 2);
});

test('Windows setup and portable release assets both qualify for a manual update notice', async () => {
    for (const asset of ['Workbench-Setup-1.3.0-win-x64.exe', 'Workbench-1.3.0-win-x64.zip']) {
        const updates = createDesktopUpdateNotifications({
            version: '1.2.0', platform: 'win32', arch: 'x64',
            fetch: async () => Response.json([release('v1.3.0', [asset])])
        });
        await updates.check();
        assert.equal(updates.state().version, '1.3.0');
    }
});

test('unsupported platforms or build versions never check GitHub', async () => {
    for (const [platform, arch, version] of [['darwin', 'x64', '1.0.0'], ['win32', 'x64', '1.0.0-dev']]) {
        const updates = createDesktopUpdateNotifications({
            platform, arch, version, fetch: () => assert.fail('Unexpected release check')
        });
        await updates.launch();
        await updates.check();
        assert.deepEqual(updates.state(), { status: 'unsupported' });
    }
});
