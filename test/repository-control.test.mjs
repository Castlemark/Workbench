import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, realpath, rename, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { createWorkbench } from '../src/store.mjs';
import { serveWorkbench } from '../src/server.mjs';

if (process.env.WORKBENCH_REPOSITORY_TEST_TRACE) {
    after(() => {
        setTimeout(() => {
            const active = process.getActiveResourcesInfo();
            const libuv = process.report.getReport().libuv
                .filter(handle => handle.is_active && handle.is_referenced)
                .map(handle => handle.type);
            process.stderr.write(`[DEBUG-repository-resources] ${JSON.stringify({ active, libuv })}\n`);
        }, 5000).unref();
    });
}

async function repositoryFixture(t, options = {}) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-git-actions-'));
    let live;
    t.after(async () => {
        try {
            await live?.close();
        } finally {
            await rm(root, { recursive: true, force: true, maxRetries: 3 });
        }
    });
    const git = async (...args) => (await promisify(execFile)('git', args, { cwd: root })).stdout.trimEnd();
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'commit.gpgsign', 'false');
    const errors = [];
    const board = createWorkbench(path.join(root, 'state.json'), assert.fail,
        { projectRoot: root, reportError: error => errors.push(error), ...options });
    live = await serveWorkbench(board, error => errors.push(error), { busyCount: () => 0 },
        undefined, { openPath: options.openPath, chooseArchive: options.chooseArchive });
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const request = async (route = 'repository', input, headers = {}) => {
        const response = await fetch(new URL(`api/${route}`, live.url), {
            headers: { 'X-Workbench-Token': token, ...(input ? { 'Content-Type': 'application/json' } : {}), ...headers },
            ...(input ? { method: 'POST', body: JSON.stringify(input) } : {})
        });
        const body = await response.json();
        assert.equal(response.status, 200, JSON.stringify(body));
        return body;
    };
    const reject = async (route, input, pattern) => {
        const response = await fetch(new URL(`api/${route}`, live.url), { method: 'POST',
            headers: { 'X-Workbench-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
        assert.ok(!response.ok, `Expected rejection from ${route}`);
        assert.match((await response.json()).error, pattern);
    };
    const act = async (action, paths, message) => {
        const snapshot = await request();
        const prepared = await request('repository/prepare', { action, version: snapshot.version,
            ...(paths ? { paths } : {}), ...(message !== undefined ? { message } : {}) });
        const running = await request('repository/execute', { preparation: prepared.id });
        if (action !== 'commit') {
            assert.equal(running.scope, paths ? 'files' : 'all');
            assert.deepEqual(running.paths, paths ?? []);
        }
        let current;
        do {
            current = await request();
            if (current.operation?.state === 'running') await new Promise(resolve => setTimeout(resolve, 10));
        } while (current.operation?.state === 'running');
        assert.equal(current.operation.id, running.id);
        assert.equal(current.operation.state, 'succeeded', JSON.stringify(current.operation));
        return current;
    };
    return { root, git, request, reject, act, live, board, token, errors };
}

async function branchResult(request, { id, confirmation }) {
    const running = await request('repository/execute', { preparation: id, confirmation });
    const deadline = Date.now() + 10000;
    let current;
    do {
        current = await request();
        if (current.operation?.id === running.id && current.operation.state !== 'running') return current;
        await new Promise(resolve => setTimeout(resolve, 30));
    } while (Date.now() < deadline);
    assert.fail('Branch operation did not finish');
}

async function traceStashBranch(root, action) {
    if (!process.env.WORKBENCH_REPOSITORY_TEST_TRACE) return action();
    const trace = path.join(root, '.git', 'workbench-stash-trace.jsonl');
    const overrides = { GIT_TRACE2_EVENT: trace, GIT_TRACE2_EVENT_NESTING: '6', GIT_TRACE2_ENV_VARS: 'GIT_OPTIONAL_LOCKS' };
    const previous = Object.entries(overrides).map(([name]) => [name, process.env[name]]);
    Object.assign(process.env, overrides);
    try {
        return await action();
    } finally {
        for (const [name, value] of previous) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        try {
            const events = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
            const sessions = new Map();
            const start = Date.parse(events[0].time);
            const timeline = [];
            for (const event of events) {
                if (!sessions.has(event.sid)) sessions.set(event.sid, sessions.size + 1);
                const details = event.event === 'cmd_name' && /^[a-z][a-z0-9-]*$/.test(event.name) ? event.name
                    : event.event === 'def_param' && event.param === 'GIT_OPTIONAL_LOCKS' && /^[01]$/.test(event.value) ? `optional-locks=${event.value}`
                    : event.event === 'error' && event.msg?.includes('index.lock') ? 'index.lock collision'
                    : event.category === 'index' && event.label === 'do_write_index' ? 'index write'
                    : event.event === 'exit' && Number.isInteger(event.code) ? event.code
                    : undefined;
                if (details !== undefined) timeline.push([Date.parse(event.time) - start, sessions.get(event.sid), event.event, details]);
            }
            console.error('[DEBUG-stash-git-trace]', JSON.stringify(timeline));
        } catch (error) {
            console.error('[DEBUG-stash-git-trace] Could not summarize the fixture trace:', error.code ?? error.name);
        }
    }
}

test('exact Git snapshots report current changes without rewriting the index', async t => {
    const { git, request, root } = await repositoryFixture(t);
    const tracked = path.join(root, 'tracked.txt');
    const index = path.join(root, '.git', 'index');
    await writeFile(tracked, 'unchanged\n');
    await git('add', 'tracked.txt');
    await git('commit', '-qm', 'Initial');
    const initial = await request();

    // Make the tracked file's cached stat data stale without changing its contents.
    const older = new Date(Date.now() - 15000);
    await utimes(tracked, older, older);
    await writeFile(path.join(root, 'new.txt'), 'new change\n');
    const before = await readFile(index);

    const current = await request();
    assert.ok(current.changes.some(change => change.path === 'new.txt' && change.worktree === '?'));
    assert.ok(!current.changes.some(change => change.path === 'tracked.txt'));
    assert.notEqual(current.version, initial.version);
    assert.ok(before.equals(await readFile(index)), 'Reading an exact snapshot rewrote the Git index');

    await promisify(execFile)('git', ['status', '--porcelain=v1'], {
        cwd: root, env: { ...process.env, GIT_OPTIONAL_LOCKS: '1' }
    });
    assert.ok(!before.equals(await readFile(index)), 'Plain git status should refresh the stale index in this fixture');
});

test('repository snapshots recover when Git config briefly cannot be read', {
    skip: process.platform !== 'win32' && 'Requires a Windows file sharing lock'
}, async t => {
    const { root, git, request, live, token } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'Initial');
    const head = await git('rev-parse', 'HEAD');
    const config = path.join(root, '.git', 'config');
    const trace = path.join(root, '.git', 'snapshot-trace.jsonl');
    const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
        $ErrorActionPreference = 'Stop'
        $handle = [IO.File]::Open($env:WORKBENCH_TEST_FILE, 'Open', 'Read', 'None')
        try { [Console]::WriteLine('locked'); $null = [Console]::ReadLine() } finally { $handle.Dispose() }
    `], { env: { ...process.env, WORKBENCH_TEST_FILE: config }, stdio: ['pipe', 'pipe', 'inherit'] });
    const closed = once(holder, 'close');
    const previousTrace = process.env.GIT_TRACE2_EVENT;
    let pending;
    try {
        assert.equal(await Promise.race([once(holder.stdout, 'data').then(([chunk]) => chunk.toString().trim()), closed]), 'locked');
        const blocked = await fetch(new URL('api/repository', live.url), { headers: { 'X-Workbench-Token': token } });
        assert.equal(blocked.status, 500);
        assert.match((await blocked.json()).error, /unable to access '\.git\/config': Permission denied/);

        process.env.GIT_TRACE2_EVENT = trace;
        pending = request().then(snapshot => ({ snapshot }), error => ({ error }));
        let sawDenied = false;
        const deadline = Date.now() + 5000;
        while (!sawDenied && Date.now() < deadline) {
            const data = await readFile(trace, 'utf8').catch(error => {
                if (error.code !== 'ENOENT') throw error;
                return '';
            });
            sawDenied = data.includes("unable to access '.git/config': Permission denied");
            if (!sawDenied) await delay(10);
        }
        assert.ok(sawDenied, 'The snapshot must attempt a Git read before the lock is released');
        holder.stdin.end();
        await closed;
        const { snapshot, error } = await pending;
        if (error) throw error;
        assert.equal(snapshot.head.oid, head);
    } finally {
        holder.stdin.end();
        await closed;
        await pending;
        if (previousTrace === undefined) delete process.env.GIT_TRACE2_EVENT;
        else process.env.GIT_TRACE2_EVENT = previousTrace;
    }
});

test('background Git snapshots share a read and never replace exact action checks', async t => {
    const { board, git, request, reject, root } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'Initial');
    const file = path.join(root, 'pending.txt');
    await writeFile(file, 'original');
    const first = board.getRepositorySnapshot({ background: true });
    assert.equal(board.getRepositorySnapshot({ background: true }), first);
    assert.deepEqual(await first, await request());
    const poll = () => request('repository', undefined, { 'X-Workbench-Refresh': 'background' });
    const displayed = await poll();
    const input = { action: 'clean-untracked', paths: ['pending.txt'], version: displayed.version };
    const prepared = await request('repository/prepare', input);

    await writeFile(file, 'modified');
    await reject('repository/prepare', input, /Repository changed/);
    await reject('repository/execute', { preparation: prepared.id, confirmation: prepared.confirmation }, /Repository changed/);
    const next = await poll();
    assert.deepEqual(next.changes, displayed.changes, 'The same-size edit does not affect the porcelain status');
    assert.notEqual(next.version, displayed.version);
    assert.equal(next.version, (await request()).version);
    assert.equal(await readFile(file, 'utf8'), 'modified');
});

test('background Dashboard skips unchanged results but detects tracker and branch edits without a revision change', async t => {
    const { git, request, root } = await repositoryFixture(t, { manageWorkflowBranches: true });
    await git('commit', '--allow-empty', '-qm', 'Initial');
    const folder = path.join(root, '.scratch', 'demo');
    const issues = path.join(folder, 'issues');
    await mkdir(issues, { recursive: true });
    await writeFile(path.join(folder, 'spec.md'), '# Spec\n\nWorkflow: feature\n');
    const ticket = path.join(issues, '1-track.md');
    await writeFile(ticket, '# Task\n\nStatus: ready\n');
    const poll = version => request('state', undefined, {
        'X-Workbench-Refresh': 'background', ...(version && { 'X-Workbench-State-Version': version })
    });
    const first = await poll();
    assert.equal(first.projectWorkflows[0].tickets[0].status, 'ready');
    assert.deepEqual(await poll(first.refreshVersion), { unchanged: true });
    assert.equal((await request('state')).projectWorkflows[0].tickets[0].status, 'ready', 'Manual refresh returns the full state');

    await writeFile(ticket, '# Task\n\nStatus: done \n');
    const updated = await poll(first.refreshVersion);
    assert.equal(updated.revision, first.revision);
    assert.equal(updated.projectWorkflows[0].tickets[0].status, 'done');
    const renamed = path.join(issues, '2-renamed.md');
    await rename(ticket, renamed);
    const moved = await poll(updated.refreshVersion);
    assert.deepEqual(moved.projectWorkflows[0].tickets.map(entry => entry.number), [2]);
    await rm(renamed);
    const removed = await poll(moved.refreshVersion);
    assert.deepEqual(removed.projectWorkflows[0].tickets, []);
    await git('branch', '-m', 'other');
    const branch = await poll(removed.refreshVersion);
    assert.equal(branch.revision, first.revision);
    assert.equal(branch.currentBranch, 'other');
    assert.deepEqual(await poll(branch.refreshVersion), { unchanged: true });
});

test('tag actions preserve annotations and require exact confirmation before deleting', async t => {
    const { git, request, reject } = await repositoryFixture(t);
    await git('config', 'tag.gpgSign', 'false');
    await git('commit', '--allow-empty', '-qm', 'release');
    const target = await git('rev-parse', 'HEAD');
    const prepare = async (action, fields) => request('repository/prepare', {
        action, version: (await request()).version, ...fields
    });
    for (const [name, message] of [['light', undefined], ['release', 'Release notes']]) {
        const result = await branchResult(request, await prepare('create-tag', { target, name, message }));
        assert.equal(result.operation.state, 'succeeded', result.operation.message);
        assert.equal(await git('cat-file', '-t', `refs/tags/${name}`), message ? 'tag' : 'commit');
        assert.equal(await git('rev-parse', `refs/tags/${name}^{commit}`), target);
    }
    assert.equal(await git('for-each-ref', '--format=%(contents:subject)', 'refs/tags/release'), 'Release notes');
    const annotated = (await request()).refs.find(ref => ref.name === 'refs/tags/release');
    assert.equal(annotated.oid, await git('rev-parse', annotated.name));
    assert.equal(annotated.peeled, target);
    const deletion = await prepare('delete-tag', { target: 'refs/tags/release' });
    assert.match(deletion.confirmation, /refs\/tags\/release/);
    await reject('repository/execute', { preparation: deletion.id }, /Confirm/);
    assert.equal((await branchResult(request, deletion)).operation.state, 'succeeded');
    assert.equal(await git('tag', '--list'), 'light');
});

test('tag pushes and remote deletion use the selected remote and reject a moved tag', async t => {
    const { root, git, request, reject } = await repositoryFixture(t);
    const bare = path.join(root, '.git', 'remote');
    await git('init', '--bare', bare);
    await git('remote', 'add', 'origin', bare);
    await git('commit', '--allow-empty', '-qm', 'release');
    await git('tag', 'release');
    const target = 'refs/tags/release';
    const prepare = async action => request('repository/prepare', {
        action, target, remotes: ['origin'], version: (await request()).version
    });

    assert.equal((await branchResult(request, await prepare('push-tag'))).operation.state, 'succeeded');
    assert.equal(await git(`--git-dir=${bare}`, 'rev-parse', target), await git('rev-parse', target));
    const deletion = await prepare('delete-remote-tag');
    assert.match(deletion.confirmation, /origin: refs\/tags\/release/);
    await git('commit', '--allow-empty', '-qm', 'another release');
    await git('push', 'origin', `+HEAD:${target}`);
    await reject('repository/execute', { preparation: deletion.id, confirmation: deletion.confirmation }, /changed/i);
    assert.equal(await git(`--git-dir=${bare}`, 'rev-parse', target), await git('rev-parse', 'HEAD'));
    const force = await request('repository/prepare', {
        action: 'push-tag', target, remotes: ['origin'], force: true, version: (await request()).version
    });
    assert.ok(force.confirmation.includes(await git('rev-parse', 'HEAD')));
    await reject('repository/execute', { preparation: force.id }, /Confirm/);
    assert.equal((await branchResult(request, force)).operation.state, 'succeeded');
    assert.equal(await git(`--git-dir=${bare}`, 'rev-parse', target), await git('rev-parse', target));
    assert.equal((await branchResult(request, await prepare('delete-remote-tag'))).operation.state, 'succeeded');
    assert.equal(await git(`--git-dir=${bare}`, 'tag', '--list'), '');
    assert.equal(await git('tag', '--list'), 'release');
    const push = await prepare('push-tag');
    assert.equal(push.confirmation, undefined);
    assert.equal((await branchResult(request, push)).operation.state, 'succeeded');
    const both = await prepare('delete-tag');
    assert.match(both.confirmation, /Also delete from:\norigin:.*\(expected: [a-f0-9]+\)/);
    assert.equal((await branchResult(request, both)).operation.state, 'succeeded');
    assert.equal(await git('tag', '--list'), '');
    assert.equal(await git(`--git-dir=${bare}`, 'tag', '--list'), '');
});

test('Add Tag creates locally by default and can push the annotated object without force', async t => {
    const { root, git, request } = await repositoryFixture(t);
    const bare = path.join(root, '.git', 'remote');
    await git('init', '--bare', bare);
    await git('remote', 'add', 'origin', bare);
    await git('config', 'tag.gpgSign', 'false');
    await git('commit', '--allow-empty', '-qm', 'release');
    const add = async (name, type, remote) => branchResult(request, await request('repository/prepare', {
        action: 'create-tag', version: (await request()).version, target: await git('rev-parse', 'HEAD'),
        name, type, remote
    }));
    assert.equal((await add('local', 'annotated')).operation.state, 'succeeded');
    assert.equal(await git('cat-file', '-t', 'refs/tags/local'), 'tag');
    assert.equal((await add('lightweight', 'lightweight')).operation.state, 'succeeded');
    assert.equal(await git('cat-file', '-t', 'refs/tags/lightweight'), 'commit');
    assert.equal(await git(`--git-dir=${bare}`, 'tag', '--list'), '');

    assert.equal((await add('release', 'annotated', 'origin')).operation.state, 'succeeded');
    const ref = 'refs/tags/release';
    const remoteTag = await git(`--git-dir=${bare}`, 'rev-parse', ref);
    assert.equal(remoteTag, await git('rev-parse', ref));
    await git('tag', '-d', 'release');
    await git('commit', '--allow-empty', '-qm', 'another release');
    const result = await add('release', 'annotated', 'origin');
    assert.equal(result.operation.state, 'failed');
    assert.match(result.operation.message, /Created refs\/tags\/release locally/);
    assert.equal(await git('rev-parse', `${ref}^{commit}`), await git('rev-parse', 'HEAD'));
    assert.equal(await git(`--git-dir=${bare}`, 'rev-parse', ref), remoteTag);
});

test('annotated tag creation honors configured SSH signing', async t => {
    const { root, git, request } = await repositoryFixture(t);
    const key = path.join(root, '.git', 'test-signing-key');
    try {
        await promisify(execFile)('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        t.skip('ssh-keygen is unavailable');
        return;
    }
    await git('config', 'gpg.format', 'ssh');
    await git('config', 'user.signingKey', key);
    await git('config', 'tag.gpgSign', 'true');
    await git('commit', '--allow-empty', '-qm', 'release');
    const target = await git('rev-parse', 'HEAD');
    const result = await branchResult(request, await request('repository/prepare', {
        action: 'create-tag', version: (await request()).version, target, name: 'signed', message: 'Signed release'
    }));
    assert.equal(result.operation.state, 'succeeded', result.operation.message);
    assert.match(await git('cat-file', 'tag', 'refs/tags/signed'), /Signed release\r?\n-----BEGIN SSH SIGNATURE-----/);
    const lightweight = await branchResult(request, await request('repository/prepare', {
        action: 'create-tag', version: (await request()).version, target, name: 'lightweight'
    }));
    assert.equal(lightweight.operation.state, 'succeeded', lightweight.operation.message);
    assert.equal(await git('cat-file', '-t', 'refs/tags/lightweight'), 'commit');
});

test('archive saves the selected revision as a ZIP without overwriting a file', async t => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'workbench-archive-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    let destination = path.join(folder, 'release.zip');
    const { root, git, request, reject } = await repositoryFixture(t, { chooseArchive: async () => destination });
    await writeFile(path.join(root, 'release.txt'), 'committed contents\n');
    await git('add', 'release.txt');
    await git('commit', '-qm', 'release');
    await git('tag', '-a', '-m', 'Release notes', 'release');
    await git('update-ref', 'refs/remotes/origin/release', 'HEAD');
    await writeFile(path.join(root, 'release.txt'), 'uncommitted contents\n');
    const input = { target: 'refs/tags/release', version: (await request()).version };
    assert.equal((await request('repository/archive', input)).saved, true);
    const bytes = await readFile(destination);
    assert.equal(bytes.readUInt32LE(0), 0x04034b50);
    assert.ok(bytes.includes(Buffer.from('release.txt')));
    const expected = await promisify(execFile)('git', ['archive', '--format=zip', 'refs/tags/release'], { cwd: root, encoding: 'buffer' });
    assert.deepEqual(bytes, expected.stdout);
    await reject('repository/archive', input, /already exists/i);
    assert.deepEqual(await readFile(destination), bytes);
    assert.equal((await request()).operation.state, 'failed');
    assert.match((await request()).operation.message, /already exists/i);
    for (const [target, file] of [['refs/heads/main', 'local.zip'], ['refs/remotes/origin/release', 'remote.zip']]) {
        destination = path.join(folder, file);
        assert.equal((await request('repository/archive', { ...input, target })).saved, true);
        assert.deepEqual(await readFile(destination), bytes);
    }
});

test('fetch into a local branch guards non-fast-forwards, confirmations and linked worktrees', async t => {
    const { root, git, request, reject } = await repositoryFixture(t);
    const bare = path.join(root, '.git', 'bare');
    await git('init', '--bare', bare);
    await git('commit', '--allow-empty', '-qm', 'initial');
    const initial = await git('rev-parse', 'HEAD');
    await git('branch', 'destination');
    await git('commit', '--allow-empty', '-qm', 'remote tip');
    const tip = await git('rev-parse', 'HEAD');
    await git('push', bare, 'HEAD:refs/heads/source');
    await git('remote', 'add', 'origin', bare);
    await git('fetch', 'origin');
    const prepare = async (force = false, destination = 'destination') => ({
        action: 'fetch-branch', version: (await request()).version, target: 'refs/remotes/origin/source',
        destination, force
    });
    const send = async force => request('repository/prepare', await prepare(force));
    await reject('repository/prepare', await prepare(false, 'main'), /checked out/i);
    const stale = await send(false);
    await git('worktree', 'add', path.join(root, '.git', 'linked'), 'destination');
    await reject('repository/execute', { preparation: stale.id }, /checked out|changed/i);
    await git('worktree', 'remove', path.join(root, '.git', 'linked'));
    assert.equal((await branchResult(request, await send(false))).operation.state, 'succeeded');
    assert.equal(await git('rev-parse', 'destination'), tip);
    await git('push', '--force', bare, `${initial}:refs/heads/source`);
    await git('fetch', 'origin');
    const normal = await branchResult(request, await send(false));
    assert.equal(normal.operation.state, 'failed');
    assert.match(normal.operation.message, /fast-forward/i);
    assert.equal(await git('rev-parse', 'destination'), tip);
    const forced = await send(true);
    assert.match(forced.confirmation, /source.*destination/);
    await reject('repository/execute', { preparation: forced.id }, /confirm/i);
    await git('--git-dir', bare, 'update-ref', 'refs/heads/source', tip);
    const moved = await branchResult(request, forced);
    assert.equal(moved.operation.state, 'failed');
    assert.match(moved.operation.message, /remote branch moved/i);
    await git('--git-dir', bare, 'update-ref', 'refs/heads/source', initial);
    const reviewed = await send(true);
    assert.equal((await branchResult(request, reviewed)).operation.state, 'succeeded');
    assert.equal(await git('rev-parse', 'destination'), initial);
    assert.equal(await git('rev-parse', 'HEAD'), tip);
});

test('checkout then pull reports partial failure and supports native merge conflict recovery', async t => {
    const { root, git, request } = await repositoryFixture(t);
    const bare = path.join(root, '.git', 'bare');
    const file = path.join(root, 'shared.txt');
    await git('init', '--bare', bare);
    await writeFile(file, 'base\n');
    await git('add', 'shared.txt');
    await git('commit', '-qm', 'initial');
    const initial = await git('rev-parse', 'HEAD');
    await git('branch', 'destination');
    await writeFile(file, 'remote\n');
    await git('commit', '-qam', 'remote edit');
    const tip = await git('rev-parse', 'HEAD');
    await git('push', bare, 'HEAD:refs/heads/source');
    await git('remote', 'add', 'origin', bare);
    await git('fetch', 'origin');
    const action = async (action, fields = {}) => branchResult(request, await request('repository/prepare',
        { action, version: (await request()).version, ...fields }));
    const target = 'refs/remotes/origin/source';
    await git('--git-dir', bare, 'update-ref', '-d', 'refs/heads/source');
    const partial = await action('pull', { target, destination: 'destination', mode: 'normal', checkout: true });
    assert.equal(partial.head.branch, 'destination');
    assert.equal(partial.head.oid, initial);
    assert.equal(partial.operation.state, 'uncertain');
    assert.match(partial.operation.message, /checked out.*destination.*could not verify/i);
    await git('push', bare, `${tip}:refs/heads/source`);
    await writeFile(file, 'local\n');
    await git('commit', '-qam', 'local edit');
    const local = await git('rev-parse', 'HEAD');
    const conflict = await action('pull', { target, destination: 'destination', mode: 'no-fast-forward' });
    assert.equal(conflict.operation.state, 'failed');
    assert.equal(conflict.activeOperation, 'merge');
    assert.deepEqual(conflict.recovery.actions, ['abort']);
    const aborted = await action('abort-operation');
    assert.equal(aborted.head.oid, local);
    assert.equal((await readFile(file, 'utf8')).trimEnd(), 'local');
    await action('pull', { target, destination: 'destination', mode: 'normal' });
    await writeFile(file, 'resolved\n');
    await git('add', 'shared.txt');
    const continued = await action('continue-operation');
    assert.equal(continued.operation.state, 'succeeded');
    assert.equal(await git('show', '-s', '--format=%P', 'HEAD'), `${local} ${tip}`);
});

test('pull preserves unrelated local edits and lets Git reject overlapping edits', async t => {
    const { root, git, request } = await repositoryFixture(t);
    const bare = path.join(root, '.git', 'bare');
    const write = (name, value) => writeFile(path.join(root, name), value);
    await git('config', 'core.autocrlf', 'false');
    await git('init', '--bare', bare);
    for (const file of ['incoming.txt', 'staged.txt', 'unstaged.txt']) await write(file, 'base\n');
    await git('add', '.');
    await git('commit', '-qm', 'initial');
    const initial = await git('rev-parse', 'HEAD');
    await git('branch', 'other');
    await write('incoming.txt', 'remote\n');
    await git('commit', '-qam', 'remote change');
    const tip = await git('rev-parse', 'HEAD');
    await git('push', bare, 'HEAD:refs/heads/source');
    await git('reset', '--keep', initial);
    await git('remote', 'add', 'origin', bare);
    await git('fetch', 'origin');
    const pull = async (destination, checkout = false) => branchResult(request, await request('repository/prepare', {
        action: 'pull', version: (await request()).version, target: 'refs/remotes/origin/source', destination, checkout
    }));
    await write('incoming.txt', 'my edit\n');
    const refused = await pull('other', true);
    assert.notEqual(refused.operation.state, 'succeeded');
    assert.match(refused.operation.message, /checked out.*local edits/i);
    assert.equal(refused.head.branch, 'other');
    assert.equal(refused.head.oid, initial);
    assert.equal(await readFile(path.join(root, 'incoming.txt'), 'utf8'), 'my edit\n');

    await write('incoming.txt', 'base\n');
    await write('staged.txt', 'staged edit\n');
    await git('add', 'staged.txt');
    await write('unstaged.txt', 'unstaged edit\n');
    const succeeded = await pull('main', true);
    assert.equal(succeeded.operation.state, 'succeeded', succeeded.operation.message);
    assert.equal(succeeded.head.oid, tip);
    assert.equal(await git('show', ':staged.txt'), 'staged edit');
    assert.equal(await git('diff', '--cached', '--name-only'), 'staged.txt');
    assert.equal(await git('diff', '--name-only'), 'unstaged.txt');
    assert.equal(await readFile(path.join(root, 'unstaged.txt'), 'utf8'), 'unstaged edit\n');
});

test('pull modes distinguish fast-forward, merge commit and staged squash', async t => {
    const { root, git, request, reject } = await repositoryFixture(t);
    const bare = path.join(root, '.git', 'bare');
    await git('init', '--bare', bare);
    await git('commit', '--allow-empty', '-qm', 'initial');
    const initial = await git('rev-parse', 'HEAD');
    await git('branch', 'merge-mode');
    await git('branch', 'squash-mode');
    await writeFile(path.join(root, 'added.txt'), 'remote addition\n');
    await git('add', 'added.txt');
    await git('commit', '-qm', 'remote edit');
    const tip = await git('rev-parse', 'HEAD');
    await git('push', bare, 'HEAD:refs/heads/source');
    await git('reset', '--keep', initial);
    await git('remote', 'add', 'origin', bare);
    await git('fetch', 'origin');
    const input = async (destination, mode, checkout = false) => ({
        action: 'pull', version: (await request()).version, target: 'refs/remotes/origin/source', destination, mode, checkout
    });
    const pull = async (...args) => branchResult(request, await request('repository/prepare', await input(...args)));
    await reject('repository/prepare', await input('merge-mode', 'normal'), /checkout explicitly/i);
    assert.equal((await pull('main', 'normal')).head.oid, tip);
    assert.equal((await pull('merge-mode', 'no-fast-forward', true)).operation.state, 'succeeded');
    assert.equal(await git('show', '-s', '--format=%P', 'HEAD'), `${initial} ${tip}`);
    const squash = await pull('squash-mode', 'squash', true);
    assert.equal(squash.operation.state, 'succeeded');
    assert.equal(squash.head.oid, initial);
    assert.equal(squash.activeOperation, null);
    assert.equal(await git('diff', '--cached', '--name-only'), 'added.txt');
});

test('explicit remote fetch respects mappings, never prunes, and rejects stale configuration', async t => {
    const { root, git, request, reject } = await repositoryFixture(t);
    const bare = path.join(root, '.git', 'bare');
    await git('init', '--bare', bare);
    await git('commit', '--allow-empty', '-qm', 'initial');
    await git('push', bare, 'HEAD:refs/heads/main', 'HEAD:refs/heads/stale');
    await git('remote', 'add', 'origin', bare);
    await git('config', '--add', 'remote.origin.fetch', '^refs/heads/main');
    const prepare = async () => request('repository/prepare', { action: 'remote-fetch', version: (await request()).version });
    const stale = await prepare();
    await git('config', 'remote.origin.prune', 'true');
    await reject('repository/execute', { preparation: stale.id }, /changed/i);
    assert.equal(await git('for-each-ref', 'refs/remotes'), '');
    const prepared = await prepare();
    assert.equal(prepared.confirmation, undefined);
    assert.equal((await branchResult(request, prepared)).operation.state, 'succeeded');
    assert.match(await git('for-each-ref', 'refs/remotes'), /origin\/stale/);
    assert.doesNotMatch(await git('for-each-ref', 'refs/remotes'), /origin\/main/);
    await git('--git-dir', bare, 'update-ref', '-d', 'refs/heads/stale');
    await git('tag', 'local-only');
    await git('config', 'fetch.pruneTags', 'true');
    assert.equal((await branchResult(request, await prepare())).operation.state, 'succeeded');
    assert.match(await git('for-each-ref', 'refs/remotes'), /origin\/stale/);
    assert.equal(await git('tag', '--list'), 'local-only');
    const { version } = await request();
    await reject('repository/prepare', { action: 'remote-fetch', version, prune: true }, /unsupported/i);
    await reject('repository/prepare', { action: 'remote-delete', version }, /supported repository action/i);
});

test('fetch all reports each result without exposing credentials in remote URLs', async t => {
    const { root, git, request } = await repositoryFixture(t);
    const bare = path.join(root, '.git', 'bare');
    const endpoint = createServer((_request, response) =>
        response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' }).end());
    await new Promise(resolve => endpoint.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => endpoint.close(resolve)));
    await git('config', 'credential.helper', '');
    await git('init', '--bare', bare);
    await git('commit', '--allow-empty', '-qm', 'initial');
    await git('push', bare, 'HEAD:refs/heads/main');
    await git('remote', 'add', 'rejected', `http://user:secret@127.0.0.1:${endpoint.address().port}/repo?token=hidden`);
    await git('remote', 'add', 'working', bare);
    const snapshot = await request();
    assert.doesNotMatch(JSON.stringify(snapshot), /secret|token=hidden/);
    const result = await branchResult(request, await request('repository/prepare',
        { action: 'remote-fetch', version: snapshot.version }));
    assert.equal(result.operation.state, 'uncertain');
    assert.match(result.operation.message, /rejected: could not complete.*working: fetched/);
    assert.doesNotMatch(result.operation.message, /secret|token=hidden|127\.0\.0\.1/);
    assert.equal(await git('rev-parse', 'refs/remotes/working/main'), await git('rev-parse', 'HEAD'));
});

test('remote fetch holds the shared repository lease across linked worktrees', { timeout: 20000 }, async t => {
    const { root, git, request, live, board } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'initial');
    const linked = path.join(root, '.git', 'linked');
    await git('worktree', 'add', '-q', '-b', 'linked', linked);
    let entered;
    let release;
    const started = new Promise(resolve => { entered = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const endpoint = createServer(async (_request, response) => {
        entered();
        await gate;
        response.writeHead(404).end();
    });
    await new Promise(resolve => endpoint.listen(0, '127.0.0.1', resolve));
    t.after(() => { release(); return new Promise(resolve => endpoint.close(resolve)); });
    await git('remote', 'add', 'blocked', `http://127.0.0.1:${endpoint.address().port}/repo`);
    const preparation = await request('repository/prepare',
        { action: 'remote-fetch', version: (await request()).version });
    await request('repository/execute', { preparation: preparation.id, confirmation: preparation.confirmation });
    try {
        await started;
        live.setProject(createWorkbench(path.join(root, '.git', 'linked-remotes.json'), assert.fail, { projectRoot: linked }));
        const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
        const send = (route, input) => fetch(new URL(`api/${route}`, live.url), {
            headers: { 'X-Workbench-Token': token, 'Content-Type': 'application/json' },
            ...(input && { method: 'POST', body: JSON.stringify(input) })
        });
        const { version } = await (await send('repository')).json();
        const next = await (await send('repository/prepare', { action: 'remote-fetch', version })).json();
        const blocked = await send('repository/execute', { preparation: next.id, confirmation: next.confirmation });
        assert.match((await blocked.json()).error, /owns this repository/i);
    } finally {
        release();
        while ((await board.getRepositorySnapshot()).operation?.state === 'running') {
            await new Promise(resolve => setTimeout(resolve, 30));
        }
    }
});

test('push publishes the selected branch and sets its upstream only when requested', async t => {
    const { root, git, request } = await repositoryFixture(t);
    const remote = path.join(root, '.git', 'bare');
    await git('init', '--bare', remote);
    await git('remote', 'add', 'origin', remote);
    await git('commit', '--allow-empty', '-qm', 'initial');
    const oid = await git('rev-parse', 'HEAD');
    const publish = await request('repository/prepare', {
        action: 'push', version: (await request()).version, target: 'refs/heads/main',
        destinations: [{ remote: 'origin', branch: 'published' }], setUpstream: true
    });
    const outcome = await branchResult(request, publish);
    assert.equal(outcome.operation.state, 'succeeded', outcome.operation.message);
    assert.equal(await git('--git-dir', remote, 'rev-parse', 'refs/heads/published'), oid);
    assert.equal(await git('rev-parse', '--symbolic-full-name', '@{upstream}'), 'refs/remotes/origin/published');
    await git('commit', '--allow-empty', '-qm', 'next');
    const push = await request('repository/prepare', {
        action: 'push', version: (await request()).version, target: 'refs/heads/main'
    });
    assert.equal((await branchResult(request, push)).operation.state, 'succeeded');
    assert.equal(await git('--git-dir', remote, 'rev-parse', 'refs/heads/published'), await git('rev-parse', 'HEAD'));
});

test('push reports partial success and rejects a force lease after the remote advances', async t => {
    const { root, git, request, reject } = await repositoryFixture(t);
    const first = path.join(root, '.git', 'first');
    const second = path.join(root, '.git', 'second');
    await git('init', '--bare', first);
    await git('init', '--bare', second);
    await git('remote', 'add', 'first', second);
    await git('config', '--add', 'remote.first.pushurl', first);
    await git('config', '--add', 'remote.first.pushurl', second);
    await git('remote', 'add', 'broken', path.join(root, '.git', 'missing'));
    await git('commit', '--allow-empty', '-qm', 'initial');
    const target = 'refs/heads/main';
    const prepare = async options => request('repository/prepare',
        { action: 'push', target, version: (await request()).version, ...options });
    const partial = await branchResult(request, await prepare({
        destinations: [{ remote: 'first', branch: 'main' }, { remote: 'broken', branch: 'main' }]
    }));
    assert.equal(partial.operation.state, 'uncertain');
    assert.match(partial.operation.message, /first\/main: pushed.*broken\/main: could not verify/);
    assert.ok(!partial.operation.message.includes(root));
    await git('branch', '--set-upstream-to=first/main');
    await git('checkout', '--orphan', 'replacement');
    await git('commit', '--allow-empty', '-qm', 'replacement');
    await git('branch', '-f', 'main', 'replacement');
    const rejected = await branchResult(request, await prepare({}));
    assert.equal(rejected.operation.state, 'failed');
    assert.match(rejected.operation.message, /rejected/);
    const force = await prepare({ force: true });
    await reject('repository/execute', { preparation: force.id }, /confirm/i);
    assert.match(force.confirmation, /Warning:.*replace remote history/);
    assert.equal((await branchResult(request, force)).operation.state, 'succeeded');
    assert.equal(await git('--git-dir', first, 'rev-parse', target), await git('rev-parse', target));
    const nextForce = await prepare({ force: true });
    // Change the configured remote's ref without updating this checkout's tracking ref.
    await git('--git-dir', first, 'update-ref', '-d', target);
    const stale = await branchResult(request, nextForce);
    assert.equal(stale.operation.state, 'failed');
    assert.match(stale.operation.message, /rejected/);
    await assert.rejects(git('--git-dir', first, 'rev-parse', '--verify', target));

    // Restore a competing tip while leaving the local tracking tip unchanged.
    const competingTip = await git('commit-tree', 'HEAD^{tree}', '-m', 'competing tip');
    await git('--git-dir', first, 'fetch', '--no-tags', root, competingTip);
    await git('--git-dir', first, 'update-ref', target, competingTip);
    const unchecked = await prepare({ force: 'without-lease' });
    assert.match(unchecked.confirmation, /without a lease.*overwrite/s);
    assert.match(unchecked.confirmation, /first: refs\/heads\/main/);
    await reject('repository/execute', { preparation: unchecked.id }, /confirm/i);
    assert.equal(await git('--git-dir', first, 'rev-parse', target), competingTip);
    const overwritten = await branchResult(request, unchecked);
    assert.equal(overwritten.operation.state, 'succeeded', overwritten.operation.message);
    assert.equal(await git('--git-dir', first, 'rev-parse', target), await git('rev-parse', target));
    assert.equal(await git('--git-dir', second, 'for-each-ref'), '');
});

test('push reports authentication failures without exposing the remote URL', async t => {
    const { git, request } = await repositoryFixture(t);
    let attempts = 0;
    const endpoint = createServer((_request, response) => {
        attempts++;
        response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' }).end();
    });
    await new Promise(resolve => endpoint.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => endpoint.close(resolve)));
    await git('config', 'credential.helper', '');
    await git('remote', 'add', 'blocked', `http://127.0.0.1:${endpoint.address().port}/private-fixture`);
    await git('commit', '--allow-empty', '-qm', 'initial');
    const prepared = await request('repository/prepare', {
        action: 'push', target: 'refs/heads/main', version: (await request()).version,
        destinations: [{ remote: 'blocked', branch: 'main' }], force: true
    });
    assert.equal(attempts, 0, 'Force preparation does not contact the remote');
    const { operation } = await branchResult(request, prepared);
    assert.ok(attempts >= 2, 'Git attempted both the push and remote reconciliation');
    assert.equal(operation.state, 'uncertain');
    assert.match(operation.message, /blocked\/main:.*credentials.*inspect it before retrying/);
    assert.doesNotMatch(JSON.stringify(operation), /private-fixture|127\.0\.0\.1/);
});

test('discard restores only selected working changes from the index and rejects stale approval', async t => {
    const { root, git, request, reject } = await repositoryFixture(t);
    const file = path.join(root, '[file].txt');
    await writeFile(file, 'original');
    await git('add', '--all');
    await git('commit', '-qm', 'initial');
    await writeFile(file, 'staged');
    await git('add', '--all');
    await writeFile(file, 'unstaged');
    await writeFile(path.join(root, 'untracked.txt'), 'keep');
    const prepare = async () => request('repository/prepare', {
        action: 'discard-worktree', version: (await request()).version, paths: ['[file].txt']
    });
    const stale = await prepare();
    assert.match(stale.confirmation, /\[file\]\.txt/);
    await reject('repository/execute', { preparation: stale.id }, /confirm/i);
    await writeFile(file, 'new edit');
    await reject('repository/execute', { preparation: stale.id, confirmation: stale.confirmation }, /changed/i);
    assert.equal(await readFile(file, 'utf8'), 'new edit');
    const result = await branchResult(request, await prepare());
    assert.equal(result.operation.state, 'succeeded', result.operation.message);
    assert.equal(await readFile(file, 'utf8'), 'staged');
    assert.equal(await git('show', ':[file].txt'), 'staged');
    assert.equal(await readFile(path.join(root, 'untracked.txt'), 'utf8'), 'keep');
});

test('pending reset and clean preserve unrelated, ignored and unselected changes', async t => {
    const { root, git, request, reject, act } = await repositoryFixture(t);
    const write = (name, text) => writeFile(path.join(root, name), text);
    const read = name => readFile(path.join(root, name), 'utf8');
    await write('.gitignore', '*.ignore\n');
    await write('tracked.txt', 'original');
    await git('add', '--all');
    await git('commit', '-qm', 'initial');
    const run = async (action, options = {}) => {
        const prepared = await request('repository/prepare', { action, version: (await request()).version, ...options });
        const result = await branchResult(request, prepared);
        assert.equal(result.operation.state, 'succeeded', result.operation.message);
        return prepared.paths;
    };
    await write('tracked.txt', 'staged');
    await git('add', '--', 'tracked.txt');
    await write('tracked.txt', 'working');
    await reject('repository/prepare', { action: 'reset-index', version: (await request()).version }, /supported repository action/i);
    await act('unstage');
    assert.equal(await git('show', ':tracked.txt'), 'original');
    assert.equal(await read('tracked.txt'), 'working');
    await write('new-staged.txt', 'added');
    await git('add', '--all');
    await write('keep.txt', 'untracked');
    await run('reset-pending');
    assert.equal(await read('tracked.txt'), 'original');
    await assert.rejects(read('new-staged.txt'), { code: 'ENOENT' });
    await mkdir(path.join(root, 'untracked'));
    await mkdir(path.join(root, 'can-remove'));
    await write('can-remove/leaf.txt', 'untracked');
    await write('untracked/[literal].txt', 'untracked');
    await write('untracked/stay.ignore', 'ignored');
    assert.deepEqual(await run('clean-untracked'), ['keep.txt']);
    assert.equal(await read('untracked/[literal].txt'), 'untracked');
    assert.deepEqual(await run('clean-untracked', { includeDirectories: true }), ['can-remove/leaf.txt', 'untracked/[literal].txt']);
    await assert.rejects(readFile(path.join(root, 'can-remove')), { code: 'ENOENT' });
    await assert.rejects(read('untracked/[literal].txt'), { code: 'ENOENT' });
    assert.equal(await read('untracked/stay.ignore'), 'ignored');
});

test('stash creation saves tracked edits and optionally includes untracked files', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await writeFile(path.join(root, 'tracked'), 'base');
    await git('add', 'tracked');
    await git('commit', '-qm', 'Base');
    await writeFile(path.join(root, 'tracked'), 'edit');
    await writeFile(path.join(root, 'new'), 'untracked');
    const save = async (message, includeUntracked) => branchResult(request, await request('repository/prepare',
        { action: 'stash-unstaged', version: (await request()).version, message, includeUntracked }));
    const first = await save('Tracked only', false);
    assert.equal(first.operation.state, 'succeeded', first.operation.message);
    assert.equal(await readFile(path.join(root, 'new'), 'utf8'), 'untracked');
    assert.equal(await git('show', 'stash@{0}:tracked'), 'edit');
    const second = await save('Include new files', true);
    assert.equal(second.operation.state, 'succeeded', second.operation.message);
    assert.match(await git('stash', 'list'), /Include new files/);
    assert.equal(await git('show', 'stash@{0}^3:new'), 'untracked');
    await assert.rejects(readFile(path.join(root, 'new')), { code: 'ENOENT' });
    const oid = second.stashes[0].oid;
    const details = await request(`repository/revision?view=annotations&oid=${oid}`);
    assert.equal(details.stashChanges.find(group => group.files.some(file => file.path === 'new')).to, await git('rev-parse', `${oid}^3`));
});

test('stash shortcuts save only the selected side, including mixed files', async t => {
    const { root, git, request } = await repositoryFixture(t);
    const write = (name, value) => writeFile(path.join(root, name), `${value}\n`);
    await write('mixed', 'base');
    await write('other-tracked', 'original');
    await git('add', 'mixed', 'other-tracked');
    await git('commit', '-qm', 'Base');
    await write('mixed', 'staged');
    await git('add', 'mixed');
    await write('mixed', 'unstaged');
    await write('new', 'untracked');
    const run = async input => branchResult(request, await request('repository/prepare',
        { version: (await request()).version, ...input }));
    const saved = await run({ action: 'stash-unstaged', message: 'Working edits', includeUntracked: true });
    assert.equal(saved.operation.state, 'succeeded', saved.operation.message);
    const { oid, name: target } = saved.stashes[0];
    assert.equal(await git('show', `${oid}^1:mixed`), 'staged');
    assert.equal(await git('show', `${oid}^2:mixed`), 'staged');
    assert.equal(await git('show', `${oid}:mixed`), 'unstaged');
    assert.equal(await git('show', `${oid}^3:new`), 'untracked');
    assert.equal(await git('show', ':mixed'), 'staged');
    assert.equal((await readFile(path.join(root, 'mixed'), 'utf8')).trim(), 'staged');
    await assert.rejects(readFile(path.join(root, 'new')), { code: 'ENOENT' });
    const applied = await run({ action: 'stash-apply', oid, target, restoreIndex: true });
    assert.equal(applied.operation.state, 'succeeded', applied.operation.message);
    assert.equal((await readFile(path.join(root, 'mixed'), 'utf8')).trim(), 'unstaged');
    await git('restore', '--worktree', 'mixed');
    await write('other-tracked', 'leave this edit');
    await write('other', 'still untracked');
    const staged = await run({ action: 'stash-staged', message: 'Index edits' });
    assert.equal(staged.operation.state, 'succeeded', staged.operation.message);
    assert.equal(await git('show', `${staged.stashes[0].oid}:mixed`), 'staged');
    assert.equal(await git('show', `${staged.stashes[0].oid}:other-tracked`), 'original');
    assert.equal(await git('show', ':mixed'), 'base');
    assert.equal((await readFile(path.join(root, 'other-tracked'), 'utf8')).trim(), 'leave this edit');
    assert.equal((await readFile(path.join(root, 'other'), 'utf8')).trim(), 'still untracked');
});

test('stash apply restores the index, conflicted pop keeps the stash, and branch from stash consumes it', async t => {
    const { root, git, request, reject } = await repositoryFixture(t);
    const write = (name, text) => writeFile(path.join(root, name), `${text}\n`);
    await write('tracked', 'base');
    await git('add', 'tracked');
    await git('commit', '-qm', 'Base');
    const base = await git('rev-parse', 'HEAD');
    await write('tracked', 'stashed');
    await git('add', 'tracked');
    await write('tracked', 'working');
    await git('stash', 'push', '-m', 'Saved edits');
    const { name: target, oid } = (await request()).stashes[0];
    const annotations = await request(`repository/revision?view=annotations&oid=${oid}`);
    assert.equal(annotations.stashChanges.find(group => group.label === 'Saved index').files[0].path, 'tracked');
    const prepare = async (action, options = {}) => request('repository/prepare',
        { action, target, oid, version: (await request()).version, ...options });
    const applied = await branchResult(request, await prepare('stash-apply', { restoreIndex: true }));
    assert.equal(applied.operation.state, 'succeeded', applied.operation.message);
    assert.equal(applied.stashes[0].oid, oid);
    assert.equal(await git('show', ':tracked'), 'stashed');
    assert.match(await readFile(path.join(root, 'tracked'), 'utf8'), /^working/);
    await git('restore', '--source=HEAD', '--staged', '--worktree', 'tracked');
    await write('tracked', 'committed conflict');
    await git('commit', '-qam', 'Conflicting edit');
    const pop = await prepare('stash-pop');
    await reject('repository/execute', { preparation: pop.id }, /confirm/i);
    const conflicted = await branchResult(request, pop);
    assert.notEqual(conflicted.operation.state, 'succeeded');
    assert.equal(conflicted.stashes[0].oid, oid);
    assert.match(conflicted.operation.message, /stash is still present/);
    assert.equal(conflicted.recovery, null);
    assert.ok(conflicted.changes.some(change => change.index === 'U'));
    await git('restore', '--source=HEAD', '--staged', '--worktree', 'tracked');
    const branched = await traceStashBranch(root, async () =>
        branchResult(request, await prepare('stash-branch', { name: 'restored' })));
    assert.equal(branched.operation.state, 'succeeded', branched.operation.message);
    assert.deepEqual(branched.stashes, []);
    assert.equal(branched.head.branch, 'restored');
    assert.equal(branched.head.oid, base);
    assert.equal(await git('show', ':tracked'), 'stashed');
});

test('stash drop rejects a shifted selector even when the stash ref tip is unchanged', async t => {
    const { root, git, request, reject } = await repositoryFixture(t);
    await writeFile(path.join(root, 'tracked'), 'base');
    await git('add', 'tracked');
    await git('commit', '-qm', 'Base');
    for (const text of ['first', 'second', 'third']) {
        await writeFile(path.join(root, 'tracked'), text);
        await git('stash', 'push', '-m', text);
    }
    const prepare = async ({ name, oid }) => request('repository/prepare',
        { action: 'stash-drop', target: name, oid, version: (await request()).version });
    const { stashes } = await request();
    const stale = await prepare(stashes[1]);
    await git('stash', 'drop', 'stash@{1}');
    await reject('repository/execute', { preparation: stale.id, confirmation: stale.confirmation }, /changed/i);
    const dropped = await branchResult(request, await prepare((await request()).stashes[1]));
    assert.equal(dropped.operation.state, 'succeeded', dropped.operation.message);
    assert.deepEqual(dropped.stashes.map(stash => stash.oid), [stashes[0].oid]);
});

test('stash branch reports a partial restore and keeps the saved entry', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'Base');
    const file = path.join(root, 'untracked');
    await writeFile(file, 'saved');
    await git('stash', 'push', '-u', '-m', 'Untracked');
    await writeFile(file, 'keep me');
    const { version, stashes: [{ name, oid }] } = await request();
    const partial = await branchResult(request, await request('repository/prepare',
        { version, action: 'stash-branch', target: name, oid, name: 'partial' }));
    assert.equal(partial.operation.state, 'uncertain');
    assert.match(partial.operation.message, /stash is still present/);
    assert.equal(partial.head.branch, 'partial');
    assert.equal(partial.stashes[0].oid, oid);
    assert.equal(await readFile(file, 'utf8'), 'keep me');
});

test('branch actions create and check out a branch from a selected commit', async t => {
    const { git, request } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'Initial');
    const target = await git('rev-parse', 'HEAD');
    await git('commit', '--allow-empty', '-qm', 'Later');
    const { version } = await request();
    const prepared = await request('repository/prepare', {
        action: 'create-branch', version, target, name: 'feature/older', checkout: true
    });
    const current = await branchResult(request, prepared);
    assert.equal(current.operation.state, 'succeeded', current.operation.message);
    assert.equal(await git('symbolic-ref', '--short', 'HEAD'), 'feature/older');
    assert.equal(await git('rev-parse', 'HEAD'), target);
});

test('graph reset requires exact confirmation and preserves the index in soft mode', async t => {
    const { root, git, request, reject } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'Base');
    const oid = await git('rev-parse', 'HEAD');
    await writeFile(path.join(root, 'added.txt'), 'added\n');
    await git('add', 'added.txt');
    await git('commit', '-qm', 'Add file');
    const { version } = await request();
    const prepared = await request('repository/prepare', { action: 'reset-history', version, target: oid, oid, mode: 'soft' });
    await reject('repository/execute', { preparation: prepared.id }, /confirm/i);
    const after = await branchResult(request, prepared);
    assert.equal(after.operation.state, 'succeeded', after.operation.message);
    assert.equal(after.head.oid, oid);
    assert.equal(await git('show', ':added.txt'), 'added');
    const tip = await git('rev-parse', 'ORIG_HEAD');
    const reset = async (target, mode) => request('repository/prepare', {
        action: 'reset-history', version: (await request()).version, target, oid: target, mode
    });
    await branchResult(request, await reset(oid, 'mixed'));
    assert.equal(await git('ls-files', 'added.txt'), '');
    assert.equal(await readFile(path.join(root, 'added.txt'), 'utf8'), 'added\n');
    await reject('repository/prepare', { action: 'reset-history', version: (await request()).version,
        target: tip, oid: tip, mode: 'hard' }, /overwrite an untracked/);
    await branchResult(request, await reset(tip, 'soft'));
    await git('add', 'added.txt');
    await writeFile(path.join(root, 'added.txt'), 'dirty');
    const hard = await reset(oid, 'hard');
    await writeFile(path.join(root, 'added.txt'), 'newer');
    await reject('repository/execute', { preparation: hard.id, confirmation: hard.confirmation }, /changed/i);
    const clean = await branchResult(request, await reset(oid, 'hard'));
    assert.equal(clean.operation.state, 'succeeded', clean.operation.message);
    await assert.rejects(readFile(path.join(root, 'added.txt')), { code: 'ENOENT' });
});

test('graph rebase exposes native conflict recovery in a fresh snapshot', async t => {
    const { root, git, request, act } = await repositoryFixture(t);
    await git('config', 'core.autocrlf', 'false');
    const commit = async text => {
        await writeFile(path.join(root, 'shared.txt'), text);
        await git('add', 'shared.txt');
        await git('commit', '--date=2001-01-01T00:00:00Z', '-qm', text);
        return git('rev-parse', 'HEAD');
    };
    await commit('base');
    await git('switch', '-qc', 'topic');
    await commit('topic');
    await git('switch', '-q', 'main');
    const oid = await commit('main');
    await git('switch', '-q', 'topic');
    const run = async input => branchResult(request, await request('repository/prepare', { ...input, version: (await request()).version }));
    const stopped = await run({ action: 'rebase', target: 'refs/heads/main', oid, ignoreDate: true });
    assert.equal(stopped.activeOperation, 'rebase');
    assert.notEqual(stopped.operation.state, 'succeeded');
    const reopened = await serveWorkbench(createWorkbench(path.join(root, 'reopened.json'), assert.fail, { projectRoot: root }),
        assert.fail, { busyCount: () => 0 });
    t.after(() => reopened.close());
    const token = (await (await fetch(reopened.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const response = await fetch(new URL('api/repository', reopened.url), { headers: { 'X-Workbench-Token': token } });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).recovery.actions, ['abort', 'skip']);
    const original = await git('rev-parse', 'refs/heads/topic');
    const aborted = await run({ action: 'abort-operation' });
    assert.equal(aborted.operation.state, 'succeeded', aborted.operation.message);
    assert.equal(aborted.activeOperation, null);
    assert.equal(await git('rev-parse', 'HEAD'), original);
    await run({ action: 'rebase', target: oid, oid, ignoreDate: true });
    await writeFile(path.join(root, 'shared.txt'), 'resolved');
    await act('stage', ['shared.txt']);
    const continued = await run({ action: 'continue-operation' });
    assert.equal(continued.operation.state, 'succeeded', continued.operation.message);
    assert.equal(continued.activeOperation, null);
    assert.equal(await git('rev-parse', 'HEAD^'), oid);
    assert.doesNotMatch(await git('log', '-1', '--format=%aI'), /^2001-/);
});

test('graph interactive rebase reorders and rewords, then drops a selected commit', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'Base');
    const base = await git('rev-parse', 'HEAD');
    const add = async name => {
        await writeFile(path.join(root, name), name);
        await git('add', name);
        await git('commit', '-qm', name);
        return git('rev-parse', 'HEAD');
    };
    const first = await add('first');
    const second = await add('second');
    const prepare = input => request().then(({ version }) => request('repository/prepare', { ...input, version }));
    const { commits } = await prepare({ action: 'rebase-preview', target: base, oid: base });
    assert.deepEqual(commits.map(commit => commit.oid), [first, second]);
    const rewritten = await branchResult(request, await prepare({ action: 'rebase', target: base, oid: base, steps: [
        { oid: second, operation: 'pick' }, { oid: first, operation: 'reword', message: 'New title\n\nMessage body' }
    ] }));
    assert.equal(rewritten.operation.state, 'succeeded', rewritten.operation.message);
    assert.equal(await git('log', '--format=%s', `${base}..HEAD`), 'New title\nsecond');
    const oid = await git('rev-parse', 'HEAD^');
    const dropped = await branchResult(request, await prepare({ action: 'drop-commit', target: oid, oid }));
    assert.equal(dropped.operation.state, 'succeeded', dropped.operation.message);
    assert.equal(await git('log', '--format=%s', `${base}..HEAD`), 'New title');
    assert.equal(await git('ls-tree', '--name-only', 'HEAD'), 'first');
});

test('graph interactive rebase refuses an incomplete plan and folds commits with squash and fixup', async t => {
    const { root, git, request, reject } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'Base');
    const base = await git('rev-parse', 'HEAD');
    const ids = [];
    for (const file of ['first', 'second', 'third']) {
        await writeFile(path.join(root, file), file);
        await git('add', file);
        await git('commit', '-qm', file);
        ids.push(await git('rev-parse', 'HEAD'));
    }
    const input = { action: 'rebase', target: base, oid: base, version: (await request()).version, steps: [
        { oid: ids[0], operation: 'pick' }, { oid: ids[1], operation: 'squash', message: 'Combined\n\nBody' },
        { oid: ids[2], operation: 'fixup' }
    ] };
    await reject('repository/prepare', { ...input, steps: input.steps.slice(1) }, /every commit exactly once/);
    assert.equal(await git('rev-parse', 'HEAD'), ids[2]);
    const result = await branchResult(request, await request('repository/prepare', input));
    assert.equal(result.operation.state, 'succeeded', result.operation.message);
    assert.equal(await git('log', '--format=%B', `${base}..HEAD`), 'Combined\n\nBody');
    assert.equal(await git('ls-tree', '--name-only', 'HEAD'), 'first\nsecond\nthird');
});

test('skipping a conflicted reword leaves the rebase base unchanged', async t => {
    const { root, git, request } = await repositoryFixture(t);
    const commit = async text => {
        await writeFile(path.join(root, 'shared.txt'), text);
        await git('add', 'shared.txt');
        await git('commit', '-qm', text);
        return git('rev-parse', 'HEAD');
    };
    await commit('base');
    await git('switch', '-qc', 'topic');
    const conflict = await commit('topic');
    await git('switch', '-q', 'main');
    const onto = await commit('main');
    await git('switch', '-q', 'topic');
    const run = async input => branchResult(request, await request('repository/prepare',
        { ...input, version: (await request()).version }));
    const stopped = await run({ action: 'rebase', target: onto, oid: onto,
        steps: [{ oid: conflict, operation: 'reword', message: 'Must not amend the base' }] });
    assert.equal(stopped.activeOperation, 'rebase');
    const skipped = await run({ action: 'skip-operation' });
    assert.equal(skipped.operation.state, 'succeeded', skipped.operation.message);
    assert.equal(await git('rev-parse', 'HEAD'), onto);
});

test('graph Drop refuses to rewrite a commit with a divergent descendant', async t => {
    const { git, request, reject } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'Base');
    await git('commit', '--allow-empty', '-qm', 'Candidate');
    const oid = await git('rev-parse', 'HEAD');
    await git('switch', '-qc', 'side');
    await git('commit', '--allow-empty', '-qm', 'Side');
    await git('switch', '-q', 'main');
    await git('commit', '--allow-empty', '-qm', 'Main');
    const { version, head } = await request();
    await reject('repository/prepare', { action: 'drop-commit', target: oid, oid, version }, /single.*path/i);
    assert.equal(await git('rev-parse', 'HEAD'), head.oid);
});

test('graph merge can stop before committing and continue with an explicit message', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'Initial');
    const base = await git('rev-parse', 'HEAD');
    await git('switch', '-qc', 'topic');
    await writeFile(path.join(root, 'topic.txt'), 'topic\n');
    await git('add', 'topic.txt');
    await git('commit', '-qm', 'Topic');
    const topic = await git('rev-parse', 'HEAD');
    await git('switch', '-q', 'main');
    const run = async input => {
        const { version } = await request();
        return branchResult(request, await request('repository/prepare', { ...input, version }));
    };
    const merged = await run({ action: 'merge', target: 'refs/heads/topic', oid: topic,
        mode: 'no-fast-forward', noCommit: true });
    assert.equal(merged.operation.state, 'succeeded', merged.operation.message);
    assert.equal(merged.activeOperation, 'merge');
    assert.equal(merged.head.oid, base);
    assert.deepEqual(merged.recovery.actions, ['continue', 'abort']);
    const continued = await run({ action: 'continue-operation', message: 'Join topic' });
    assert.equal(continued.operation.state, 'succeeded', continued.operation.message);
    assert.equal(continued.activeOperation, null);
    assert.equal(await git('show', '-s', '--format=%s%n%P', 'HEAD'), `Join topic\n${base} ${topic}`);
    await git('switch', '-qc', 'review', base);
    const paused = await run({ action: 'merge', target: topic, oid: topic, mode: 'no-fast-forward', noCommit: true });
    const prepared = await request('repository/prepare', { action: 'abort-operation', version: paused.version });
    assert.match(prepared.confirmation, new RegExp(topic));
    const aborted = await branchResult(request, prepared);
    assert.equal(aborted.activeOperation, null);
    assert.equal(aborted.head.oid, base);
    assert.equal(await git('status', '--porcelain'), '');
    const squash = await run({ action: 'merge', target: topic, oid: topic, mode: 'squash' });
    assert.equal(squash.operation.state, 'succeeded', squash.operation.message);
    assert.equal(squash.activeOperation, null);
    assert.equal(squash.head.oid, base);
    assert.equal(await git('show', ':topic.txt'), 'topic');
});

test('graph cherry-pick exposes staged conflict recovery and supports revert and skip', async t => {
    const { root, git, request, reject, act } = await repositoryFixture(t);
    await git('config', 'core.autocrlf', 'false');
    const file = path.join(root, 'shared.txt');
    const commit = async text => {
        await writeFile(file, `${text}\n`);
        await git('add', 'shared.txt');
        await git('commit', '-qm', text);
        return git('rev-parse', 'HEAD');
    };
    await commit('base');
    await git('switch', '-qc', 'topic');
    const topic = await commit('topic');
    await git('switch', '-q', 'main');
    const main = await commit('main');
    const prepare = async input => request('repository/prepare', { ...input, version: (await request()).version });
    const run = async input => branchResult(request, await prepare(input));
    const pick = { action: 'cherry-pick', target: topic, oid: topic, recordOrigin: true };
    const stopped = await run(pick);
    assert.equal(stopped.operation.state, 'failed');
    assert.equal(stopped.activeOperation, 'cherry-pick');
    assert.deepEqual(stopped.recovery.actions, ['abort', 'skip']);
    await reject('repository/prepare', { action: 'continue-operation', version: stopped.version }, /resolve and stage/i);
    const skip = await prepare({ action: 'skip-operation' });
    await reject('repository/execute', { preparation: skip.id }, /confirm/i);
    const skipped = await branchResult(request, skip);
    assert.equal(skipped.activeOperation, null);
    assert.equal(skipped.head.oid, main);
    assert.equal(await readFile(file, 'utf8'), 'main\n');
    await run(pick);
    await writeFile(file, 'resolved\n');
    await act('stage', ['shared.txt']);
    const continued = await run({ action: 'continue-operation' });
    assert.equal(continued.operation.state, 'succeeded', continued.operation.message);
    assert.equal(continued.activeOperation, null);
    const oid = continued.head.oid;
    const reverted = await run({ action: 'revert', target: oid, oid });
    assert.equal(reverted.operation.state, 'succeeded', reverted.operation.message);
    assert.equal(await readFile(file, 'utf8'), 'main\n');
});

test('graph cherry-pick and revert require a valid mainline for merge commits', async t => {
    const { root, git, request, reject } = await repositoryFixture(t);
    await git('config', 'core.autocrlf', 'false');
    await git('commit', '--allow-empty', '-qm', 'Base');
    await git('switch', '-qc', 'topic');
    await writeFile(path.join(root, 'topic.txt'), 'topic\n');
    await git('add', 'topic.txt');
    await git('commit', '-qm', 'Topic');
    await git('switch', '-q', 'main');
    const base = await git('rev-parse', 'HEAD');
    await git('merge', '--no-ff', '--no-edit', 'topic');
    const oid = await git('rev-parse', 'HEAD');
    await git('switch', '-qc', 'review', base);
    const prepare = async input => request('repository/prepare', { ...input, target: oid, oid, version: (await request()).version });
    await reject('repository/prepare', { action: 'cherry-pick', target: oid, oid, version: (await request()).version }, /mainline/i);
    const picked = await branchResult(request, await prepare({ action: 'cherry-pick', mainline: 1, noCommit: true }));
    assert.equal(picked.operation.state, 'succeeded', picked.operation.message);
    assert.equal(picked.head.oid, base);
    assert.equal(await git('show', ':topic.txt'), 'topic');
    await git('commit', '-qm', 'Keep topic');
    const reverted = await branchResult(request, await prepare({ action: 'revert', mainline: 1 }));
    assert.equal(reverted.operation.state, 'succeeded', reverted.operation.message);
    assert.equal(await git('ls-tree', '--name-only', 'HEAD'), '');
});

test('branch checkout refuses to overwrite an ignored local file', async t => {
    const { root, git, request } = await repositoryFixture(t);
    const file = path.join(root, 'ignored.txt');
    await writeFile(path.join(root, '.gitignore'), 'ignored.txt\n');
    await git('add', '.gitignore');
    await git('commit', '-qm', 'Ignore local file');
    await git('switch', '-qc', 'tracks-file');
    await writeFile(file, 'tracked on branch\n');
    await git('add', '-f', '--', 'ignored.txt');
    await git('commit', '-qm', 'Track file');
    await git('switch', '-q', 'main');
    await writeFile(file, 'local ignored work\n');
    const prepared = await request('repository/prepare', {
        action: 'checkout-branch', target: 'refs/heads/tracks-file', version: (await request()).version
    });
    assert.equal((await branchResult(request, prepared)).operation.state, 'failed');
    assert.equal(await readFile(file, 'utf8'), 'local ignored work\n');
});

test('branch actions preserve file changes and require fresh confirmation before replacement or deletion', async t => {
    const { root, git, request, reject } = await repositoryFixture(t);
    const file = path.join(root, 'tracked.txt');
    await writeFile(file, 'original\n');
    await git('add', 'tracked.txt');
    await git('commit', '-qm', 'Initial');
    const first = await git('rev-parse', 'HEAD');
    await git('branch', 'topic');
    await writeFile(file, 'later\n');
    await git('commit', '-qam', 'Later');
    const later = await git('rev-parse', 'HEAD');
    const prepare = async (action, target, options) => request('repository/prepare', {
        action, target, version: (await request()).version, ...options
    });
    await writeFile(file, 'uncommitted\n');
    const blocked = await branchResult(request, await prepare('checkout-branch', 'refs/heads/topic'));
    assert.equal(blocked.operation.state, 'failed');
    assert.equal(await readFile(file, 'utf8'), 'uncommitted\n');
    assert.equal(await git('rev-parse', 'HEAD'), later);
    const replace = await prepare('create-branch', later, { name: 'topic', force: true });
    assert.match(replace.confirmation, /Replace refs\/heads\/topic/);
    await reject('repository/execute', { preparation: replace.id }, /confirm/i);
    await git('branch', '-f', 'topic', later);
    await reject('repository/execute', { preparation: replace.id, confirmation: replace.confirmation }, /changed/i);
    const fresh = await prepare('create-branch', first, { name: 'topic', force: true });
    assert.equal((await branchResult(request, fresh)).operation.state, 'succeeded');
    assert.equal(await git('rev-parse', 'refs/heads/topic'), first);
    assert.equal((await branchResult(request, await prepare('rename-branch', 'refs/heads/topic',
        { name: 'renamed' }))).operation.state, 'succeeded');
    assert.equal(await git('rev-parse', 'refs/heads/renamed'), first);
    const deletion = await prepare('delete-branch', 'refs/heads/renamed');
    assert.match(deletion.confirmation, /Delete refs\/heads\/renamed/);
    assert.equal((await branchResult(request, deletion)).operation.state, 'succeeded');
    assert.equal(await git('branch', '--list', 'renamed'), '');
    assert.equal(await readFile(file, 'utf8'), 'uncommitted\n');
    const detached = await branchResult(request, await prepare('checkout-commit', later));
    assert.equal(detached.head.kind, 'detached');
    const unmerged = await branchResult(request, await prepare('create-branch', later,
        { name: 'unmerged', checkout: true }));
    assert.equal(unmerged.head.branch, 'unmerged');
    await git('commit', '--allow-empty', '-qm', 'Unmerged');
    await git('switch', '-q', 'main');
    const safeDelete = await prepare('delete-branch', 'refs/heads/unmerged');
    assert.equal((await branchResult(request, safeDelete)).operation.state, 'failed');
    const forceDelete = await prepare('delete-branch', 'refs/heads/unmerged', { force: true });
    assert.match(forceDelete.confirmation, /Force-delete refs\/heads\/unmerged/);
    assert.equal((await branchResult(request, forceDelete)).operation.state, 'succeeded');
    assert.equal(await git('branch', '--list', 'unmerged'), '');
});

test('branch actions respect other worktrees and delete only the confirmed remote tip', async t => {
    const { root, git, request, reject } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'Initial');
    const first = await git('rev-parse', 'HEAD');
    await git('branch', 'linked');
    await git('worktree', 'add', '-q', 'linked-worktree', 'linked');
    const prepare = async (action, target, options) => request('repository/prepare', {
        action, target, version: (await request()).version, ...options
    });
    assert.equal((await branchResult(request, await prepare('checkout-branch', 'refs/heads/linked'))).operation.state, 'failed');
    await reject('repository/prepare', { action: 'rename-branch', target: 'refs/heads/linked', name: 'other',
        version: (await request()).version }, /another worktree/i);
    const bare = path.join(root, 'remote.git');
    await git('init', '--bare', '-q', bare);
    await git('remote', 'add', 'origin', bare);
    await git('push', '-q', 'origin', 'HEAD:refs/heads/topic', 'HEAD:refs/heads/keep');
    const tracked = await branchResult(request, await prepare('checkout-branch', 'refs/remotes/origin/topic', { name: 'tracking' }));
    assert.equal(tracked.head.branch, 'tracking');
    assert.equal(await git('rev-parse', '--symbolic-full-name', '@{upstream}'), 'refs/remotes/origin/topic');
    const removal = await prepare('delete-branch', 'refs/remotes/origin/topic');
    assert.match(removal.confirmation, /refs\/heads\/topic from remote origin/);
    assert.ok(removal.confirmation.includes(first));
    await git('commit', '--allow-empty', '-qm', 'Moved upstream');
    const moved = await git('rev-parse', 'HEAD');
    await git('--git-dir', bare, 'fetch', '-q', root, 'HEAD:refs/heads/topic');
    // Prepare again against the still-stale tracking ref, now that local HEAD has moved.
    const stale = await prepare('delete-branch', 'refs/remotes/origin/topic');
    assert.ok(stale.confirmation.includes(first));
    assert.equal(await git('ls-remote', 'origin', 'refs/heads/topic'), `${moved}\trefs/heads/topic`);
    const refused = await branchResult(request, stale);
    assert.equal(refused.operation.state, 'failed');
    assert.match(refused.operation.message, /remote branch moved/i);
    assert.match(await git('ls-remote', 'origin', 'refs/heads/topic'), /refs\/heads\/topic/);
    await git('fetch', '-q', 'origin');
    assert.equal((await branchResult(request, await prepare('delete-branch', 'refs/remotes/origin/topic'))).operation.state,
        'succeeded');
    assert.equal(await git('ls-remote', 'origin', 'refs/heads/topic'), '');
    assert.equal(await git('ls-remote', 'origin', 'refs/heads/keep'), `${first}\trefs/heads/keep`);
});

test('commit inspection returns the message and renamed files for a selected revision', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await writeFile(path.join(root, 'before.txt'), 'original\n');
    await git('add', 'before.txt');
    await git('commit', '-qm', 'Initial');
    await git('mv', 'before.txt', 'after.txt');
    await git('commit', '-qm', 'Rename file', '-m', 'Detailed message');
    const oid = await git('rev-parse', 'HEAD');
    const detail = await request(`repository/revision?${new URLSearchParams({ oid })}`);
    assert.equal(detail.commit.id, oid);
    assert.equal(detail.commit.subject, 'Rename file');
    assert.match(detail.commit.message, /Detailed message/);
    assert.deepEqual(detail.files, [{ status: 'R', oldPath: 'before.txt', path: 'after.txt' }]);
    const firstPaint = await request(`repository/revision?oid=${oid}&view=details`);
    assert.deepEqual(firstPaint, { checkout: detail.checkout, commit: detail.commit, files: detail.files });
});

test('commit details can open without reading live repository state', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await writeFile(path.join(root, 'file.txt'), 'committed\n');
    await git('add', 'file.txt');
    await git('commit', '-qm', 'Inspect this revision');
    const oid = await git('rev-parse', 'HEAD');
    const untracked = path.join(root, 'untracked.bin');
    await writeFile(untracked, '');
    await truncate(untracked, 64 * 1024 * 1024 + 1);
    const detail = await request(`repository/revision?${new URLSearchParams({ oid })}`);
    assert.equal(detail.commit.subject, 'Inspect this revision');
    assert.deepEqual(detail.files, [{ status: 'A', path: 'file.txt' }]);
});

test('commit inspection lists merge changes relative to the first parent', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await writeFile(path.join(root, 'base.txt'), 'base\n');
    await git('add', 'base.txt');
    await git('commit', '-qm', 'Initial');
    await git('switch', '-qc', 'feature');
    await writeFile(path.join(root, 'feature.txt'), 'feature\n');
    await git('add', 'feature.txt');
    await git('commit', '-qm', 'Feature');
    await git('switch', '-q', 'main');
    await writeFile(path.join(root, 'main.txt'), 'main\n');
    await git('add', 'main.txt');
    await git('commit', '-qm', 'Main');
    await git('merge', '--no-ff', '-qm', 'Merge feature', 'feature');
    const oid = await git('rev-parse', 'HEAD');
    const detail = await request(`repository/revision?${new URLSearchParams({ oid })}`);
    assert.deepEqual(detail.files, [{ status: 'A', path: 'feature.txt' }]);
});

test('commit inspection identifies ancestry, containing refs and annotated tag metadata', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await writeFile(path.join(root, 'file.txt'), 'one\n');
    await git('add', 'file.txt');
    await git('commit', '-qm', 'Initial');
    const oid = await git('rev-parse', 'HEAD');
    await git('tag', '-a', 'v1', '-m', 'Release message', oid);
    await writeFile(path.join(root, 'file.txt'), 'two\n');
    await git('commit', '-qam', 'Second');
    await git('switch', '--detach', '-q');
    const detail = await request(`repository/revision?${new URLSearchParams({ oid })}`);
    assert.equal(detail.commit.author.name, 'Test');
    assert.match(detail.commit.author.date, /^\d{4}-\d\d-\d\dT/);
    assert.equal(detail.headAncestry, true);
    assert.ok(detail.refs.some(ref => ref.name === 'refs/heads/main'));
    const tag = detail.refs.find(ref => ref.name === 'refs/tags/v1');
    assert.equal(tag.tag.name, 'v1');
    assert.equal(tag.tag.tagger, 'Test');
    assert.match(tag.tag.message, /Release message/);
});

test('revision file content is read-only and bounded independently of working files', async t => {
    const { root, git, request, live, token } = await repositoryFixture(t);
    await writeFile(path.join(root, 'file.txt'), 'old content\n');
    await writeFile(path.join(root, 'binary.txt'), Buffer.from([0, 1, 2]));
    await git('add', 'file.txt', 'binary.txt');
    await git('commit', '-qm', 'Initial');
    const oid = await git('rev-parse', 'HEAD');
    await writeFile(path.join(root, 'file.txt'), 'working content\n');
    const content = await request(`repository/revision-content?${new URLSearchParams({ oid, path: 'file.txt' })}`);
    assert.equal(content.text, 'old content\n');
    for (const path of ['binary.txt', '../file.txt']) {
        const response = await fetch(new URL(`api/repository/revision-content?${new URLSearchParams({ oid, path })}`, live.url),
            { headers: { 'X-Workbench-Token': token } });
        assert.equal(response.ok, false);
    }
});

test('commit inspection identifies a stash and its original subject', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await writeFile(path.join(root, 'file.txt'), 'initial\n');
    await git('add', 'file.txt');
    await git('commit', '-qm', 'Initial');
    await writeFile(path.join(root, 'file.txt'), 'stashed\n');
    await git('stash', 'push', '-qm', 'Save for later');
    const oid = await git('rev-parse', 'stash@{0}');
    const detail = await request(`repository/revision?${new URLSearchParams({ oid })}`);
    assert.ok(detail.stashes.some(stash => stash.name === 'stash@{0}' && stash.subject.includes('Save for later')));
});

test('comparisons distinguish committed, index and working content including untracked files', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await writeFile(path.join(root, 'file.txt'), 'original\n');
    await git('add', 'file.txt');
    await git('commit', '-qm', 'Initial');
    const from = await git('rev-parse', 'HEAD');
    await writeFile(path.join(root, 'file.txt'), 'committed\n');
    await git('commit', '-qam', 'Second');
    const to = await git('rev-parse', 'HEAD');
    await writeFile(path.join(root, 'file.txt'), 'staged\n');
    await git('add', 'file.txt');
    await writeFile(path.join(root, 'file.txt'), 'working\n');
    await writeFile(path.join(root, 'new.txt'), 'untracked\n');
    await writeFile(path.join(root, 'new-binary.dat'), Buffer.from([0, 1, 2]));
    const query = (end, path) => new URLSearchParams({ from, to: end, ...(path ? { path } : {}) });
    const committed = await request(`repository/comparison?${query(to, 'file.txt')}`);
    const index = await request(`repository/comparison?${query('index', 'file.txt')}`);
    const working = await request(`repository/comparison?${query('working', 'file.txt')}`);
    assert.match(committed.text, /-original\n\+committed/);
    assert.match(index.text, /-original\n\+staged/);
    assert.match(working.text, /-original\n\+working/);
    const listing = await request(`repository/comparison?${query('working')}`);
    assert.ok(listing.files.some(file => file.path === 'new.txt' && file.status === 'A'));
    const untracked = await request(`repository/comparison?${query('working', 'new.txt')}`);
    assert.match(untracked.text, /\+untracked/);
    assert.equal((await request(`repository/comparison?${query('working', 'new-binary.dat')}`)).binary, true);
    await git('add', 'new.txt');
    const indexBefore = await git('ls-files', '--stage');
    const statusBefore = await git('status', '--porcelain=v1');
    const objectsBefore = await git('count-objects', '-v');
    const stagedAddition = await request(`repository/comparison?${query('working', 'new.txt')}`);
    assert.match(stagedAddition.text, /\+untracked/);
    assert.equal(await git('ls-files', '--stage'), indexBefore);
    assert.equal(await git('status', '--porcelain=v1'), statusBefore);
    assert.equal(await git('count-objects', '-v'), objectsBefore);
});

test('revision comparisons preserve rename paths and expose binary and root-commit diffs', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await writeFile(path.join(root, 'old.txt'), 'original\n');
    await writeFile(path.join(root, 'binary.txt'), Buffer.from([0, 1, 2]));
    await git('add', 'old.txt', 'binary.txt');
    await git('commit', '-qm', 'Initial');
    const first = await git('rev-parse', 'HEAD');
    const rootDiff = await request(`repository/comparison?${new URLSearchParams({ from: 'root', to: first, path: 'old.txt' })}`);
    assert.match(rootDiff.text, /\+original/);
    await git('mv', 'old.txt', 'new.txt');
    await writeFile(path.join(root, 'binary.txt'), Buffer.from([0, 1, 3]));
    await git('add', 'binary.txt');
    await git('commit', '-qm', 'Rename and binary');
    const second = await git('rev-parse', 'HEAD');
    const query = { from: first, to: second };
    const listing = await request(`repository/comparison?${new URLSearchParams(query)}`);
    assert.ok(listing.files.some(file => file.status === 'R' && file.oldPath === 'old.txt' && file.path === 'new.txt'));
    const renamed = await request(`repository/comparison?${new URLSearchParams({ ...query, path: 'new.txt' })}`);
    assert.match(renamed.text, /rename from old.txt/);
    const binary = await request(`repository/comparison?${new URLSearchParams({ ...query, path: 'binary.txt' })}`);
    assert.equal(binary.binary, true);
    await git('rm', '-q', 'new.txt');
    await git('commit', '-qm', 'Delete file');
    const deleted = await git('rev-parse', 'HEAD');
    const detail = await request(`repository/revision?${new URLSearchParams({ oid: deleted })}`);
    assert.deepEqual(detail.files, [{ status: 'D', path: 'new.txt' }]);
    const deletedDiff = await request(`repository/comparison?${new URLSearchParams({ from: second, to: deleted, path: 'new.txt' })}`);
    assert.match(deletedDiff.text, /-original/);
});

test('working comparison reports a staged deletion followed by an untracked replacement without duplicating paths', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await writeFile(path.join(root, 'file.txt'), 'original\n');
    await git('add', 'file.txt');
    await git('commit', '-qm', 'Initial');
    const from = await git('rev-parse', 'HEAD');
    await git('rm', '--cached', '-q', 'file.txt');
    await writeFile(path.join(root, 'file.txt'), 'replacement\n');
    const query = { from, to: 'working' };
    const listing = await request(`repository/comparison?${new URLSearchParams(query)}`);
    assert.deepEqual(listing.files, [{ status: 'M', path: 'file.txt' }]);
    const diff = await request(`repository/comparison?${new URLSearchParams({ ...query, path: 'file.txt' })}`);
    assert.match(diff.text, /-original\n\+replacement/);
});

test('working comparison includes newly tracked files even when ignore rules match them', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await writeFile(path.join(root, '.gitignore'), 'ignored.txt\n');
    await git('add', '.gitignore');
    await git('commit', '-qm', 'Initial');
    const from = await git('rev-parse', 'HEAD');
    await writeFile(path.join(root, 'ignored.txt'), 'tracked content\n');
    await git('add', '-f', 'ignored.txt');
    const query = { from, to: 'working' };
    const listing = await request(`repository/comparison?${new URLSearchParams(query)}`);
    assert.ok(listing.files.some(file => file.path === 'ignored.txt' && file.status === 'A'));
    const diff = await request(`repository/comparison?${new URLSearchParams({ ...query, path: 'ignored.txt' })}`);
    assert.match(diff.text, /\+tracked content/);
});

test('working comparison preserves staged rename paths', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await writeFile(path.join(root, 'before.txt'), 'same contents\n');
    await git('add', 'before.txt');
    await git('commit', '-qm', 'Initial');
    const from = await git('rev-parse', 'HEAD');
    await git('mv', 'before.txt', 'after.txt');
    const query = { from, to: 'working' };
    const listing = await request(`repository/comparison?${new URLSearchParams(query)}`);
    assert.deepEqual(listing.files, [{ status: 'R', oldPath: 'before.txt', path: 'after.txt' }]);
    const diff = await request(`repository/comparison?${new URLSearchParams({ ...query, path: 'after.txt' })}`);
    assert.match(diff.text, /rename from before.txt/);
});

test('working comparison does not report sparse-checkout exclusions as deletions', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await mkdir(path.join(root, 'included'));
    await mkdir(path.join(root, 'omitted'));
    await writeFile(path.join(root, 'included', 'a.txt'), 'a\n');
    await writeFile(path.join(root, 'omitted', 'b.txt'), 'b\n');
    await git('add', 'included', 'omitted');
    await git('commit', '-qm', 'Initial');
    const from = await git('rev-parse', 'HEAD');
    await writeFile(path.join(root, 'omitted', 'b.txt'), 'updated\n');
    await git('commit', '-qam', 'Update omitted file');
    const tip = await git('rev-parse', 'HEAD');
    await git('sparse-checkout', 'set', 'included');
    const unchanged = await request(`repository/comparison?${new URLSearchParams({ from: tip, to: 'working' })}`);
    assert.deepEqual(unchanged.files, []);
    const query = { from, to: 'working' };
    const result = await request(`repository/comparison?${new URLSearchParams(query)}`);
    assert.deepEqual(result.files, [{ status: 'M', path: 'omitted/b.txt', source: 'sparse-index' }]);
    const diff = await request(`repository/comparison?${new URLSearchParams({ ...query, path: 'omitted/b.txt' })}`);
    assert.match(diff.text, /-b\n\+updated/);
    assert.equal(diff.source, 'sparse-index');
});

test('revision endpoints reject unauthenticated, malformed and escaping requests', async t => {
    const { root, git, live, token } = await repositoryFixture(t);
    await writeFile(path.join(root, 'file.txt'), 'content\n');
    await git('add', 'file.txt');
    await git('commit', '-qm', 'Initial');
    const oid = await git('rev-parse', 'HEAD');
    for (const route of [
        `repository/revision?oid=${oid}`,
        `repository/revision-content?oid=${oid}&path=file.txt`,
        `repository/comparison?from=${oid}&to=working`
    ]) {
        assert.equal((await fetch(new URL(`api/${route}`, live.url))).status, 403);
    }
    for (const route of [
        'repository/revision?oid=HEAD',
        `repository/revision?oid=${oid}&oid=${oid}`,
        `repository/revision-content?oid=${oid}&path=..%2Ffile.txt`,
        `repository/comparison?from=${oid}&to=HEAD`,
        `repository/comparison?from=${oid}&to=working&path=..%2Ffile.txt`
    ]) {
        const response = await fetch(new URL(`api/${route}`, live.url), { headers: { 'X-Workbench-Token': token } });
        assert.equal(response.status, 400, route);
    }
});

test('historical previews report oversized and unsupported encoded content', async t => {
    const { root, git, live, token } = await repositoryFixture(t);
    await writeFile(path.join(root, 'large.txt'), Buffer.alloc(1024 * 1024 + 1, 65));
    await writeFile(path.join(root, 'invalid.txt'), Buffer.from([0xff, 0xfe, 0x41]));
    await git('add', 'large.txt', 'invalid.txt');
    await git('commit', '-qm', 'Large and invalid');
    const oid = await git('rev-parse', 'HEAD');
    for (const [file, expected] of [['large.txt', /1 MiB/], ['invalid.txt', /UTF-8/i]]) {
        const response = await fetch(new URL(`api/repository/revision-content?${new URLSearchParams({ oid, path: file })}`, live.url),
            { headers: { 'X-Workbench-Token': token } });
        assert.equal(response.status, 400);
        assert.match((await response.json()).error, expected);
    }
});

test('repository tree includes tracked and untracked non-ignored files with their current status', async t => {
    const { root, git, request, live } = await repositoryFixture(t);
    await mkdir(path.join(root, 'nested'));
    await writeFile(path.join(root, '.hidden'), 'hidden');
    await writeFile(path.join(root, 'tracked.txt'), 'original');
    await writeFile(path.join(root, '.gitignore'), 'ignored.txt\n');
    await git('add', '.hidden', 'tracked.txt', '.gitignore');
    await git('commit', '-qm', 'Initial');
    await writeFile(path.join(root, 'tracked.txt'), 'changed');
    await writeFile(path.join(root, 'nested', 'new.txt'), 'new');
    await writeFile(path.join(root, 'ignored.txt'), 'ignored');
    await rm(path.join(root, '.hidden'));
    const tree = await request('repository/files');
    const files = new Map(tree.files.map(file => [file.path, file]));
    assert.ok(files.has('.hidden'));
    assert.equal(files.get('.hidden').worktree, 'D');
    assert.equal(files.get('tracked.txt').worktree, 'M');
    assert.equal(files.get('nested/new.txt').worktree, '?');
    assert.equal(files.has('ignored.txt'), false);
    const unauthorized = await fetch(new URL('api/repository/files', live.url));
    assert.equal(unauthorized.status, 403);
});

test('repository hides untracked nested repositories but keeps untracked files and tracked submodules', async t => {
    const { root, git, request, act } = await repositoryFixture(t);
    await writeFile(path.join(root, 'tracked.txt'), 'tracked');
    await git('add', 'tracked.txt');
    await git('commit', '-qm', 'Initial');
    const oid = await git('rev-parse', 'HEAD');
    await git('update-index', '--add', '--cacheinfo', `160000,${oid},submodule`);
    await mkdir(path.join(root, 'nested-repo'));
    await git('init', '-q', path.join(root, 'nested-repo'));
    await writeFile(path.join(root, 'nested-repo', 'private.txt'), 'nested');
    await mkdir(path.join(root, 'committed-repo'));
    await git('init', '-q', path.join(root, 'committed-repo'));
    await git('-C', 'committed-repo', 'config', 'user.name', 'Test');
    await git('-C', 'committed-repo', 'config', 'user.email', 'test@example.com');
    await writeFile(path.join(root, 'committed-repo', 'file.txt'), 'nested');
    await git('-C', 'committed-repo', 'add', 'file.txt');
    await git('-C', 'committed-repo', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Nested');
    await mkdir(path.join(root, 'ordinary'));
    await writeFile(path.join(root, 'ordinary', 'new.txt'), 'new');
    const snapshot = await request();
    assert.ok(snapshot.changes.some(change => change.path === 'ordinary/new.txt' && change.index === '?'));
    assert.ok(!snapshot.changes.some(change => change.path.startsWith('nested-repo/')));
    assert.ok(!snapshot.changes.some(change => change.path.startsWith('committed-repo/')));
    assert.ok(snapshot.changes.some(change => change.path === 'submodule'));
    const files = new Map((await request('repository/files')).files.map(file => [file.path, file]));
    assert.ok(files.has('ordinary/new.txt'));
    assert.ok(![...files.keys()].some(file => file.startsWith('nested-repo/')));
    assert.ok(![...files.keys()].some(file => file.startsWith('committed-repo/')));
    assert.equal(files.get('submodule').kind, 'submodule');
    await act('stage');
    assert.equal(await git('ls-files', '--', 'nested-repo', 'committed-repo'), '');
});

test('repository diffs distinguish staged and unstaged content', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await writeFile(path.join(root, 'mixed.txt'), 'original\n');
    await writeFile(path.join(root, 'binary.txt'), Buffer.from([0, 1, 2]));
    await git('add', 'mixed.txt', 'binary.txt');
    await git('commit', '-qm', 'Initial');
    await writeFile(path.join(root, 'mixed.txt'), 'staged\n');
    await git('add', 'mixed.txt');
    await writeFile(path.join(root, 'mixed.txt'), 'unstaged\n');
    await writeFile(path.join(root, 'binary.txt'), Buffer.from([0, 1, 3]));
    const staged = await request(`repository/diff?${new URLSearchParams({ path: 'mixed.txt', side: 'staged' })}`);
    const unstaged = await request(`repository/diff?${new URLSearchParams({ path: 'mixed.txt', side: 'unstaged' })}`);
    assert.match(staged.text, /-original\n\+staged/);
    assert.match(unstaged.text, /-staged\n\+unstaged/);
    assert.doesNotMatch(staged.text, /unstaged/);
    const binary = await request(`repository/diff?${new URLSearchParams({ path: 'binary.txt', side: 'unstaged' })}`);
    assert.equal(binary.binary, true);
});

test('repository file listing preserves deleted paths and identifies submodules', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await writeFile(path.join(root, 'old name.txt'), 'original\n');
    await git('add', 'old name.txt');
    await git('commit', '-qm', 'Initial');
    const oid = await git('rev-parse', 'HEAD');
    await git('rm', '-q', 'old name.txt');
    await writeFile(path.join(root, 'new name.txt'), 'different content\n');
    await git('add', 'new name.txt');
    await git('update-index', '--add', '--cacheinfo', `160000,${oid},submodule`);
    const files = new Map((await request('repository/files')).files.map(file => [file.path, file]));
    assert.equal(files.get('old name.txt').index, 'D');
    assert.equal(files.get('new name.txt').index, 'A');
    assert.equal(files.get('submodule').kind, 'submodule');
});

test('repository file tree identifies staged renames by their previous path', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await writeFile(path.join(root, 'before.txt'), 'same contents\n');
    await git('add', 'before.txt');
    await git('commit', '-qm', 'Initial');
    await git('mv', 'before.txt', 'after.txt');
    const files = new Map((await request('repository/files')).files.map(file => [file.path, file]));
    assert.equal(files.has('before.txt'), false, JSON.stringify([...files]));
    assert.equal(files.get('after.txt').renameFrom, 'before.txt', JSON.stringify([...files]));
    assert.equal(files.get('after.txt').index, 'R', JSON.stringify([...files]));
});

test('repository file browsing is rooted at the enclosing checkout and treats paths literally', async t => {
    const { root, git, live } = await repositoryFixture(t);
    await mkdir(path.join(root, 'project'));
    await writeFile(path.join(root, '[literal].txt'), 'before\n');
    await git('add', '[literal].txt');
    await git('commit', '-qm', 'Initial');
    await writeFile(path.join(root, '[literal].txt'), 'after\n');
    live.setProject(createWorkbench(path.join(root, '.git', 'subfolder-state.json'), assert.fail,
        { projectRoot: path.join(root, 'project') }));
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const headers = { 'X-Workbench-Token': token };
    const tree = await (await fetch(new URL('api/repository/files', live.url), { headers })).json();
    assert.equal(tree.checkout, await realpath(root));
    assert.ok(tree.files.some(file => file.path === '[literal].txt'));
    const diff = await (await fetch(new URL(`api/repository/diff?${new URLSearchParams({
        path: '[literal].txt', side: 'unstaged'
    })}`, live.url), { headers })).json();
    assert.match(diff.text, /-before\n\+after/);
});

test('repository file previews are bounded and expose untracked diffs', async t => {
    const { root, request, live, token } = await repositoryFixture(t);
    await writeFile(path.join(root, 'new.txt'), 'new content\n');
    await writeFile(path.join(root, 'binary.txt'), Buffer.from([0, 1, 2]));
    await writeFile(path.join(root, 'nonutf8.txt'), Buffer.from([0xff, 0xfe, 0x41]));
    await writeFile(path.join(root, 'large.txt'), Buffer.alloc(1024 * 1024 + 1, 65));
    const preview = await request(`repository/content?${new URLSearchParams({ path: 'new.txt' })}`);
    assert.equal(preview.text, 'new content\n');
    const untracked = await request(`repository/diff?${new URLSearchParams({ path: 'new.txt', side: 'unstaged' })}`);
    assert.match(untracked.text, /\+new content/);
    await assert.rejects(request(`repository/diff?${new URLSearchParams({ path: 'binary.txt', side: 'unstaged' })}`),
        /Binary file content cannot be previewed/i);
    for (const [file, pattern] of [['binary.txt', /binary/i], ['nonutf8.txt', /encoding|utf-8/i],
        ['large.txt', /too large|limit/i], ['../outside', /path|file/i]]) {
        const response = await fetch(new URL(`api/repository/content?${new URLSearchParams({ path: file })}`, live.url),
            { headers: { 'X-Workbench-Token': token } });
        assert.ok(!response.ok);
        assert.match((await response.json()).error, pattern);
    }
});

test('repository file previews do not follow symbolic links', async t => {
    const { root, live, token } = await repositoryFixture(t);
    await writeFile(path.join(root, 'new.txt'), 'new content\n');
    try {
        await symlink(path.join(root, 'new.txt'), path.join(root, 'link.txt'));
    } catch (error) {
        if (['EPERM', 'EACCES'].includes(error.code)) {
            t.skip('Windows denied file symbolic link creation.');
            return;
        }
        throw error;
    }
    const link = await fetch(new URL(`api/repository/content?${new URLSearchParams({ path: 'link.txt' })}`, live.url),
        { headers: { 'X-Workbench-Token': token } });
    assert.equal(link.ok, false);
    assert.match((await link.json()).error, /symbolic links|regular files/i);
});

test('repository diffs explicitly reject output over the limit', async t => {
    const { root, git, live, token } = await repositoryFixture(t);
    await writeFile(path.join(root, 'large.txt'), 'original\n');
    await git('add', 'large.txt');
    await git('commit', '-qm', 'Initial');
    await writeFile(path.join(root, 'large.txt'), 'changed\n'.repeat(300000));
    const response = await fetch(new URL(`api/repository/diff?${new URLSearchParams({
        path: 'large.txt', side: 'unstaged'
    })}`, live.url), { headers: { 'X-Workbench-Token': token } });
    assert.ok(!response.ok);
    assert.match((await response.json()).error, /2 MiB limit/i);
});

test('panel opens only current regular repository files through the OS dispatcher', async t => {
    const opened = [];
    const { root, request, reject, git } = await repositoryFixture(t, {
        openPath: async file => { opened.push(file); return file.endsWith('failed.txt') ? 'No application available.' : ''; }
    });
    await writeFile(path.join(root, 'clean.txt'), 'clean');
    await git('add', 'clean.txt');
    await git('commit', '-qm', 'Initial');
    await writeFile(path.join(root, 'changed.txt'), 'changed');
    await writeFile(path.join(root, 'failed.txt'), 'failed');
    await writeFile(path.join(root, 'launch.cmd'), 'exit');
    await request('repository/open', { path: 'changed.txt' });
    await request('repository/open', { path: 'clean.txt' });
    assert.deepEqual(opened, [path.join(await realpath(root), 'changed.txt'), path.join(await realpath(root), 'clean.txt')]);
    await reject('repository/open', { path: '../outside.txt' }, /select|path/i);
    await reject('repository/open', { path: '.git/config' }, /select|path/i);
    await reject('repository/open', { path: 'launch.cmd' }, /executable|launcher/i);
    await reject('repository/open', { path: 'failed.txt' }, /No application/);
    await rm(path.join(root, 'changed.txt'));
    await reject('repository/open', { path: 'changed.txt' }, /current repository file/i);
    assert.equal(opened.length, 3);
});

test('history pages preserve real merge parents and include refs, stashes and checkout identity', async t => {
    const { root, git, request, live, token } = await repositoryFixture(t);
    await writeFile(path.join(root, 'base.txt'), 'base');
    await git('add', 'base.txt');
    await git('commit', '-qm', 'Base');
    const base = await git('rev-parse', 'HEAD');
    await git('checkout', '-qb', 'topic');
    await writeFile(path.join(root, 'topic.txt'), 'topic');
    await git('add', 'topic.txt');
    await git('commit', '-qm', 'Topic');
    const topic = await git('rev-parse', 'HEAD');
    await git('checkout', '-q', 'main');
    await writeFile(path.join(root, 'main.txt'), 'main');
    await git('add', 'main.txt');
    await git('commit', '-qm', 'Main');
    const main = await git('rev-parse', 'HEAD');
    await git('merge', '--no-ff', '-qm', 'Merge topic', 'topic');
    const merge = await git('rev-parse', 'HEAD');
    await git('tag', '-a', 'v1', '-m', 'Version one');
    await git('update-ref', 'refs/remotes/origin/main', merge);
    await writeFile(path.join(root, 'base.txt'), 'stash one');
    await git('stash', 'push', '-qm', 'First stash');
    await writeFile(path.join(root, 'base.txt'), 'stash two');
    await git('stash', 'push', '-qm', 'Second stash');
    await git('tag', '-a', 'nested', '-m', 'Nested tag', 'v1');
    const history = await request('repository/history');
    assert.equal(history.checkout, await realpath(root));
    assert.equal(history.next, null);
    assert.equal(history.complete, true);
    assert.deepEqual(history.commits.find(commit => commit.id === merge).parents, [main, topic]);
    assert.deepEqual(history.commits.find(commit => commit.id === topic).parents, [base]);
    assert.ok(history.refs.some(ref => ref.name === 'refs/tags/v1' && ref.oid === merge));
    assert.ok(history.refs.some(ref => ref.name === 'refs/tags/nested' && ref.oid === merge));
    assert.ok(history.refs.some(ref => ref.name === 'refs/remotes/origin/main' && ref.oid === merge));
    assert.equal(history.stashes.length, 2);
    assert.equal(history.commits.length, 6, 'Only the four history commits and the two stashes are shown');
    for (const stash of history.stashes) {
        assert.deepEqual(history.commits.find(commit => commit.id === stash.oid)?.parents, [merge]);
    }
    const changed = await fetch(new URL(`api/repository/history?offset=250&version=${history.version}`, live.url),
        { headers: { 'X-Workbench-Token': token } });
    assert.equal(changed.status, 200);
});

test('history excludes internal agent checkpoint refs and commits', async t => {
    const { root, git, request } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'Normal commit');
    const normal = await git('rev-parse', 'HEAD');
    const before = await request('repository/history');
    const tree = await git('rev-parse', 'HEAD^{tree}');
    const agent = await git('commit-tree', tree, '-m', 'Agent host session checkpoint');
    await git('update-ref', 'refs/agents/test-session/checkpoints/turn/0', agent);

    const history = await request('repository/history');
    assert.ok(history.commits.some(commit => commit.id === normal));
    assert.ok(!history.commits.some(commit => commit.id === agent));
    assert.ok(!history.refs.some(ref => ref.name.startsWith('refs/agents/')));
    assert.equal(history.version, before.version);
});

test('filtered history walks selected branch ancestry and binds continuations to their scope', async t => {
    const { git, request, live, token } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'Common ancestor');
    const base = await git('rev-parse', 'HEAD');
    await git('branch', 'feature/topic');
    await git('commit', '--allow-empty', '-qm', 'Main only');
    await git('checkout', 'feature/topic');
    await git('commit', '--allow-empty', '-qm', 'Feature subject', '-m', 'Find this in the body.');
    const tip = await git('rev-parse', 'HEAD');
    await git('checkout', 'main');
    for (const filter of [{ branch: 'refs/heads/feature/topic' }, { pattern: 'missing*\nfeature/*' }]) {
        const page = await request(`repository/history?${new URLSearchParams(filter)}`);
        assert.deepEqual(page.commits.map(commit => commit.id), [tip, base]);
        assert.match(page.commits[0].message, /Find this in the body/);
        const response = await fetch(new URL(`api/repository/history?version=${page.version}`, live.url),
            { headers: { 'X-Workbench-Token': token } });
        assert.equal(response.ok, false);
    }
    const empty = await request('repository/history?pattern=missing*');
    assert.deepEqual(empty.commits, []);

    await git('update-ref', 'refs/remotes/origin/topic', tip);
    await git('branch', '-D', 'feature/topic');
    const withRemotes = await request('repository/history');
    assert.ok(withRemotes.commits.some(commit => commit.id === tip));
    const withoutRemotes = await request('repository/history?remotes=0');
    assert.ok(!withoutRemotes.commits.some(commit => commit.id === tip));
    assert.ok(!withoutRemotes.refs.some(ref => ref.name.startsWith('refs/remotes/')));
});

test('oversized commit messages do not block history pagination', async t => {
    const { root, git, request } = await repositoryFixture(t);
    const message = path.join(root, '.git', 'large-message');
    await writeFile(message, `Large message\n\n${'a'.repeat(8 * 1024 * 1024)}\n`);
    await git('commit', '--allow-empty', '-q', '-F', message);
    const history = await request('repository/history');
    assert.equal(history.commits[0].subject, 'Large message');
    assert.equal(history.messagesOmitted, true);
    assert.equal(history.commits[0].message, undefined);
});

test('history exposes configured upstreams and invalidates on tracking changes', async t => {
    const { git, request, live, token } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'Commit');
    await git('remote', 'add', 'origin', 'https://example.invalid/repository');
    await git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    await git('branch', '--set-upstream-to=origin/main', 'main');
    const first = await request('repository/history');
    const branch = first.refs.find(ref => ref.name === 'refs/heads/main');
    assert.equal(branch.upstream, 'refs/remotes/origin/main');
    assert.equal(branch.upstreamRemote, 'origin');
    await git('branch', '--unset-upstream', 'main');
    const next = await request('repository/history');
    assert.notEqual(next.version, first.version);
    const stale = await fetch(new URL(`api/repository/history?offset=0&version=${first.version}`, live.url),
        { headers: { 'X-Workbench-Token': token } });
    assert.equal(stale.ok, false);
});

test('history loads all 10000 real commits without duplicates and rejects changed-ref continuations', async t => {
    const { root, git, request, live, token } = await repositoryFixture(t);
    const imports = Array.from({ length: 10000 }, (_, index) =>
        `commit refs/heads/main\nmark :${index + 1}\ncommitter Test <test@example.com> ${1700000000 + index} +0000\ndata ${`Commit ${index}`.length}\nCommit ${index}\n${index ? `from :${index}\n` : ''}\n`).join('');
    await new Promise((resolve, reject) => {
        const child = execFile('git', ['fast-import', '--quiet'], { cwd: root }, error => error ? reject(error) : resolve());
        child.stdin.end(imports);
    });
    const ids = [];
    const firstStarted = Date.now();
    let page = await request('repository/history');
    const firstMs = Date.now() - firstStarted;
    assert.ok(firstMs < 5000, `First real-history page exceeds 5 seconds: ${firstMs} ms`);
    const first = page;
    assert.equal(page.commits.length, 250);
    assert.equal(page.complete, false);
    const started = Date.now();
    let maxLaterMs = 0;
    do {
        ids.push(...page.commits.map(commit => commit.id));
        if (!page.next) break;
        const pageStarted = Date.now();
        page = await request(`repository/history?${new URLSearchParams(page.next)}`);
        maxLaterMs = Math.max(maxLaterMs, Date.now() - pageStarted);
    } while (true);
    assert.equal(ids.length, 10000);
    assert.equal(new Set(ids).size, 10000);
    assert.deepEqual(ids, (await git('rev-list', '--topo-order', '--all')).split('\n'));
    assert.equal(page.complete, true);
    assert.ok(maxLaterMs < 5000, `A later real-history page exceeds 5 seconds: ${maxLaterMs} ms`);
    console.log(`History HTTP: first page ${firstMs} ms; 10000 real commits in ${Date.now() - started} ms; max later page ${maxLaterMs} ms (250 per page).`);
    await writeFile(path.join(root, 'pending.txt'), 'pending');
    assert.equal((await request(`repository/history?${new URLSearchParams(first.next)}`)).version, first.version);
    await git('branch', 'new-ref');
    const stale = await fetch(new URL(`api/repository/history?${new URLSearchParams(first.next)}`, live.url),
        { headers: { 'X-Workbench-Token': token } });
    assert.equal(stale.ok, false);
    assert.match((await stale.json()).error, /history changed/i);
    const unauthorized = await fetch(new URL('api/repository/history', live.url));
    assert.equal(unauthorized.status, 403);
    for (const query of ['offset=-1', 'offset=250', 'offset=9007199254740992', 'version=bad', 'limit=1', 'offset=0&offset=0']) {
        const response = await fetch(new URL(`api/repository/history?${query}`, live.url),
            { headers: { 'X-Workbench-Token': token } });
        assert.equal(response.ok, false, query);
    }
});

test('history handles unborn and detached HEAD and isolates linked-worktree roots', async t => {
    const { root, git, request, live } = await repositoryFixture(t);
    assert.deepEqual((await request('repository/history')).commits, []);
    await git('commit', '--allow-empty', '-qm', 'Base');
    const base = await git('rev-parse', 'HEAD');
    await git('checkout', '--detach', '-q');
    await git('commit', '--allow-empty', '-qm', 'Detached only');
    const detached = await git('rev-parse', 'HEAD');
    const history = await request('repository/history');
    assert.equal(history.head.kind, 'detached');
    assert.equal(history.commits[0].id, detached);
    assert.deepEqual(history.commits[0].parents, [base]);
    const linked = path.join(root, '.git', 'history-worktree');
    await git('worktree', 'add', '-q', '-b', 'linked-history', linked, 'main');
    live.setProject(createWorkbench(path.join(root, '.git', 'history-state.json'), assert.fail, { projectRoot: linked }));
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const page = await (await fetch(new URL('api/repository/history', live.url),
        { headers: { 'X-Workbench-Token': token } })).json();
    assert.equal(page.checkout, await realpath(linked));
    assert.equal(page.head.branch, 'linked-history');
    assert.ok(!page.commits.some(commit => commit.id === detached), 'Other worktree detached HEAD is not this checkout HEAD');
});

test('history continuations are invalidated when a shallow boundary changes without moving refs', async t => {
    const { root, git, live } = await repositoryFixture(t);
    await git('commit', '--allow-empty', '-qm', 'Root');
    await git('commit', '--allow-empty', '-qm', 'Tip');
    const shallow = path.join(root, '.git', 'shallow-history');
    await git('clone', '--quiet', '--depth=1', pathToFileURL(root).href, shallow);
    live.setProject(createWorkbench(path.join(root, '.git', 'shallow-state.json'), assert.fail, { projectRoot: shallow }));
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const read = query => fetch(new URL(`api/repository/history${query}`, live.url), { headers: { 'X-Workbench-Token': token } });
    const before = await (await read('')).json();
    assert.equal(before.commits.length, 1);
    await promisify(execFile)('git', ['fetch', '--quiet', '--deepen=1'], { cwd: shallow });
    const stale = await read(`?offset=0&version=${before.version}`);
    assert.equal(stale.ok, false);
    assert.match((await stale.json()).error, /history changed/i);
    assert.equal((await (await read('')).json()).commits.length, 2);
});

test('panel refuses OS opening without a host capability', async t => {
    const { root, reject } = await repositoryFixture(t);
    await writeFile(path.join(root, 'file.txt'), 'file');
    await reject('repository/open', { path: 'file.txt' }, /desktop host/i);
});

test('panel does not follow changed symbolic links to open files', async t => {
    const opened = [];
    const { root, reject } = await repositoryFixture(t, {
        openPath: async file => { opened.push(file); return ''; }
    });
    await writeFile(path.join(root, 'target.txt'), 'target');
    try {
        await symlink(path.join(root, 'target.txt'), path.join(root, 'link.txt'));
    } catch (error) {
        if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
        t.skip('Windows denied file symbolic link creation.');
        return;
    }
    await reject('repository/open', { path: 'link.txt' }, /symbolic links/i);
    assert.deepEqual(opened, []);
});

test('panel stages whole files and commits exactly the index while preserving newer worktree content', async t => {
    const { root, git, act } = await repositoryFixture(t);
    await writeFile(path.join(root, 'mixed.txt'), 'base\n');
    await git('add', '.');
    await git('commit', '-qm', 'Initial');
    await writeFile(path.join(root, 'mixed.txt'), 'staged\n');
    await act('stage', ['mixed.txt']);
    await writeFile(path.join(root, 'mixed.txt'), 'newer unstaged\n');
    const snapshot = await act('commit', undefined, 'Record staged version');
    assert.equal(await git('show', 'HEAD:mixed.txt'), 'staged');
    assert.equal(await readFile(path.join(root, 'mixed.txt'), 'utf8'), 'newer unstaged\n');
    assert.equal(await git('diff', '--cached'), '');
    assert.deepEqual(snapshot.changes, [{ index: ' ', worktree: 'M', path: 'mixed.txt' }]);
});

test('prepared staging rejects edits even when porcelain status has not changed', async t => {
    const { root, git, request, reject } = await repositoryFixture(t);
    await writeFile(path.join(root, 'file.txt'), 'first');
    const snapshot = await request();
    const prepared = await request('repository/prepare', { action: 'stage', version: snapshot.version, paths: ['file.txt'] });
    await writeFile(path.join(root, 'file.txt'), 'other');
    await reject('repository/execute', { preparation: prepared.id }, /changed/i);
    assert.equal(await git('ls-files'), '');
    await reject('repository/prepare', { action: 'stage', version: snapshot.version, paths: ['../outside'] }, /changed|select/i);
    await git('add', '.');
    const staged = await request();
    const commit = await request('repository/prepare', { action: 'commit', version: staged.version, message: 'Stale index' });
    await writeFile(path.join(root, 'file.txt'), 'new index');
    await git('add', '.');
    await reject('repository/execute', { preparation: commit.id }, /changed/i);
    assert.equal(await git('show', ':file.txt'), 'new index');
});

test('oversized changed content is explicitly unavailable rather than an incomplete freshness check', async t => {
    const { root, live, token } = await repositoryFixture(t);
    const file = path.join(root, 'oversized.bin');
    await writeFile(file, '');
    await truncate(file, 64 * 1024 * 1024 + 1);
    const response = await fetch(new URL('api/repository', live.url), { headers: { 'X-Workbench-Token': token } });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /64 MiB.*externally/i);
});

test('commit preparation rejects empty messages, empty indexes and untrusted action fields', async t => {
    const { request, reject } = await repositoryFixture(t);
    const { version } = await request();
    await reject('repository/prepare', { action: 'commit', version, message: '   ' }, /message/i);
    await reject('repository/prepare', { action: 'commit', version, message: 'No staged files' }, /stage/i);
    await reject('repository/prepare', { action: 'stage', version, paths: ['../outside'], root: 'elsewhere' }, /fields|parameters|select/i);
    await reject('repository/prepare', { action: 'commit', version, message: 'No staged files', amend: true }, /fields|parameters/i);
});

test('commit failures honor hooks and signing and leave the index available for retry', async t => {
    const { root, git, request, act } = await repositoryFixture(t);
    await writeFile(path.join(root, 'file.txt'), 'staged content');
    await act('stage');
    const hooks = path.join(root, '.git', 'hooks');
    await writeFile(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho "Fixture hook refused commit" >&2\nexit 1\n', { mode: 0o755 });
    const failCommit = async () => {
        const { version } = await request();
        const prepared = await request('repository/prepare', { action: 'commit', version, message: 'Keep my draft' });
        await request('repository/execute', { preparation: prepared.id });
        let current;
        do { current = await request(); } while (current.operation.state === 'running');
        assert.equal(current.operation.state, 'failed');
        assert.equal(current.commitDraft, 'Keep my draft');
        assert.match(await git('show', ':file.txt'), /staged content/);
        return current.operation;
    };
    assert.match((await failCommit()).message, /Fixture hook refused commit/);
    const reopened = await serveWorkbench(createWorkbench(path.join(root, 'state.json'), assert.fail, { projectRoot: root }), assert.fail);
    t.after(() => reopened.close());
    const reopenedToken = (await (await fetch(reopened.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const reopenedSnapshot = await (await fetch(new URL('api/repository', reopened.url),
        { headers: { 'X-Workbench-Token': reopenedToken } })).json();
    assert.equal(reopenedSnapshot.commitDraft, 'Keep my draft');
    await rm(path.join(hooks, 'pre-commit'));
    await git('config', 'commit.gpgsign', 'true');
    await git('config', 'gpg.program', 'workbench-nonexistent-signing-fixture');
    assert.match((await failCommit()).message, /sign|gpg/i);
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'user.name', '');
    assert.match((await failCommit()).message, /ident|name|author/i);
    await git('config', 'user.name', 'Test');
    await act('commit', undefined, 'Successful retry');
    assert.equal(await git('log', '-1', '--format=%s'), 'Successful retry');
});

test('excessive hook output is an uncertain outcome rather than a safe retry', async t => {
    const { root, git, request, act } = await repositoryFixture(t);
    await writeFile(path.join(root, 'file.txt'), 'content');
    await act('stage');
    await writeFile(path.join(root, '.git', 'hooks', 'pre-commit'),
        '#!/bin/sh\nhead -c 1100000 /dev/zero | tr "\\000" x >&2\n', { mode: 0o755 });
    const { version } = await request();
    const prepared = await request('repository/prepare', { action: 'commit', version, message: 'Output limit' });
    await request('repository/execute', { preparation: prepared.id });
    let snapshot;
    do { snapshot = await request(); } while (snapshot.operation.state === 'running');
    assert.equal(snapshot.operation.state, 'uncertain');
    assert.match(snapshot.operation.message, /check git status|inspect/i);
    assert.equal(await git('show', ':file.txt'), 'content');
});

test('whole-file stage and unstage support unborn HEAD, literal names, renames and deletion', async t => {
    const { root, git, act } = await repositoryFixture(t);
    const files = ['-leading.txt', 'space name.txt', '[literal].txt', 'unicod\u00e9.txt'];
    for (const file of files) await writeFile(path.join(root, file), 'new\n');
    await act('stage');
    assert.equal((await git('ls-files', '-z')).split('\0').filter(Boolean).length, 4);
    await act('unstage', ['[literal].txt']);
    assert.ok(!(await git('ls-files', '-z')).includes('[literal]'));
    assert.equal(await readFile(path.join(root, '[literal].txt'), 'utf8'), 'new\n');
    await act('stage', ['[literal].txt']);
    await act('commit', undefined, 'Initial files');
    await git('mv', '--', 'space name.txt', 'renamed.txt');
    await rm(path.join(root, '-leading.txt'));
    await act('stage');
    await act('unstage');
    assert.equal(await git('diff', '--cached'), '');
    assert.equal(await readFile(path.join(root, 'renamed.txt'), 'utf8'), 'new\n');
    await act('stage');
    await act('commit', undefined, 'Rename and delete');
    assert.match(await git('ls-tree', '--name-only', 'HEAD'), /renamed.txt/);
    assert.ok(!(await git('ls-tree', '--name-only', 'HEAD')).includes('-leading.txt'));
});

test('repository operations are single-owner and survive replacement of the project view', async t => {
    const { root, git, request, reject, live, token } = await repositoryFixture(t, { manageWorkflowBranches: true });
    await writeFile(path.join(root, 'file.txt'), 'content');
    await git('add', '.');
    await git('commit', '-qm', 'Base');
    const linked = path.join(root, '.git', 'linked-checkout');
    await git('worktree', 'add', '-q', '-b', 'topic', linked);
    const state = await request('state');
    const created = await request('create', { revision: state.revision, workflow: 'feature', title: 'Ownership fixture', context: '' });
    const work = created.items[0];
    await writeFile(path.join(root, 'file.txt'), 'changed');
    await git('add', '--', 'file.txt');
    const hooks = path.join(root, '.git', 'hooks');
    const gate = path.join(root, '.git', 'release-hook');
    await writeFile(path.join(hooks, 'pre-commit'), '#!/bin/sh\nwhile ! test -f "$(git rev-parse --git-path release-hook)"; do sleep 0.1; done\n',
        { mode: 0o755 });
    const snapshot = await request();
    const prepared = await request('repository/prepare', { action: 'commit', version: snapshot.version, message: 'Gated commit' });
    const other = await request('repository/prepare', { action: 'commit', version: snapshot.version, message: 'Duplicate' });
    let read = request;
    let winner;
    try {
        const results = await Promise.all([prepared, other].map(async (preparation, index) => {
            const response = await fetch(new URL('api/repository/execute', live.url), { method: 'POST',
                headers: { 'X-Workbench-Token': token, 'Content-Type': 'application/json' },
                body: JSON.stringify({ preparation: preparation.id }) });
            return { ok: response.ok, body: await response.json(), message: index === 0 ? 'Gated commit' : 'Duplicate' };
        }));
        assert.equal(results.filter(result => result.ok).length, 1, 'Only one execution may acquire repository ownership');
        winner = results.find(result => result.ok);
        assert.match(results.find(result => !result.ok).body.error, /owns this repository/i);
        await reject('start', { revision: created.revision, workId: work.id, stepId: work.currentStepId,
            workflowBranch: 'feature/blocked' }, /owns this repository/i);
        const linkedBoard = createWorkbench(path.join(root, '.git', 'linked-state.json'), assert.fail, { projectRoot: linked });
        live.setProject(linkedBoard);
        let nextToken = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
        await writeFile(path.join(linked, 'linked.txt'), 'linked content');
        const linkedSnapshot = await (await fetch(new URL('api/repository', live.url),
            { headers: { 'X-Workbench-Token': nextToken } })).json();
        assert.equal(linkedSnapshot.operation, null, 'Operation outcomes stay scoped to their checkout');
        const linkedPrepare = await fetch(new URL('api/repository/prepare', live.url), { method: 'POST',
            headers: { 'X-Workbench-Token': nextToken, 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'stage', version: linkedSnapshot.version, paths: ['linked.txt'] }) });
        const linkedPreparation = await linkedPrepare.json();
        const blocked = await fetch(new URL('api/repository/execute', live.url), { method: 'POST',
            headers: { 'X-Workbench-Token': nextToken, 'Content-Type': 'application/json' },
            body: JSON.stringify({ preparation: linkedPreparation.id }) });
        assert.equal(blocked.ok, false, 'Linked worktrees share mutation coordination');
        assert.match((await blocked.json()).error, /owns this repository/i);
        live.setProject(createWorkbench(path.join(root, 'state.json'), assert.fail, { projectRoot: root }));
        nextToken = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
        read = async () => (await fetch(new URL('api/repository', live.url), { headers: { 'X-Workbench-Token': nextToken } })).json();
        const { operation } = await read();
        assert.equal(operation.id, winner.body.id);
        assert.equal(operation.state, 'running');
    } finally {
        await writeFile(gate, 'release');
    }
    let current;
    do { await new Promise(resolve => setTimeout(resolve, 20)); current = await read(); }
    while (current.operation.state === 'running');
    assert.equal(current.operation.id, winner.body.id);
    assert.equal(current.operation.state, 'succeeded');
    assert.equal(await git('log', '-1', '--format=%s'), winner.message);
});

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

for (const route of ['repository', 'repository/history', 'repository/files',
    'repository/content?path=file.txt', 'repository/diff?path=file.txt&side=staged',
    `repository/revision?oid=${'a'.repeat(40)}`,
    `repository/revision-content?oid=${'a'.repeat(40)}&path=file.txt`,
    `repository/comparison?from=${'a'.repeat(40)}&to=working`]) test(`${route} requests reject late results when the active project changes`, async t => {
    let started;
    const reading = new Promise(resolve => { started = resolve; });
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const live = await serveWorkbench({
        getRepositorySnapshot: async () => { started(); return pending; },
        getRepositoryHistory: async () => { started(); return pending; },
        getRepositoryFiles: async () => { started(); return pending; },
        getRepositoryContent: async () => { started(); return pending; },
        getRepositoryDiff: async () => { started(); return pending; },
        getRepositoryRevision: async () => { started(); return pending; },
        getRepositoryRevisionContent: async () => { started(); return pending; },
        getRepositoryComparison: async () => { started(); return pending; }
    }, assert.fail);
    t.after(() => live.close());
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const response = fetch(new URL(`api/${route}`, live.url), { headers: { 'X-Workbench-Token': token } });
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
    const files = await (await fetch(new URL('api/repository/files', live.url),
        { headers: { 'X-Workbench-Token': token } })).json();
    assert.deepEqual(files.files.find(file => file.path === 'file.txt'),
        { path: 'file.txt', kind: 'file', index: 'U', worktree: 'U' });
    const commit = await fetch(new URL('api/repository/prepare', live.url), { method: 'POST',
        headers: { 'X-Workbench-Token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'commit', version: snapshot.version, message: 'Must not continue a merge' }) });
    assert.equal(commit.status, 400);
    assert.match((await commit.json()).error, /active Git operation|conflicts/i);
    const unstage = await fetch(new URL('api/repository/prepare', live.url), { method: 'POST',
        headers: { 'X-Workbench-Token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'unstage', version: snapshot.version, paths: ['file.txt'] }) });
    assert.equal(unstage.status, 400, 'Unstage must not clear unresolved index entries');
    assert.match((await unstage.json()).error, /select|conflict/i);
    assert.match((await git('ls-files', '--unmerged')).stdout, /file.txt/);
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
