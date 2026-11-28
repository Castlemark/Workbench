import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { createProjects, projectPaths } from '../src/projects.mjs';
import { serveWorkbench } from '../src/server.mjs';
import { createSetupActions, inspectSetup, installMattPocockSkills, requireSetup } from '../src/setup.mjs';

const [a, b, chosenPath, missing] = ['a', 'b', 'c with spaces', 'missing'].map(name => path.resolve('test projects', name));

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
        prefs: { read: async () => saved, write: async next => { saved = next; } },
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

test('side-tab shutdown waits for the last tab and survives reconnecting during navigation', { timeout: 20000 }, async t => {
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
    live.setProject({}, null);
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
        'implement', 'implement-spec', 'improve-codebase-architecture', 'tdd', 'to-spec', 'to-tickets']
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
