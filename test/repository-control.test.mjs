import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createWorkbench } from '../src/store.mjs';
import { serveWorkbench } from '../src/server.mjs';

test('repository snapshot discovers the enclosing checkout and distinguishes unborn and detached HEAD', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-git-panel-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => promisify(execFile)('git', args, { cwd: root });
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    const project = path.join(root, 'nested');
    await mkdir(project);
    const board = createWorkbench(path.join(root, 'state.json'), assert.fail, { projectRoot: project });
    const live = await serveWorkbench(board, assert.fail);
    t.after(() => live.close());
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const headers = { 'X-Workbench-Token': token };
    const read = async () => {
        const response = await fetch(new URL('api/repository', live.url), { headers });
        assert.equal(response.status, 200);
        return response.json();
    };
    const unborn = await read();
    assert.equal(unborn.state, 'available');
    assert.equal(unborn.checkout, await realpath(root));
    assert.equal(unborn.commonDirectory, await realpath(path.join(root, '.git')));
    assert.deepEqual(unborn.head, { kind: 'unborn', branch: 'main', oid: null });
    assert.equal(typeof unborn.version, 'string');
    await git('commit', '-q', '--allow-empty', '-m', 'Initial');
    const { stdout } = await git('rev-parse', 'HEAD');
    const named = await read();
    assert.deepEqual(named.head, { kind: 'branch', branch: 'main', oid: stdout.trim() });
    assert.notEqual(named.version, unborn.version);
    await git('checkout', '-q', '--detach');
    assert.deepEqual((await read()).head, { kind: 'detached', branch: null, oid: stdout.trim() });
    assert.equal((await fetch(new URL('api/repository', live.url))).status, 403);
    assert.equal((await fetch(new URL('api/repository?root=elsewhere', live.url), { headers })).status, 400);
    const linked = path.join(root, 'linked');
    await git('worktree', 'add', '-q', '-b', 'topic', linked);
    live.setProject(createWorkbench(path.join(root, 'linked-state.json'), assert.fail, { projectRoot: linked }));
    assert.equal((await fetch(new URL('api/repository', live.url), { headers })).status, 403);
    const linkedToken = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const linkedRead = async () => (await fetch(new URL('api/repository', live.url),
        { headers: { 'X-Workbench-Token': linkedToken } })).json();
    const snapshot = await linkedRead();
    assert.equal(snapshot.checkout, await realpath(linked));
    assert.equal(snapshot.commonDirectory, unborn.commonDirectory);
    assert.equal(snapshot.head.branch, 'topic');
    await writeFile(path.join(linked, 'new file.txt'), 'new');
    const changed = await linkedRead();
    assert.notEqual(changed.version, snapshot.version, 'Working-copy changes update the snapshot version');
    assert.deepEqual(changed.changes, [{ index: '?', worktree: '?', path: 'new file.txt' }]);
    assert.ok(changed.refs.some(ref => ref.name === 'refs/heads/topic' && ref.oid === stdout.trim()));
});

test('repository requests reject late results when the active project changes', async t => {
    let started;
    const reading = new Promise(resolve => { started = resolve; });
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const live = await serveWorkbench({
        getRepositorySnapshot: async () => { started(); return pending; }
    }, assert.fail);
    t.after(() => live.close());
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const response = fetch(new URL('api/repository', live.url), { headers: { 'X-Workbench-Token': token } });
    await reading;
    live.setProject({ getRepositorySnapshot: async () => ({ state: 'available', checkout: 'new-project' }) });
    release({ state: 'available', checkout: 'old-project' });
    const result = await response;
    assert.equal(result.status, 403);
    assert.match((await result.json()).error, /project has changed/i);
});

test('repository snapshots expose active Git recovery state', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-git-recovery-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => promisify(execFile)('git', args, { cwd: root });
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    await writeFile(path.join(root, 'file.txt'), 'base');
    await git('add', '.');
    await git('commit', '-qm', 'Base');
    await git('checkout', '-qb', 'topic');
    await writeFile(path.join(root, 'file.txt'), 'topic');
    await git('commit', '-qam', 'Topic');
    await git('checkout', '-q', 'main');
    await writeFile(path.join(root, 'file.txt'), 'main');
    await git('commit', '-qam', 'Main');
    await assert.rejects(git('merge', 'topic'));
    const live = await serveWorkbench(createWorkbench(path.join(root, 'state.json'), assert.fail, { projectRoot: root }), assert.fail);
    t.after(() => live.close());
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const snapshot = await (await fetch(new URL('api/repository', live.url),
        { headers: { 'X-Workbench-Token': token } })).json();
    assert.equal(snapshot.activeOperation, 'merge');
    assert.deepEqual(snapshot.changes, [{ index: 'U', worktree: 'U', path: 'file.txt' }]);
});

test('repository snapshot reports non-repositories and missing Git without pretending they are empty', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-git-unavailable-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const errors = [];
    const live = await serveWorkbench(createWorkbench(path.join(root, 'state.json'), assert.fail, { projectRoot: root }),
        error => errors.push(error));
    t.after(() => live.close());
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const read = async () => {
        const response = await fetch(new URL('api/repository', live.url), { headers: { 'X-Workbench-Token': token } });
        assert.equal(response.status, 200);
        return response.json();
    };
    assert.deepEqual(await read(), { state: 'unavailable', reason: 'not-repository',
        message: 'The selected project is not inside a Git working copy.' });
    const original = process.env.PATH;
    try {
        process.env.PATH = '';
        assert.deepEqual(await read(), { state: 'unavailable', reason: 'missing-git',
            message: 'Git is not installed or is not available on PATH.' });
    } finally {
        process.env.PATH = original;
    }
    assert.deepEqual(errors, []);
});
