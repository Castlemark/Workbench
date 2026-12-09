import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { createProjects, projectPaths } from '../src/projects.mjs';
import { activateProject } from '../src/project-activation.mjs';
import { serveWorkbench } from '../src/server.mjs';
import { createSetupActions, inspectSetup, installMattPocockSkills, requireSetup } from '../src/setup.mjs';
import { createProjectSkillSetup, projectSetupSkill } from '../src/project-skill-setup.mjs';

const [a, b, chosenPath, missing] = ['a', 'b', 'c with spaces', 'missing'].map(name => path.resolve('test projects', name));

test('Git panel visibility is validated and isolated by project', async t => {
    const saved = new Map();
    const board = { getState: async () => ({}) };
    const live = await serveWorkbench(board, assert.fail);
    t.after(() => live.close());
    const activate = async key => {
        live.setProject(board, undefined, undefined, {
            load: async () => saved.get(key) === true,
            save: async open => { saved.set(key, open); }
        });
        const page = await (await fetch(live.url)).text();
        return { 'X-Workbench-Token': page.match(/name="workbench-token" content="([^"]+)"/)[1] };
    };
    const state = headers => fetch(new URL('api/state', live.url), { headers }).then(response => response.json());
    const save = (headers, input) => fetch(new URL('api/git-panel-visibility', live.url), {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(input)
    });
    const first = await activate(a);
    assert.equal((await state(first)).gitPanelOpen, false);
    assert.equal((await save(first, { open: 'true' })).status, 400);
    assert.equal((await save({}, { open: true })).status, 403);
    assert.equal((await save(first, { open: true })).status, 200);
    const second = await activate(b);
    assert.equal((await state(second)).gitPanelOpen, false);
    assert.equal((await save(first, { open: false })).status, 403);
    const reopened = await activate(a);
    assert.equal((await state(reopened)).gitPanelOpen, true);
    assert.equal((await save(reopened, { open: false })).status, 200);
    assert.equal((await state(reopened)).gitPanelOpen, false);
});

test('repository setup gates workflow creation until the skill writes its configuration and the session is deleted', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-project-setup-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const attemptFile = path.join(root, 'local-profile', 'setup');
    let sessionId;
    let busy = true;
    let cleanupError;
    const removed = [];
    const reserved = Promise.withResolvers();
    const delivered = Promise.withResolvers();
    const hub = {
        async start({ skill, prompt, attachments, acquireSessionId }) {
            assert.equal(skill, projectSetupSkill);
            assert.match(prompt, /Follow the skill's confirmation steps/);
            assert.equal(attachments[0].data.length, 80000);
            sessionId = await acquireSessionId();
            assert.equal(await readFile(attemptFile, 'utf8'), sessionId);
            reserved.resolve();
            await delivered.promise;
            return { sessionId };
        },
        async hasSession(id) { return id === sessionId && !removed.includes(id); },
        async remove(id, options) {
            assert.equal(options.requireIdle, true);
            if (busy) throw Object.assign(new Error('Fixture session is still running.'), { code: 'SESSION_BUSY' });
            if (cleanupError) throw cleanupError;
            removed.push(id);
        }
    };
    const board = {
        skillSetup: createProjectSkillSetup(root, hub, attemptFile), getState: async () => ({}),
        createWork: async () => ({ createdId: 'workflow' })
    };
    const live = await serveWorkbench(board, assert.fail, hub);
    try {
        const page = await (await fetch(live.url)).text();
        const token = page.match(/name="workbench-token" content="([^"]+)"/)[1];
        const post = (route, input = {}) => fetch(new URL(`api/${route}`, live.url), {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Workbench-Token': token }, body: JSON.stringify(input)
        });
        assert.equal((await post('create')).status, 409);
        const start = post('project-skill-setup/start', { attachments: [{ data: 'a'.repeat(80000) }] });
        const starting = await Promise.race([reserved.promise.then(() => true), start.then(() => false)]);
        try {
            assert.equal(starting, true, 'The setup request reaches session reservation');
            const snapshot = await (await fetch(new URL('api/state', live.url), { headers: { 'X-Workbench-Token': token } })).json();
            assert.deepEqual(snapshot.skillSetup, { skill: projectSetupSkill, sessionId: null });
        } finally {
            delivered.resolve();
        }
        const started = await (await start).json();
        assert.ok(sessionId);
        assert.deepEqual(started, { sessionId });
        assert.equal((await post('project-skill-setup/finish')).status, 409);
        assert.deepEqual(removed, []);
        const docs = path.join(root, 'docs', 'agents');
        await mkdir(docs, { recursive: true });
        await writeFile(path.join(docs, 'issue-tracker.md'), '# Local tracker');
        await writeFile(path.join(docs, 'domain.md'), '# Domain docs');
        board.skillSetup = createProjectSkillSetup(root, hub, attemptFile);
        await board.skillSetup.recover();
        assert.deepEqual(await board.skillSetup.status(), { skill: projectSetupSkill, sessionId });
        assert.equal(board.skillSetup.ownsSession(sessionId), true);
        assert.equal((await post('create')).status, 409);
        assert.equal((await post('project-skill-setup/finish')).status, 409);
        assert.equal(await readFile(attemptFile, 'utf8'), sessionId);
        busy = false;
        cleanupError = new Error('Fixture session deletion failed.');
        await assert.rejects(board.skillSetup.finish(), /session deletion failed/);
        board.skillSetup = createProjectSkillSetup(root, hub, attemptFile);
        await board.skillSetup.recover();
        assert.deepEqual(await board.skillSetup.status(), { skill: projectSetupSkill, sessionId });
        cleanupError = undefined;
        assert.deepEqual(await (await post('project-skill-setup/finish')).json(), { skillSetup: null });
        assert.deepEqual(removed, [sessionId]);
        assert.deepEqual(await (await post('create')).json(), { createdId: 'workflow' });
        const restarted = createProjectSkillSetup(root, hub, attemptFile);
        await restarted.recover();
        assert.equal(await restarted.status(), null);
    } finally {
        await live.close();
    }
});

test('a failed project preference write leaves the previous dashboard usable', async t => {
    const live = await serveWorkbench({ getState: async () => ({ project: 'old' }) }, assert.fail);
    t.after(() => live.close());
    const page = await (await fetch(live.url)).text();
    const token = page.match(/name="workbench-token" content="([^"]+)"/)[1];
    let disposed = false;
    await assert.rejects(activateProject({
        prepare: async () => ({ board: { getState: async () => ({ project: 'new' }) }, dispose: async () => { disposed = true; } }),
        beforeCommit: async () => { throw new Error('cannot save preferences'); },
        commit: next => live.setProject(next.board, null),
        reportError: assert.fail
    }), /cannot save preferences/);
    assert.equal(disposed, true);
    const response = await fetch(new URL('api/state', live.url), { headers: { 'X-Workbench-Token': token } });
    assert.deepEqual(await response.json(), { project: 'old' });
});

test('switching projects closes the old session stream before its hub emits release', { timeout: 5000 }, async t => {
    let publish;
    let removed = 0;
    const subscription = Promise.withResolvers();
    const unsubscribed = Promise.withResolvers();
    const live = await serveWorkbench(
        { getState: async () => ({ project: 'old' }), ownsSession: async id => id === 'old-session' },
        assert.fail,
        { subscribe: async (_id, write) => {
            publish = write;
            write({ type: 'fixture' });
            await subscription.promise;
            return () => {
                removed += 1;
                unsubscribed.resolve();
            };
        } }
    );
    t.after(() => live.close());
    const token = async () => (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const oldToken = await token();
    const streamUrl = new URL('api/agent/events', live.url);
    streamUrl.search = new URLSearchParams({ sessionId: 'old-session', token: oldToken });
    const stream = await fetch(streamUrl, { signal: AbortSignal.timeout(5000) });
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /fixture/);
    await activateProject({
        prepare: async () => ({ board: { getState: async () => ({ project: 'new' }) }, dispose: assert.fail }),
        beforeCommit: async () => {},
        commit: next => {
            live.setProject(next.board, null);
            publish({ type: 'workbench.released' });
            subscription.resolve();
        },
        reportError: assert.fail
    });
    assert.equal((await reader.read()).done, true);
    await unsubscribed.promise;
    const state = supplied => fetch(new URL('api/state', live.url), { headers: { 'X-Workbench-Token': supplied } });
    assert.equal((await state(oldToken)).status, 403);
    assert.deepEqual(await (await state(await token())).json(), { project: 'new' });
    assert.equal(removed, 1);
});

test('a session write cannot dispatch after a project switch during ownership lookup', async t => {
    const lookupStarted = Promise.withResolvers();
    const ownership = Promise.withResolvers();
    let aborts = 0;
    const live = await serveWorkbench({
        async ownsSession() {
            lookupStarted.resolve();
            return ownership.promise;
        }
    }, assert.fail, { abort: () => { aborts++; } });
    t.after(() => live.close());
    const page = await (await fetch(live.url)).text();
    const token = page.match(/name="workbench-token" content="([^"]+)"/)[1];
    const pending = fetch(new URL('api/agent/abort', live.url), {
        method: 'POST',
        headers: { 'X-Workbench-Token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'old-session' }),
        signal: AbortSignal.timeout(5000)
    });
    await Promise.race([lookupStarted.promise, pending.then(response => assert.fail(`Unexpected response: ${response.status}`))]);
    live.setProject({}, null);
    ownership.resolve(true);
    const response = await pending;
    assert.equal(response.status, 403);
    assert.equal(aborts, 0);
});

test('an open side tab reloads only when Workbench comes back with a fresh token', async () => {
    const token = 'a'.repeat(64);
    const replacement = 'b'.repeat(64);
    const callbacks = [];
    const listeners = new Map();
    let activeToken = token;
    let reloads = 0;
    runInNewContext(await readFile(new URL('../src/side-tab.mjs', import.meta.url), 'utf8'), {
        AbortSignal,
        document: { querySelector: () => ({ content: token }) },
        location: { reload: () => { reloads += 1; } },
        window: { addEventListener() {} },
        EventSource: class {
            addEventListener(event, listener) { listeners.set(event, listener); }
        },
        setTimeout: callback => callbacks.push(callback),
        clearTimeout() {},
        fetch: async () => ({
            ok: true,
            text: async () => `<meta name="workbench-token" content="${activeToken}"><script src="/side-tab.mjs"></script>`
        })
    });
    listeners.get('error')();
    await callbacks.shift()();
    assert.equal(reloads, 0);
    activeToken = replacement;
    await callbacks.shift()();
    assert.equal(reloads, 1);
});

function fixture({ chosen = null, repositories = [a, b, chosenPath], prefs, active = a, beforeOpen, onSwitch } = {}) {
    let saved = prefs ?? { repository: a, chat: { model: 'smart' } };
    let current = active;
    const switched = [];
    const projects = createProjects({
        prefs: { read: async () => saved, update: async change => { saved = change(saved); } },
        isRepository: directory => repositories.includes(directory),
        choose: async () => chosen,
        switchTo: async repository => { await onSwitch?.(repository); switched.push(repository); current = repository; },
        current: () => current,
        busyCount: () => 0,
        beforeOpen
    });
    return { projects, switched, saved: () => saved };
}

test('older preferences with only a repository become a one-project list', () => {
    assert.deepEqual(projectPaths({ repository: a }), [a]);
    assert.deepEqual(projectPaths({ repository: a, projects: [b, a, 'relative', 3] }), [b, a]);
});

test('startup only reopens an available last project; the home screen can offer other remembered projects', async () => {
    assert.equal(await fixture({ prefs: {} }).projects.startupProject(), null);
    assert.equal(await fixture().projects.startupProject(), a);
    const { projects, switched } = fixture({ prefs: { repository: missing, projects: [a] }, active: null });
    assert.equal(await projects.startupProject(), null);
    const listed = await projects.list();
    assert.equal(listed.lastOpened, missing);
    assert.deepEqual(listed.projects.map(project => [project.path, project.available]), [[a, true], [missing, false]]);
    assert.deepEqual(switched, []);
});

test('projects are remembered once, report missing folders, and switch only to known repositories', async () => {
    const { projects, switched, saved } = fixture();
    await projects.remember(b);
    await projects.remember(missing);
    await projects.remember(b);
    assert.deepEqual(saved().projects, [a, b, missing]);
    assert.equal(saved().repository, b);
    assert.equal(saved().chat.model, 'smart');
    const listed = await projects.list();
    assert.deepEqual(listed.projects.map(project => [project.name, project.available]), [['a', true], ['b', true], ['missing', false]]);

    await assert.rejects(projects.open({ path: chosenPath }), { code: 'NOT_FOUND' });
    await assert.rejects(projects.open({ path: missing }), { code: 'NOT_FOUND' });
    await assert.rejects(projects.open(null), { code: 'NOT_FOUND' });
    assert.equal((await projects.open({ path: a })).opening, a);
    await projects.open({ path: b });
    assert.deepEqual(switched, [b]);
});

test('removing keeps the open project and never touches other preferences', async () => {
    const { projects, saved } = fixture();
    await projects.remember(b);
    await projects.remember(a);
    await assert.rejects(projects.remove({ path: a }), { code: 'INVALID_INPUT' });
    const listed = await projects.remove({ path: b });
    assert.deepEqual(listed.projects.map(project => project.path), [a]);
    assert.equal(saved().repository, a);
    assert.equal(saved().chat.model, 'smart');
});

test('adding a project remembers and opens a chosen repository root only', async () => {
    assert.deepEqual(await fixture().projects.add(), { canceled: true });
    await assert.rejects(fixture({ chosen: missing }).projects.add(), { code: 'INVALID_INPUT' });
    const { projects, switched, saved } = fixture({ chosen: chosenPath });
    assert.deepEqual(await projects.add(), { opening: chosenPath, added: chosenPath, name: 'c with spaces', changed: true });
    assert.deepEqual(switched, [chosenPath]);
    assert.deepEqual(saved().projects, [a, chosenPath]);
});

test('project routes require the request token and are absent without a project host', async t => {
    const board = { getState: async () => ({}) };
    const { projects } = fixture();
    const live = await serveWorkbench(board, async () => {}, null, projects);
    const bare = await serveWorkbench(board, async () => {}, null);
    t.after(() => Promise.all([live.close(), bare.close()]));
    const tokenFor = async server => (await (await fetch(server.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const token = await tokenFor(live);
    assert.equal((await fetch(new URL('api/projects', live.url))).status, 403);
    const listed = await (await fetch(new URL('api/projects', live.url), { headers: { 'X-Workbench-Token': token } })).json();
    assert.equal(listed.current, a);
    const remove = await fetch(new URL('api/projects/remove', live.url), {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Workbench-Token': token }, body: JSON.stringify({ path: a })
    });
    assert.equal(remove.status, 400);
    assert.equal((await fetch(new URL('api/projects', bare.url), { headers: { 'X-Workbench-Token': await tokenFor(bare) } })).status, 404);
});

test('dictation only sends bounded, authorized microphone audio to the local transcriber', async t => {
    const calls = [];
    const board = { getState: async () => ({}) };
    const live = await serveWorkbench(board, assert.fail, null, null, {
        dictation: {
            transcribe: async audio => {
                calls.push(audio);
                return 'Draft text';
            }
        }
    });
    t.after(() => live.close());
    const page = await (await fetch(live.url)).text();
    const token = page.match(/name="workbench-token" content="([^"]+)"/)[1];
    const record = (body, supplied = token) => fetch(new URL('api/dictation', live.url), {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Workbench-Token': supplied }, body
    });
    const audio = Buffer.from([1, 0, 2, 0]);
    assert.equal((await record(audio, '')).status, 403);
    assert.equal((await record(Buffer.of(1))).status, 400);
    assert.equal((await record(Buffer.alloc(960_002))).status, 400);
    assert.deepEqual(await (await record(audio)).json(), { text: 'Draft text' });
    assert.deepEqual(calls, [audio]);
});

test('checking dictation status never installs the model without an authorized install request', async t => {
    let installed = false;
    const live = await serveWorkbench({}, assert.fail, null, null, {
        dictation: {
            status: async () => ({ installed }),
            install: async () => ({ installed: installed = true })
        }
    });
    t.after(() => live.close());
    const page = await (await fetch(live.url)).text();
    const token = page.match(/name="workbench-token" content="([^"]+)"/)[1];
    const headers = { 'X-Workbench-Token': token };
    const status = () => fetch(new URL('api/dictation/status', live.url), { headers }).then(response => response.json());
    const installUrl = new URL('api/dictation/install', live.url);
    assert.deepEqual(await status(), { installed: false });
    assert.equal((await fetch(installUrl, { method: 'POST' })).status, 403);
    assert.deepEqual(await status(), { installed: false });
    assert.deepEqual(await (await fetch(installUrl, { method: 'POST', headers })).json(), { installed: true });
    assert.deepEqual(await status(), { installed: true });
});

test('returning home keeps the address and remembered project but discards the dashboard token', async t => {
    const board = { getState: async () => ({ repository: a }) };
    const { projects, saved } = fixture({
        beforeOpen: () => requireSetup(checkSetup),
        onSwitch: repository => live.setProject(repository ? board : null, null)
    });
    const checkSetup = async () => ({ authenticated: false, missingSkills: [], ready: false });
    const live = await serveWorkbench(board, assert.fail, null, projects, { checkSetup });
    t.after(() => live.close());
    const tokenFrom = page => page.match(/name="workbench-token" content="([^"]+)"/)[1];
    const request = (route, token, input) => fetch(new URL(`api/${route}`, live.url), {
        headers: { 'X-Workbench-Token': token, ...(input ? { 'Content-Type': 'application/json' } : {}) },
        ...(input ? { method: 'POST', body: JSON.stringify(input) } : {})
    });
    const dashboard = await (await fetch(live.url)).text();
    const dashboardToken = tokenFrom(dashboard);
    assert.match(dashboard, /Work queue/);
    assert.equal((await request('projects/home', '', {})).status, 403);
    assert.equal((await request('projects/home', dashboardToken, {})).status, 200);

    const home = await (await fetch(live.url)).text();
    const homeToken = tokenFrom(home);
    assert.match(home, /Welcome to Workbench/);
    assert.equal((await request('state', dashboardToken)).status, 403);
    assert.equal((await request('state', homeToken)).status, 404);
    assert.equal((await request('projects/home', homeToken, {})).status, 404);
    assert.deepEqual(await (await request('projects', homeToken)).json(), {
        current: null, lastOpened: a, busy: 0, projects: [{ path: a, name: 'a', available: true }]
    });
    assert.deepEqual(saved(), { repository: a, chat: { model: 'smart' } });
    assert.equal((await request('projects/open', homeToken, { path: a })).status, 409);
});

test('home, dashboard, and ticket pages share the desktop icon as their favicon', async t => {
    const live = await serveWorkbench(null, assert.fail, null, null);
    t.after(() => live.close());
    const expected = await readFile(new URL('../assets/workbench-icon.png', import.meta.url));

    async function checkFavicon(page) {
        const html = await (await fetch(new URL(page, live.url))).text();
        const href = /<link rel="icon" type="image\/png" href="([^"]+)">/.exec(html)?.[1];
        assert.ok(href, `${page} should link its favicon`);
        const icon = await fetch(new URL(href, live.url));
        assert.equal(icon.status, 200);
        assert.equal(icon.headers.get('content-type'), 'image/png');
        assert.deepEqual(Buffer.from(await icon.arrayBuffer()), expected);
    }

    await checkFavicon('/');
    live.setProject({}, null);
    await checkFavicon('/');
    await checkFavicon('/ticket.html');
});

test('side-tab shutdown waits for the last tab and survives reconnecting even with active work', { timeout: 20000 }, async t => {
    let shutdowns = 0;
    let notifyShutdown;
    const shutdown = new Promise(resolve => { notifyShutdown = resolve; });
    const live = await serveWorkbench(null, assert.fail, null, null, {
        onLastTabClosed: () => { shutdowns += 1; notifyShutdown(); }
    });
    t.after(() => live.close());
    const events = new URL('/api/side-tab/events', live.url);
    async function openTab() {
        const html = await (await fetch(live.url)).text();
        assert.match(html, /src="\/side-tab\.mjs"/);
        const url = new URL(events);
        url.searchParams.set('token', html.match(/name="workbench-token" content="([^"]+)"/)[1]);
        const controller = new AbortController();
        const stream = await fetch(url, { signal: controller.signal });
        assert.equal(stream.status, 200);
        assert.match(stream.headers.get('content-type'), /text\/event-stream/);
        return () => controller.abort();
    }

    assert.equal((await fetch(events)).status, 403);
    const closeFirst = await openTab();
    const closeSecond = await openTab();
    closeFirst();
    live.setProject({}, { busyCount: () => 1 });
    await delay(5100);
    assert.equal(shutdowns, 0);
    closeSecond();
    await delay(50);
    const closeReplacement = await openTab();
    await delay(5100);
    assert.equal(shutdowns, 0);
    closeReplacement();
    await shutdown;
    assert.equal(shutdowns, 1);
});

test('home stays locked until Copilot is signed in and every required plugin skill is usable', async t => {
    let authenticated = false;
    const pluginSkills = ['code-review', 'codebase-design', 'diagnosing-bugs', 'grill-with-docs', 'grilling',
        'implement', 'implement-spec', 'improve-codebase-architecture', 'setup-matt-pocock-skills', 'tdd', 'to-spec', 'to-tickets', 'wayfinder']
        .map(name => ({ name, commandName: `mattpocock-skills:${name}`, source: 'plugin', enabled: true, userInvocable: true }));
    pluginSkills.find(skill => skill.name === 'tdd').enabled = false;
    pluginSkills.find(skill => skill.name === 'code-review').userInvocable = false;
    const checkSetup = () => inspectSetup({
        getAuthStatus: async () => ({ isAuthenticated: authenticated }),
        rpc: { skills: { discover: async () => ({ skills: pluginSkills }) } }
    });

    const { projects, switched, saved } = fixture({
        active: null, chosen: chosenPath, beforeOpen: () => requireSetup(checkSetup),
        onSwitch: repository => live.setProject({ getState: async () => ({ repository }) }, null)
    });
    const live = await serveWorkbench(null, assert.fail, null, projects, {
        checkSetup
    });
    t.after(() => live.close());
    const html = await (await fetch(live.url)).text();
    assert.match(html, /Welcome to Workbench/);
    assert.match(html, /aria-label="Workbench home"/);
    const token = html.match(/name="workbench-token" content="([^"]+)"/)[1];
    const get = route => fetch(new URL(`api/${route}`, live.url), { headers: { 'X-Workbench-Token': token } });
    const post = (route, input) => fetch(new URL(`api/${route}`, live.url), {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Workbench-Token': token }, body: JSON.stringify(input)
    });
    assert.equal((await fetch(new URL('api/setup', live.url))).status, 403);
    assert.equal((await get('state')).status, 404);
    assert.equal((await get('agent/catalog')).status, 404);
    assert.equal((await (await get('projects')).json()).current, null);
    const missingSkills = ['mattpocock-skills:code-review', 'tdd'];
    assert.deepEqual(await (await get('setup')).json(), { authenticated: false, missingSkills, ready: false });
    authenticated = true;
    assert.deepEqual(await (await get('setup')).json(), { authenticated: true, missingSkills, ready: false });
    assert.equal((await post('projects/add', {})).status, 409);
    assert.equal((await post('projects/open', { path: a })).status, 409);
    assert.equal(saved().repository, a);
    assert.deepEqual(switched, []);

    pluginSkills.forEach(skill => { skill.enabled = true; skill.userInvocable = true; });
    authenticated = false;
    assert.deepEqual(await (await get('setup')).json(), { authenticated: false, missingSkills: [], ready: false });
    assert.equal((await post('projects/add', {})).status, 409);
    authenticated = true;
    assert.deepEqual(await (await get('setup')).json(), { authenticated: true, missingSkills: [], ready: true });
    const added = await post('projects/add', {});
    assert.equal(added.status, 200);
    assert.deepEqual(await added.json(), { opening: chosenPath, added: chosenPath, name: 'c with spaces', changed: true });
    assert.deepEqual(switched, [chosenPath]);
    const dashboard = await (await fetch(live.url)).text();
    assert.match(dashboard, /Work queue/);
    assert.equal((await get('state')).status, 403);
    const dashboardToken = dashboard.match(/name="workbench-token" content="([^"]+)"/)[1];
    assert.notEqual(dashboardToken, token);
    const state = await fetch(new URL('api/state', live.url), { headers: { 'X-Workbench-Token': dashboardToken } });
    assert.deepEqual(await state.json(), { repository: chosenPath });
});

test('setup actions require a request token and return the refreshed status', async t => {
    const calls = [];
    const { projects } = fixture({ active: null });
    const live = await serveWorkbench(null, assert.fail, null, projects, {
        signIn: async () => {
            calls.push('sign-in');
            return { authenticated: true, missingSkills: ['tdd'], ready: false };
        },
        installSkills: async () => {
            calls.push('install');
            return { authenticated: true, missingSkills: [], ready: true };
        }
    });
    t.after(() => live.close());
    const html = await (await fetch(live.url)).text();
    const token = html.match(/name="workbench-token" content="([^"]+)"/)[1];
    const post = (route, headers) => fetch(new URL(`api/setup/${route}`, live.url), {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}'
    });
    assert.equal((await post('sign-in')).status, 403);
    assert.equal((await post('install-skills', { 'X-Workbench-Token': token, Origin: 'https://example.com' })).status, 403);
    assert.deepEqual(calls, []);
    assert.equal((await (await post('sign-in', { 'X-Workbench-Token': token })).json()).ready, false);
    assert.equal((await (await post('install-skills', { 'X-Workbench-Token': token })).json()).ready, true);
    assert.deepEqual(calls, ['sign-in', 'install']);
});

test('skills setup installs the official plugin and refuses a mismatched marketplace', async () => {
    const calls = [];
    let marketplaces = [{ name: 'mattpocock', source: 'GitHub: other/skills' }];
    const client = {
        rpc: {
            plugins: {
                list: async () => ({ plugins: [] }),
                marketplaces: {
                    list: async () => ({ marketplaces }),
                    add: async input => calls.push(input)
                },
                install: async input => calls.push(input)
            },
            skills: { discover: async () => ({ skills: [] }) }
        }
    };
    await assert.rejects(installMattPocockSkills(client), { code: 'SETUP_ACTION_FAILED' });
    assert.deepEqual(calls, []);
    marketplaces = [];
    await installMattPocockSkills(client);
    assert.deepEqual(calls, [{ source: 'mattpocock/skills' }, { source: 'mattpocock-skills@mattpocock' }]);
});

test('refresh cancels a pending sign-in while focus checks and duplicate clicks leave it alone', async t => {
    let runs = 0;
    let cancellations = 0;
    let authenticated = false;
    let finishSignIn;
    const actions = createSetupActions({
        checkSetup: async () => ({ authenticated, missingSkills: [], ready: authenticated }),
        signIn: ({ signal }) => {
            runs++;
            return new Promise((resolve, reject) => {
                finishSignIn = () => { authenticated = true; resolve(); };
                signal.addEventListener('abort', () => {
                    cancellations++;
                    reject(signal.reason);
                }, { once: true });
            });
        },
        reportError: assert.fail
    });
    const live = await serveWorkbench(null, assert.fail, null, null, actions);
    t.after(async () => { await actions.cancelSignIn(); await live.close(); });
    async function client() {
        const html = await (await fetch(live.url)).text();
        const token = html.match(/name="workbench-token" content="([^"]+)"/)[1];
        return async (route, method = 'GET') => {
            const response = await fetch(new URL(`api/${route}`, live.url), {
                headers: { 'X-Workbench-Token': token, 'Content-Type': 'application/json' },
                ...(method === 'POST' ? { method, body: '{}' } : {})
            });
            assert.equal(response.status, 200);
            return response.json();
        };
    }

    const first = await client();
    assert.equal((await first('setup/cancel-sign-in', 'POST')).signIn.pending, false);
    assert.equal(runs, 0);
    assert.equal((await first('setup/sign-in', 'POST')).signIn.pending, true);
    const reloaded = await client();
    assert.equal((await reloaded('setup')).signIn.pending, true);
    assert.equal((await reloaded('setup/sign-in', 'POST')).signIn.pending, true);
    assert.equal(runs, 1);
    assert.deepEqual((await reloaded('setup/cancel-sign-in', 'POST')).signIn, { pending: false, error: null });
    assert.equal(cancellations, 1);
    assert.equal(runs, 1);
    assert.equal((await reloaded('setup/sign-in', 'POST')).signIn.pending, true);
    assert.equal(runs, 2);
    finishSignIn();
    assert.deepEqual(await reloaded('setup/sign-in'), { pending: false, error: null });
    assert.equal((await reloaded('setup')).ready, true);
    assert.equal((await reloaded('setup/cancel-sign-in', 'POST')).ready, true);
    assert.equal(runs, 2);
});
