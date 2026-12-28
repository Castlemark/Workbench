import test from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { copyFile, mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentHub } from '../src/agent-hub.mjs';
import { eventNormalizer, normalizeEvent, replayNormalizer } from '../src/agent-events.mjs';
import { generatedTurnId } from '../src/generated-request.mjs';
import { discoverRoslynSdk } from '../src/roslyn-diagnostics.mjs';
import { createWorkbench } from '../src/store.mjs';
import { serveWorkbench } from '../src/server.mjs';
import { createProjectSkillSetup } from '../src/project-skill-setup.mjs';
import { createComputerUseFixture } from '../scripts/fixtures/computer-use-acquisition.mjs';

test('completed file edits report line counts before the preview is clipped', () => {
    const diff = [
        'diff --git a/example.txt b/example.txt', '--- a/example.txt', '+++ b/example.txt',
        '@@ -1,2 +1,3 @@', ' context', '---removed', `+${'x'.repeat(4500)}`, '+++added',
        'diff --git a/new file.txt b/new file.txt', '--- /dev/null', '+++ b/new file.txt\t', '@@ -0,0 +1 @@', '+new line',
        '+not part of the patch'
    ].join('\n');
    const data = {
        toolCallId: 't', success: true, fileEdits: [{ kind: 'modify', path: '/example.txt' }, { kind: 'create', path: '/new file.txt' }],
        result: { detailedContent: `Command output\n${diff}` }
    };
    const normalizeEdit = overrides => normalizeEvent({ type: 'tool.execution_complete', data: { ...data, ...overrides } }).data;
    const result = normalizeEdit();
    const { patches, ...stats } = result.diffStats;
    assert.deepEqual(stats, { added: 3, removed: 1, truncated: true });
    assert.deepEqual(result.modifiedFiles, ['example.txt', 'new file.txt']);
    assert.deepEqual(patches.map(file => file.name), ['example.txt', 'new file.txt']);
    assert.deepEqual(patches.map(({ added, removed, truncated }) => ({ added, removed, truncated })), [
        { added: 2, removed: 1, truncated: true }, { added: 1, removed: 0, truncated: true }
    ]);
    assert.match(patches[0].text, /^@@ -1,2 \+1,3 @@\n context\n---removed\n\+/);
    assert.equal(patches[1].text, '');
    assert.deepEqual(normalizeEdit({ result: { content: 'Updated file' } }).modifiedFiles, ['example.txt', 'new file.txt']);
    assert.equal(normalizeEdit({ fileEdits: [{ kind: 'modify' }] }).modifiedFiles, undefined);
    assert.equal(normalizeEdit({ success: false }).diffStats, undefined);
    assert.equal(normalizeEdit({ success: false }).modifiedFiles, undefined);
    assert.equal(normalizeEdit({ fileEdits: undefined }).diffStats, undefined);
});

test('patch previews include deleted files and omit non-patch output', () => {
    const data = {
        success: true, fileEdits: [{ kind: 'delete', path: '/repo/docs/old.txt' }],
        result: { detailedContent: 'Output:\ndiff --git a/repo/docs/old.txt b/repo/docs/old.txt\ndeleted file mode 100644\n--- a/repo/docs/old.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-old content\n\\ No newline at end of file\n+not a change' }
    };
    const { diffStats } = normalizeEvent({ type: 'tool.execution_complete', data }).data;
    assert.deepEqual(diffStats, {
        added: 0, removed: 1, truncated: false,
        patches: [{ name: 'old.txt', added: 0, removed: 1, truncated: false,
            text: '@@ -1 +0,0 @@\n-old content\n\\ No newline at end of file' }]
    });
});

test('assistant messages preserve readable Thinking even without message content', () => {
    const event = { type: 'assistant.message', data: {
        messageId: 'm', apiCallId: 'call', content: '', reasoningText: 'Provided model summary.',
        reasoningOpaque: 'opaque', encryptedContent: 'encrypted'
    } };
    const normalized = normalizeEvent(event);
    assert.deepEqual(normalized?.data, {
        messageId: 'm', content: '', reasoningText: 'Provided model summary.', apiCallId: 'call'
    });
    assert.equal(normalizeEvent({ ...event, data: { ...event.data, reasoningText: undefined } }), null);
});

function fakeClient() {
    const sessions = new Map();
    const deleted = [];
    const client = {
        sessions, deleted,
        start: async () => {},
        stop: async () => {},
        getAuthStatus: async () => ({ isAuthenticated: true, login: 'dev' }),
        listModels: async () => [
            { id: 'auto', name: 'Auto', capabilities: { supports: {} } },
            { id: 'smart', name: 'Smart', capabilities: { supports: { reasoningEffort: true } }, supportedReasoningEfforts: ['low', 'high'] }
        ],
        rpc: {
            models: { list: async () => ({ models: await client.listModels() }) },
            agents: { discover: async () => ({ agents: [{ name: 'planner', displayName: 'Planner', description: 'Plans' }, { name: 'hidden', userInvocable: false }] }) }
        },
        async createSession(config) {
            const calls = [];
            let permissionMode = config.permissionMode;
            const session = {
                config, calls, sessionId: config.sessionId,
                emit: (type, data, extra = {}) => config.onEvent({ id: `${type}-${calls.length}`, type, timestamp: new Date().toISOString(), data, ...extra }),
                send: async options => {
                    calls.push(['send', options]);
                    return `message-${calls.length}`;
                },
                setModel: async (...args) => calls.push(['setModel', ...args]),
                abort: async () => calls.push(['abort']),
                disconnect: async () => calls.push(['disconnect']),
                getEvents: async () => [],
                rpc: {
                    metadata: {
                        getContextAttribution: async () => ({ contextAttribution: null }),
                        isProcessing: async () => ({ processing: false })
                    },
                    usage: { getMetrics: async () => ({ aiCreditsStatus: 'unavailable', totalNanoAiu: 0 }) },
                    history: { compact: async () => ({ success: false }) },
                    skills: {
                        list: async () => ({ skills: [
                            { name: 'grill-with-docs', commandName: 'mattpocock-skills:grill-with-docs', enabled: true, userInvocable: true },
                            { name: 'switched-off', commandName: 'switched-off', enabled: false, userInvocable: true }
                        ] })
                    },
                    commands: {
                        invoke: async options => {
                            calls.push(['command', options]);
                            return { kind: 'agent-prompt', prompt: `<skill-context name="grill-with-docs">${options.input}`, displayPrompt: `/${options.name}` };
                        }
                    },
                    mode: { set: async options => calls.push(['mode', options]), get: async () => 'interactive' },
                    agent: { select: async options => calls.push(['agent', options]), deselect: async () => calls.push(['deselect']), getCurrent: async () => ({ agent: null }) },
                    permissions: {
                        getMode: async () => ({ mode: permissionMode }),
                        setMode: async options => {
                            calls.push(['permissions', options]);
                            permissionMode = options.mode;
                            return { success: true, mode: options.mode };
                        },
                        pendingRequests: async () => ({ items: [] }),
                        handlePendingPermissionRequest: async options => {
                            calls.push(['permission', options]);
                            return { success: true };
                        }
                    }
                }
            };
            sessions.set(config.sessionId, session);
            return session;
        },
        deleteSession: async id => deleted.push(id)
    };
    return client;
}

async function hubFixture(t, options) {
    const attachmentDirectory = await mkdtemp(path.join(os.tmpdir(), 'workbench-attachments-'));
    t.after(() => rm(attachmentDirectory, { recursive: true, force: true }));
    const client = fakeClient();
    const saved = [];
    const hub = createAgentHub({
        repo: '/repo', attachmentDirectory, createClient: async () => client,
        preferences: { load: async () => ({ model: 'smart', effort: 'high' }), save: async settings => saved.push(settings) },
        ...options
    });
    t.after(() => hub.stop());
    return { hub, client, saved, attachmentDirectory };
}

const settings = { agent: 'planner', mode: 'plan', permissionMode: 'manual', model: 'smart', effort: 'high' };

test('delivery diagnostics distinguish SDK acceptance from transcript publication without logging prompts', async t => {
    const logs = [];
    const { hub, client } = await hubFixture(t, { log: message => logs.push(message) });
    const { sessionId } = await hub.start({ settings, prompt: 'Initial private prompt' });
    logs.length = 0;
    const entered = Promise.withResolvers();
    const accepted = Promise.withResolvers();
    const session = client.sessions.get(sessionId);
    session.send = async () => {
        entered.resolve();
        return accepted.promise;
    };
    const delivery = hub.send(sessionId, { prompt: 'Private follow-up', clientTurnId: 'private-correlation' });
    await entered.promise;
    const stages = () => logs.filter(message => message.startsWith('[DEBUG-chat-delivery] '))
        .map(message => JSON.parse(message.slice('[DEBUG-chat-delivery] '.length)).stage);
    assert.deepEqual(stages(), ['preparing', 'expanded', 'sdk-send']);
    session.emit('user.message', { content: 'Private follow-up', clientTurnId: 'private-correlation' });
    assert.equal(stages().at(-1), 'transcript-published');
    accepted.resolve('accepted-message');
    assert.equal((await delivery).messageId, 'accepted-message');
    assert.deepEqual(stages().slice(-2), ['sdk-accepted', 'finished']);
    assert.ok(logs.every(message => !message.includes('Private') && !message.includes('private-correlation')));
});

test('Wayfinder result tool forwards the actual SDK session identity', async t => {
    const calls = [];
    const { hub, client } = await hubFixture(t, {
        submitWayfinderResult: async (sessionId, result) => {
            calls.push({ sessionId, result });
            return { status: 'awaiting-user-confirmation' };
        }
    });
    const { sessionId } = await hub.start({ settings, prompt: 'Resolve a decision' });
    const tool = client.sessions.get(sessionId).config.tools.find(item => item.name === 'workbench_wayfinder_result');
    assert.ok(tool);
    assert.deepEqual(JSON.parse(await tool.handler({ answer: 'Use option A.' }, { sessionId })),
        { status: 'awaiting-user-confirmation' });
    assert.deepEqual(calls, [{ sessionId, result: { answer: 'Use option A.' } }]);
});

test('SDK chart trigger dispatches only ready research and streams its lifecycle into the chart', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-sdk-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'route');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'),
        '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Decisions so far\n- Keep this decision.\n\n## Fog\n');
    for (const [name, type, blockedBy] of [
        ['01-source', 'research', 'None'], ['02-dependent', 'research', '01'],
        ['03-preference', 'grilling', 'None'], ['04-interrupted', 'research', 'None']
    ]) await writeFile(path.join(folder, 'issues', `${name}.md`),
        `# ${name}\nType: ${type}\nStatus: open\nBlocked by: ${blockedBy}\n\n## Question\nWhat evidence is available?\n`);
    let board;
    const { hub, client } = await hubFixture(t, {
        repo: root,
        chartWayfinderResearch: (id, args) => board.chartWayfinderResearch(id, args),
        submitWayfinderResearchResult: (id, args) => board.submitWayfinderResearchResult(id, args),
        interruptWayfinderResearch: (id, reason) => board.interruptWayfinderResearch(id, reason)
    });
    const createSession = client.createSession;
    let rejectWorkerMode = false;
    client.createSession = async config => {
        const session = await createSession(config);
        if (rejectWorkerMode) session.permissionModeResult = { success: false, mode: 'manual' };
        session.rpc.skills.list = async () => ({ skills: ['wayfinder', 'research'].map(name => ({
            name, commandName: `mattpocock-skills:${name}`, enabled: true, userInvocable: true
        })) });
        const send = session.send;
        session.send = async args => {
            if (args.prompt.includes('Workbench claimed research: .scratch/route/issues/01-source.md')) {
                session.emit('assistant.message', { messageId: 'finding', content: 'Verified local research evidence.' });
                await mkdir(path.join(folder, 'findings'), { recursive: true });
                await writeFile(path.join(folder, 'findings', '01-source.md'), '# Verified evidence\nSource: local fixture\n');
                const tool = config.tools.find(tool => tool.name === 'workbench_wayfinder_research_result');
                await tool.handler({ status: 'completed', findings: 'Verified evidence.',
                    artifactPath: '.scratch/route/findings/01-source.md' }, { sessionId: config.sessionId });
                session.emit('session.idle', {});
            }
            return send(args);
        };
        return session;
    };
    board = createWorkbench(path.join(root, 'state.json'), args => hub.start(args), { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Find factual evidence.' });
    const workId = state.createdId;
    state = await board.startStep({ revision: state.revision, workId, stepId: 'chart' });
    const parentId = state.items.find(work => work.id === workId).sessionId;
    await hub.configure(parentId, { permissionMode: 'allow-all' });
    const events = [];
    const subscription = await hub.subscribe(parentId, event => events.push(event));
    t.after(() => subscription.close?.());
    const trigger = client.sessions.get(parentId).config.tools.find(tool => tool.name === 'workbench_wayfinder_chart');
    assert.ok(trigger, 'The runtime exposes a session-bound chart trigger');
    await assert.rejects(trigger.handler({ trackerFolder: '.scratch/route' }, { sessionId: 'foreign' }), { code: 'INVALID_STEP' });
    const chart = JSON.parse(await trigger.handler({ trackerFolder: '.scratch/route' }, { sessionId: parentId }));
    assert.equal(chart.trackerFolder, '.scratch/route');
    assert.deepEqual(chart.research.map(({ sessionId }) => client.sessions.get(sessionId).config.permissionMode),
        ['allow-all', 'allow-all']);
    assert.ok(chart.mapIssues.includes('Missing section: Destination.'));
    state = await board.getState();
    let work = state.items.find(work => work.id === workId);
    assert.equal(work.status, 'awaiting-confirmation');
    assert.equal(work.wayfinderResearch.length, 2, 'Blocked research and human preferences are not dispatched');
    assert.equal(work.wayfinderResearch[0].status, 'completed', 'An early outcome survives the send acknowledgment');
    assert.equal(hub.activity()[parentId].status, 'busy', 'Research idle events do not end the charting session');
    assert.equal(work.project.tickets[1].status, 'open');
    assert.equal(work.project.tickets[2].status, 'open');
    assert.ok(events.some(event => event.type === 'tool.execution_start' && event.data.ticketSource?.endsWith('01-source.md')));
    assert.ok(events.some(event => event.type === 'subagent.started'));
    assert.ok(events.some(event => event.type === 'assistant.message' && event.agentId
        && event.data.content === 'Verified local research evidence.'));
    const running = work.wayfinderResearch.find(research => research.status === 'running');
    const child = client.sessions.get(running.sessionId);
    const inputPromise = child.config.onUserInputRequest({ question: 'Which source may I access?',
        choices: ['Public source'], requestId: 'research-input' }, { sessionId: child.sessionId });
    const mirrored = events.find(event => event.type === 'workbench.input' && !event.agentId);
    assert.ok(mirrored, 'The chart exposes the research request to the actual user');
    await hub.respond(parentId, { requestId: mirrored.data.requestId, kind: 'input', answer: 'Public source' });
    assert.deepEqual(await inputPromise, { answer: 'Public source', wasFreeform: false });
    await hub.abort(running.sessionId);
    work = (await board.getState()).items.find(work => work.id === workId);
    assert.equal(work.wayfinderResearch.find(research => research.sessionId === running.sessionId).status, 'interrupted');
    assert.equal(work.project.tickets[3].status, 'interrupted');
    assert.ok(events.some(event => event.type === 'subagent.failed'));
    assert.match(await readFile(path.join(folder, 'map.md'), 'utf8'), /Keep this decision/);

    rejectWorkerMode = true;
    const retriggered = JSON.parse(await trigger.handler({ trackerFolder: '.scratch/route' }, { sessionId: parentId }));
    const rejected = retriggered.research.find(research => research.source.endsWith('02-dependent.md'));
    assert.equal(rejected.status, 'failed');
    assert.match(rejected.error, /Copilot did not apply the selected permission mode/);
    assert.ok(!client.sessions.get(rejected.sessionId).calls.some(([call]) => call === 'send' || call === 'command'));
    work = (await board.getState()).items.find(item => item.id === workId);
    assert.equal(work.project.tickets[1].status, 'failed');
});

test('Wayfinder dispatches independent SDK sessions without upfront human answers', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-parallel-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'effort');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Decisions so far\n\n## Fog\n');
    const source1 = '.scratch/effort/issues/01-first.md';
    const source2 = '.scratch/effort/issues/02-second.md';
    await writeFile(path.join(folder, 'issues', '01-first.md'), '# First\nType: prototype\nStatus: open\nBlocked by: None\n');
    await writeFile(path.join(folder, 'issues', '02-second.md'), '# Second\nType: grilling\nStatus: open\nBlocked by: None\n');
    let board;
    const { hub, client } = await hubFixture(t, {
        repo: root, submitWayfinderResult: (sessionId, result) => board.submitWayfinderResult(sessionId, result)
    });
    const createSession = client.createSession;
    let parallelDispatch = false;
    let activeParallelSends = 0;
    let peakParallelSends = 0;
    let releaseParallelSends;
    const parallelSendsStarted = new Promise(resolve => { releaseParallelSends = resolve; });
    client.createSession = async config => {
        const session = await createSession(config);
        const send = session.send;
        session.send = async options => {
            const pending = send(options);
            if (!parallelDispatch) return pending;
            activeParallelSends++;
            peakParallelSends = Math.max(peakParallelSends, activeParallelSends);
            if (activeParallelSends === 2) releaseParallelSends();
            await new Promise(resolve => {
                const timeout = setTimeout(resolve, 500);
                parallelSendsStarted.then(() => {
                    clearTimeout(timeout);
                    resolve();
                });
            });
            activeParallelSends--;
            return pending;
        };
        session.rpc.skills.list = async () => ({ skills: [{ name: 'wayfinder',
            commandName: 'mattpocock-skills:wayfinder', enabled: true, userInvocable: true }] });
        return session;
    };
    board = createWorkbench(path.join(root, 'state.json'), input => hub.start(input), {
        projectRoot: root, release: id => hub.release(id),
        watchWayfinderSession: (id, listener) => hub.subscribe(id, listener)
    });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/effort' });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'parallel' });
    parallelDispatch = true;
    try {
        const request = input('parallel');
        const attempts = await Promise.allSettled([board.startStep(request), board.startStep(request)]);
        const started = attempts.filter(attempt => attempt.status === 'fulfilled');
        assert.equal(started.length, 1, 'a concurrent duplicate start cannot claim or dispatch the same batch twice');
        state = started[0].value;
    } finally {
        parallelDispatch = false;
    }
    assert.equal(peakParallelSends, 2, 'both independent SDK sessions overlap while starting');
    const work = state.items.find(item => item.id === workId);
    const claims = work.wayfinderParallelClaims;
    assert.equal(claims.length, 2);
    assert.notEqual(claims[0].sessionId, claims[1].sessionId);
    const first = client.sessions.get(claims.find(claim => claim.source === source1).sessionId);
    const second = client.sessions.get(claims.find(claim => claim.source === source2).sessionId);
    assert.ok(first.calls.some(call => call[0] === 'send'));
    assert.ok(second.calls.some(call => call[0] === 'send'));
    assert.match(JSON.stringify(first.calls), /without a separate answer/i);
    assert.match(JSON.stringify(second.calls), /ask the user/i);
    const events = [];
    const subscription = await hub.subscribe(second.sessionId, event => events.push(event));
    t.after(() => subscription.close?.());
    const answer = second.config.onUserInputRequest({ question: 'Which option?', choices: ['Option B'],
        requestId: 'preference' }, { sessionId: second.sessionId });
    const question = events.find(event => event.type === 'workbench.input');
    assert.ok(question);
    await hub.respond(second.sessionId, { requestId: question.data.requestId, kind: 'input', answer: 'Option B' });
    assert.deepEqual(await answer, { answer: 'Option B', wasFreeform: false });
    assert.equal(work.project.tickets.filter(ticket => ticket.status === 'claimed').length, 2);
    assert.deepEqual(claims.map(claim => claim.status), ['running', 'running']);
    await assert.rejects(board.completeStep({ ...input('parallel'), confirmed: true, notes: '' }), { code: 'STEP_BUSY' });
    await assert.rejects(first.config.tools.find(tool => tool.name === 'workbench_wayfinder_result').handler(
        { ticketSource: source2, answer: 'Wrong session.' }, { sessionId: first.sessionId }), { code: 'INVALID_TICKET' });
    await Promise.all([
        first.config.tools.find(tool => tool.name === 'workbench_wayfinder_result').handler(
            { ticketSource: source1, answer: 'Initial proposal.' }, { sessionId: first.sessionId }),
        second.config.tools.find(tool => tool.name === 'workbench_wayfinder_result').handler(
            { ticketSource: source2, answer: 'Option B.' }, { sessionId: second.sessionId })
    ]);
    first.emit('session.idle', {});
    second.emit('session.idle', {});
    for (let attempt = 0; attempt < 100; attempt++) {
        state = await board.getState();
        if (state.items.find(item => item.id === workId).wayfinderParallelClaims.every(claim => claim.status === 'completed')) break;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    const revise = first.config.tools.find(tool => tool.name === 'workbench_wayfinder_result');
    await assert.rejects(revise.handler({ ticketSource: source2, answer: 'Wrong ticket.' },
        { sessionId: first.sessionId }), { code: 'INVALID_TICKET' });
    await revise.handler({ ticketSource: source1, answer: 'Option A.' }, { sessionId: first.sessionId });
    await assert.rejects(board.completeStep({ ...input('parallel'), confirmed: true }), { code: 'STALE_STATE' });
    state = await board.getState();
    state = await board.completeStep({ ...input('parallel'), confirmed: true, notes: 'Confirmed.' });
    assert.match(await readFile(path.join(folder, 'issues', '01-first.md'), 'utf8'), /Status: resolved/);
    assert.doesNotMatch(await readFile(path.join(folder, 'issues', '01-first.md'), 'utf8'), /User input:/);
    assert.match(await readFile(path.join(folder, 'issues', '02-second.md'), 'utf8'), /Option B/);
    const map = await readFile(path.join(folder, 'map.md'), 'utf8');
    assert.match(map, /\[01: First\]\(issues\/01-first\.md\) — Option A\./);
    assert.match(map, /\[02: Second\]\(issues\/02-second\.md\) — Option B\./);
    await writeFile(path.join(folder, 'issues', '03-third.md'), '# Third\nType: task\nStatus: open\nBlocked by: None\n');
    await writeFile(path.join(folder, 'issues', '04-fourth.md'), '# Fourth\nType: task\nStatus: open\nBlocked by: None\n');
    await writeFile(path.join(folder, 'issues', '05-fifth.md'), '# Fifth\nType: task\nStatus: open\nBlocked by: None\n');
    state = await board.choosePath({ ...input('parallel'), nextStepId: 'chart' });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, notes: 'Review.' });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'one' });
    state = await board.startStep(input('one'));
    const singleClaim = state.items.find(item => item.id === workId).wayfinderClaim;
    const singleSession = client.sessions.get(singleClaim.sessionId);
    const propose = singleSession.config.tools.find(tool => tool.name === 'workbench_wayfinder_result');
    const invocation = { sessionId: singleSession.sessionId };
    await propose.handler({ ticketSource: singleClaim.source, answer: 'Original answer.', resolvedFog: ['Old fog'] }, invocation);
    await assert.rejects(propose.handler({ ticketSource: source1, answer: 'Wrong ticket.' }, invocation), { code: 'INVALID_TICKET' });
    await propose.handler({ ticketSource: singleClaim.source, answer: 'Use option C.' }, invocation);
    state = await board.getState();
    assert.deepEqual(state.items.find(item => item.id === workId).wayfinderResult,
        { ticketSource: singleClaim.source, answer: 'Use option C.' });
    assert.match(await readFile(path.join(folder, 'issues', '03-third.md'), 'utf8'), /Status: claimed/);
    state = await board.completeStep({ ...input('one'), confirmed: true,
        humanInput: 'I reviewed and agree.', notes: 'Confirmed.' });
    assert.match(await readFile(path.join(folder, 'issues', '03-third.md'), 'utf8'), /Status: resolved[\s\S]*Use option C\./);
    await assert.rejects(propose.handler({ answer: 'Too late.' }, invocation), { code: 'INVALID_STEP' });
    state = await board.choosePath({ ...input('one'), nextStepId: 'chart' });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, notes: 'Switch back to parallel.' });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'parallel' });
    state = await board.startStep(input('parallel'));
    const batch = state.items.find(item => item.id === workId).wayfinderParallelClaims;
    const success = client.sessions.get(batch[0].sessionId);
    const failure = client.sessions.get(batch[1].sessionId);
    await success.config.tools.find(tool => tool.name === 'workbench_wayfinder_result').handler(
        { ticketSource: batch[0].source, answer: 'Use option C.' }, { sessionId: success.sessionId });
    success.emit('session.idle', {});
    failure.emit('session.error', { message: 'Simulated failure' });
    for (let attempt = 0; attempt < 100; attempt++) {
        state = await board.getState();
        if (state.items.find(item => item.id === workId).wayfinderParallelClaims.every(claim => !['pending', 'running'].includes(claim.status))) break;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    await assert.rejects(board.completeStep({ ...input('parallel'), confirmed: true, notes: 'Review.' }), { code: 'PARALLEL_INCOMPLETE' });
    state = await board.getState();
    assert.equal(state.items.find(item => item.id === workId).currentStepId, 'parallel');
    assert.match(await readFile(path.join(folder, 'issues', '04-fourth.md'), 'utf8'), /Status: resolved/);
    assert.match(await readFile(path.join(folder, 'issues', '05-fifth.md'), 'utf8'), /Status: claimed/);
});

test('Wayfinder parallel saves preserve observed external edits and leave conflicting tickets open', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-parallel-conflict-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'effort');
    const ticketSource = '.scratch/effort/issues/01-decision.md';
    const ticket = path.join(folder, 'issues', '01-decision.md');
    await mkdir(path.dirname(ticket), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Decisions so far\n\n## Fog\n');
    await writeFile(ticket, '# Decision\nType: task\nStatus: open\nBlocked by: None\n');
    let board;
    const { hub, client } = await hubFixture(t, {
        repo: root, submitWayfinderResult: (sessionId, result) => board.submitWayfinderResult(sessionId, result)
    });
    const createSession = client.createSession;
    client.createSession = async config => {
        const session = await createSession(config);
        session.rpc.skills.list = async () => ({ skills: [{ name: 'wayfinder',
            commandName: 'mattpocock-skills:wayfinder', enabled: true, userInvocable: true }] });
        return session;
    };
    board = createWorkbench(path.join(root, 'state.json'), input => hub.start(input), {
        projectRoot: root, release: id => hub.release(id),
        watchWayfinderSession: (id, listener) => hub.subscribe(id, listener)
    });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/effort' });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'parallel' });
    state = await board.startStep(input('parallel'));
    const claim = state.items.find(item => item.id === workId).wayfinderParallelClaims[0];
    const session = client.sessions.get(claim.sessionId);
    await session.config.tools.find(tool => tool.name === 'workbench_wayfinder_result').handler(
        { ticketSource, answer: 'Use the proposed option.' }, { sessionId: session.sessionId });
    session.emit('session.idle', {});
    for (let attempt = 0; attempt < 100; attempt++) {
        state = await board.getState();
        if (state.items.find(item => item.id === workId).wayfinderParallelClaims[0].status === 'completed') break;
        await new Promise(resolve => setTimeout(resolve, 10));
    }

    await writeFile(ticket, `${await readFile(ticket, 'utf8')}\nExternal note: preserve this edit.\n`);
    await assert.rejects(board.completeStep({ ...input('parallel'), confirmed: true, notes: 'Review.' }),
        { code: 'PARALLEL_INCOMPLETE' });
    const contents = await readFile(ticket, 'utf8');
    assert.match(contents, /Status: claimed/);
    assert.match(contents, /External note: preserve this edit/);
    state = await board.getState();
    assert.equal(state.items.find(item => item.id === workId).currentStepId, 'parallel');
    assert.match(state.items.find(item => item.id === workId).error, /changed or belongs to another decision run/);
});

test('Wayfinder dispatch and SDK result tool integrate only after human confirmation', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'effort');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Decisions so far\n\n## Fog\n');
    const ticket = path.join(folder, 'issues', '01-first.md');
    await writeFile(ticket, '# First\nType: grilling\nStatus: open\nBlocked by: None\n');
    let board;
    const { hub, client } = await hubFixture(t, {
        repo: root, submitWayfinderResult: (sessionId, result) => board.submitWayfinderResult(sessionId, result)
    });
    const createSession = client.createSession;
    client.createSession = async config => {
        const session = await createSession(config);
        session.rpc.skills.list = async () => ({ skills: [{ name: 'wayfinder',
            commandName: 'mattpocock-skills:wayfinder', enabled: true, userInvocable: true }] });
        return session;
    };
    board = createWorkbench(path.join(root, 'state.json'), input => hub.start(input),
        { projectRoot: root, release: sessionId => hub.release(sessionId) });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/effort' });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'one' });
    state = await board.startStep(input('one'));
    const sessionId = state.items.find(work => work.id === workId).sessionId;
    assert.match(await readFile(ticket, 'utf8'), /Status: claimed/);
    const tool = client.sessions.get(sessionId).config.tools.find(item => item.name === 'workbench_wayfinder_result');
    assert.equal(JSON.parse(await tool.handler({ answer: 'Option A is preferred.' }, { sessionId })).status,
        'awaiting-user-confirmation');
    assert.match(await readFile(ticket, 'utf8'), /Status: claimed/);
    state = await board.getState();
    await assert.rejects(board.completeStep({ ...input('one'), confirmed: false, notes: 'Agent draft' }), { code: 'INVALID_INPUT' });
    state = await board.completeStep({ ...input('one'), confirmed: true, notes: '' });
    assert.match(await readFile(ticket, 'utf8'), /Status: resolved/);
    assert.match(await readFile(ticket, 'utf8'), /Option A is preferred\./);
});

test('Freestyle reopens the saved conversation after a delivery process exits abruptly', async t => {
    const { post, input, configure, restart, client, artifact } = await freestyleFixture(t);
    await configure();
    const { createdId: workId } = await (await post('create', input)).json();
    const sent = await post('freestyle/send', { workId, prompt: 'Keep this conversation.', settings });
    assert.equal(sent.status, 200);
    const { sessionId } = await sent.json();
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { createWorkbench } from './src/store.mjs';
        const [artifact, workId] = process.argv.slice(1);
        const board = createWorkbench(artifact);
        await board.sendFreestyle(workId, () => process.exit(0));
    `, artifact, workId], { encoding: 'utf8', timeout: 5000 });
    assert.equal(child.status, 0, child.stderr);

    const cold = await restart(client);
    const link = await cold.get(`freestyle/conversation?workId=${workId}`);
    assert.equal(link.status, 200);
    assert.deepEqual(await link.json(), { sessionId });
});

async function freestyleFixture(t, { wrapReservation, preferences, desktopProfile } = {}) {
    const root = path.resolve('.scratch', `freestyle-test-${randomUUID()}`);
    await mkdir(root, { recursive: true });
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => {
        const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trim();
    };
    git('init', '-b', 'chosen');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'Initial');
    const client = reconnectingClient();
    const artifact = path.join(root, 'state.json');
    const newBoard = hub => createWorkbench(artifact, hub && (input => hub.start(input)), {
        projectRoot: root, manageWorkflowBranches: true, release: hub && (sessionId => hub.release(sessionId))
    });
    let active;
    const close = async () => {
        if (!active) return;
        const { live, hub } = active;
        active = undefined;
        await live.close();
        await hub.stop();
    };
    t.after(close);
    async function restart(sdk) {
        await close();
        const hub = createAgentHub({ repo: root, attachmentDirectory: path.join(root, 'attachments'),
            createClient: async () => sdk, preferences, desktopProfile });
        const board = newBoard(hub);
        if (wrapReservation) {
            const send = board.sendFreestyle;
            board.sendFreestyle = (workId, sendTurn) => send(workId, (id, reserve) =>
                sendTurn(id, reserve && (sessionId => wrapReservation(reserve, sessionId))));
        }
        board.skillSetup = createProjectSkillSetup(root, hub, path.join(root, 'setup-attempt'));
        const live = await serveWorkbench(board, error => {
            if (!['AGENT_UNAVAILABLE', 'DELIVERY_FAILED', 'SESSION_UNAVAILABLE'].includes(error.code)) assert.fail(error);
        }, hub);
        active = { live, hub };
        const page = await (await fetch(live.url)).text();
        const token = page.match(/name="workbench-token" content="([^"]+)"/)[1];
        const headers = { 'X-Workbench-Token': token };
        const get = route => fetch(new URL(`api/${route}`, live.url), { headers });
        const post = (route, input) => fetch(new URL(`api/${route}`, live.url), {
            method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(input)
        });
        async function reopen(sessionId) {
            const query = new URLSearchParams({ sessionId, token, history: 'early', page: 'latest' });
            const response = await fetch(new URL(`api/agent/events?${query}`, live.url), { signal: AbortSignal.timeout(5000) });
            assert.equal(response.status, 200);
            const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
            let buffer = '';
            try {
                for (;;) {
                    const { value, done } = await reader.read();
                    assert.ok(!done, 'The chat feed ended without a snapshot or error');
                    buffer += value;
                    let end;
                    while ((end = buffer.indexOf('\n\n')) !== -1) {
                        const frame = buffer.slice(0, end);
                        buffer = buffer.slice(end + 2);
                        if (!frame.startsWith('data: ')) continue;
                        const update = JSON.parse(frame.slice(6));
                        if (['workbench.snapshot', 'workbench.error'].includes(update.type)) return update;
                    }
                }
            } finally {
                await reader.cancel();
            }
        }
        return { get, post, reopen, leave: () => live.setProject(null, null), stopHub: () => hub.stop() };
    }
    const { get, post, reopen, leave, stopHub } = await restart(client);
    const snapshot = await (await get('state')).json();
    const input = { revision: snapshot.revision, workflow: 'freestyle', title: '  Explore the project  ' };
    const configure = async () => {
        const docs = path.join(root, 'docs', 'agents');
        await mkdir(docs, { recursive: true });
        await writeFile(path.join(docs, 'issue-tracker.md'), '# Local tracker');
        await writeFile(path.join(docs, 'domain.md'), '# Domain docs');
    };
    return { client, newBoard, get, post, reopen, input, configure, git, restart, artifact, leave, stopHub };
}

test('Freestyle does not create an SDK session after the project closes during reservation', async t => {
    for (const closure of ['leave', 'stopHub']) await t.test(closure, async t => {
        const reserved = Promise.withResolvers();
        const resume = Promise.withResolvers();
        const fixture = await freestyleFixture(t, {
            async wrapReservation(reserve, sessionId) {
                const id = await reserve(sessionId);
                reserved.resolve();
                await resume.promise;
                return id;
            }
        });
        await fixture.configure();
        const { createdId: workId } = await (await fixture.post('create', fixture.input)).json();
        const sending = fixture.post('freestyle/send', { workId, prompt: 'Start a conversation.', settings });
        try {
            await reserved.promise;
            await fixture[closure]();
        } finally {
            resume.resolve();
        }
        assert.equal((await sending).status, 503);
        assert.equal(fixture.client.sessions.size, 0);
        const cold = await fixture.restart(fixture.client);
        const link = await cold.get(`freestyle/conversation?workId=${workId}`);
        assert.deepEqual(await link.json(), { sessionId: null });
    });
});

test('Freestyle preserves the session but does not send its first prompt after closure during SDK creation', async t => {
    for (const [closure, status] of [['leave', 403], ['stopHub', 503]]) await t.test(closure, async t => {
        const fixture = await freestyleFixture(t);
        await fixture.configure();
        const { createdId: workId } = await (await fixture.post('create', fixture.input)).json();
        const requested = Promise.withResolvers();
        const release = Promise.withResolvers();
        const createSession = fixture.client.createSession;
        fixture.client.createSession = async config => {
            requested.resolve(config.sessionId);
            await release.promise;
            return createSession(config);
        };
        const sending = fixture.post('freestyle/send', { workId, prompt: 'Start a conversation.', settings });
        const sessionId = await requested.promise;
        try {
            await fixture[closure]();
        } finally {
            release.resolve();
        }
        const response = await sending;
        assert.deepEqual(fixture.client.sessions.get(sessionId).calls.filter(([call]) => call === 'send'), []);
        assert.equal(response.status, status);
        const cold = await fixture.restart(fixture.client);
        const link = await cold.get(`freestyle/conversation?workId=${workId}`);
        assert.deepEqual(await link.json(), { sessionId });
    });
});

test('a permission change declined by Copilot does not become the new Freestyle default', async t => {
    let savedPermission = 'manual';
    const { client, get, post, input, configure } = await freestyleFixture(t, {
        preferences: {
            load: async () => ({ permissionMode: savedPermission }),
            save: async (chat, { rememberPermissionMode }) => {
                if (rememberPermissionMode) savedPermission = chat.permissionMode;
            }
        }
    });
    await configure();
    const { createdId: workId } = await (await post('create', input)).json();
    const started = await post('freestyle/send', { workId, prompt: 'Start a conversation.', settings });
    assert.equal(started.status, 200);
    const { sessionId } = await started.json();
    client.sessions.get(sessionId).rpc.permissions.setMode = async () => ({ success: false, mode: 'manual' });

    const response = await post('agent/settings', { sessionId, permissionMode: 'allow-all' });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'FORBIDDEN');
    const catalog = await (await get('agent/catalog')).json();
    assert.equal(catalog.defaults.permissionMode, 'manual');
});

test('Freestyle preserves the conversation without sending when Copilot declines its initial permission mode', async t => {
    let savedPermission = 'manual';
    const { client, get, post, input, configure, reopen } = await freestyleFixture(t, {
        preferences: {
            load: async () => ({ permissionMode: savedPermission }),
            save: async (chat, { rememberPermissionMode }) => {
                if (rememberPermissionMode) savedPermission = chat.permissionMode;
            }
        }
    });
    const createSession = client.createSession;
    client.createSession = async config => {
        const session = await createSession(config);
        assert.equal(config.permissionMode, 'allow-all');
        session.permissionModeResult = { success: false, mode: 'manual' };
        return session;
    };
    await configure();
    const { createdId: workId } = await (await post('create', input)).json();
    const response = await post('freestyle/send', {
        workId, prompt: 'Start a conversation.', settings: { ...settings, permissionMode: 'allow-all' }
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'PERMISSION_MODE_REJECTED');
    const { sessionId } = await (await get(`freestyle/conversation?workId=${workId}`)).json();
    const session = client.sessions.get(sessionId);
    assert.ok(session, 'The saved link still points to the created session');
    assert.equal(session.calls.some(([call]) => call === 'send'), false);
    assert.equal((await (await get('agent/catalog')).json()).defaults.permissionMode, 'manual');
    const snapshot = await reopen(sessionId);
    assert.equal(snapshot.type, 'workbench.snapshot');
    assert.equal(snapshot.data.settings.permissionMode, 'manual');
});

test('a permission change declined on Guided Continue does not become the shared default', async t => {
    let savedPermission = 'manual';
    const { client, get, post, input, configure, git } = await freestyleFixture(t, {
        preferences: {
            load: async () => ({ permissionMode: savedPermission }),
            save: async (chat, { rememberPermissionMode }) => {
                if (rememberPermissionMode) savedPermission = chat.permissionMode;
            }
        }
    });
    await configure();
    git('add', '--', 'docs');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Set up project');
    const created = await post('create', { ...input, workflow: 'feature', context: '' });
    assert.equal(created.status, 200);
    const { createdId: workId, revision } = await created.json();
    const started = await post('start', { revision, workId, stepId: 'shape', workflowBranch: 'feature/guided', settings });
    assert.equal(started.status, 200);
    const first = await started.json();
    const { sessionId } = first.items.find(item => item.id === workId);
    const confirmed = await post('confirm', { revision: first.revision, workId, stepId: 'shape', confirmed: true, notes: '' });
    assert.equal(confirmed.status, 200);
    const next = await confirmed.json();
    const resumeSession = client.resumeSession;
    client.resumeSession = async (...args) => {
        const session = await resumeSession(...args);
        session.rpc.permissions.getMode = async () => ({ mode: 'manual' });
        session.rpc.permissions.setMode = async ({ mode }) => ({ success: mode === 'manual', mode: 'manual' });
        return session;
    };

    const response = await post('start', {
        revision: next.revision, workId, stepId: 'spec', session: 'continue',
        settings: { ...settings, permissionMode: 'allow-all' }
    });
    assert.equal(response.status, 403);
    const rejection = await response.json();
    assert.equal(rejection.code, 'PERMISSION_MODE_REJECTED');
    assert.match(rejection.error, /did not apply the selected permission mode/);
    const saved = await (await get('state')).json();
    assert.equal(saved.items.find(item => item.id === workId).status, 'ready');
    assert.equal(client.sessions.get(sessionId).calls.some(([call]) => call === 'send'), false);
    assert.equal((await (await get('agent/catalog')).json()).defaults.permissionMode, 'manual');
});

test('a slow model change does not undo a confirmed Freestyle permission change', { timeout: 5000 }, async t => {
    const { client, post, input, configure } = await freestyleFixture(t);
    await configure();
    const { createdId: workId } = await (await post('create', input)).json();
    const started = await post('freestyle/send', { workId, prompt: 'Start a conversation.', settings });
    assert.equal(started.status, 200);
    const { sessionId } = await started.json();
    const session = client.sessions.get(sessionId);
    const modelChanging = Promise.withResolvers();
    const finishModelChange = Promise.withResolvers();
    session.setModel = async () => {
        modelChanging.resolve();
        await finishModelChange.promise;
    };
    let activePermission = 'manual';
    session.rpc.permissions.setMode = async ({ mode }) => {
        activePermission = mode;
        return { success: true, mode };
    };

    const modelChange = post('agent/settings', { sessionId, effort: 'low' });
    try {
        await modelChanging.promise;
        const response = await post('agent/settings', { sessionId, permissionMode: 'allow-all' });
        assert.equal(response.status, 200);
        assert.equal((await response.json()).settings.permissionMode, 'allow-all');
    } finally {
        finishModelChange.resolve();
    }
    const modelResponse = await modelChange;
    assert.equal(modelResponse.status, 200);
    const modelSnapshot = await modelResponse.json();
    const manual = await post('agent/settings', { sessionId, permissionMode: 'manual' });
    assert.equal(manual.status, 200);
    assert.equal(activePermission, 'manual', 'Selecting Manual must restore it at the SDK');
    assert.equal(modelSnapshot.settings.permissionMode, 'allow-all');
    assert.equal(modelSnapshot.settings.effort, 'low');
    assert.equal((await manual.json()).settings.permissionMode, 'manual');
});

test('a text-only command cannot start a Freestyle conversation', async t => {
    const { client, get, post, input, configure } = await freestyleFixture(t);
    const createSession = client.createSession;
    client.createSession = async config => {
        const session = await createSession(config);
        session.rpc.commands.invoke = async () => ({ kind: 'text', text: 'Session usage' });
        return session;
    };
    await configure();
    const { createdId: workId } = await (await post('create', input)).json();
    const response = await post('freestyle/send', { workId, prompt: '/usage', command: 'usage', settings });
    assert.deepEqual(await (await get(`freestyle/conversation?workId=${workId}`)).json(), { sessionId: null });
    assert.equal(client.sessions.size, 0);
    assert.equal(response.status, 400);
});

test('authenticated Freestyle creation queues title-only work without touching Git or starting chat', async t => {
    const { client, newBoard, post, input, configure, git } = await freestyleFixture(t);
    assert.equal((await post('create', input)).status, 409);
    await configure();
    assert.equal((await post('create', { ...input, title: '  ' })).status, 400);
    assert.equal((await post('create', { ...input, context: 'not a Freestyle field' })).status, 400);
    const response = await post('create', input);
    const created = await response.json();
    assert.equal(response.status, 200, JSON.stringify(created));
    const workId = created.createdId;
    const stored = (await newBoard().getState()).items.find(item => item.id === workId);
    assert.equal(stored.title, 'Explore the project');
    for (const field of ['context', 'currentStepId', 'history', 'sessionId']) assert.equal(stored[field], undefined);
    assert.equal(client.sessions.size, 0);
    assert.equal(git('branch', '--list'), '* chosen');
});

test('authenticated Freestyle sends share the saved session across concurrent requests, Stop, and retries', async t => {
    const { client, newBoard, get, post, input, configure, git } = await freestyleFixture(t);
    await configure();
    const { createdId: workId } = await (await post('create', input)).json();
    const first = { workId, prompt: 'What is in this repo?', settings, clientTurnId: randomUUID() };
    const createSession = client.createSession;
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let creations = 0;
    let fail = true;
    client.createSession = async config => {
        creations++;
        if (creations === 1) {
            entered.resolve();
            await release.promise;
        }
        const session = await createSession(config);
        const send = session.send;
        session.send = async options => {
            if (fail) {
                fail = false;
                throw new Error('Fixture delivery interrupted.');
            }
            return send(options);
        };
        return session;
    };
    const initialRequest = post('freestyle/send', first);
    let stored, otherRequest;
    try {
        assert.equal(await Promise.race([entered.promise.then(() => true), initialRequest.then(() => false)]), true);
        stored = (await newBoard().getState()).items.find(item => item.id === workId);
        assert.ok(stored.sessionId);
        otherRequest = post('freestyle/send', { ...first, prompt: 'List the docs.', clientTurnId: randomUUID() });
    } finally {
        release.resolve();
    }
    assert.equal((await (await initialRequest).json()).code, 'DELIVERY_FAILED');
    const responses = await Promise.all([otherRequest, post('freestyle/send', first)]);
    for (const response of responses) {
        const result = await response.json();
        assert.equal(response.status, 200, JSON.stringify(result));
        assert.equal(result.sessionId, stored.sessionId);
    }
    assert.equal(creations, 1);
    const session = client.sessions.get(stored.sessionId);
    assert.equal(session.config.model, 'smart');
    assert.equal(session.config.permissionMode, 'manual');
    assert.ok(session.calls.some(([kind, value]) => kind === 'mode' && value.mode === 'plan'));
    assert.deepEqual(session.calls.filter(([kind]) => kind === 'send').map(([, options]) => options.prompt).sort(),
        ['List the docs.', 'What is in this repo?']);
    session.emit('assistant.turn_start', {});
    session.emit('permission.requested', { requestId: 'freestyle-permission',
        permissionRequest: { kind: 'shell', fullCommandText: 'echo fixture' } });
    assert.ok(!session.calls.some(([kind]) => kind === 'permission'));
    assert.equal((await post('agent/respond', { sessionId: stored.sessionId, kind: 'permission',
        requestId: 'freestyle-permission', decision: 'once' })).status, 200);
    assert.equal(session.calls.find(([kind]) => kind === 'permission')?.[1].result.kind, 'approve-once');
    assert.equal((await post('agent/abort', { sessionId: stored.sessionId })).status, 200);
    assert.ok(session.calls.some(([kind]) => kind === 'abort'));
    git('switch', '-c', 'another');
    assert.equal((await post('agent/send', { sessionId: stored.sessionId, prompt: 'Continue on this branch.' })).status, 200);
    assert.equal(creations, 1);
    assert.equal((await (await get('state')).json()).items.find(item => item.id === workId).sessionId, stored.sessionId);
    assert.equal(git('branch', '--list'), '* another\n  chosen');
});

test('Freestyle restart and follow-up sends cannot overlap on the saved session', async t => {
    const { client, post, get, input, configure } = await freestyleFixture(t);
    await configure();
    const { createdId: workId } = await (await post('create', input)).json();
    const first = await post('freestyle/send', { workId, prompt: 'Start here.', settings });
    assert.equal(first.status, 200);
    const { sessionId } = await first.json();
    const session = client.sessions.get(sessionId);
    const restart = () => post('freestyle/restart', { workId, sessionId, confirmed: true });
    const followUp = () => post('agent/send', { sessionId, prompt: 'Follow up.' });
    const link = async () => (await get(`freestyle/conversation?workId=${workId}`)).json();
    session.emit('session.idle', {});

    const originalSend = session.send;
    const sending = Promise.withResolvers();
    const finishSend = Promise.withResolvers();
    session.send = async options => {
        sending.resolve();
        await finishSend.promise;
        return originalSend(options);
    };
    const pending = followUp();
    try {
        await Promise.race([sending.promise, pending.then(() => assert.fail('Follow-up finished before reaching the SDK'))]);
        const blocked = await restart();
        assert.equal((await blocked.json()).code, 'SESSION_BUSY');
        assert.deepEqual(await link(), { sessionId });
        assert.deepEqual(client.deleted, []);
    } finally {
        finishSend.resolve();
    }
    assert.equal((await pending).status, 200);
    session.emit('session.idle', {});

    const deleteSession = client.deleteSession;
    client.deleteSession = async () => { throw new Error('SDK deletion failed.'); };
    const failed = await restart();
    assert.equal(failed.status, 503);
    assert.match((await failed.json()).error, /Could not delete the previous conversation/);
    assert.deepEqual(await link(), { sessionId });
    client.deleteSession = deleteSession;

    const checking = Promise.withResolvers();
    const finishCheck = Promise.withResolvers();
    session.rpc.metadata.isProcessing = async () => {
        checking.resolve();
        await finishCheck.promise;
        return { processing: false };
    };
    const resetting = restart();
    try {
        await Promise.race([checking.promise, resetting.then(() => assert.fail('Restart skipped the idle check'))]);
        assert.equal((await (await followUp()).json()).code, 'SESSION_BUSY');
    } finally {
        finishCheck.resolve();
    }
    assert.equal((await resetting).status, 200);
    assert.deepEqual(client.deleted, [sessionId]);
    assert.deepEqual(await link(), { sessionId: null });
    assert.equal((await followUp()).status, 404);
});

test('Freestyle cold reopen recovers the saved transcript and sends the follow-up to that session', async t => {
    const { post, input, configure, restart } = await freestyleFixture(t);
    await configure();
    const { createdId: workId } = await (await post('create', input)).json();
    const prompt = 'What is in this repo?';
    const sent = await post('freestyle/send', { workId, prompt, settings });
    assert.equal(sent.status, 200);
    const { sessionId } = await sent.json();
    const cold = reconnectingClient();
    const loadSession = cold.resumeSession;
    const resumed = [];
    cold.resumeSession = async (id, config) => {
        resumed.push(id);
        assert.equal(id, sessionId);
        const session = await loadSession(id, config);
        session.getEvents = async () => [
            { type: 'user.message', data: { content: prompt } },
            { type: 'assistant.message', data: { messageId: 'original', content: 'It contains project documentation.' } },
            { type: 'session.idle', data: {} }
        ];
        return session;
    };
    const reopened = await restart(cold);
    const link = await reopened.get(`freestyle/conversation?workId=${workId}`);
    assert.equal(link.status, 200);
    assert.deepEqual(await link.json(), { sessionId });
    assert.deepEqual(resumed, [], 'Looking up the link does not start or attach a session');
    const snapshot = await reopened.reopen(sessionId);
    assert.equal(snapshot.type, 'workbench.snapshot');
    assert.deepEqual(snapshot.data.events.filter(event => event.type.endsWith('.message')).map(event => event.data.content),
        [prompt, 'It contains project documentation.']);
    assert.equal((await reopened.post('agent/send', { sessionId, prompt: 'List the docs.' })).status, 200);
    assert.deepEqual(resumed, [sessionId]);
    assert.deepEqual([...cold.sessions.keys()], [sessionId]);
    assert.ok(cold.sessions.get(sessionId).calls.some(([kind, value]) => kind === 'send' && value.prompt === 'List the docs.'));
});

test('Freestyle cold reopen leaves a durable unsent item empty without contacting Copilot', async t => {
    const { post, input, configure, restart } = await freestyleFixture(t);
    await configure();
    const { createdId: workId } = await (await post('create', input)).json();
    const cold = await restart({
        start: async () => assert.fail('Reopening an unsent item contacted Copilot')
    });
    const state = await (await cold.get('state')).json();
    assert.equal(state.items.find(item => item.id === workId).title, 'Explore the project');
    const link = await cold.get(`freestyle/conversation?workId=${workId}`);
    assert.equal(link.status, 200);
    assert.deepEqual(await link.json(), { sessionId: null });
});

test('Freestyle remains unstarted when the process exits while preparing SDK creation', async t => {
    const { client, post, input, configure, restart, artifact } = await freestyleFixture(t);
    await configure();
    const { createdId: workId } = await (await post('create', input)).json();
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { createWorkbench } from './src/store.mjs';
        import { createAgentHub } from './src/agent-hub.mjs';
        const [artifact, workId] = process.argv.slice(1);
        const board = createWorkbench(artifact);
        const hub = createAgentHub({
            repo: process.cwd(),
            agentBrowser: { get tools() { process.exit(42); } },
            createClient: async () => ({
                start: async () => {},
                getAuthStatus: async () => ({ isAuthenticated: true }),
                rpc: { models: { list: async () => ({ models: [] }) },
                    agents: { discover: async () => ({ agents: [] }) } }
            })
        });
        await board.sendFreestyle(workId, (id, reserveSession) =>
            hub.send(id, { prompt: 'Start a conversation.' }, { firstTurn: { persistSessionId: reserveSession } }));
    `, artifact, workId], { encoding: 'utf8', timeout: 5000 });
    assert.equal(child.status, 42, child.stderr);

    const cold = await restart(client);
    assert.deepEqual(await (await cold.get(`freestyle/conversation?workId=${workId}`)).json(), { sessionId: null });
    const retry = await cold.post('freestyle/send', { workId, prompt: 'Start a conversation.', settings });
    assert.equal(retry.status, 200);
});

test('Freestyle can retry after the SDK definitively rejects session creation', async t => {
    const { client, get, post, input, configure } = await freestyleFixture(t);
    await configure();
    const { createdId: workId } = await (await post('create', input)).json();
    const createSession = client.createSession;
    client.createSession = async () => {
        throw Object.assign(new Error('Invalid session parameters.'), { code: -32602 });
    };
    const turn = { workId, prompt: 'Start a conversation.', settings };
    const rejected = await post('freestyle/send', turn);
    assert.equal(rejected.status, 503);
    assert.deepEqual(await (await get(`freestyle/conversation?workId=${workId}`)).json(), { sessionId: null });
    client.createSession = createSession;
    client.resumeSession = async () => assert.fail('A never-started conversation must not be resumed');
    const retry = await post('freestyle/send', turn);
    const result = await retry.json();
    assert.equal(retry.status, 200, JSON.stringify(result));
    assert.deepEqual([...client.sessions.keys()], [result.sessionId]);
});

test('Freestyle preserves the reserved identity when the SDK loses the creation result', async t => {
    const { client, get, post, input, configure } = await freestyleFixture(t);
    await configure();
    const { createdId: workId } = await (await post('create', input)).json();
    const createSession = client.createSession;
    client.createSession = async config => {
        await createSession(config);
        throw new Error('SDK connection lost during session creation.');
    };
    const turn = { workId, prompt: 'Start a conversation.', settings };
    const uncertain = await post('freestyle/send', turn);
    const [sessionId] = client.sessions.keys();
    assert.deepEqual(await (await get(`freestyle/conversation?workId=${workId}`)).json(), { sessionId });
    assert.equal((await uncertain.json()).code, 'DELIVERY_FAILED');
    client.createSession = async () => assert.fail('Uncertain creation must not start a replacement');
    client.resumeSession = async id => client.sessions.get(id);
    const retry = await post('freestyle/send', turn);
    const result = await retry.json();
    assert.equal(retry.status, 200, JSON.stringify(result));
    assert.equal(result.sessionId, sessionId);
});

test('Freestyle first send works with the saved desktop default before there is session history', async t => {
    const desktop = reconnectingClient();
    const createSession = desktop.createSession;
    desktop.createSession = async config => {
        const session = await createSession(config);
        session.rpc.managedSettings = { get: async () => ({ source: 'none', failClosed: false }) };
        return session;
    };
    const { client, post, input, configure, reopen } = await freestyleFixture(t, {
        preferences: { loadDesktopDefault: async () => true },
        desktopProfile: { openClient: async () => desktop }
    });
    await configure();
    const { createdId: workId } = await (await post('create', input)).json();
    const missing = () => { throw new Error('Failed to load session events: Session not found'); };
    client.resumeSession = missing;
    desktop.resumeSession = missing;
    const sent = await post('freestyle/send', { workId, prompt: 'Start a conversation.', settings });
    const result = await sent.json();
    assert.equal(sent.status, 200, JSON.stringify(result));
    assert.equal(client.sessions.size, 0);
    const session = desktop.sessions.get(result.sessionId);
    assert.equal(session.calls.filter(([method]) => method === 'send').length, 1);
    assert.equal(typeof session.config.onElicitationRequest, 'function');
    assert.equal((await reopen(result.sessionId)).data.desktopUse.enabled, true);
});

test('Freestyle missing session requires an explicit restart and keeps the work item', async t => {
    const { post, input, configure, restart } = await freestyleFixture(t);
    await configure();
    const { createdId: workId } = await (await post('create', input)).json();
    const sent = await post('freestyle/send', { workId, prompt: 'Keep this conversation.', settings });
    assert.equal(sent.status, 200);
    const { sessionId } = await sent.json();
    const resumed = [];
    const sdk = reconnectingClient();
    sdk.resumeSession = async id => {
        resumed.push(id);
        throw new Error('Saved session is missing.');
    };
    const deleted = [];
    sdk.deleteSession = async id => { deleted.push(id); };
    sdk.getSessionMetadata = async () => undefined;
    const cold = await restart(sdk);
    const event = await cold.reopen(sessionId);
    assert.equal(event.type, 'workbench.error');
    assert.match(event.data.message, /Cannot resume the session: Saved session is missing/);
    for (const [route, destination] of [['agent/send', { sessionId }], ['freestyle/send', { workId }]]) {
        const retry = await cold.post(route, { ...destination, prompt: 'Try again.', settings });
        assert.equal(retry.status, 503);
        assert.equal((await retry.json()).code, 'SESSION_UNAVAILABLE');
    }
    assert.equal((await cold.reopen(sessionId)).type, 'workbench.error');
    assert.deepEqual(resumed, [sessionId, sessionId, sessionId, sessionId]);
    const reset = (id, confirmed) => cold.post('freestyle/restart', { workId, sessionId: id, confirmed });
    assert.equal((await reset(sessionId, false)).status, 400);
    assert.equal((await reset(randomUUID(), true)).status, 409);
    assert.deepEqual(await (await cold.get(`freestyle/conversation?workId=${workId}`)).json(), { sessionId });
    assert.equal(sdk.sessions.size, 0, 'Neither opening nor retrying creates a replacement');
    const restarted = await reset(sessionId, true);
    assert.equal(restarted.status, 200);
    assert.deepEqual(await restarted.json(), { sessionId: null });
    assert.deepEqual(await (await cold.get(`freestyle/conversation?workId=${workId}`)).json(), { sessionId: null });
    const sentAgain = await cold.post('freestyle/send', { workId, prompt: 'Start on this same item.', settings });
    assert.equal(sentAgain.status, 200);
    const fresh = await sentAgain.json();
    assert.notEqual(fresh.sessionId, sessionId);
    assert.equal((await reset(sessionId, true)).status, 409, 'A stale restart cannot unlink the replacement');
    const saved = await (await cold.get('state')).json();
    assert.equal(saved.items.find(item => item.id === workId).sessionId, fresh.sessionId);
    assert.deepEqual(deleted, []);
});

function reconnectingClient(client = fakeClient()) {
    client.resumeSession = async (sessionId, config) => {
        const session = await client.createSession({ sessionId, ...config });
        session.rpc.managedSettings = { get: async () => ({ source: 'none', failClosed: false }) };
        session.rpc.permissions.setMode = async ({ mode }) => ({ success: true, mode });
        return session;
    };
    return client;
}

test('an existing workflow chat can opt into desktop use only while idle and keeps its transcript', async t => {
    const desktop = reconnectingClient();
    const { hub, client } = await hubFixture(t, { desktopProfile: { openClient: async () => desktop } });
    const { sessionId } = await hub.start({ settings, prompt: 'Workflow step', generatedRequest: { kind: 'step' } });
    const original = client.sessions.get(sessionId);
    original.emit('assistant.message', { content: 'Keep this transcript' });
    original.emit('session.idle', {});
    original.rpc.metadata.isProcessing = async () => ({ processing: true });
    await assert.rejects(hub.enableDesktopForChat(sessionId), { code: 'SESSION_BUSY' });
    assert.equal(desktop.sessions.size, 0);
    original.rpc.metadata.isProcessing = async () => ({ processing: false });
    const result = await hub.enableDesktopForChat(sessionId);
    assert.equal(result.desktopUse.enabled, true);
    assert.equal(result.settings.permissionMode, 'manual');
    assert.deepEqual(original.calls.at(-1), ['disconnect']);
    const events = [];
    await hub.subscribe(sessionId, event => events.push(event));
    assert.ok(events[0].data.events.some(event => event.data.content === 'Keep this transcript'));
    await hub.send(sessionId, { prompt: 'Read the dummy text' });
    assert.ok(desktop.sessions.get(sessionId).calls.some(([call]) => call === 'send'));
    const request = {
        sessionId, elicitationSource: 'computer-use', mode: 'form', message: 'Copilot Computer Use wants to use Kate.',
        requestedSchema: { type: 'object', properties: {
            choice: { type: 'string', oneOf: [{ const: 'permit', title: 'Continue' }, { const: 'deny', title: 'Do not continue' }] }
        } }
    };
    const elicit = desktop.sessions.get(sessionId).config.onElicitationRequest;
    assert.deepEqual(await elicit({ ...request, elicitationSource: 'unrelated' }), { action: 'decline' });
    assert.deepEqual(await elicit({ ...request, mode: 'url', url: 'https://example.invalid' }), { action: 'decline' });
    assert.equal(events.at(-1).type, 'workbench.error');
    const declined = elicit(request);
    await hub.respond(sessionId, { kind: 'desktopApproval', requestId: events.at(-1).data.requestId, decision: 'decline' });
    assert.equal((await declined).action, 'decline');
    const response = elicit(request);
    const { type, data } = events.at(-1);
    assert.equal(type, 'workbench.desktopApproval');
    assert.equal(data.message, request.message);
    assert.deepEqual(data.choices, ['Continue', 'Do not continue']);
    const answer = { kind: 'desktopApproval', requestId: data.requestId, decision: 'submit' };
    await assert.rejects(hub.respond(sessionId, { ...answer, choice: 2 }));
    await hub.respond(sessionId, { ...answer, choice: 0 });
    assert.deepEqual(await response, { action: 'accept', content: { choice: 'permit' },
        decisionContext: { outcome: 'prompted_user', source: 'human_response', surface: 'sdk', responseCapability: 'interactive' } });
    await assert.rejects(hub.respond(sessionId, { ...answer, choice: 0 }), { code: 'NOT_FOUND' });
    const pending = elicit(request);
    await hub.closeDesktopSessions();
    assert.deepEqual(await pending, { action: 'cancel' });
});

test('only explicit opt-in loads the profile plugin; policy denial and disable leave the saved chat available', async t => {
    const desktop = fakeClient();
    const ordinary = fakeClient();
    ordinary.resumeSession = async (sessionId, config) => {
        const session = await ordinary.createSession({ sessionId, ...config });
        session.rpc.permissions.setMode = async ({ mode }) => ({ success: true, mode });
        return session;
    };
    let policy = { source: 'none', failClosed: false };
    desktop.resumeSession = async (sessionId, config) => {
        const session = await desktop.createSession({ sessionId, ...config });
        session.rpc.managedSettings = { get: async () => policy };
        session.rpc.permissions.setMode = async ({ mode }) => ({ success: true, mode });
        return session;
    };
    let enabled = true;
    const { hub } = await hubFixture(t, {
        createClient: async () => ordinary,
        desktopProfile: { openClient: async () => enabled ? desktop : undefined }
    });
    const prompt = 'Inspect the disposable fixture app';
    const { sessionId } = await hub.start({ settings: { ...settings, permissionMode: 'allow-all' }, prompt });
    ordinary.sessions.get(sessionId).emit('session.idle', {});
    assert.equal(desktop.sessions.size, 0);
    policy = { source: 'server', failClosed: false, settings: { features: { computerUse: false } } };
    await assert.rejects(hub.enableDesktopForChat(sessionId), /managed policy blocks/i);
    assert.ok([...desktop.sessions.values()].every(session => !session.calls.some(([call]) => call === 'send')));
    policy = { source: 'none', failClosed: false };
    await hub.configure(sessionId, { permissionMode: 'allow-all' });
    await hub.enableDesktopForChat(sessionId);
    const session = desktop.sessions.get(sessionId);
    assert.equal(session.config.permissionMode, 'allow-all');
    const pendingApproval = session.config.onElicitationRequest({
        sessionId, elicitationSource: 'computer-use', mode: 'form', message: 'Continue with the fixture app?',
        requestedSchema: { type: 'object', properties: {} }
    });
    const events = [];
    await hub.subscribe(sessionId, event => events.push(event));
    const [{ requestId }] = events[0].data.pending;
    await assert.rejects(hub.disableDesktopForChat(sessionId), { code: 'SESSION_BUSY' });
    await hub.respond(sessionId, { kind: 'desktopApproval', requestId, decision: 'decline' });
    assert.equal((await pendingApproval).action, 'decline');
    assert.equal((await hub.configure(sessionId, { permissionMode: 'assisted' })).settings.permissionMode, 'assisted');
    session.emit('assistant.message', { content: 'Keep this after switching off' });
    const switched = await hub.disableDesktopForChat(sessionId);
    assert.equal(switched.desktopUse.enabled, false);
    assert.equal(switched.settings.permissionMode, 'assisted');
    assert.equal(ordinary.sessions.get(sessionId).config.permissionMode, 'assisted');
    assert.ok(events.some(event => event.type === 'workbench.desktopComputerUse' && event.data.enabled === false));
    const reopened = [];
    await hub.subscribe(sessionId, event => reopened.push(event));
    assert.ok(reopened[0].data.events.some(event => event.data.content === 'Keep this after switching off'));
    await hub.enableDesktopForChat(sessionId);
    enabled = false;
    await hub.closeDesktopSessions();
    assert.ok(desktop.sessions.get(sessionId).calls.some(([call]) => call === 'abort'));
    await assert.rejects(hub.enableDesktopForChat(sessionId), { code: 'FORBIDDEN' });
    await hub.send(sessionId, { prompt });
    assert.ok(ordinary.sessions.get(sessionId).calls.some(([call]) => call === 'send'));
    ordinary.sessions.get(sessionId).emit('session.idle', {});
    enabled = true;
    await hub.enableDesktopForChat(sessionId);
    const beforeStep = desktop.sessions.get(sessionId);
    await hub.start({ previousSessionId: sessionId, reuse: true, settings, prompt: 'Next workflow step',
        generatedRequest: { kind: 'step' } });
    assert.equal(desktop.sessions.get(sessionId), beforeStep);
    assert.ok(!beforeStep.calls.some(([call]) => call === 'disconnect'));
    assert.ok(beforeStep.calls.some(([call, options]) => call === 'send' && options.prompt === 'Next workflow step'));
});

test('Stop dismisses a pending question in a desktop-enabled Freestyle chat', async t => {
    const desktop = reconnectingClient();
    const { hub, client } = await hubFixture(t, { desktopProfile: { openClient: async () => desktop } });
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    client.sessions.get(sessionId).emit('session.idle', {});
    await hub.enableDesktopForChat(sessionId);
    const session = desktop.sessions.get(sessionId);
    const events = [];
    t.after(await hub.subscribe(sessionId, event => events.push(event)));
    const answer = session.config.onUserInputRequest({ question: 'Which file?', choices: ['a.cs'], requestId: 'q1' }, { sessionId });

    await hub.abort(sessionId);
    assert.deepEqual(await answer, { answer: 'The user closed this session.', wasFreeform: true });
    assert.ok(session.calls.some(([call]) => call === 'abort'));
    assert.deepEqual(events.filter(event => event.type === 'workbench.resolved').map(event => event.data),
        [{ kind: 'input', requestId: 'q1', dismissed: true }]);
});

test('workflow chats remember desktop enablement and disablement across hub restarts', async t => {
    let savedDefault;
    let profileEnabled = true;
    const ordinary = reconnectingClient();
    const desktop = reconnectingClient();
    const createDesktop = desktop.createSession;
    desktop.createSession = async config => {
        const session = await createDesktop(config);
        session.rpc.managedSettings = { get: async () => ({ source: 'none', failClosed: false }) };
        session.rpc.permissions.setMode = async ({ mode }) => ({ success: true, mode });
        return session;
    };
    const desktopResumes = [];
    const resumeDesktop = desktop.resumeSession;
    desktop.resumeSession = async (id, config) => {
        desktopResumes.push(id);
        return resumeDesktop(id, config);
    };
    const ordinaryResumes = [];
    const resumeOrdinary = ordinary.resumeSession;
    ordinary.resumeSession = async (id, config) => {
        ordinaryResumes.push(id);
        return resumeOrdinary(id, config);
    };
    const options = {
        createClient: async () => ordinary,
        desktopProfile: { openClient: async () => profileEnabled ? desktop : undefined },
        preferences: {
            load: async () => ({}), save: async () => {},
            loadDesktopDefault: async () => savedDefault,
            saveDesktopDefault: async enabled => { savedDefault = enabled; }
        }
    };
    async function desktopState(hub, sessionId, workflowChat = true) {
        const events = [];
        const unsubscribe = await hub.subscribe(sessionId, event => events.push(event), { workflowChat });
        unsubscribe();
        return events.find(event => event.type === 'workbench.snapshot').data.desktopUse;
    }
    const { hub: first } = await hubFixture(t, options);
    const { sessionId } = await first.start({ settings, prompt: 'First workflow' });
    assert.equal((await desktopState(first, sessionId)).enabled, false);
    await first.enableDesktopForChat(sessionId);
    await first.stop();

    const { hub: restarted } = await hubFixture(t, options);
    const ordinaryCount = ordinaryResumes.length;
    const desktopCount = desktopResumes.length;
    assert.deepEqual(await desktopState(restarted, sessionId), { enabled: true, saved: true, reason: undefined });
    assert.deepEqual(desktopResumes.slice(desktopCount), [sessionId]);
    assert.equal(ordinaryResumes.length, ordinaryCount);
    savedDefault = false;
    assert.equal((await desktopState(restarted, sessionId)).enabled, true);
    assert.deepEqual(desktopResumes.slice(desktopCount), [sessionId], 'Reopening a live chat does not reapply the default');
    savedDefault = true;
    const setup = await restarted.start({ settings, prompt: 'Project setup', generatedRequest: { kind: 'setup' } });
    assert.equal((await desktopState(restarted, setup.sessionId, false)).enabled, false);
    const fresh = await restarted.start({ settings, prompt: 'Generated workflow step', generatedRequest: { kind: 'step' } });
    assert.equal(ordinary.sessions.has(fresh.sessionId), false);
    const guided = desktop.sessions.get(fresh.sessionId);
    guided.emit('session.idle', {});
    await restarted.send(fresh.sessionId, { prompt: 'My first manual follow-up' }, { workflowChat: true });
    assert.equal(desktop.sessions.get(fresh.sessionId), guided);
    assert.deepEqual(guided.calls.filter(([call]) => call === 'send').map(([, request]) => request.prompt),
        ['Generated workflow step', 'My first manual follow-up']);

    profileEnabled = false;
    await restarted.closeDesktopSessions();
    const blocked = await desktopState(restarted, sessionId);
    assert.equal(blocked.enabled, false);
    assert.equal(blocked.saved, true);
    assert.match(blocked.reason, /managed policy/);
    assert.equal(savedDefault, true);
    profileEnabled = true;
    await restarted.enableDesktopForChat(sessionId);
    await restarted.disableDesktopForChat(sessionId);
    await restarted.stop();

    const { hub: restartedOff } = await hubFixture(t, options);
    assert.deepEqual(await desktopState(restartedOff, sessionId), { enabled: false, saved: false, reason: undefined });
});

test('a cold workflow chat uses the saved permission mode without changing setup resumes', async t => {
    let defaults = { ...settings, permissionMode: 'assisted' };
    const workflowId = randomUUID();
    const setupId = randomUUID();
    const { hub, client } = await hubFixture(t, {
        isWorkflowChat: id => id === workflowId,
        preferences: { load: async () => defaults, save: async next => { defaults = next; } }
    });
    client.resumeSession = async (sessionId, config) => client.createSession({ sessionId, ...config });
    const events = [];
    await hub.sessionInfo(workflowId);
    await hub.subscribe(workflowId, event => events.push(event), { workflowChat: true });
    assert.equal(client.sessions.get(workflowId).config.permissionMode, 'assisted');
    assert.equal(events[0].data.settings.permissionMode, 'assisted');
    await hub.subscribe(setupId, () => {});
    assert.equal(client.sessions.get(setupId).config.permissionMode, 'manual');
    await hub.configure(workflowId, { permissionMode: 'allow-all' });
    await hub.release(workflowId);
    await hub.send(workflowId, { prompt: 'Continue the workflow' }, { workflowChat: true });
    assert.equal(client.sessions.get(workflowId).config.permissionMode, 'allow-all');
});

test('profile disable cancels a connection still opening without accepting its events or saving the default', async t => {
    const desktop = reconnectingClient();
    const ordinary = reconnectingClient();
    const opening = Promise.withResolvers();
    const finish = Promise.withResolvers();
    const resume = desktop.resumeSession;
    desktop.resumeSession = async (...args) => {
        const session = await resume(...args);
        opening.resolve(session);
        await finish.promise;
        return session;
    };
    let stops = 0;
    desktop.stop = async () => { stops++; };
    const { hub } = await hubFixture(t, {
        createClient: async () => ordinary,
        desktopProfile: { openClient: async () => desktop },
        preferences: { load: async () => ({}), save: async () => {},
            saveDesktopDefault: async () => assert.fail('A cancelled toggle must not overwrite the saved preference') }
    });
    const { sessionId } = await hub.start({ settings, prompt: 'Workflow' });
    const events = [];
    await hub.subscribe(sessionId, event => events.push(event));
    const enabling = hub.enableDesktopForChat(sessionId);
    const rejected = assert.rejects(enabling, { code: 'NOT_FOUND' });
    const stale = await opening.promise;
    const disabling = hub.closeDesktopSessions();
    stale.emit('assistant.message', { content: 'Do not publish this' });
    finish.resolve();
    await Promise.all([rejected, disabling]);
    assert.equal(stops, 1);
    assert.ok(stale.calls.some(([call]) => call === 'abort'));
    assert.ok(events.some(event => event.type === 'workbench.released'));
    assert.ok(!events.some(event => event.data.content === 'Do not publish this'));
});

async function desktopFixture(t) {
    const directory = path.resolve('.scratch', `hub-desktop-${randomUUID()}`);
    t.after(() => rm(directory, { recursive: true, force: true }));
    const tuple = { target: 'win32-x64', sdkVersion: 'fixture-sdk', runtimeVersion: 'fixture-runtime', pluginVersion: 'fixture-plugin' };
    const bytes = Buffer.from(JSON.stringify({ kind: 'workbench-computer-use-fixture', ...tuple }));
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const source = { directory, ...tuple, retrieve: async () => bytes, pin: { ...tuple, publisherKey: publicKey,
        sha256: createHash('sha256').update(bytes).digest('hex'), signature: sign(null, bytes, privateKey) } };
    const fixture = createComputerUseFixture(source);
    await fixture.install({ signal: new AbortController().signal, progress() {} });
    const client = fakeClient();
    const desktop = fakeClient();
    let policy = 'allowed';
    const hub = createAgentHub({
        repo: directory, attachmentDirectory: directory, createClient: async () => client,
        computerUse: { fixture, policy: () => policy, createFixtureClient: async () => desktop }
    });
    t.after(() => hub.stop());
    return { hub, client, desktop, directory, source, setPolicy: value => { policy = value; } };
}

test('a verified desktop fixture can be inspected only after opt-in and separate fake runtime consent', async t => {
    const { hub, client, desktop } = await desktopFixture(t);
    const prompt = 'Inspect the disposable fixture app';
    const ordinary = await hub.start({ settings, prompt });
    assert.equal(client.sessions.get(ordinary.sessionId).config.pluginDirectories, undefined);
    assert.equal(desktop.sessions.size, 0);
    assert.equal((await hub.computerUseState()).enabled, false);
    await hub.setComputerUseEnabled(true);
    const experimental = await hub.start({ settings, prompt });
    const { sessionId } = experimental;
    const session = desktop.sessions.get(sessionId);
    const events = [];
    await hub.subscribe(sessionId, event => events.push(event));
    // The fake runtime models an independent app decision; it is not an SDK application-grant contract.
    let appAllowed = false;
    const send = session.send;
    session.send = async options => {
        const id = await send(options);
        if (session.config.pluginDirectories?.length) {
            session.emit('assistant.message', { content: appAllowed ? 'Fixture window: Test Notes' : 'Fixture app access denied.' });
        }
        return id;
    };
    const messages = () => events.filter(event => event.type === 'assistant.message').map(event => event.data.content);
    session.emit('permission.requested', { requestId: 'host-approval', permissionRequest: { kind: 'shell', fullCommandText: 'echo fixture' } });
    await hub.respond(sessionId, { kind: 'permission', requestId: 'host-approval', decision: 'once' });
    await hub.send(sessionId, { prompt });
    assert.deepEqual(messages(), ['Fixture app access denied.']);
    appAllowed = true;
    await hub.send(sessionId, { prompt });
    assert.deepEqual(messages(), ['Fixture app access denied.', 'Fixture window: Test Notes']);
});

test('desktop fixture access fails closed for unknown or denied managed policy and invalid assets', async t => {
    const { hub, desktop, directory, source, setPolicy } = await desktopFixture(t);
    for (const [policy, reason] of [[undefined, /could not determine/i], ['denied', /managed policy denies/i]]) {
        setPolicy(policy);
        assert.match((await hub.computerUseState()).reason, reason);
        await assert.rejects(hub.setComputerUseEnabled(true), reason);
    }
    setPolicy('allowed');
    await hub.setComputerUseEnabled(true);
    setPolicy('denied');
    await assert.rejects(hub.start({ settings, prompt: 'Inspect the fixture app' }), /managed policy denies/i);
    setPolicy('allowed');
    await writeFile(path.join(directory, 'computer-use-fixtures', `${source.target}-${source.pin.sha256}.json`), 'invalid fixture');
    await assert.rejects(hub.start({ settings, prompt: 'Inspect the fixture app' }), /could not be verified/i);
    assert.equal(desktop.sessions.size, 0);
});

for (const action of ['Stop', 'release', 'disable']) {
    test(`${action} requests desktop fixture cancellation and rejects late Workbench approval`, async t => {
        const { hub, client, desktop } = await desktopFixture(t);
        await hub.setComputerUseEnabled(true);
        const prompt = 'Inspect the fixture app';
        const { sessionId } = await hub.start({ settings, prompt });
        const session = desktop.sessions.get(sessionId);
        session.emit('permission.requested', { requestId: 'host-approval', permissionRequest: { kind: 'shell', fullCommandText: 'echo fixture' } });
        assert.equal(hub.activity()[sessionId].status, 'waiting');
        await (action === 'Stop' ? hub.abort(sessionId) : action === 'release' ? hub.release(sessionId) : hub.setComputerUseEnabled(false));
        assert.ok(session.calls.some(([call]) => call === 'abort'));
        assert.ok(session.calls.some(([call]) => call === 'disconnect'));
        await assert.rejects(hub.respond(sessionId, { kind: 'permission', requestId: 'host-approval', decision: 'once' }), { code: 'NOT_FOUND' });
        await assert.rejects(hub.send(sessionId, { prompt }), { code: 'NOT_FOUND' });
        assert.ok(!session.calls.some(([call]) => call === 'permission'));
        if (action === 'disable') {
            const ordinary = await hub.start({ settings, prompt });
            assert.equal(client.sessions.get(ordinary.sessionId).config.pluginDirectories, undefined);
            assert.equal(desktop.sessions.size, 1);
        }
    });
}

test('disable closes a fixture session that is still opening without delivering its first turn', async t => {
    const { hub, desktop } = await desktopFixture(t);
    await hub.setComputerUseEnabled(true);
    const started = Promise.withResolvers();
    const finish = Promise.withResolvers();
    const createSession = desktop.createSession;
    desktop.createSession = async config => {
        started.resolve(config.sessionId);
        await finish.promise;
        return createSession(config);
    };
    const opening = hub.start({ settings, prompt: 'Inspect the fixture app' });
    const sessionId = await started.promise;
    const disabling = hub.setComputerUseEnabled(false);
    const rejected = assert.rejects(opening, { code: 'NOT_FOUND' });
    finish.resolve();
    await rejected;
    assert.equal((await disabling).enabled, false);
    const session = desktop.sessions.get(sessionId);
    assert.ok(session.calls.some(([call]) => call === 'abort'));
    assert.ok(!session.calls.some(([call]) => call === 'send'));
});

test('turn diffs update on confirmed writes and subtract changes reverted by a later patch', async t => {
    const repo = await mkdtemp(path.join(os.tmpdir(), 'workbench-turn-edits-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    const first = path.join(repo, 'first.txt');
    const second = path.join(repo, 'second.txt');
    await writeFile(first, 'saved before the turn\n');
    const { hub, client } = await hubFixture(t, { repo });
    const { sessionId } = await hub.start({ settings, prompt: 'Edit the fixtures' });
    const session = client.sessions.get(sessionId);
    const { onPreToolUse, onPostToolUse } = session.config.hooks;
    const events = [];
    await hub.subscribe(sessionId, event => events.push(event));
    session.emit('assistant.turn_start', {});
    const totals = () => events.filter(event => event.data?.turnDiff).map(event => event.data.turnDiff);
    const patch = async (toolCallId, toolArgs, write, fileEdits) => {
        const hook = { sessionId, toolCallId, toolName: 'apply_patch', toolArgs, workingDirectory: repo };
        await onPreToolUse(hook, { sessionId });
        session.emit('tool.execution_start', { toolCallId, toolName: hook.toolName, arguments: toolArgs });
        const previous = totals().length;
        await write();
        await onPostToolUse(hook, { sessionId });
        assert.equal(totals().length, previous, 'File snapshots are not shown before the completion event');
        session.emit('tool.execution_complete', { toolCallId, success: true, fileEdits });
        return totals().at(-1);
    };
    const edit = { path: first, kind: 'modify' };
    const create = { path: second, kind: 'create' };
    const both = await patch('first', '*** Begin Patch\n*** Update File: first.txt\n*** Add File: second.txt\n*** End Patch',
        () => Promise.all([writeFile(first, 'changed\n'), writeFile(second, 'new\n')]), [edit, create]);
    assert.deepEqual([both.added, both.removed, both.patches.map(file => file.name)], [2, 1, ['first.txt', 'second.txt']]);
    session.emit('assistant.turn_end', {});
    session.emit('assistant.turn_start', {});
    const reverted = await patch('second', { input: '*** Begin Patch\n*** Update File: first.txt\n*** End Patch' },
        () => writeFile(first, 'saved before the turn\n'), [edit]);
    assert.deepEqual([reverted.added, reverted.removed, reverted.patches.map(file => file.name)], [1, 0, ['second.txt']]);
    assert.match(reverted.patches[0].text, /\+new/);
    const cleared = await patch('third', '*** Begin Patch\n*** Delete File: second.txt\n*** End Patch',
        () => rm(second), [{ ...create, kind: 'delete' }]);
    assert.deepEqual(cleared, { added: 0, removed: 0, patches: [] });

    session.emit('tool.execution_complete', { toolCallId: 'without-snapshot', success: true, fileEdits: [edit] });
    assert.deepEqual(totals().at(-1), { unavailable: true }, 'A confirmed edit without a baseline must not produce misleading totals');
    session.emit('session.idle', {});
    session.emit('user.message', { content: 'Make another edit' });
    session.emit('assistant.turn_start', {});
    const next = await patch('next', '*** Begin Patch\n*** Update File: first.txt\n*** End Patch',
        () => writeFile(first, 'next\n'), [edit]);
    assert.deepEqual([next.added, next.removed], [1, 1]);
});

const dotnetSdk = spawnSync('dotnet', ['--version'], { encoding: 'utf8' }).stdout?.trim().match(/^(\d+)\./)?.[1];
// Matches the MSBuild limit in src/dotnet-build.mjs; analysis can be slow while the whole suite competes for the CPU.
const dotnetApprovalDeadline = 45_000;

// ZIP containing Workbench.Fixture.nuspec (version 1.0.0) and lib/any/_._.
const fixturePackage = Buffer.from('UEsDBBQAAAAIAJuMfl2bDHVAawAAAKUAAAAYAAAAV29ya2JlbmNoLkZpeHR1cmUubnVzcGVjTY6xDsIwDER/pV8Ql/2UkZWR2SQOtQpJ5biIzweGqIz3dHd62DitfJeIpzhndo7QHK/N1pvUtISzvn03AX0pXmJdW42nMIcZNCJ496VZP2aggZClJ9PNf8VLKQ+tMrl0n8p4/m+ADg8abh9QSwMEFAAAAAAAm4x+XQAAAAAAAAAAAAAAAAsAAABsaWIvYW55L18uX1BLAQIUABQAAAAIAJuMfl2bDHVAawAAAKUAAAAYAAAAAAAAAAAAAAAAAAAAAABXb3JrYmVuY2guRml4dHVyZS5udXNwZWNQSwECFAAUAAAAAACbjH5dAAAAAAAAAAAAAAAACwAAAAAAAAAAAAAAAAChAAAAbGliL2FueS9fLl9QSwUGAAAAAAIAAgB/AAAAygAAAAAA', 'base64');

async function restoreFixture(t, desktop) {
    const root = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    if (!await discoverRoslynSdk(root)) return t.skip('Requires an installed .NET SDK with Roslyn');
    const repo = path.join(root, 'project');
    const localPackages = path.join(root, 'local');
    const feed = path.join(root, 'approved-source');
    await Promise.all([repo, localPackages, feed].map(folder => mkdir(folder)));
    await writeFile(path.join(repo, 'NuGet.Config'), `<configuration>
        <packageSources><clear /><add key="fixture" value="../approved-source" /></packageSources>
        <config><add key="globalPackagesFolder" value="../local" /></config>
    </configuration>`);
    await writeFile(path.join(repo, 'Example.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup><TargetFramework>net${dotnetSdk}.0</TargetFramework>
        <NuGetAudit>false</NuGetAudit></PropertyGroup>
        <ItemGroup><PackageReference Include="Workbench.Fixture" Version="1.0.0" /></ItemGroup>
        <Target Name="RecordRestore" BeforeTargets="Restore">
            <WriteLinesToFile File="restored.txt" Lines="restored" />
        </Target>
        <Target Name="Unexpected" BeforeTargets="Build">
            <Error Text="A restore must not build the project." />
        </Target></Project>`);
    await writeFile(path.join(repo, 'Example.cs'), 'class Example { int Value => "saved"; }');
    const { hub, client } = await hubFixture(t, {
        repo, roslynDirectory: path.join(root, 'data'), languageAdapters: async () => ({ dotnet: true }),
        ...(desktop && { desktopProfile: { openClient: async () => desktop } })
    });
    const { sessionId } = await hub.start({ settings: { ...settings, permissionMode: 'allow-all' }, prompt: 'Check the project' });
    if (desktop) {
        client.sessions.get(sessionId).emit('session.idle', {});
        await hub.enableDesktopForChat(sessionId);
    }
    const tool = (desktop ?? client).sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const events = [];
    await hub.subscribe(sessionId, event => events.push(event));
    const analyze = (args = { operation: 'diagnostics', file: 'Example.cs' }, invocation) =>
        tool.handler(args, { sessionId, ...invocation }).then(JSON.parse);
    return { repo, localPackages, feed, hub, sessionId, events, analyze };
}

test('Roslyn reuses matching local compile assets for central and locked packages without running project targets', async t => {
    const fixture = await restoreFixture(t);
    if (!fixture) return;
    const { analyze, events, repo, localPackages, feed } = fixture;
    const project = path.join(repo, 'Example.csproj');
    const original = await readFile(project, 'utf8');
    const central = version => `<Project><PropertyGroup><ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>
        </PropertyGroup><ItemGroup><PackageVersion Include="Workbench.Fixture" Version="${version}"/></ItemGroup></Project>`;
    const props = path.join(repo, 'Directory.Packages.props');
    const configured = original.replace('</NuGetAudit>',
        '</NuGetAudit><RestorePackagesWithLockFile>true</RestorePackagesWithLockFile>')
        .replace(' Version="1.0.0"', '');
    await writeFile(props, central('1.0.0'));
    await writeFile(project, configured.replace(/<Target Name="Unexpected"[\s\S]*?<\/Target>/, ''));
    await writeFile(path.join(feed, 'Workbench.Fixture.1.0.0.nupkg'), fixturePackage);
    const restore = spawnSync('dotnet', ['restore', project, '--source', feed, '--packages', localPackages],
        { cwd: repo, encoding: 'utf8' });
    assert.equal(restore.status, 0, restore.stdout + restore.stderr);
    await writeFile(project, configured.replace('</NuGetAudit>', '</NuGetAudit><RestoreLockedMode>true</RestoreLockedMode>'));
    const result = await analyze();
    assert.equal(result.outcome, 'complete', result.reason);
    assert.equal(result.diagnostics[0]?.code, 'CS0029');
    assert.ok(!events.some(event => event.type === 'workbench.download'));
    await fixture.hub.subscribe(fixture.sessionId, event => {
        if (event.type === 'workbench.download') return fixture.hub.respond(fixture.sessionId, {
            kind: 'download', requestId: event.data.requestId, decision: 'decline'
        });
    });
    const assetsFile = path.join(repo, 'obj', 'project.assets.json');
    const assets = await readFile(assetsFile, 'utf8');
    await writeFile(assetsFile, JSON.stringify({ ...JSON.parse(assets), version: 99 }));
    assert.equal((await analyze()).outcome, 'unavailable', 'An unknown assets format is not reused');
    await writeFile(assetsFile, assets);
    await writeFile(props, central('2.0.0'));
    const stale = await analyze();
    assert.equal(stale.outcome, 'unavailable');
    assert.match(stale.reason, /restore declined/i);
});

test('.NET build approval does not grant project restore approval', async t => {
    const fixture = await restoreFixture(t);
    if (!fixture) return;
    const { analyze, hub, sessionId, events, repo } = fixture;

    const call = analyze({ operation: 'build' });
    const { data: { requestId } } = await waitForApproval(events, call);
    await hub.respond(sessionId, { kind: 'download', requestId, decision: 'approve' });
    const result = await call;
    assert.equal(result.outcome, 'unavailable');
    assert.equal(result.build.target, 'Example.csproj');
    assert.match(result.reason, /Restore the selected scope separately.*NETSDK1004/s);
    await assert.rejects(readFile(path.join(repo, 'obj', 'project.assets.json')), { code: 'ENOENT' });
    assert.ok(events.some(event => event.type === 'workbench.resolved' && event.data.requestId === requestId && event.data.outcome === 'failed'));
});

test('.NET project restore requires separate consent in Allow all and resumes navigation from saved assets', async t => {
    const fixture = await restoreFixture(t);
    if (!fixture) return;
    const { analyze, hub, sessionId, events, feed, repo, localPackages } = fixture;
    await writeFile(path.join(feed, 'Workbench.Fixture.1.0.0.nupkg'), fixturePackage);
    const navigate = () => analyze({ operation: 'inspect', file: 'Example.cs', line: 1, column: 7 });
    const offer = async (call, previous) => {
        const request = await waitForApproval(events, call, data => data.requestId !== previous);
        assert.equal(request?.data.action, 'restore');
        assert.match(request.data.reason, /configured feeds and write project restore files/i);
        return request.data.requestId;
    };
    const declined = navigate();
    const first = await offer(declined);
    await hub.respond(sessionId, { kind: 'download', requestId: first, decision: 'decline' });
    const unavailable = await declined;
    assert.equal(unavailable.outcome, 'unavailable');
    assert.match(unavailable.reason, /declined/i);
    assert.deepEqual(unavailable.omittedProjects, ['Example.csproj']);
    assert.ok(!events.some(event => event.type === 'workbench.download-progress'));
    await assert.rejects(readFile(path.join(repo, 'restored.txt')), { code: 'ENOENT' });
    assert.deepEqual((await hub.listSkills(sessionId)).map(skill => skill.name), ['mattpocock-skills:grill-with-docs']);

    const approved = navigate();
    const second = await offer(approved, first);
    await hub.respond(sessionId, { kind: 'download', requestId: second, decision: 'approve' });
    const result = await approved;
    assert.equal(result.outcome, 'complete', result.reason);
    assert.equal(result.symbol?.display, 'Example');
    assert.deepEqual(events.filter(event => event.type === 'workbench.download-progress').map(event => event.data.phase),
        ['restoring', 'verifying']);
    assert.ok(events.some(event => event.type === 'workbench.resolved' && event.data.requestId === second && event.data.outcome === 'ready'));
    assert.equal((await navigate()).outcome, 'complete');
    assert.equal(events.filter(event => event.type === 'workbench.download').length, 2);
    const assets = JSON.parse(await readFile(path.join(repo, 'obj', 'project.assets.json'), 'utf8'));
    assert.ok(assets.libraries['Workbench.Fixture/1.0.0']);
    assert.equal(Object.keys(assets.packageFolders).some(folder => path.relative(localPackages, folder) === ''), true);
    assert.match(await readFile(path.join(repo, 'restored.txt'), 'utf8'), /restored/);
});

test('approved .NET Build and Restore cannot run after the selected project disappears', async t => {
    const fixture = await restoreFixture(t);
    if (!fixture) return;
    const { analyze, hub, sessionId, events, repo } = fixture;
    const project = path.join(repo, 'Example.csproj');
    const original = await readFile(project);
    let previous;
    for (const [action, invoke] of [['build', () => analyze({ operation: 'build' })], ['restore', () => analyze()]]) {
        const call = invoke();
        const { data: { requestId } } = await waitForApproval(events, call, data => data.requestId !== previous);
        previous = requestId;
        await rm(project);
        await hub.respond(sessionId, { kind: 'download', requestId, decision: 'approve' });
        const result = await call;
        assert.equal(result.outcome, 'unavailable', result.reason);
        assert.match(result.reason, new RegExp(`\\.NET ${action} could not finish: The selected \\.NET scope changed`));
        assert.ok(!events.some(event => event.type === 'workbench.download-progress' && event.data.requestId === requestId));
        assert.ok(events.some(event => event.type === 'workbench.resolved' && event.data.requestId === requestId &&
            event.data.action === action && event.data.outcome === 'failed'));
        await writeFile(project, original);
    }
    assert.deepEqual((await readdir(repo)).sort(), ['Example.cs', 'Example.csproj', 'NuGet.Config']);
});

test('Desktop Stop records a pending project restore as cancelled', async t => {
    const fixture = await restoreFixture(t, reconnectingClient());
    if (!fixture) return;
    const { analyze, hub, sessionId, events, repo } = fixture;
    const call = analyze();
    const { data: { requestId } } = await waitForApproval(events, call);
    await hub.abort(sessionId);
    assert.match((await call).reason, /restore cancelled/i);
    assert.deepEqual(events.filter(event => event.type === 'workbench.resolved' && event.data.requestId === requestId).map(event => event.data),
        [{ kind: 'download', requestId, action: 'restore', outcome: 'cancelled' }]);
    await assert.rejects(readFile(path.join(repo, 'restored.txt')), { code: 'ENOENT' });
});

test('.NET approved restore loads compile-only analysis when a package also contains build targets', async t => {
    const fixture = await restoreFixture(t);
    if (!fixture) return;
    const { analyze, hub, sessionId, events, feed, repo } = fixture;
    // Workbench.Fixture with lib/any/_._ and a buildTransitive target that fails if executed.
    const packageWithTargets = Buffer.from(`
UEsDBBQAAAAIAAAAIVBhl8DJbwAAAKoAAAAYAAAAV29ya2JlbmNoLkZpeHR1cmUubnVzcGVjTY5B
DsIwDAS/khfE5W75yAuQOJvEoVYhqRwX8fyWQ4DjrEajxZXTwnchfIpzZmdCzXRtttykpjme9e2b
CcKx4kusa6t0ilOcEAYibz4363SR7giDMEtPpqt/nG8xtFIeWiX4IYcy8v8uwu8MjIM7UEsDBBQA
AAAAAAAAIVAAAAAAAAAAAAAAAAALAAAAbGliL2FueS9fLl9QSwMEFAAAAAgAAAAhUJlFkER1AAAA
lwAAACkAAABidWlsZFRyYW5zaXRpdmUvV29ya2JlbmNoLkZpeHR1cmUudGFyZ2V0czWOUQqDMBBE
r7LsAeoBTPKh9LdI0QMEXcXWZGWzAY/fQOzfvBlmGDMIf2hWZ0YvGym8fCCLU6TrLDYtg5+/fqOa
InS0styULL4paeG2y/uxtD2Hcz8InXmKsMBIl1q8F0BrCUJOCpEVJMcHQuNMU/eK+L/5AVBLAQIU
ABQAAAAIAAAAIVBhl8DJbwAAAKoAAAAYAAAAAAAAAAAAAAAAAAAAAABXb3JrYmVuY2guRml4dHVy
ZS5udXNwZWNQSwECFAAUAAAAAAAAACFQAAAAAAAAAAAAAAAACwAAAAAAAAAAAAAAAAClAAAAbGli
L2FueS9fLl9QSwECFAAUAAAACAAAACFQmUWQRHUAAACXAAAAKQAAAAAAAAAAAAAAAADOAAAAYnVp
bGRUcmFuc2l0aXZlL1dvcmtiZW5jaC5GaXh0dXJlLnRhcmdldHNQSwUGAAAAAAMAAwDWAAAAigEA
AAAA`, 'base64');
    await writeFile(path.join(feed, 'Workbench.Fixture.1.0.0.nupkg'), packageWithTargets);
    const call = analyze();
    const { data: { requestId } } = await waitForApproval(events, call);
    await hub.respond(sessionId, { kind: 'download', requestId, decision: 'approve' });
    const result = await call;
    assert.equal(result.outcome, 'partial', result.reason);
    assert.deepEqual(result.scope.projects, ['Example.csproj']);
    assert.equal(result.diagnostics[0]?.code, 'CS0029');
    assert.match(result.reason, /offline analysis does not run generators, analyzers or project targets/);
    assert.ok(events.some(event => event.type === 'workbench.resolved' && event.data.requestId === requestId && event.data.outcome === 'ready'));
    assert.ok((await readdir(repo)).includes('obj'));
});

test('.NET restore verifies package assets independently of a missing local DLL and analysis rechecks its configured path', async t => {
    const fixture = await restoreFixture(t);
    if (!fixture) return;
    const { analyze, hub, sessionId, events, feed, repo } = fixture;
    await writeFile(path.join(feed, 'Workbench.Fixture.1.0.0.nupkg'), fixturePackage);
    const project = path.join(repo, 'Example.csproj');
    const expectedPath = path.join(path.dirname(repo), 'installed', 'NuGet.Versioning.dll');
    const configured = (await readFile(project, 'utf8')).replace('</ItemGroup>',
        '<Reference Include="NuGet.Versioning"><HintPath>../installed/NuGet.Versioning.dll</HintPath></Reference></ItemGroup>');
    await writeFile(project, configured);
    await writeFile(path.join(repo, 'Example.cs'), 'class Example { NuGet.Versioning.NuGetVersion Value; }');
    const call = analyze();
    const { data: { requestId } } = await waitForApproval(events, call);
    await hub.respond(sessionId, { kind: 'download', requestId, decision: 'approve' });
    const missing = await call;
    assert.equal(missing.outcome, 'unavailable', missing.reason);
    assert.deepEqual(missing.localReferenceIssues.map(({ project, assembly, expectedPath }) => ({ project, assembly, expectedPath })),
        [{ project: 'Example.csproj', assembly: 'NuGet.Versioning', expectedPath }]);
    assert.ok(events.some(event => event.type === 'workbench.resolved' && event.data.requestId === requestId && event.data.outcome === 'ready'));

    await mkdir(path.dirname(expectedPath));
    const { sdk } = await discoverRoslynSdk(repo);
    await copyFile(path.join(sdk, 'NuGet.Versioning.dll'), expectedPath);
    const available = await analyze();
    assert.equal(available.outcome, 'complete', available.reason);
    assert.equal(available.localReferenceIssues, undefined);
    assert.ok(!available.diagnostics.some(issue => issue.severity === 'error'));
    assert.equal(events.filter(event => event.type === 'workbench.download').length, 1);
    assert.equal(await readFile(project, 'utf8'), configured);
});

test('.NET cancellation and failed package restore preserve analysis of other solution projects', async t => {
    const fixture = await restoreFixture(t);
    if (!fixture) return;
    const { analyze, hub, sessionId, events, repo } = fixture;
    await mkdir(path.join(repo, 'Healthy'));
    await writeFile(path.join(repo, 'Healthy', 'Healthy.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup><TargetFramework>net${dotnetSdk}.0</TargetFramework></PropertyGroup></Project>`);
    await writeFile(path.join(repo, 'Healthy', 'Healthy.cs'), 'class Healthy { int Value => "not an int"; }');
    await writeFile(path.join(repo, 'Example.slnx'), '<Solution><Project Path="Example.csproj"/><Project Path="Healthy/Healthy.csproj"/></Solution>');

    let previous;
    for (const [decision, outcome, reason] of [['cancel', 'cancelled', /cancelled/i], ['approve', 'failed', /NU1101/i]]) {
        const call = analyze({ operation: 'diagnostics', language: 'dotnet' });
        const { data: { requestId } } = await waitForApproval(events, call, data => data.requestId !== previous);
        previous = requestId;
        await hub.respond(sessionId, { kind: 'download', requestId, decision });
        const result = await call;
        assert.equal(result.outcome, 'partial', result.reason);
        assert.match(result.reason, reason);
        assert.deepEqual(result.scope.projects, ['Healthy/Healthy.csproj']);
        assert.deepEqual(result.omittedProjects, ['Example.csproj']);
        assert.deepEqual(result.omittedFiles, ['Example.cs']);
        assert.equal(result.diagnostics[0]?.code, 'CS0029');
        assert.ok(events.some(event => event.type === 'workbench.resolved' && event.data.requestId === requestId && event.data.outcome === outcome));
    }

    await writeFile(path.join(fixture.feed, 'Workbench.Fixture.1.0.0.nupkg'), fixturePackage);
    let cancel;
    await hub.subscribe(sessionId, event => {
        if (event.type === 'workbench.download-progress' && event.data.phase === 'verifying')
            cancel = hub.respond(sessionId, { kind: 'download', requestId: event.data.requestId, decision: 'cancel' });
    });
    const call = analyze({ operation: 'diagnostics', language: 'dotnet' });
    const { data: { requestId } } = await waitForApproval(events, call, data => data.requestId !== previous && !events.some(
        event => event.type === 'workbench.resolved' && event.data.requestId === data.requestId));
    await hub.respond(sessionId, { kind: 'download', requestId, decision: 'approve' });
    const cancelled = await call;
    assert.ok(cancel, 'Cancellation happened during verification');
    await cancel;
    assert.equal(cancelled.outcome, 'partial', cancelled.reason);
    assert.match(cancelled.reason, /cancelled/i);
    assert.deepEqual(cancelled.scope.projects, ['Healthy/Healthy.csproj']);
    assert.deepEqual(cancelled.omittedProjects, ['Example.csproj']);
});

test('.NET restore verification fails if the package-dependent project disappears, even when another project loads', async t => {
    const fixture = await restoreFixture(t);
    if (!fixture) return;
    const { analyze, hub, sessionId, events, repo, feed } = fixture;
    await writeFile(path.join(feed, 'Workbench.Fixture.1.0.0.nupkg'), fixturePackage);
    const project = name => path.join(repo, `${name}.csproj`);
    await writeFile(project('Healthy'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>
        <TargetFramework>net${dotnetSdk}.0</TargetFramework></PropertyGroup></Project>`);
    await writeFile(path.join(repo, 'Example.slnx'), '<Solution><Project Path="Example.csproj"/><Project Path="Healthy.csproj"/></Solution>');

    await hub.subscribe(sessionId, event => {
        if (event.type === 'workbench.download-progress' && event.data.phase === 'verifying')
            writeFileSync(project('Example'), '<Project>');
    });
    const call = analyze({ operation: 'diagnostics', language: 'dotnet' });
    const { data: { requestId } } = await waitForApproval(events, call);
    await hub.respond(sessionId, { kind: 'download', requestId, decision: 'approve' });
    const result = await call;
    assert.equal(result.outcome, 'partial', result.reason);
    assert.deepEqual(result.scope.projects, ['Healthy.csproj']);
    assert.deepEqual(result.omittedProjects, ['Example.csproj']);
    assert.ok(events.some(event => event.type === 'workbench.resolved' && event.data.requestId === requestId && event.data.outcome === 'failed'));
});

test('choosing .NET scope does not grant SDK download consent, even in Allow all', async t => {
    const repo = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    await writeFile(path.join(repo, 'Example.csproj'), '<Project />');
    await writeFile(path.join(repo, 'Other.csproj'), '<Project />');
    let downloads = 0;
    const { hub, client } = await hubFixture(t, {
        repo, roslynDirectory: path.join(repo, 'workbench-data'),
        dotnetScopeFile: path.join(repo, 'scope.json'),
        languageAdapters: async () => ({ dotnet: true }),
        dotnetHost: {
            discover: async () => null,
            extract: async () => assert.fail('No installer should run'),
            fetch: async () => { downloads++; throw new Error('Simulated network failure'); }
        }
    });
    const { sessionId } = await hub.start({ settings: { ...settings, permissionMode: 'allow-all' }, prompt: 'Check the project' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const analyze = () => tool.handler({ operation: 'diagnostics', language: 'dotnet' }, { sessionId }).then(JSON.parse);
    const events = [];
    await hub.subscribe(sessionId, event => events.push(event));
    const first = analyze();
    const choice = await waitForEvent(events, 'workbench.input', data => data.dotnetScope);
    assert.ok(!events.some(event => event.type === 'workbench.download'));
    await hub.respond(sessionId, { kind: 'input', requestId: choice.data.requestId, answer: 'Example.csproj' });
    await Promise.race([first, waitForEvent(events, 'workbench.download')]);
    const offer = events.find(event => event.type === 'workbench.download');
    assert.match(offer?.data.title ?? '', /\.NET.*SDK/);
    assert.match(offer.data.reason, /Roslyn.*Example\.csproj/);
    assert.equal(downloads, 0);
    await assert.rejects(hub.respond(sessionId, { kind: 'download', requestId: offer.data.requestId, decision: 'session' }));
    await hub.respond(sessionId, { kind: 'download', requestId: offer.data.requestId, decision: 'decline' });
    assert.match((await first).reason, /declined/i);
    assert.equal(downloads, 0);
    assert.deepEqual((await hub.listSkills(sessionId)).map(skill => skill.name), ['mattpocock-skills:grill-with-docs']);

    const controller = new AbortController();
    const cancelled = tool.handler({ operation: 'diagnostics', language: 'dotnet' }, { sessionId, signal: controller.signal }).then(JSON.parse);
    await waitForEvent(events, 'workbench.download', data => data.requestId !== offer.data.requestId);
    controller.abort();
    await waitForEvent(events, 'workbench.resolved', data => data.outcome === 'cancelled');
    assert.match((await cancelled).reason, /cancelled/i);
    assert.equal(downloads, 0);
});

async function waitForApproval(events, call, predicate = () => true) {
    let finished;
    call.then(result => { finished = result; }, error => { finished = { outcome: 'rejected', reason: error.message }; });
    const started = performance.now();
    while (performance.now() - started < dotnetApprovalDeadline) {
        const event = events.find(event => event.type === 'workbench.download' && predicate(event.data));
        if (event) return event;
        if (finished) throw new Error(`Analysis finished without an approval request: ${finished.outcome}: ${finished.reason}`);
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for workbench.download after ${dotnetApprovalDeadline}ms; saw ${
        events.map(event => event.type).join(', ') || 'no events'}`);
}

async function waitForEvent(events, type, predicate = () => true, attempts = 200) {
    const started = performance.now();
    for (let attempt = 0; attempt < attempts; attempt++) {
        const event = events.find(event => event.type === type && predicate(event.data));
        if (event) return event;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out waiting for ${type} after ${Math.round(performance.now() - started)}ms; saw ${
        events.map(event => event.type).join(', ') || 'no events'}`);
}

test('approved SDK download waits for verification and resumes analysis; cached tooling needs no request', async t => {
    const root = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const installed = await discoverRoslynSdk(root);
    if (!installed) return t.skip('Requires an installed .NET SDK with Roslyn to run the resumed analysis');
    const repo = path.join(root, 'project');
    await mkdir(repo);
    await writeFile(path.join(repo, 'Example.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup><TargetFramework>net${dotnetSdk}.0</TargetFramework></PropertyGroup></Project>`);
    await writeFile(path.join(repo, 'Example.cs'), 'class Example { int Value => "saved"; }');
    const payload = 'simulated Microsoft archive';
    const rid = `${{ win32: 'win', darwin: 'osx', linux: 'linux' }[process.platform]}-${process.arch}`;
    const archive = `https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.200/dotnet-sdk-10.0.200-${rid}.${process.platform === 'win32' ? 'zip' : 'tar.gz'}`;
    const requests = [];
    const verification = Promise.withResolvers();
    const data = path.join(root, 'workbench-data');
    const { hub, client } = await hubFixture(t, {
        repo, roslynDirectory: data, languageAdapters: async () => ({ dotnet: true }),
        dotnetHost: {
            discover: async (_cwd, executable) => {
                if (!executable) return null;
                await readFile(executable);
                return verification.promise.then(() => ({ ...installed, version: '10.0.200' }));
            },
            fetch: async url => {
                requests.push(url);
                if (url === archive) return new Response(payload);
                return Response.json({ 'latest-sdk': '10.0.200', releases: [{ sdks: [{
                    version: '10.0.200', files: [{ rid, url: archive, hash: createHash('sha512').update(payload).digest('hex') }]
                }] }] });
            },
            extract: async (file, destination) => {
                assert.equal(await readFile(file, 'utf8'), payload);
                assert.ok(path.relative(data, destination).startsWith('install-'));
                await writeFile(path.join(destination, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'), 'simulated host');
            }
        }
    });
    const { sessionId } = await hub.start({ settings, prompt: 'Check the project' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const analyze = () => tool.handler({ operation: 'diagnostics', file: 'Example.cs' }, { sessionId }).then(JSON.parse);
    const events = [];
    await hub.subscribe(sessionId, event => events.push(event));
    const pending = analyze();
    const { data: { requestId } } = await waitForEvent(events, 'workbench.download');
    await hub.respond(sessionId, { kind: 'download', requestId, decision: 'approve' });
    await waitForEvent(events, 'workbench.download-progress', data => data.phase === 'verifying');
    assert.deepEqual(events.filter(event => event.type === 'workbench.download-progress').map(event => event.data.phase),
        ['downloading', 'installing', 'verifying']);
    const replay = [];
    await hub.subscribe(sessionId, event => replay.push(event));
    assert.equal(replay[0].data.pending[0].phase, 'verifying');
    assert.equal(await Promise.race([pending, Promise.resolve('waiting')]), 'waiting');
    verification.resolve();
    assert.equal((await pending).diagnostics[0]?.code, 'CS0029');
    assert.equal((await analyze()).outcome, 'complete');
    assert.equal(events.filter(event => event.type === 'workbench.download').length, 1);
    assert.deepEqual(requests, ['https://builds.dotnet.microsoft.com/dotnet/release-metadata/10.0/releases.json', archive]);
});

test('a tampered SDK archive is not installed; cancelling a transfer leaves no staged SDK', async t => {
    const root = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const repo = path.join(root, 'project');
    await mkdir(repo);
    await writeFile(path.join(repo, 'Example.csproj'), '<Project />');
    const rid = `${{ win32: 'win', darwin: 'osx', linux: 'linux' }[process.platform]}-${process.arch}`;
    if (!/^(win|osx|linux)-(x64|arm64)$/.test(rid)) return t.skip('Requires a supported SDK archive platform');
    const archive = `https://builds.dotnet.microsoft.com/dotnet/Sdk/10.0.200/dotnet-sdk-10.0.200-${rid}.${process.platform === 'win32' ? 'zip' : 'tar.gz'}`;
    let extracted = false;
    let stall = false;
    const transferring = Promise.withResolvers();
    const roslynDirectory = path.join(root, 'workbench-data');
    const { hub, client } = await hubFixture(t, {
        repo, roslynDirectory, languageAdapters: async () => ({ dotnet: true }),
        dotnetHost: {
            discover: async () => null,
            fetch: async (url, { signal }) => {
                if (url !== archive) return Response.json({
                    'latest-sdk': '10.0.200', releases: [{ sdks: [{ version: '10.0.200',
                        files: [{ rid, url: archive, hash: createHash('sha512').update('verified archive').digest('hex') }] }] }]
                });
                if (!stall) return new Response('tampered archive');
                return new Promise((_resolve, reject) => {
                    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
                    transferring.resolve();
                });
            },
            extract: async () => { extracted = true; }
        }
    });
    const { sessionId } = await hub.start({ settings, prompt: 'Check the project' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const analyze = () => tool.handler({ operation: 'diagnostics', language: 'dotnet' }, { sessionId }).then(JSON.parse);
    const events = [];
    await hub.subscribe(sessionId, event => events.push(event));
    const pending = analyze();
    const { data: { requestId } } = await waitForEvent(events, 'workbench.download');
    await hub.respond(sessionId, { kind: 'download', requestId, decision: 'approve' });
    const failed = await pending;
    assert.equal(failed.outcome, 'unavailable');
    assert.match(failed.reason, /SHA-512 verification/);
    assert.ok(!extracted);
    await waitForEvent(events, 'workbench.resolved', data => data.outcome === 'failed');

    stall = true;
    const second = analyze();
    const next = await waitForEvent(events, 'workbench.download', data => data.requestId !== requestId);
    await hub.respond(sessionId, { kind: 'download', requestId: next.data.requestId, decision: 'approve' });
    await transferring.promise;
    await hub.respond(sessionId, { kind: 'download', requestId: next.data.requestId, decision: 'cancel' });
    assert.match((await second).reason, /cancelled/i);
    assert.ok(!extracted);
    assert.deepEqual(await readdir(roslynDirectory), []);

    await writeFile(path.join(repo, 'global.json'), '{"sdk":{"version":"8.0.100"}}');
    assert.match((await analyze()).reason, /Install a compatible .NET SDK yourself/);
    assert.equal(events.filter(event => event.type === 'workbench.download').length, 2);
});

test('only an explicit and separately approved .NET build runs the selected scope', async t => {
    if (!(Number(dotnetSdk) >= 7)) return t.skip('Requires an installed .NET SDK (7 or newer)');
    const root = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const repo = path.join(root, 'project');
    const selected = path.join(repo, 'Selected');
    const other = path.join(repo, 'Other');
    await Promise.all([selected, other].map(folder => mkdir(folder, { recursive: true })));
    const project = `<Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup><TargetFramework>net${dotnetSdk}.0</TargetFramework>
            <EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup>
        <ItemGroup><Compile Include="Example.cs"/></ItemGroup>
        </Project>`;
    const selectedProject = path.join(selected, 'Selected.csproj');
    const artifact = path.join(selected, 'bin', 'Debug', `net${dotnetSdk}.0`, 'Selected.dll');
    const buildMarker = path.join(selected, 'build-started.txt');
    await writeFile(selectedProject, project);
    await writeFile(path.join(other, 'Other.csproj'), project);
    await writeFile(path.join(selected, 'Example.cs'), 'class Example {}');
    const config = path.join(root, 'NuGet.Config');
    await writeFile(config, '<configuration><packageSources><clear /></packageSources></configuration>');
    const restore = spawnSync('dotnet', ['restore', selectedProject, '--configfile', config],
        { cwd: selected, encoding: 'utf8', env: { ...process.env, DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: 'true' } });
    assert.equal(restore.status, 0, restore.stdout || restore.stderr);
    await writeFile(selectedProject, project.replace('</Project>', `
        <Target Name="NoRestore" BeforeTargets="Restore"><Error Text="Unexpected project restore." /></Target>
        <Target Name="MarkBuild" BeforeTargets="PrepareForBuild"><WriteLinesToFile File="build-started.txt" Lines="started" /></Target>
        </Project>`));

    const { hub, client } = await hubFixture(t, {
        repo, roslynDirectory: path.join(root, 'tooling'), dotnetScopeFile: path.join(root, 'scope.json'),
        languageAdapters: async () => ({ dotnet: true })
    });
    const { sessionId } = await hub.start({ settings: { ...settings, permissionMode: 'allow-all' }, prompt: 'Check the project' });
    const session = client.sessions.get(sessionId);
    const tool = session.config.tools.find(tool => tool.name === 'workbench_language');
    assert.equal(tool.skipPermission, false);
    const events = [];
    await hub.subscribe(sessionId, event => events.push(event));
    const invoke = args => tool.handler(args, { sessionId }).then(JSON.parse);
    const diagnostics = invoke({ operation: 'diagnostics', language: 'dotnet' });
    const { data: choice } = await waitForEvent(events, 'workbench.input', data => data.dotnetScope);
    await hub.respond(sessionId, { kind: 'input', requestId: choice.requestId, answer: 'Selected/Selected.csproj' });
    assert.equal((await diagnostics).outcome, 'complete');
    const navigation = await invoke({ operation: 'inspect', file: 'Selected/Example.cs', line: 1, column: 7 });
    assert.equal(navigation.outcome, 'complete', JSON.stringify(navigation));
    await assert.rejects(readFile(buildMarker), { code: 'ENOENT' });
    assert.ok(!events.some(event => event.type === 'workbench.download'));

    const build = () => invoke({ operation: 'build', language: 'dotnet' });
    const declined = build();
    const request = await Promise.race([declined, waitForEvent(events, 'workbench.download')]);
    assert.match(request.data?.reason ?? request.reason, /Selected\/Selected\.csproj.*network/i);
    const first = request.data.requestId;
    await assert.rejects(readFile(buildMarker), { code: 'ENOENT' });
    await hub.respond(sessionId, { kind: 'download', requestId: first, decision: 'decline' });
    assert.match((await declined).reason, /build.*declined/i);
    await assert.rejects(readFile(buildMarker), { code: 'ENOENT' });

    const approved = build();
    const { data: { requestId } } = await waitForEvent(events, 'workbench.download', data => data.requestId !== first);
    await hub.respond(sessionId, { kind: 'download', requestId, decision: 'approve' });
    const result = await approved;
    assert.equal(result.outcome, 'complete', result.reason);
    assert.equal(result.build.target, 'Selected/Selected.csproj');
    assert.equal((await readFile(buildMarker, 'utf8')).trim(), 'started');
    assert.ok((await readFile(artifact)).length);
    assert.deepEqual((await readdir(other)), ['Other.csproj']);

    await writeFile(path.join(selected, 'cancel-child.cjs'), `
        const fs = require('node:fs');
        fs.writeFileSync('child-started.txt', '');
        setTimeout(() => fs.writeFileSync('child-finished.txt', ''), 3000);
    `);
    await writeFile(selectedProject, project.replace('</Project>', `
        <Target Name="WaitForChild" BeforeTargets="PrepareForBuild">
            <Exec Command="&quot;${process.execPath.replaceAll('&', '&amp;')}&quot; cancel-child.cjs" />
        </Target></Project>`));
    const cancelling = build();
    const { data: cancel } = await waitForEvent(events, 'workbench.download', data => ![first, requestId].includes(data.requestId));
    await hub.respond(sessionId, { kind: 'download', requestId: cancel.requestId, decision: 'approve' });
    const started = path.join(selected, 'child-started.txt');
    let childStarted = false;
    for (let attempt = 0; attempt < 400 && !childStarted; attempt++) {
        childStarted = await readFile(started).then(() => true, error => {
            if (error.code !== 'ENOENT') throw error;
            return false;
        });
        if (!childStarted) await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(childStarted, 'MSBuild child started before cancellation');
    await hub.respond(sessionId, { kind: 'download', requestId: cancel.requestId, decision: 'cancel' });
    assert.match((await cancelling).reason, /cancelled/i);
    await new Promise(resolve => setTimeout(resolve, 3100));
    await assert.rejects(readFile(path.join(selected, 'child-finished.txt')), { code: 'ENOENT' });
});

async function checkWindowsBuildCancellation(t, { failKill = false } = {}) {
    if (process.platform !== 'win32' || !(Number(dotnetSdk) >= 7)) return t.skip('Requires Windows and .NET SDK 7+');
    const repo = await mkdtemp(path.join(import.meta.dirname, '.windows-build-'));
    let survivor;
    t.after(async () => {
        if (survivor && alive(survivor)) process.kill(survivor);
        await rm(repo, { recursive: true, force: true, maxRetries: 10 });
    });
    await writeFile(path.join(repo, 'child.cjs'), `
        const fs = require('node:fs');
        fs.writeFileSync('ready.txt', String(process.pid));
        setTimeout(() => fs.writeFileSync('finished.txt', ''), 6500);
    `);
    await writeFile(path.join(repo, 'Example.csproj'), `<Project>
        <UsingTask TaskName="StartChild" TaskFactory="RoslynCodeTaskFactory" AssemblyFile="$(MSBuildToolsPath)\\Microsoft.Build.Tasks.Core.dll">
            <Task><Code Type="Fragment" Language="cs"><![CDATA[
                System.IO.File.WriteAllText("parent.txt", System.Diagnostics.Process.GetCurrentProcess().Id.ToString());
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(
                    @"${process.execPath}", "child.cjs") { UseShellExecute = false }).Dispose();
            ]]></Code></Task>
        </UsingTask>
        <Target Name="Build"><StartChild /></Target>
    </Project>`);
    const { hub, client } = await hubFixture(t, {
        repo, roslynDirectory: path.join(repo, 'tooling'), languageAdapters: async () => ({ dotnet: true })
    });
    const { sessionId } = await hub.start({ settings: { ...settings, permissionMode: 'allow-all' }, prompt: 'Build the project' });
    const events = [];
    await hub.subscribe(sessionId, event => events.push(event));
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const build = tool.handler({ operation: 'build', language: 'dotnet' }, { sessionId }).then(JSON.parse);
    const { data: { requestId } } = await waitForEvent(events, 'workbench.download');
    await hub.respond(sessionId, { kind: 'download', requestId, decision: 'approve' });

    const readMarker = file => readFile(path.join(repo, file), 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
    });
    const alive = pid => {
        try { process.kill(pid, 0); return true; }
        catch (error) { if (error.code === 'ESRCH') return false; throw error; }
    };
    const waitFor = async (probe, message) => {
        for (let attempt = 0; attempt < 400; attempt++) {
            const value = await probe();
            if (value) return value;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        assert.fail(message);
    };
    survivor = Number(await waitFor(() => readMarker('ready.txt'), 'Build child did not start'));
    const parent = Number(await readMarker('parent.txt'));
    await waitFor(() => !alive(parent), 'MSBuild did not exit before cancellation');
    assert.ok(alive(survivor), 'The child should still hold output pipes');

    if (failKill) {
        // Simulate the OS declining to terminate a live process, leaving the pipes open.
        t.mock.method(ChildProcess.prototype, 'kill', () => false);
    }
    let deadline;
    try {
        await hub.respond(sessionId, { kind: 'download', requestId, decision: 'cancel' });
        const result = await Promise.race([build, new Promise((_, reject) => {
            deadline = setTimeout(() => reject(new Error('Cancellation waited on open build pipes')), 3000);
        })]);
        assert.equal(result.outcome, 'unavailable');
        assert.match(result.reason, /cancelled/i);
        if (failKill) {
            assert.match(result.reason, /could not confirm Windows build cleanup.*may still be running/i);
            assert.ok(events.some(event => event.type === 'workbench.resolved' &&
                event.data.requestId === requestId && event.data.outcome === 'cancelled'));
        } else {
            assert.doesNotMatch(result.reason, /may still be running/i);
        }
    } finally {
        clearTimeout(deadline);
    }
    if (failKill) return;

    assert.equal(await readMarker('finished.txt'), undefined, 'The child ran to completion after cancellation');
    await waitFor(() => !alive(survivor), 'The child survived cancellation');
}

test('Windows build cancellation stops a child holding output pipes after MSBuild exits', async t => {
    await checkWindowsBuildCancellation(t);
});

test('Windows build cancellation returns even when process termination fails', async t => {
    await checkWindowsBuildCancellation(t, { failKill: true });
});

test('Roslyn reports saved C# diagnostics without building or restoring the active project', async t => {
    if (Number(dotnetSdk) < 7 || !dotnetSdk) return t.skip('Requires an installed .NET SDK (7 or newer)');
    const root = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const repo = path.join(root, 'project');
    await mkdir(repo);
    await writeFile(path.join(repo, 'Example.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
      <PropertyGroup><TargetFramework>net${dotnetSdk}.0</TargetFramework></PropertyGroup>
      <Target Name="DoNotRun" BeforeTargets="Build;Restore;Compile;ResolveReferences;CoreCompile">
        <Error Text="Diagnostics must not execute targets." />
      </Target>
    </Project>`);
    const file = path.join(repo, 'Example.cs');
    await writeFile(file, 'class Example { int Value => "saved"; }\n');
    let enabled = false;
    const { hub, client } = await hubFixture(t, {
        repo, roslynDirectory: path.join(root, 'tooling'), languageAdapters: async () => ({ dotnet: enabled })
    });
    const { sessionId } = await hub.start({ settings, prompt: 'Check the file' });
    const session = client.sessions.get(sessionId);
    const tool = session.config.tools.find(tool => tool.name === 'workbench_language');
    const analyze = async () => JSON.parse(await tool.handler({ operation: 'diagnostics', file: 'Example.cs' }, { sessionId }));
    assert.equal(session.config.permissionMode, 'manual');
    assert.equal(tool.skipPermission, false);
    assert.match((await analyze()).reason, /Enable the .NET adapter/);
    enabled = true;
    const result = await analyze();
    assert.equal(result.outcome, 'complete', JSON.stringify(result));
    assert.deepEqual(result.scope, { language: 'dotnet', kind: 'configured', file: 'Example.cs', projects: ['Example.csproj'], fileCount: 1 });
    assert.deepEqual(result.diagnostics.map(({ file, line, column, code }) => ({ file, line, column, code })),
        [{ file: 'Example.cs', line: 1, column: 30, code: 'CS0029' }]);
    await writeFile(file, `#if NETCOREAPP3_1_OR_GREATER && NET${dotnetSdk}_0_OR_GREATER
class Example { int Value => 1; }
#else
#error Missing SDK compatibility defines
#endif\n`);
    const clean = await analyze();
    assert.equal(clean.outcome, 'complete');
    assert.deepEqual(clean.diagnostics, []);
    await assert.rejects(readFile(path.join(repo, 'obj', 'project.assets.json')), { code: 'ENOENT' });
});

test('Roslyn reuses its bundled helper, repairs corruption, and separates SDK cache entries', async t => {
    if (Number(dotnetSdk) < 7 || !dotnetSdk) return t.skip('Requires an installed .NET SDK (7 or newer)');
    const root = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const repo = path.join(root, 'project');
    const roslynDirectory = path.join(root, 'tooling');
    const cache = path.join(roslynDirectory, 'helper-cache');
    await mkdir(repo);
    await writeFile(path.join(repo, 'Example.csproj'),
        `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net${dotnetSdk}.0</TargetFramework></PropertyGroup></Project>`);
    const source = path.join(repo, 'Example.cs');
    await writeFile(source, 'class Example { int Value => "saved"; }');
    const installed = await discoverRoslynSdk(repo);
    assert.ok(installed, 'Expected a usable Roslyn SDK');
    let tooling = installed;
    const logs = [];
    const { hub, client } = await hubFixture(t, {
        repo, roslynDirectory, languageAdapters: async () => ({ dotnet: true }),
        dotnetHost: { discover: async () => tooling }, log: message => logs.push(message)
    });
    const { sessionId } = await hub.start({ settings, prompt: 'Check the file' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const analyze = async () => JSON.parse(await tool.handler({ operation: 'diagnostics', file: 'Example.cs' }, { sessionId }));
    const [first, concurrent] = await Promise.all([analyze(), analyze()]);
    assert.equal(first.outcome, 'complete', JSON.stringify(first));
    assert.deepEqual(concurrent, first);
    assert.deepEqual(first.diagnostics.map(({ code }) => code), ['CS0029']);
    const entries = await readdir(cache);
    assert.equal(entries.length, 1);
    const entry = path.join(cache, entries[0]);
    await utimes(entry, new Date(0), new Date(0));
    const before = (await stat(entry)).mtimeMs;
    await writeFile(source, 'class Example { int Value => 1; }');
    const warm = await analyze();
    assert.equal(warm.outcome, 'complete', JSON.stringify(warm));
    assert.deepEqual(warm.diagnostics, []);
    assert.equal((await stat(entry)).mtimeMs, before, 'A cache hit must not republish the helper');

    await writeFile(entry, 'truncated cache entry');
    assert.deepEqual(await analyze(), warm);
    assert.ok(logs.some(message => /Roslyn helper cache failed its checksum/.test(message)));
    assert.ok((await stat(entry)).size > 32);

    tooling = { ...installed, version: `${installed.version}-other` };
    assert.deepEqual(await analyze(), warm);
    assert.equal((await readdir(cache)).length, 2);
    assert.deepEqual(await readdir(roslynDirectory), ['helper-cache']);
});

async function csharpNavigationFixture(t, files) {
    const root = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const repo = path.join(root, 'project');
    await mkdir(repo);
    const save = (file, text) => writeFile(path.join(repo, file), text);
    await Promise.all(Object.entries({
        'Example.csproj': `<Project Sdk="Microsoft.NET.Sdk">
            <PropertyGroup><TargetFramework>net${dotnetSdk}.0</TargetFramework></PropertyGroup>
            <Target Name="DoNotRun" BeforeTargets="Build;Restore;Compile;ResolveReferences;CoreCompile">
                <Error Text="Navigation must not execute targets." />
            </Target>
        </Project>`,
        ...files
    }).map(([file, text]) => save(file, text)));
    const { hub, client } = await hubFixture(t, {
        repo, roslynDirectory: path.join(root, 'tooling'), languageAdapters: async () => ({ dotnet: true })
    });
    const { sessionId } = await hub.start({ settings, prompt: 'Navigate saved C# source' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    return { repo, save, hub, sessionId, navigate: async args => JSON.parse(await tool.handler(args, { sessionId })) };
}

test('cancelling .NET analysis stops local and cached SDK discovery', async t => {
    for (const stage of ['local', 'cached']) {
        await t.test(stage, async t => {
            const repo = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
            t.after(() => rm(repo, { recursive: true, force: true }));
            const tooling = path.join(repo, 'tooling');
            const cache = path.join(tooling, 'dotnet-sdk-10');
            await mkdir(cache, { recursive: true });
            await writeFile(path.join(cache, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'), '');
            await writeFile(path.join(repo, 'Example.csproj'), '<Project />');
            await writeFile(path.join(repo, 'Example.cs'), 'class Example {}');
            const controller = new AbortController();
            let interrupted = false;
            const { hub, client } = await hubFixture(t, {
                repo, roslynDirectory: tooling, languageAdapters: async () => ({ dotnet: true }),
                dotnetHost: { async discover(_folder, executable, signal) {
                    if (Boolean(executable) !== (stage === 'cached')) return null;
                    controller.abort();
                    interrupted = signal?.aborted === true;
                    signal?.throwIfAborted();
                    throw new Error('SDK probe continued after cancellation.');
                } }
            });
            const { sessionId } = await hub.start({ settings, prompt: 'Check the file' });
            const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
            const reply = JSON.parse(await tool.handler({ operation: 'diagnostics', file: 'Example.cs' },
                { sessionId, signal: controller.signal }));
            assert.equal(reply.outcome, 'unavailable');
            assert.match(reply.reason, /cancelled/i);
            assert.ok(interrupted, `${stage} SDK probe did not see cancellation`);
        });
    }
});

test('Roslyn uses a later installed SDK when the first PATH candidate is unusable', async t => {
    if (!dotnetSdk || Number(dotnetSdk) < 7) return t.skip('Requires .NET SDK 7+');
    const unusable = await mkdtemp(path.join(os.tmpdir(), 'workbench-sdk-fixture-'));
    const original = process.env.PATH;
    t.after(async () => {
        process.env.PATH = original;
        await rm(unusable, { recursive: true, force: true });
    });
    await mkdir(path.join(unusable, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'));
    process.env.PATH = `${unusable}${path.delimiter}${original}`;
    const { hub, sessionId, navigate } = await csharpNavigationFixture(t, { 'Example.cs': 'class Example {}' });
    await hub.subscribe(sessionId, event => {
        if (event.type === 'workbench.download') return hub.respond(sessionId, {
            kind: 'download', requestId: event.data.requestId, decision: 'decline'
        });
    });
    const reply = await navigate({ operation: 'diagnostics', file: 'Example.cs' });
    assert.equal(reply.outcome, 'complete', JSON.stringify(reply));
});

test('Roslyn rejects project-controlled SDK search paths without offering a download', async t => {
    if (!dotnetSdk || Number(dotnetSdk) < 7) return t.skip('Requires .NET SDK 7+');
    const { navigate } = await csharpNavigationFixture(t, {
        'global.json': JSON.stringify({ sdk: { paths: ['$host$'] } }),
        'Example.cs': 'class Example {}'
    });
    const result = await navigate({ operation: 'diagnostics', file: 'Example.cs' });
    assert.equal(result.outcome, 'unavailable', JSON.stringify(result));
    assert.match(result.reason, /project-controlled SDK search paths/i);
    assert.deepEqual(result.omittedFiles, ['Example.cs']);
    assert.equal(result.truncated, false);
});

test('Roslyn reports omitted saved files when nothing loads', async t => {
    if (!dotnetSdk || Number(dotnetSdk) < 7) return t.skip('Requires .NET SDK 7+');
    const { navigate } = await csharpNavigationFixture(t, {
        'Example.csproj': '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFrameworks>net7.0;net8.0</TargetFrameworks></PropertyGroup></Project>',
        ...Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`Example${i}.cs`, `class Example${i} {}`]))
    });
    const result = await navigate({ operation: 'diagnostics', language: 'dotnet' });
    assert.equal(result.outcome, 'unavailable', JSON.stringify(result));
    assert.deepEqual(result.omittedProjects, ['Example.csproj']);
    assert.equal(result.omittedFiles.length, 100);
    assert.equal(result.truncated, true);
});

test('Roslyn reports incomplete analysis when a project references a source generator', async t => {
    if (!(Number(dotnetSdk) >= 7)) return t.skip('Requires an installed .NET SDK (7 or newer)');
    const { navigate } = await csharpNavigationFixture(t, {
        'Example.csproj': `<Project Sdk="Microsoft.NET.Sdk">
            <PropertyGroup><TargetFramework>net${dotnetSdk}.0</TargetFramework></PropertyGroup>
            <ItemGroup><ProjectReference Include="Generator.csproj" OutputItemType="Analyzer" ReferenceOutputAssembly="false" /></ItemGroup>
            <Target Name="DoNotRun" BeforeTargets="Build;Restore;Compile;ResolveReferences;CoreCompile"><Error Text="Unexpected target"/></Target>
            </Project>`,
        'Example.slnx': '<Solution><Project Path="Example.csproj"/><Project Path="Generator.csproj"/></Solution>',
        'Generator.csproj': `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>
            <TargetFramework>net${dotnetSdk}.0</TargetFramework><EnableDefaultCompileItems>false</EnableDefaultCompileItems>
            </PropertyGroup></Project>`,
        'Use.cs': 'class Use { Generated Value => new(); }\n'
    });
    const result = await navigate({ operation: 'inspect', file: 'Use.cs', line: 1, column: 7 });
    assert.equal(result.outcome, 'partial', result.reason);
    assert.match(result.reason, /generated source/i);
    assert.equal(result.symbol?.display, 'Use');
});

test('C# navigation finds a saved cross-file definition without building or restoring', async t => {
    if (!(Number(dotnetSdk) >= 7)) return t.skip('Requires an installed .NET SDK (7 or newer)');
    const { repo, navigate } = await csharpNavigationFixture(t, {
        'Greeter.cs': 'class Greeter { public string Greet(int id) => "hello"; }\n',
        'Use.cs': 'class Use { string Run() => new Greeter().Greet(1); }\n'
    });
    const result = await navigate({ operation: 'definition', file: 'Use.cs', line: 1, column: 43 });
    assert.equal(result.outcome, 'complete', JSON.stringify(result));
    assert.deepEqual(result.scope, {
        language: 'dotnet', kind: 'configured', file: 'Use.cs', projects: ['Example.csproj'], fileCount: 2
    });
    assert.deepEqual(result.definitions, [{ file: 'Greeter.cs', line: 1, column: 31 }]);
    await assert.rejects(readFile(path.join(repo, 'obj', 'project.assets.json')), { code: 'ENOENT' });
});

test('C# semantic references span loaded projects, exclude same-name calls, and reflect saved edits', async t => {
    if (!(Number(dotnetSdk) >= 7)) return t.skip('Requires an installed .NET SDK (7 or newer)');
    const project = (file, extra = '') => `<Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup><TargetFramework>net${dotnetSdk}.0</TargetFramework>
            <EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup>
        <ItemGroup><Compile Include="${file}"/>${extra}</ItemGroup>
    </Project>`;
    const { navigate, save } = await csharpNavigationFixture(t, {
        'Example.slnx': '<Solution><Project Path="Example.csproj"/><Project Path="App.csproj"/></Solution>',
        'Example.csproj': project('Library.cs'),
        'App.csproj': project('App.cs', '<ProjectReference Include="Example.csproj"/>'),
        'Library.cs': 'public class Library { public int Read() => 1; }\n',
        'App.cs': 'class App {\n  int First() => new Library().Read();\n  int Second() => Read();\n  int Read() => 2;\n}\n'
    });
    const request = { operation: 'references', file: 'Library.cs', line: 1, column: 35 };
    const result = await navigate(request);
    assert.equal(result.outcome, 'complete', JSON.stringify(result));
    assert.deepEqual(result.scope.projects, ['App.csproj', 'Example.csproj']);
    assert.deepEqual(result.references, [{ file: 'App.cs', line: 2, column: 32 }]);
    await save('App.cs', 'class App { int Read() => 2; }\n');
    const empty = await navigate(request);
    assert.equal(empty.outcome, 'complete', JSON.stringify(empty));
    assert.deepEqual(empty.references, []);
});

test('C# diagnostics honor extern aliases on project references', async t => {
    if (!(Number(dotnetSdk) >= 7)) return t.skip('Requires an installed .NET SDK (7 or newer)');
    const project = (file, extra = '') => `<Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup><TargetFramework>net${dotnetSdk}.0</TargetFramework>
            <EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup>
        <ItemGroup><Compile Include="${file}"/>${extra}</ItemGroup></Project>`;
    const { navigate } = await csharpNavigationFixture(t, {
        'Example.slnx': '<Solution><Project Path="Example.csproj"/><Project Path="App.csproj"/></Solution>',
        'Example.csproj': project('Library.cs'),
        'App.csproj': project('App.cs', '<ProjectReference Include="Example.csproj" Aliases="Support"/>'),
        'Library.cs': 'public class Library {}\n',
        'App.cs': 'extern alias Support;\nclass App : Support::Library {}\n'
    });
    const result = await navigate({ operation: 'diagnostics', file: 'App.cs' });
    assert.equal(result.outcome, 'complete', JSON.stringify(result));
    assert.deepEqual(result.diagnostics, []);
});

test('C# inspection reports a documented signature at a one-based UTF-16 position', async t => {
    if (!(Number(dotnetSdk) >= 7)) return t.skip('Requires an installed .NET SDK (7 or newer)');
    const { navigate } = await csharpNavigationFixture(t, {
        'Greeter.cs': [
            'class Greeter {',
            '  /// <summary>Returns a greeting.</summary>',
            '  string Greet(int id) => "hello";',
            '  string Run() {',
            '    var label = "😀"; return Greet(1);',
            '  }',
            '}'
        ].join('\r\n')
    });
    const request = { operation: 'inspect', file: 'Greeter.cs', line: 5, column: 30 };
    const result = await navigate(request);
    assert.equal(result.outcome, 'complete', JSON.stringify(result));
    assert.deepEqual(result.symbol, {
        file: 'Greeter.cs', line: 5, column: 30, kind: 'method',
        display: 'string Greeter.Greet(int id)', documentation: 'Returns a greeting.'
    });
    const invalid = await navigate({ ...request, column: 999 });
    assert.equal(invalid.outcome, 'unavailable', JSON.stringify(invalid));
    assert.match(invalid.reason, /position.*outside/i);
});

test('C# file symbols locate declarations and members, not method-local variables', async t => {
    if (!(Number(dotnetSdk) >= 7)) return t.skip('Requires an installed .NET SDK (7 or newer)');
    const { navigate } = await csharpNavigationFixture(t, {
        'Point.cs': 'namespace Shapes;\nclass Point {\n  int x, y;\n  int Size { get { int local = 1; return local; } }\n}\n',
        'Other.cs': 'class Other {}'
    });
    const result = await navigate({ operation: 'file-symbols', file: 'Point.cs' });
    assert.equal(result.outcome, 'complete', JSON.stringify(result));
    assert.deepEqual(result.symbols, [
        { name: 'Shapes', kind: 'namespace', file: 'Point.cs', line: 1, column: 11 },
        { name: 'Point', kind: 'class', file: 'Point.cs', line: 2, column: 7 },
        { name: 'x', kind: 'field', file: 'Point.cs', line: 3, column: 7 },
        { name: 'y', kind: 'field', file: 'Point.cs', line: 3, column: 10 },
        { name: 'Size', kind: 'property', file: 'Point.cs', line: 4, column: 7 }
    ]);
});

test('C# navigation finds symbols and definitions in nested source files', async t => {
    if (!(Number(dotnetSdk) >= 7)) return t.skip('Requires an installed .NET SDK (7 or newer)');
    const { repo, navigate, save } = await csharpNavigationFixture(t, { 'Greeter.cs': 'class Greeter {}\n' });
    await mkdir(path.join(repo, 'src'));
    await save('src/Use.cs', 'class Use { Greeter field = new Greeter(); }\n');
    const symbols = await navigate({ operation: 'file-symbols', file: 'src/Use.cs' });
    const definition = await navigate({ operation: 'definition', file: 'src/Use.cs', line: 1, column: 13 });
    assert.deepEqual(symbols.symbols?.map(symbol => symbol.name), ['Use', 'field'], JSON.stringify(symbols));
    assert.deepEqual(definition.definitions, [{ file: 'Greeter.cs', line: 1, column: 7 }], JSON.stringify(definition));
});

test('C# navigation distinguishes capped references and empty searches in an incomplete scope', async t => {
    if (!(Number(dotnetSdk) >= 7)) return t.skip('Requires an installed .NET SDK (7 or newer)');
    const { navigate } = await csharpNavigationFixture(t, {
        'Example.slnx': '<Solution><Project Path="Example.csproj"/><Project Path="Missing.csproj"/></Solution>',
        'Example.csproj': `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net${dotnetSdk}.0</TargetFramework></PropertyGroup>
            <ItemGroup><Compile Remove="Excluded.cs"/></ItemGroup></Project>`,
        'Example.cs': 'class Example {\n  void Call() {}\n  void Unused() {}\n  void Run() {\n' +
            '    Call();\n'.repeat(101) + '  }\n}\n',
        'Excluded.cs': 'class Excluded {}'
    });
    const request = { operation: 'references', file: 'Example.cs', line: 2, column: 8 };
    const capped = await navigate(request);
    assert.equal(capped.outcome, 'partial', JSON.stringify(capped));
    assert.equal(capped.truncated, true);
    assert.equal(capped.references.length, 100);
    assert.deepEqual(capped.references[0], { file: 'Example.cs', line: 5, column: 5 });
    assert.deepEqual(capped.references.at(-1), { file: 'Example.cs', line: 104, column: 5 });
    assert.deepEqual(capped.omittedProjects, ['Missing.csproj']);
    const remaining = await navigate({ operation: 'continue', cursor: capped.nextCursor });
    assert.deepEqual(remaining.references, [{ file: 'Example.cs', line: 105, column: 5 }]);
    assert.equal(remaining.truncated, false);
    const empty = await navigate({ ...request, line: 3 });
    assert.equal(empty.outcome, 'partial', JSON.stringify(empty));
    assert.equal(empty.truncated, false);
    assert.deepEqual(empty.references, []);
    assert.deepEqual(empty.omittedProjects, ['Missing.csproj']);
    const excluded = await navigate({ operation: 'file-symbols', file: 'Excluded.cs' });
    assert.equal(excluded.outcome, 'partial', JSON.stringify(excluded));
    assert.deepEqual(excluded.omittedFiles, ['Excluded.cs']);
    assert.deepEqual(excluded.symbols, []);
});

test('mixed projects route file requests and never choose a language based on adapter opt-ins', async t => {
    const repo = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    await writeFile(path.join(repo, 'Example.cs'), 'class Example {}');
    await writeFile(path.join(repo, 'Example.ts'), 'export const ok = true;');
    let enabled = { dotnet: true };
    const { hub, client } = await hubFixture(t, { repo, languageAdapters: async () => enabled });
    const { sessionId } = await hub.start({ settings: { ...settings, permissionMode: 'allow-all' }, prompt: 'Check the project' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const analyze = async args => JSON.parse(await tool.handler({ operation: 'diagnostics', ...args }, { sessionId }));
    assert.match((await analyze({})).reason, /Specify a language/);
    assert.match((await analyze({ file: 'Example.ts' })).reason, /Enable the JavaScript\/TypeScript adapter/);
    assert.match((await analyze({ file: 'Example.cs' })).reason, /No .NET solution/);
    assert.equal((await analyze({ file: 'Example.cs', language: 'javascript-typescript' })).outcome, 'unsupported');
    enabled = { javascriptTypescript: true };
    assert.match((await analyze({})).reason, /Specify a language/);
    assert.match((await analyze({ file: 'Example.cs' })).reason, /Enable the .NET adapter/);
    assert.equal((await analyze({ file: 'Example.ts' })).outcome, 'complete');
});

test('Roslyn chooses a sole solution and flags omissions and truncation', async t => {
    if (Number(dotnetSdk) < 7 || !dotnetSdk) return t.skip('Requires an installed .NET SDK (7 or newer)');
    const root = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const repo = path.join(root, 'project');
    await mkdir(repo);
    const fixture = {
        'Example.slnx': '<Solution><Project Path="Example.csproj"/><Project Path="Missing.csproj"/></Solution>',
        'Example.csproj': `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net${dotnetSdk}.0</TargetFramework>
            <DefineConstants>SHOW_ERRORS</DefineConstants></PropertyGroup><ItemGroup><Compile Remove="Excluded.cs"/></ItemGroup></Project>`,
        'Excluded.cs': 'class Excluded { int Value => "not in the workspace"; }',
        'Example.cs': '#if SHOW_ERRORS\nclass Example {\n' +
            Array.from({ length: 110 }, (_, index) => `  int Value${index} => "invalid";`).join('\n') + '\n}\n#endif'
    };
    await Promise.all(Object.entries(fixture).map(([file, text]) => writeFile(path.join(repo, file), text)));
    const { hub, client } = await hubFixture(t, {
        repo, roslynDirectory: path.join(root, 'tooling'), languageAdapters: async () => ({ dotnet: true })
    });
    const { sessionId } = await hub.start({ settings, prompt: 'Check the project' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const analyze = async args => JSON.parse(await tool.handler({ operation: 'diagnostics', ...args }, { sessionId }));
    const result = await analyze({});
    assert.equal(result.outcome, 'partial', JSON.stringify(result));
    assert.deepEqual(result.scope, { language: 'dotnet', kind: 'configured', file: null, projects: ['Example.csproj'], fileCount: 1 });
    assert.deepEqual(result.omittedFiles, ['Excluded.cs']);
    assert.deepEqual(result.omittedProjects, ['Missing.csproj']);
    assert.equal(result.truncated, true);
    assert.equal(result.diagnostics.length, 100);
    assert.ok(result.diagnostics.every(issue => issue.file === 'Example.cs' && issue.code === 'CS0029'));
    const excluded = await analyze({ file: 'Excluded.cs' });
    assert.equal(excluded.outcome, 'partial');
    assert.equal(excluded.truncated, false);
    assert.deepEqual(excluded.diagnostics, []);
    assert.deepEqual(excluded.omittedFiles, ['Excluded.cs']);
    await writeFile(path.join(repo, 'Example.slnx'), '<Solution/>');
    const empty = await requestDotnetScope(hub, sessionId, () => analyze({ language: 'dotnet' }));
    assert.deepEqual(empty.request.choices, ['Example.csproj', 'Example.slnx']);
    await hub.respond(sessionId, { kind: 'input', requestId: empty.request.requestId, answer: 'Example.slnx' });
    const unloadable = await empty.result;
    assert.equal(unloadable.outcome, 'unavailable');
    assert.equal(unloadable.scope, null);
});

async function requestDotnetScope(hub, sessionId, analyze) {
    let show;
    const shown = new Promise(resolve => { show = resolve; });
    const unsubscribe = await hub.subscribe(sessionId, event => {
        if (event.type === 'workbench.input' && event.data.dotnetScope) show(event.data);
    });
    const result = analyze();
    try {
        const request = await Promise.race([shown, result.then(value => assert.fail(`Expected a scope request before ${JSON.stringify(value)}`))]);
        assert.equal(hub.activity()[sessionId].status, 'waiting');
        assert.equal(request.allowFreeform, false);
        return { result, request };
    } finally {
        unsubscribe();
    }
}

test('.NET scope choices retain standalone projects and do not infer membership from malformed solutions', async t => {
    const repo = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    for (const name of ['SlnMember', 'Xml&Member', 'Standalone'])
        await writeFile(path.join(repo, `${name}.csproj`), '<Project/>');
    await writeFile(path.join(repo, 'Legacy.sln'), `Microsoft Visual Studio Solution File, Format Version 12.00
Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Member", ".\\SlnMember.csproj", "{FEE00CC0-301F-11D3-BF4B-00C04F79EFBC}"
EndProject
Global
EndGlobal
`);
    await writeFile(path.join(repo, 'Modern.slnx'), '<Solution><Folder Name="/src/"><Project Path="Xml&amp;Member.csproj"/></Folder></Solution>');
    await writeFile(path.join(repo, 'Broken.slnx'), '<Solution><Project Path="Standalone.csproj"/>');
    const { hub, client } = await hubFixture(t, { repo, languageAdapters: async () => ({ dotnet: true }) });
    const { sessionId } = await hub.start({ settings, prompt: 'Check the project' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const { result, request } = await requestDotnetScope(hub, sessionId,
        async () => JSON.parse(await tool.handler({ operation: 'diagnostics' }, { sessionId })));
    assert.deepEqual(request.choices, ['Broken.slnx', 'Legacy.sln', 'Modern.slnx', 'Standalone.csproj']);
    await hub.release(sessionId);
    assert.equal((await result).outcome, 'unavailable');
});

test('ambiguous .NET navigation waits in the initiating chat and shares the selected scope with diagnostics', async t => {
    if (Number(dotnetSdk) < 7 || !dotnetSdk) return t.skip('Requires an installed .NET SDK (7 or newer)');
    const root = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const repo = path.join(root, 'project');
    await mkdir(repo);
    for (const name of ['First', 'Second']) {
        await writeFile(path.join(repo, `${name}.csproj`), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>
          <TargetFramework>net${dotnetSdk}.0</TargetFramework><EnableDefaultCompileItems>false</EnableDefaultCompileItems>
          </PropertyGroup><ItemGroup><Compile Include="${name}.cs"/></ItemGroup></Project>`);
        await writeFile(path.join(repo, `${name}.cs`), `class ${name} { int Value => "invalid"; }`);
    }
    const options = { repo, roslynDirectory: path.join(root, 'tooling'),
        dotnetScopeFile: path.join(root, 'scopes', 'project.json'), languageAdapters: async () => ({ dotnet: true }) };
    const { hub, client } = await hubFixture(t, options);
    const { sessionId } = await hub.start({ settings, prompt: 'Check the project' });
    const { sessionId: otherSession } = await hub.start({ settings, prompt: 'Unrelated chat' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const analyze = async () => JSON.parse(await tool.handler({ operation: 'diagnostics' }, { sessionId }));
    const { result, request } = await requestDotnetScope(hub, sessionId, async () =>
        JSON.parse(await tool.handler({ operation: 'file-symbols', file: 'Second.cs' }, { sessionId })));
    assert.deepEqual(request.choices, ['First.csproj', 'Second.csproj']);
    const answer = { kind: 'input', requestId: request.requestId, answer: 'Second.csproj' };
    await assert.rejects(hub.respond(otherSession, answer), { code: 'NOT_FOUND' });
    await assert.rejects(hub.respond(sessionId, { ...answer, answer: 'Unknown.csproj' }));
    await hub.respond(sessionId, answer);
    const navigation = await result;
    assert.equal(navigation.outcome, 'complete', JSON.stringify(navigation));
    assert.deepEqual(navigation.scope.projects, ['Second.csproj']);
    assert.deepEqual(navigation.symbols, [
        { name: 'Second', kind: 'class', file: 'Second.cs', line: 1, column: 7 },
        { name: 'Value', kind: 'property', file: 'Second.cs', line: 1, column: 20 }
    ]);
    const diagnostics = await analyze();
    assert.equal(diagnostics.outcome, 'partial', JSON.stringify(diagnostics));
    assert.deepEqual(diagnostics.scope.projects, ['Second.csproj']);
    assert.deepEqual(diagnostics.diagnostics.map(({ file, code }) => ({ file, code })), [{ file: 'Second.cs', code: 'CS0029' }]);

    await hub.stop();
    const reopened = await hubFixture(t, options);
    const { sessionId: reopenedId } = await reopened.hub.start({ settings, prompt: 'Check the project again' });
    const reopenedTool = reopened.client.sessions.get(reopenedId).config.tools.find(tool => tool.name === 'workbench_language');
    const reuse = async () => {
        const result = await reopenedTool.handler({ operation: 'diagnostics' }, { sessionId: reopenedId });
        return JSON.parse(result);
    };
    let rejectPrompt;
    const unexpectedPrompt = new Promise((_, reject) => { rejectPrompt = reject; });
    const unsubscribe = await reopened.hub.subscribe(reopenedId, event => {
        if (event.type === 'workbench.input') rejectPrompt(new Error('The saved scope should be reused without prompting'));
    });
    try {
        assert.deepEqual((await Promise.race([reuse(), unexpectedPrompt])).scope.projects, ['Second.csproj']);
    } finally {
        unsubscribe();
    }
    await rm(path.join(repo, 'Second.csproj'));
    await writeFile(path.join(repo, 'Third.csproj'), '<Project/>');
    const changed = await requestDotnetScope(reopened.hub, reopenedId, reuse);
    assert.deepEqual(changed.request.choices, ['First.csproj', 'Third.csproj']);
    await reopened.hub.release(reopenedId);
    assert.equal((await changed.result).outcome, 'unavailable');

    const anotherRepo = path.join(root, 'another-project');
    await mkdir(anotherRepo);
    await writeFile(path.join(anotherRepo, 'First.csproj'), '<Project/>');
    await writeFile(path.join(anotherRepo, 'Second.csproj'), '<Project/>');
    const another = await hubFixture(t, { ...options, repo: anotherRepo, dotnetScopeFile: path.join(root, 'scopes', 'another.json') });
    const { sessionId: anotherId } = await another.hub.start({ settings, prompt: 'Check another project' });
    const anotherTool = another.client.sessions.get(anotherId).config.tools.find(tool => tool.name === 'workbench_language');
    const isolation = await requestDotnetScope(another.hub, anotherId,
        async () => JSON.parse(await anotherTool.handler({ operation: 'diagnostics' }, { sessionId: anotherId })));
    assert.deepEqual(isolation.request.choices, ['First.csproj', 'Second.csproj']);
    await another.hub.release(anotherId);
    assert.equal((await isolation.result).outcome, 'unavailable');
});

test('dismissing a .NET scope request leaves no choice and stale replies cannot answer a later request', async t => {
    const repo = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    for (const name of ['First.slnx', 'Second.slnx']) await writeFile(path.join(repo, name), '<Solution/>');
    const { hub, client } = await hubFixture(t, {
        repo, dotnetScopeFile: path.join(repo, 'scope.json'), languageAdapters: async () => ({ dotnet: true })
    });
    const { sessionId } = await hub.start({ settings, prompt: 'Check the project' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const analyze = async () => JSON.parse(await tool.handler({ operation: 'diagnostics' }, { sessionId }));
    const first = await requestDotnetScope(hub, sessionId, analyze);
    await hub.respond(sessionId, { kind: 'input', requestId: first.request.requestId, dismissed: true });
    assert.equal((await first.result).outcome, 'unavailable');

    const next = await requestDotnetScope(hub, sessionId, analyze);
    await assert.rejects(hub.respond(sessionId, { kind: 'input', requestId: first.request.requestId, answer: 'First.slnx' }), { code: 'NOT_FOUND' });
    const resolutions = [];
    await hub.subscribe(sessionId, event => {
        if (event.type === 'workbench.resolved' && event.data.requestId === next.request.requestId) resolutions.push(event.data);
    });
    const session = client.sessions.get(sessionId);
    session.emit('abort');
    session.emit('abort');
    assert.deepEqual(resolutions, [{ requestId: next.request.requestId, kind: 'input', dismissed: true }]);
    assert.equal((await next.result).outcome, 'unavailable');
    await assert.rejects(hub.respond(sessionId, { kind: 'input', requestId: next.request.requestId, dismissed: true }), { code: 'NOT_FOUND' });
});

test('a .NET scope removed while chat is waiting cannot be selected or remembered', async t => {
    const repo = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    for (const name of ['First.slnx', 'Second.slnx']) await writeFile(path.join(repo, name), '<Solution/>');
    const { hub, client } = await hubFixture(t, {
        repo, dotnetScopeFile: path.join(repo, 'scope.json'), languageAdapters: async () => ({ dotnet: true })
    });
    const { sessionId } = await hub.start({ settings, prompt: 'Check the solutions' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const analyze = async () => JSON.parse(await tool.handler({ operation: 'diagnostics' }, { sessionId }));
    const first = await requestDotnetScope(hub, sessionId, analyze);
    await rm(path.join(repo, 'Second.slnx'));
    await hub.respond(sessionId, { kind: 'input', requestId: first.request.requestId, answer: 'Second.slnx' });
    const stale = await first.result;
    assert.equal(stale.outcome, 'unavailable');
    assert.match(stale.reason, /scope.*changed/i);
    await writeFile(path.join(repo, 'Second.slnx'), '<Solution/>');

    const controller = new AbortController();
    const cancelled = await requestDotnetScope(hub, sessionId,
        async () => JSON.parse(await tool.handler({ operation: 'diagnostics' }, { sessionId, signal: controller.signal })));
    controller.abort();
    assert.equal((await cancelled.result).outcome, 'unavailable');
    await assert.rejects(hub.respond(sessionId, { kind: 'input', requestId: cancelled.request.requestId, answer: 'First.slnx' }), { code: 'NOT_FOUND' });
});

test('language analysis is opt-in and reports diagnostics from saved TypeScript on the next request', async t => {
    const repo = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    const file = path.join(repo, 'example.ts');
    await writeFile(file, 'const count: number = "saved";\n');
    let enabled = false;
    const { hub, client } = await hubFixture(t, {
        repo, languageAdapters: async () => ({ javascriptTypescript: enabled })
    });

    const { sessionId } = await hub.start({ settings: { ...settings, permissionMode: 'allow-all' }, prompt: 'Check the file' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const analyze = async () => JSON.parse(await tool.handler({ operation: 'diagnostics', file: 'example.ts' }, { sessionId }));
    assert.equal((await analyze()).outcome, 'unavailable');
    enabled = true;
    const result = await analyze();
    assert.equal(result.outcome, 'complete', JSON.stringify(result));
    assert.equal(result.scope.kind, 'inferred');
    assert.deepEqual(result.diagnostics.map(({ file, line, column, code }) => ({ file, line, column, code })),
        [{ file: 'example.ts', line: 1, column: 7, code: 2322 }]);
    await writeFile(file, 'const count: number = 1;\n');
    const clean = await analyze();
    assert.equal(clean.outcome, 'complete');
    assert.deepEqual(clean.diagnostics, []);
    enabled = false;
    assert.equal((await analyze()).outcome, 'unavailable');
});

test('language diagnostics use applicable JS/TS configuration for projects and modern JavaScript files', async t => {
    const repo = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    await Promise.all(Object.entries({
        'tsconfig.json': JSON.stringify({ compilerOptions: { allowJs: true, checkJs: false, strict: true, types: [] },
            include: ['*.ts', '*.mjs', '*.cjs'], exclude: ['excluded.ts'] }),
        'esm.mjs': 'export const esm = notDeclared;\n',
        'common.cjs': 'module.exports = notDeclared;\n',
        'strict.ts': 'const count: number = null;\n',
        'excluded.ts': 'const invalid: number = "excluded";\n'
    }).map(([file, text]) => writeFile(path.join(repo, file), text)));
    const { hub, client } = await hubFixture(t, { repo, languageAdapters: async () => ({ javascriptTypescript: true }) });
    const { sessionId } = await hub.start({ settings, prompt: 'Check the project' });
    const session = client.sessions.get(sessionId);
    const tool = session.config.tools.find(tool => tool.name === 'workbench_language');
    const analyze = async args => JSON.parse(await tool.handler({ operation: 'diagnostics', ...args }, { sessionId }));
    for (const file of ['esm.mjs', 'common.cjs']) {
        const result = await analyze({ file });
        assert.equal(result.outcome, 'complete', JSON.stringify(result));
        assert.deepEqual(result.scope.projects, ['tsconfig.json']);
        assert.deepEqual(result.diagnostics, []);
    }
    const project = await analyze({});
    assert.equal(project.outcome, 'partial');
    assert.equal(project.scope.kind, 'configured');
    assert.deepEqual(project.omittedFiles, ['excluded.ts']);
    assert.deepEqual(project.diagnostics.map(({ file, code }) => [file, code]), [['strict.ts', 2322]]);
    const excluded = await analyze({ file: 'excluded.ts' });
    assert.equal(excluded.outcome, 'partial');
    assert.deepEqual(excluded.scope.projects, ['tsconfig.json']);
    assert.deepEqual(excluded.diagnostics, []);
});

async function navigationFixture(t, files, { loadTypeScript } = {}) {
    const repo = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    const save = async (file, text) => {
        await mkdir(path.dirname(path.join(repo, file)), { recursive: true });
        await writeFile(path.join(repo, file), text);
    };
    await Promise.all(Object.entries(files).map(([file, text]) => save(file, text)));
    const { hub, client } = await hubFixture(t, { repo, loadTypeScript, languageAdapters: async () => ({ javascriptTypescript: true }) });
    const { sessionId } = await hub.start({ settings, prompt: 'Navigate saved source' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    return { repo, save, hub, sessionId, navigate: async args => JSON.parse(await tool.handler(args, { sessionId })) };
}

test('inferred language diagnostics leave Git-ignored build output out of the result budget', async t => {
    const invalid = 'export const count: number = "wrong";\n';
    const { repo, navigate } = await navigationFixture(t, {
        '.gitignore': 'dist/\n',
        'dist/output.ts': Array.from({ length: 101 }, (_, i) => `export const value${i}: number = "wrong";`).join('\n'),
        'src/example.ts': invalid
    });
    const git = spawnSync('git', ['--no-pager', 'init', '--quiet'], { cwd: repo, encoding: 'utf8' });
    assert.equal(git.status, 0, git.stderr);
    const project = await navigate({ operation: 'diagnostics', language: 'javascript-typescript' });
    assert.equal(project.outcome, 'complete', JSON.stringify(project));
    assert.equal(project.scope.fileCount, 1);
    assert.deepEqual(project.diagnostics.map(({ file, code }) => [file, code]), [['src/example.ts', 2322]]);
    const file = await navigate({ operation: 'diagnostics', file: 'src/example.ts' });
    assert.deepEqual(file.diagnostics, project.diagnostics);
});

test('language diagnostics continue a truncated result without repeating findings', async t => {
    const { navigate } = await navigationFixture(t, {
        'example.ts': Array.from({ length: 205 }, (_, i) => `export const value${i}: number = "wrong";`).join('\n')
    });
    const first = await navigate({ operation: 'diagnostics', file: 'example.ts' });
    assert.equal(first.diagnostics.length, 100);
    assert.ok(first.nextCursor);
    const second = await navigate({ operation: 'continue', cursor: first.nextCursor });
    assert.equal(second.diagnostics.length, 100);
    assert.ok(second.nextCursor);
    const last = await navigate({ operation: 'continue', cursor: second.nextCursor });
    assert.deepEqual(last.diagnostics.map(({ line }) => line), [201, 202, 203, 204, 205]);
    assert.equal(last.truncated, false);
    assert.equal(last.nextCursor, undefined);
    assert.equal((await navigate({ operation: 'continue', cursor: first.nextCursor })).outcome, 'unavailable');
});

test('a larger language results page needs approval and does not change the next page size', async t => {
    const { navigate, hub, sessionId } = await navigationFixture(t, {
        'example.ts': Array.from({ length: 820 }, (_, i) => `export const value${i}: number = "wrong";`).join('\n')
    });
    const events = [];
    await hub.subscribe(sessionId, event => events.push(event));
    const first = await navigate({ operation: 'diagnostics', file: 'example.ts' });
    const larger = navigate({ operation: 'continue', cursor: first.nextCursor, requestLargerPage: true });
    const { data: approval } = await waitForEvent(events, 'workbench.input', data => data.languagePage);
    assert.match(approval.question, /example\.ts/);
    assert.match(approval.question, /500 results/);
    await hub.respond(sessionId, { kind: 'input', requestId: approval.requestId, answer: 'Allow once' });
    const approved = await larger;
    assert.equal(approved.diagnostics.length, 500);
    assert.equal(approved.diagnostics[0].line, 101);
    const ordinary = await navigate({ operation: 'continue', cursor: approved.nextCursor });
    assert.equal(ordinary.diagnostics.length, 100);
    assert.equal(ordinary.diagnostics[0].line, 601);
    const declined = navigate({ operation: 'continue', cursor: ordinary.nextCursor, requestLargerPage: true });
    const { data: second } = await waitForEvent(events, 'workbench.input', data =>
        data.requestId !== approval.requestId && data.languagePage);
    await hub.respond(sessionId, { kind: 'input', requestId: second.requestId, answer: 'Keep standard page' });
    const standard = await declined;
    assert.equal(standard.diagnostics.length, 100);
    assert.equal(standard.diagnostics[0].line, 701);
    const last = await navigate({ operation: 'continue', cursor: standard.nextCursor });
    assert.equal(last.diagnostics.length, 20);
    assert.equal(last.diagnostics[0].line, 801);
    assert.equal(last.nextCursor, undefined);
});

test('language diagnostics prefer explicit config roots and include configured files outside the default scan', async t => {
    const { navigate } = await navigationFixture(t, {
        'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, types: [] }, files: ['dist/source.ts', 'node_modules/local/explicit.ts'] }),
        'dist/tsconfig.json': JSON.stringify({ compilerOptions: { strict: false, types: [] }, files: ['entry.ts'] }),
        'dist/entry.ts': 'import "./source";\n',
        'dist/source.ts': 'export const value: number = null;\n',
        'node_modules/local/explicit.ts': 'export const value: number = null;\n'
    });
    const file = await navigate({ operation: 'diagnostics', file: 'dist/source.ts' });
    assert.deepEqual(file.scope.projects, ['tsconfig.json']);
    assert.ok(file.diagnostics.some(item => item.code === 2322));
    const project = await navigate({ operation: 'diagnostics' });
    assert.ok(project.diagnostics.some(item => item.file === 'node_modules/local/explicit.ts' && item.code === 2322));
});

test('language diagnostics apply the importing configuration to a saved non-root file', async t => {
    const { repo, navigate } = await navigationFixture(t, {
        '.gitignore': 'generated/\n',
        'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, types: [] }, files: ['entry.ts'] }),
        'entry.ts': 'import "./generated/imported";\n',
        'generated/imported.ts': 'export const count: number = null;\n'
    });
    const git = spawnSync('git', ['--no-pager', 'init', '--quiet'], { cwd: repo, encoding: 'utf8' });
    assert.equal(git.status, 0, git.stderr);
    for (const file of ['generated/imported.ts', undefined]) {
        const result = await navigate({ operation: 'diagnostics', file });
        assert.equal(result.outcome, 'complete', JSON.stringify(result));
        assert.deepEqual(result.scope.projects, ['tsconfig.json']);
        assert.deepEqual(result.diagnostics.map(({ file, code }) => [file, code]), [['generated/imported.ts', 2322]]);
    }
});

test('language diagnostics load project configuration on a case-sensitive filesystem', async t => {
    const { default: ts } = await import('typescript');
    const { navigate } = await navigationFixture(t, {
        'tsconfig.json': '{"files":["example.ts"]}',
        'example.ts': 'export const value: number = "wrong";'
    }, { loadTypeScript: () => ({ ...ts, sys: { ...ts.sys, useCaseSensitiveFileNames: true } }) });
    const reply = await navigate({ operation: 'diagnostics' });
    assert.equal(reply.outcome, 'complete', reply.reason);
    assert.deepEqual(reply.scope.projects, ['tsconfig.json']);
    assert.ok(reply.diagnostics.some(item => item.code === 2322));
});

test('language diagnostics do not reopen the enclosing program for an excluded file', async t => {
    const { default: ts } = await import('typescript');
    let services = 0;
    const { navigate } = await navigationFixture(t, {
        'app/tsconfig.json': '{"files":["entry.ts"]}',
        'app/entry.ts': 'export const entry = true;',
        'app/excluded.ts': 'export const excluded: number = "wrong";',
        'other/tsconfig.json': '{"files":["entry.ts"]}',
        'other/entry.ts': 'export const other = true;'
    }, { loadTypeScript: () => ({ ...ts, createLanguageService(...args) {
        services++;
        return ts.createLanguageService(...args);
    } }) });
    const reply = await navigate({ operation: 'diagnostics', file: 'app/excluded.ts' });
    assert.equal(reply.outcome, 'partial', JSON.stringify(reply));
    assert.deepEqual(reply.scope.projects, ['app/tsconfig.json']);
    assert.deepEqual(reply.omittedFiles, ['app/excluded.ts']);
    assert.deepEqual(reply.diagnostics, []);
    assert.equal(services, 2, 'Probe each candidate only once');
});

test('configured language analysis uses TypeScript definitions to navigate and check JavaScript callers', async t => {
    const { navigate } = await navigationFixture(t, {
        'tsconfig.json': '{"compilerOptions":{"allowJs":true,"checkJs":true,"types":[]},"include":["*.ts","*.mjs"]}',
        'format.ts': 'export function format(value: number): string { return String(value); }\n',
        'use.mjs': 'import { format } from "./format.js";\nformat("wrong");\n'
    });
    const result = await navigate({ operation: 'definition', file: 'use.mjs', line: 2, column: 1 });
    assert.equal(result.outcome, 'complete', JSON.stringify(result));
    assert.deepEqual(result.scope.projects, ['tsconfig.json']);
    assert.equal(result.scope.fileCount, 2);
    assert.deepEqual(result.definitions, [{ file: 'format.ts', line: 1, column: 17 }]);
    const checked = await navigate({ operation: 'diagnostics', file: 'use.mjs' });
    assert.equal(checked.outcome, 'complete', JSON.stringify(checked));
    assert.deepEqual(checked.diagnostics.map(({ file, code }) => [file, code]), [['use.mjs', 2345]]);
});

test('semantic references exclude same-name locals and reflect saved edits', async t => {
    const { navigate, save } = await navigationFixture(t, {
        'format.ts': 'export function format() { return "message"; }\n',
        'use.ts': 'import { format as display } from "./format";\ndisplay();\n',
        'unrelated.cjs': 'function format() {}\nformat();\n'
    });
    const request = { operation: 'references', file: 'format.ts', line: 1, column: 17 };
    const result = await navigate(request);
    assert.equal(result.outcome, 'complete', JSON.stringify(result));
    assert.equal(result.scope.kind, 'inferred');
    assert.equal(result.scope.fileCount, 3);
    assert.deepEqual(result.references, [
        { file: 'use.ts', line: 1, column: 10 },
        { file: 'use.ts', line: 2, column: 1 }
    ]);
    const fromUse = await navigate({ operation: 'references', file: 'use.ts', line: 2, column: 1 });
    assert.equal(fromUse.outcome, 'complete', JSON.stringify(fromUse));
    assert.deepEqual(fromUse.references, [{ file: 'use.ts', line: 2, column: 1 }]);
    await save('use.ts', 'export {};\n');
    const empty = await navigate(request);
    assert.equal(empty.outcome, 'complete', JSON.stringify(empty));
    assert.deepEqual(empty.references, []);
});

test('symbol inspection reads a CommonJS signature at a UTF-16 position', async t => {
    const { navigate } = await navigationFixture(t, {
        'common.cjs': [
            '/** @param {string} name */',
            'function greet(name) { return `Hello ${name}`; }',
            'const label = "😀"; greet("World");'
        ].join('\r\n')
    });
    const request = { operation: 'inspect', file: 'common.cjs', line: 3, column: 21 };
    const result = await navigate(request);
    assert.equal(result.outcome, 'complete', JSON.stringify(result));
    assert.equal(result.symbol.display, 'function greet(name: string): string');
    const { file, line, column } = result.symbol;
    assert.deepEqual({ file, line, column }, { file: 'common.cjs', line: 3, column: 21 });
    for (const invalid of [{ line: 1, column: 40 }, { column: 1.5 }, { column: undefined }]) {
        const rejected = await navigate({ ...request, ...invalid });
        assert.equal(rejected.outcome, 'unavailable', JSON.stringify(rejected));
        assert.match(rejected.reason, /position|line and column/i);
    }
});

test('file symbols locate named declarations and members in saved JavaScript', async t => {
    const { navigate } = await navigationFixture(t, {
        'geometry.mjs': 'export class Point {\n  distance() { return 0; }\n}\nexport const origin = new Point();\n'
    });
    const result = await navigate({ operation: 'file-symbols', file: 'geometry.mjs' });
    assert.equal(result.outcome, 'complete', JSON.stringify(result));
    assert.deepEqual(result.symbols, [
        { name: 'Point', kind: 'class', file: 'geometry.mjs', line: 1, column: 14 },
        { name: 'distance', kind: 'method', file: 'geometry.mjs', line: 2, column: 3 },
        { name: 'origin', kind: 'const', file: 'geometry.mjs', line: 4, column: 14 }
    ]);
});

test('navigation marks capped references and reports a requested file excluded from configuration', async t => {
    const { navigate } = await navigationFixture(t, {
        'tsconfig.json': '{"compilerOptions":{"types":[]},"files":["many.ts"]}',
        'many.ts': 'function call() {}\n' + 'call();\n'.repeat(101),
        'excluded.ts': 'export const excluded = true;\n'
    });
    const references = await navigate({ operation: 'references', file: 'many.ts', line: 1, column: 10 });
    assert.equal(references.outcome, 'partial', JSON.stringify(references));
    assert.equal(references.truncated, true);
    assert.equal(references.references.length, 100);
    assert.deepEqual(references.references.at(-1), { file: 'many.ts', line: 101, column: 1 });
    const excluded = await navigate({ operation: 'file-symbols', file: 'excluded.ts' });
    assert.equal(excluded.outcome, 'partial');
    assert.deepEqual(excluded.scope.projects, ['tsconfig.json']);
    assert.deepEqual(excluded.omittedFiles, ['excluded.ts']);
    assert.deepEqual(excluded.symbols, []);
});

test('unavailable bundled tooling does not request installation and leaves unsupported queries distinct', async t => {
    const repo = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    await writeFile(path.join(repo, 'example.ts'), 'export const ready = true;\n');
    let toolingAttempts = 0;
    const { hub, client } = await hubFixture(t, {
        repo, languageAdapters: async () => ({ javascriptTypescript: true }),
        loadTypeScript: async () => {
            toolingAttempts++;
            throw Object.assign(new Error('Missing compiler'), { code: 'MODULE_NOT_FOUND' });
        }
    });
    const { sessionId } = await hub.start({ settings, prompt: 'Check the project' });
    const session = client.sessions.get(sessionId);
    const tool = session.config.tools.find(tool => tool.name === 'workbench_language');
    const analyze = async args => JSON.parse(await tool.handler(args, { sessionId }));
    assert.equal(session.config.permissionMode, 'manual');
    assert.notEqual(tool.skipPermission, true);
    assert.equal((await analyze({ operation: 'diagnostics', file: 'example.rb' })).outcome, 'unsupported');
    assert.equal((await analyze({ operation: 'rename', file: 'example.ts' })).outcome, 'unsupported');
    const disabled = await analyze({ operation: 'references', file: 'example.cs', line: 1, column: 1 });
    assert.equal(disabled.outcome, 'unavailable');
    assert.match(disabled.reason, /Enable the .NET adapter/);
    assert.equal(toolingAttempts, 0);
    const unavailable = await analyze({ operation: 'diagnostics', file: 'example.ts' });
    assert.equal(unavailable.outcome, 'unavailable');
    assert.match(unavailable.reason, /Bundled TypeScript tooling is unavailable/);
    await hub.subscribe(sessionId, event => {
        if (event.type === 'workbench.snapshot') assert.deepEqual(event.data.pending, []);
    });
    assert.equal(toolingAttempts, 1);
});

test('project-wide diagnostics require a language in mixed projects and flag a capped result', async t => {
    const repo = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(repo, { recursive: true, force: true }));
    await writeFile(path.join(repo, 'example.cs'), 'class Example {}');
    await writeFile(path.join(repo, 'example.mjs'), 'export {};\n' + Array.from({ length: 110 }, (_, i) => `missing_${i};`).join('\n'));
    const { hub, client } = await hubFixture(t, { repo, languageAdapters: async () => ({ javascriptTypescript: true }) });
    const { sessionId } = await hub.start({ settings, prompt: 'Check the project' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const analyze = async args => JSON.parse(await tool.handler({ operation: 'diagnostics', ...args }, { sessionId }));
    assert.equal((await analyze({})).outcome, 'unsupported');
    const result = await analyze({ language: 'javascript-typescript' });
    assert.equal(result.outcome, 'partial', result.reason);
    assert.equal(result.scope.kind, 'inferred');
    assert.equal(result.scope.fileCount, 1);
    assert.equal(result.truncated, true);
    assert.equal(result.diagnostics.length, 100);
    assert.deepEqual(result.diagnostics.slice(0, 1).map(({ file, line, column, code }) => [file, line, column, code]),
        [['example.mjs', 2, 1, 2304]]);
});

test('language analysis reports a directory linked outside the active project without enumerating its files', async t => {
    const fixture = await mkdtemp(path.join(import.meta.dirname, '.language-fixture-'));
    t.after(() => rm(fixture, { recursive: true, force: true }));
    const repo = path.join(fixture, 'project');
    const neighbor = path.join(fixture, 'neighbor');
    await Promise.all([mkdir(repo), mkdir(neighbor)]);
    await writeFile(path.join(repo, 'example.ts'), 'export const ready = true;\n');
    await writeFile(path.join(neighbor, 'external.ts'), 'export const broken: number = "";\n');
    await symlink(neighbor, path.join(repo, 'linked'), 'junction');
    const { hub, client } = await hubFixture(t, { repo, languageAdapters: async () => ({ javascriptTypescript: true }) });
    const { sessionId } = await hub.start({ settings, prompt: 'Check the project' });
    const tool = client.sessions.get(sessionId).config.tools.find(tool => tool.name === 'workbench_language');
    const result = JSON.parse(await tool.handler({ operation: 'diagnostics' }, { sessionId }));
    assert.equal(result.outcome, 'partial', result.reason);
    assert.deepEqual(result.omittedFiles, ['linked/']);
    assert.deepEqual(result.diagnostics, []);
});

test('project warm-up starts only the client and shares startup with the first catalog request', async t => {
    const { hub, client } = await hubFixture(t);
    const startup = Promise.withResolvers();
    const starting = Promise.withResolvers();
    let starts = 0;
    let modelReads = 0;
    client.start = async () => {
        starts++;
        starting.resolve();
        await startup.promise;
    };
    client.listModels = async () => {
        modelReads++;
        return [];
    };
    const warming = hub.warmClient();
    await starting.promise;
    assert.equal(modelReads, 0);
    const options = hub.catalog();
    startup.resolve();
    await Promise.all([warming, options]);
    assert.equal(starts, 1);
    assert.equal(modelReads, 1);
    assert.equal(client.sessions.size, 0);
});

test('a failed warm-up leaves client startup available for a later request', async t => {
    const { hub, client } = await hubFixture(t);
    let starts = 0;
    client.start = async () => {
        if (++starts === 1) throw new Error('SDK unavailable');
    };
    await assert.rejects(hub.warmClient(), /Cannot start Copilot: SDK unavailable/);
    assert.equal((await hub.catalog()).auth.authenticated, true);
    assert.equal(starts, 2);
});

test('disposing a project stops its Copilot client even if warm-up is still in flight', async t => {
    const { hub, client } = await hubFixture(t);
    const startup = Promise.withResolvers();
    client.start = () => startup.promise;
    const stop = t.mock.method(client, 'stop');
    const warming = hub.warmClient();
    const disposing = hub.stop();
    startup.resolve();
    await Promise.all([warming, disposing]);
    assert.equal(stop.mock.callCount(), 1);
});

test('a summary turn isolates Allow all and restores the session mode on success and failure', async t => {
    const { hub, client, saved } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings: { ...settings, permissionMode: 'assisted' }, prompt: 'Review' });
    const session = client.sessions.get(sessionId);
    const permissions = session.rpc.permissions;
    let mode = 'assisted';
    const modes = [];
    permissions.getMode = async () => ({ mode });
    permissions.setMode = async options => { modes.push(mode = options.mode); };
    const started = Promise.withResolvers();
    const done = Promise.withResolvers();
    let userEvent;
    session.sendAndWait = async ({ prompt, agentMode, clientTurnId }) => {
        assert.deepEqual({ prompt, agentMode, mode }, { prompt: 'Summarize', agentMode: 'interactive', mode: 'allow-all' });
        userEvent = { content: prompt, clientTurnId };
        session.emit('user.message', userEvent);
        started.resolve();
        await done.promise;
    };
    const events = [];
    const unsubscribe = await hub.subscribe(sessionId, event => events.push(event));
    t.after(unsubscribe);
    const run = hub.summarize(sessionId, 'Summarize');
    await started.promise;
    assert.equal(hub.busyCount(), 1);
    await assert.rejects(hub.send(sessionId, { prompt: 'Another turn' }), { code: 'SESSION_BUSY' });
    await assert.rejects(hub.configure(sessionId, { permissionMode: 'manual' }), { code: 'SESSION_BUSY' });
    done.resolve();
    await run;
    assert.equal(events.at(-1).data.request.label, 'Workflow summary request');
    assert.deepEqual(normalizeEvent({ type: 'user.message', data: userEvent }).data, events.at(-1).data);
    session.sendAndWait = async () => { throw new Error('Fixture timeout'); };
    await assert.rejects(hub.summarize(sessionId, 'Summarize'), /Fixture timeout/);
    assert.deepEqual(modes, ['allow-all', 'assisted', 'allow-all', 'assisted']);
    assert.deepEqual(session.calls.at(-1), ['abort']);
    assert.equal(hub.busyCount(), 0);
    assert.deepEqual(saved.map(item => item.permissionMode), ['assisted']);
});

test('roadmap proposals deny tools without changing chat permissions', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings: { ...settings, permissionMode: 'assisted' }, prompt: 'Review' });
    const session = client.sessions.get(sessionId);
    const setMode = t.mock.method(session.rpc.permissions, 'setMode');
    session.sendAndWait = async ({ responseSchema }) => {
        assert.equal(responseSchema.properties.entries.type, 'string');
        const decision = await session.config.hooks.onPreToolUse(
            { sessionId, toolName: 'apply_patch' }, { sessionId });
        assert.equal(decision.permissionDecision, 'deny');
        return { data: { content: JSON.stringify({ entries: '## Migration\nUse JSON Lines.' }) } };
    };
    assert.equal(await hub.proposeRoadmap(sessionId, 'Propose'), '## Migration\nUse JSON Lines.');
    assert.equal(setMode.mock.callCount(), 0);
    session.sendAndWait = async () => ({ data: { content: 'not JSON' } });
    await assert.rejects(hub.proposeRoadmap(sessionId, 'Propose'), /valid roadmap proposal/);
    assert.equal(hub.busyCount(), 0);
});

test('a cold automatic summary never opens the saved desktop profile', async t => {
    const client = reconnectingClient();
    const resume = client.resumeSession;
    const prompts = [];
    let desktopOpens = 0;
    client.resumeSession = async (id, config) => {
        const session = await resume(id, config);
        session.rpc.permissions.getMode = async () => ({ mode: 'manual' });
        session.sendAndWait = async ({ prompt }) => { prompts.push(prompt); };
        return session;
    };
    const { hub } = await hubFixture(t, {
        createClient: async () => client,
        isWorkflowChat: () => true,
        preferences: { loadDesktopDefault: async () => true },
        desktopProfile: { openClient: async () => { desktopOpens += 1; } }
    });
    await hub.summarize(randomUUID(), 'Summarize this transcript');
    assert.deepEqual(prompts, ['Summarize this transcript']);
    assert.equal(desktopOpens, 0);
});

test('MCP inventory reports effective server state and the offered tool names without returning configuration', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    assert.equal(session.config.enableConfigDiscovery, true);
    session.rpc.mcp = {
        listConfigured: async () => ({ servers: [
            { name: 'local', source: 'user', enabled: true, live: { status: 'connected' }, url: 'http://example.test?private' },
            { name: 'auth', source: 'user', enabled: true, live: { status: 'needs-auth', error: 'private' } },
            { name: 'blocked', source: 'workspace', enabled: false },
            { name: 'waiting', source: 'workspace', enabled: true }
        ] }),
        getToolTokenBreakdown: async () => ({ servers: [
            { serverName: 'local', tools: [{ name: 'local_fetch', mcpToolName: 'fetch', tokens: 0 }] },
            { serverName: 'ephemeral', tools: [{ name: 'ephemeral_echo' }] }
        ] })
    };
    assert.deepEqual(await hub.mcpInfo(sessionId), { servers: [
        { name: 'local', source: 'user', status: 'connected', tools: ['local_fetch'] },
        { name: 'auth', source: 'user', status: 'needs-auth', tools: [] },
        { name: 'blocked', source: 'workspace', status: 'disabled', tools: [] },
        { name: 'waiting', source: 'workspace', status: 'not-started', tools: [] },
        { name: 'ephemeral', status: 'available', tools: ['ephemeral_echo'] }
    ] });
    session.rpc.mcp.listConfigured = async () => { throw new Error('private connection details'); };
    await assert.rejects(hub.mcpInfo(sessionId), {
        code: 'MCP_UNAVAILABLE', message: 'The Copilot runtime could not report MCP status.'
    });
});
const humanDecision = { outcome: 'prompted_user', source: 'human_response', surface: 'sdk', responseCapability: 'interactive' };

test('catalog lists invocable agents, model efforts, and remembered defaults', async t => {
    const { hub } = await hubFixture(t);
    const catalog = await hub.catalog();
    assert.deepEqual(catalog.agents.map(agent => agent.name), ['planner']);
    assert.deepEqual(catalog.models.find(model => model.id === 'smart').efforts, ['low', 'high']);
    assert.deepEqual(catalog.defaults, { agent: null, mode: 'interactive', permissionMode: 'manual', model: 'smart', effort: 'high', contextTier: null });
});

test('catalog reports only known token rates in credits per billing batch', async t => {
    const { hub, client } = await hubFixture(t);
    client.listModels = async () => [
        { id: 'credits', billing: { tokenPrices: { batchSize: 1_000_000, inputPrice: 200, outputPrice: 1000, cachePrice: 10, cacheWritePrice: 0 } } },
        { id: 'nano', billing: { tokenPrices: { batchSize: 1_000, inputPrice: 250_000_000, cacheReadPrice: 5_000_000, cachePrice: 100_000_000 } } },
        { id: 'unknown', billing: { tokenPrices: { batchSize: 1_000_000, inputPrice: 200 } } }
    ];
    let priceRequests = 0;
    client.rpc.models.listTokenPriceUnits = async () => {
        priceRequests++;
        return { units: [{ modelId: 'credits', unit: 'ai_credits' }, { modelId: 'nano', unit: 'nano_aiu' }] };
    };
    const deferred = await hub.catalog({ includePricing: false });
    assert.equal(priceRequests, 0);
    assert.equal(deferred.models.length, 3);
    const { models } = await hub.catalog();
    assert.deepEqual(models.map(model => model.pricing), [
        { batchSize: 1_000_000, credits: { input: 200, output: 1000, cacheRead: 10, cacheWrite: 0 } },
        { batchSize: 1_000, credits: { input: 0.25, cacheRead: 0.005 } },
        null
    ]);
});

test('message history can arrive during catalog and permission reads without exposing pending actions', { timeout: 3000 }, async t => {
    const { hub, client } = await hubFixture(t);
    const catalog = Promise.withResolvers();
    const permissions = Promise.withResolvers();
    const preview = Promise.withResolvers();
    let settingsRead = false;
    client.rpc.agents.discover = () => catalog.promise;
    client.resumeSession = async (sessionId, config) => {
        const session = await client.createSession({ ...config, sessionId });
        session.getEvents = async () => [
            { id: 'm', type: 'assistant.message', data: { messageId: 'm', content: 'Existing message' } },
            { id: 'p', type: 'permission.requested', data: { requestId: 'p', kind: 'shell' } }
        ];
        session.rpc.permissions.pendingRequests = () => permissions.promise;
        session.rpc.mode.get = async () => { settingsRead = true; return 'plan'; };
        return session;
    };
    const events = [];
    const subscription = hub.subscribe('resumed', event => {
        events.push(event);
        if (event.type === 'workbench.history') preview.resolve(event);
    }, { earlyHistory: true });
    try {
        const history = await Promise.race([preview.promise, subscription.then(() => assert.fail('Expected provisional history first'))]);
        assert.deepEqual(history.data.events.map(event => event.id), ['m']);
        assert.deepEqual(events.map(event => event.type), ['workbench.history']);
        assert.equal(settingsRead, true);
    } finally {
        catalog.resolve({ agents: [] });
        permissions.resolve({ items: [{ requestId: 'p' }] });
        (await subscription)();
    }
    assert.deepEqual(events.map(event => event.type), ['workbench.history', 'workbench.snapshot']);
    assert.equal(events[1].data.settings.mode, 'plan');
    assert.deepEqual(events[1].data.pending.map(request => request.requestId), ['p']);
    assert.ok(events[1].data.timings.catalogMs >= events[1].data.timings.historyMs);
});

test('paged snapshots and older cursors cover the same history without splitting a turn', async t => {
    const { hub, client } = await hubFixture(t);
    const history = Array.from({ length: 60 }, (_, turn) => [
        { id: `u${turn}`, type: 'user.message', data: { content: `Turn ${turn}` } },
        { id: `s${turn}`, type: 'tool.execution_start', data: { toolCallId: `t${turn}`, toolName: 'view' } },
        { id: `f${turn}`, type: 'tool.execution_complete', data: { toolCallId: `t${turn}`, success: true } },
        { id: `m${turn}`, type: 'assistant.message', data: { messageId: `m${turn}`, content: 'Finished' } },
        { id: `i${turn}`, type: 'assistant.turn_end', data: {} }
    ]).flat();
    client.resumeSession = async (sessionId, config) => {
        const session = await client.createSession({ ...config, sessionId });
        session.getEvents = async () => history;
        return session;
    };
    async function read(paged) {
        let snapshot;
        const unsubscribe = await hub.subscribe('paging-fixture', event => { snapshot = event.data; }, { paged });
        unsubscribe();
        return snapshot;
    }
    const all = await read(false);
    let page = await read(true);
    assert.equal(page.events.length, 100);
    const collected = [];
    while (true) {
        assert.equal(page.events[0].type, 'user.message');
        assert.equal(page.events.at(-1).type, 'assistant.turn_end');
        collected.unshift(...page.events);
        if (!page.before) break;
        page = hub.olderHistory('paging-fixture', page.before);
    }
    assert.deepEqual(collected, all.events);
    assert.equal(all.before, undefined);
    const cursor = (await read(true)).before;
    assert.throws(() => hub.olderHistory('other-session', cursor), { code: 'SESSION_UNAVAILABLE' });
    await hub.release('paging-fixture');
    await read(true);
    assert.throws(() => hub.olderHistory('paging-fixture', cursor), { code: 'SESSION_UNAVAILABLE' });
});

test('model list exposes current promotions and only explicit retirement notices', async t => {
    const { hub, client } = await hubFixture(t);
    client.listModels = async () => [
        { id: 'promoted', billing: { promo: { discountPercent: 50, message: 'Save on this model.' } } },
        { id: 'retiring', infoMessages: [{ code: 'model_pending_deprecation', message: 'Retires next month.' }] },
        { id: 'ordinary', billing: { promo: { discountPercent: 50, endsAt: '2000-01-01T00:00:00Z' } },
            infoMessages: [{ code: 'recommendation', message: 'Try another model.' }] }
    ];
    const { models } = await hub.catalog();
    assert.deepEqual(models.map(({ promotion, retirement }) => ({ promotion, retirement })), [
        { promotion: { discount: 50, endsAt: null, message: 'Save on this model.' }, retirement: null },
        { promotion: null, retirement: 'Retires next month.' },
        { promotion: null, retirement: null }
    ]);
});

test('Fusion leads the model list and selects the account-offered routing tier', async t => {
    const { hub, client } = await hubFixture(t);
    client.rpc.models.list = async () => ({
        models: await client.listModels(),
        auto: { tiers: [
            { id: 'strong-route', fusionTier: 'high', status: { enabled: true, pickerVisible: true } },
            { id: 'everyday-route', fusionTier: 'standard', status: { enabled: true, pickerVisible: true },
                billing: { promo: { discountPercent: 30 } } }
        ] }
    });
    const { models } = await hub.catalog();
    assert.deepEqual(models.map(model => model.id), ['fusion', 'auto', 'smart']);
    assert.equal(models[0].promotion.discount, 30);
    const { sessionId } = await hub.start({ settings: { ...settings, model: 'fusion', effort: null }, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    assert.equal(session.config.model, 'fusion');
    assert.deepEqual(session.config.capi, { fusionTier: 'standard' });
    await hub.configure(sessionId, { model: 'auto' });
    assert.deepEqual(session.calls.at(-1), ['setModel', 'auto', { reasoningSummary: 'detailed', autoTier: null }]);
    await hub.configure(sessionId, { model: 'fusion' });
    assert.deepEqual(session.calls.at(-1), ['setModel', 'fusion', { reasoningSummary: 'detailed', fusionTier: 'standard' }]);
    client.resumeSession = async (sessionId, config) => {
        const resumed = await client.createSession({ ...config, sessionId });
        resumed.rpc.model = { getCurrent: async () => ({ modelId: 'auto', pendingAutoTier: 'everyday-route' }) };
        return resumed;
    };
    const received = [];
    t.after(await hub.subscribe('resumed-fusion', event => received.push(event)));
    assert.equal(received[0].data.settings.model, 'fusion');
});

test('automatic Wayfinder research inherits permission mode without changing defaults', async t => {
    let saved = {};
    const { hub, client } = await hubFixture(t, {
        preferences: { load: async () => saved, save: async (settings, { rememberPermissionMode }) => {
            saved = { ...settings, permissionMode: rememberPermissionMode ? settings.permissionMode : saved.permissionMode };
        } }
    });
    client.rpc.models.list = async () => ({
        models: await client.listModels(),
        auto: { tiers: [{ id: 'everyday-route', fusionTier: 'standard', status: { enabled: true, pickerVisible: true } }] }
    });
    const { sessionId } = await hub.start({ settings: { model: 'auto' }, prompt: 'Start workflow' });
    await hub.configure(sessionId, { model: 'fusion' });

    for (const permissionMode of ['manual', 'assisted']) {
        await hub.configure(sessionId, { permissionMode }, { rememberPermissionMode: false });
        const research = await hub.start({
            settings: {}, prompt: 'Research the ticket',
            generatedRequest: { kind: 'wayfinder-research', parentSessionId: sessionId, toolCallId: permissionMode }
        });
        assert.equal(client.sessions.get(research.sessionId).config.permissionMode, permissionMode);
        assert.equal(client.sessions.get(research.sessionId).config.model, undefined);
        const [, sent] = client.sessions.get(research.sessionId).calls.find(([kind]) => kind === 'send');
        assert.equal(normalizeEvent({ type: 'user.message', data: sent }).data.request.kind, 'wayfinder-research');
    }

    const next = await hub.start({ settings: (await hub.catalog()).defaults, prompt: 'Start another workflow' });
    assert.equal(client.sessions.get(next.sessionId).config.model, 'fusion');
    assert.equal(client.sessions.get(next.sessionId).config.permissionMode, 'manual');
});

test('Fusion is not offered when its routing tiers are unavailable', async t => {
    const { hub, client } = await hubFixture(t);
    client.rpc.models.list = async () => ({
        models: await client.listModels(),
        auto: { tiers: [
            { id: 'everyday-route', fusionTier: 'standard', status: { enabled: false, pickerVisible: true } },
            { id: 'strong-route', fusionTier: 'high', status: { enabled: true, pickerVisible: false } }
        ] }
    });
    assert.deepEqual((await hub.catalog()).models.map(model => model.id), ['auto', 'smart']);
});

test('catalog remains usable when the runtime cannot report price units', async t => {
    const { hub, client } = await hubFixture(t);
    client.listModels = async () => [{ id: 'smart', billing: { tokenPrices: { batchSize: 1_000_000, inputPrice: 200 } } }];
    client.rpc.models.listTokenPriceUnits = async () => { throw new Error('RPC unavailable'); };
    const { models } = await hub.catalog();
    assert.equal(models[0].id, 'smart');
    assert.equal(models[0].pricing, null);
});

test('attachment-only prompts remain distinct from identical typed text after replay', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Start' });
    const session = client.sessions.get(sessionId);
    const attachments = [{ name: 'shot.png', mimeType: 'image/png', data: Buffer.from('png').toString('base64') }];
    const placeholder = 'See the attached files.';
    for (const prompt of ['', placeholder]) {
        const clientTurnId = randomUUID();
        await hub.send(sessionId, { prompt, attachments, clientTurnId });
        const [, sent] = session.calls.findLast(([kind]) => kind === 'send');
        const { data } = normalizeEvent({ type: 'user.message', data: { ...sent, content: sent.prompt } });
        assert.equal(data.clientTurnId, clientTurnId);
        assert.equal(data.request?.kind, prompt ? undefined : 'attachments');
    }
    const legacy = normalizeEvent({ type: 'user.message', data: { content: placeholder, attachments } });
    assert.equal(legacy.data.request, undefined);
});

test('start creates a configured session, sends attachments, and replacing it deletes the previous one', async t => {
    const { hub, client, saved } = await hubFixture(t);
    const image = Buffer.from('png-bytes').toString('base64');
    const first = await hub.start({
        settings, prompt: 'Run the skill',
        attachments: [{ name: 'shot.png', mimeType: 'image/png', data: image }, { name: '../notes.txt', mimeType: 'text/plain', data: Buffer.from('hello').toString('base64') }]
    });
    const session = client.sessions.get(first.sessionId);
    assert.equal(session.config.agent, 'planner');
    assert.equal(session.config.model, 'smart');
    assert.equal(session.config.reasoningEffort, 'high');
    assert.equal(session.config.permissionMode, 'manual');
    assert.equal(session.config.enableConfigDiscovery, true);
    // Without a handler the runtime denies every request; "no-result" leaves it pending for the chat to answer.
    assert.deepEqual(await session.config.onPermissionRequest?.({ kind: 'read' }, {}), { kind: 'no-result' });
    const [, sent] = session.calls.find(([kind]) => kind === 'send');
    assert.equal(sent.agentMode, 'plan');
    assert.deepEqual(sent.attachments[0], { type: 'blob', data: image, mimeType: 'image/png', displayName: 'shot.png' });
    assert.equal(sent.attachments[1].type, 'file');
    assert.equal(path.basename(sent.attachments[1].path).endsWith('-notes.txt'), true);
    assert.equal(await readFile(sent.attachments[1].path, 'utf8'), 'hello');
    assert.deepEqual(saved.at(-1), { ...settings, contextTier: null });

    const continued = await hub.start({ previousSessionId: first.sessionId, reuse: true, settings, prompt: 'Next step' });
    assert.equal(continued.sessionId, first.sessionId);
    assert.deepEqual(client.deleted, []);
    const second = await hub.start({ previousSessionId: first.sessionId, reuse: false, settings, prompt: 'Fresh' });
    assert.notEqual(second.sessionId, first.sessionId);
    assert.deepEqual(client.deleted, [first.sessionId]);
    assert.ok(session.calls.some(([kind]) => kind === 'disconnect'));
});

test('chat sends and previews an 18 MB image unchanged while enforcing file and aggregate limits', async t => {
    const { hub, client } = await hubFixture(t);
    const image = Buffer.alloc(18 * 1024 * 1024, 1).toString('base64');
    const photo = { name: 'large.png', mimeType: 'image/png', data: image };
    const { sessionId } = await hub.start({ settings, prompt: 'Read the image', attachments: [photo] });
    const session = client.sessions.get(sessionId);
    const events = [];
    t.after(await hub.subscribe(sessionId, event => events.push(event)));
    const [sent] = session.calls.find(([kind]) => kind === 'send')[1].attachments;
    assert.equal(sent.type, 'blob');
    assert.ok(sent.data === image, 'The original bytes are passed to Copilot');
    session.emit('session.binary_asset', { type: 'image', mimeType: sent.mimeType, data: sent.data, assetId: 'large-fixture' });
    session.emit('user.message', { content: 'Read the image',
        attachments: [{ type: 'blob', displayName: sent.displayName, assetId: 'large-fixture' }] });
    const [preview] = events.find(event => event.type === 'user.message').data.attachments;
    assert.equal(preview.preview, 'image');
    const media = await hub.readChatMedia(sessionId, preview.id);
    assert.ok(media.bytes.toString('base64') === image);

    const note = { name: 'note.txt', mimeType: 'text/plain', data: 'YQ==' };
    await assert.rejects(hub.send(sessionId, { prompt: 'Over budget', attachments: [photo, note] }), /18 MB in total/);
    await assert.rejects(hub.send(sessionId, { prompt: 'Large non-image',
        attachments: [{ ...note, data: image }] }), /10 MB/);
});

test('chat passes a large selected file by reference without copying it or offering it for download', async t => {
    const { hub, client, attachmentDirectory } = await hubFixture(t);
    const originalDirectory = await mkdtemp(path.join(os.tmpdir(), 'workbench-reference-'));
    t.after(() => rm(originalDirectory, { recursive: true, force: true }));
    const filename = path.join(originalDirectory, 'recording.webm');
    await writeFile(filename, '');
    await truncate(filename, 19 * 1024 * 1024);
    const { reference, name } = await hub.registerFileReference(filename);
    assert.equal(name, 'recording.webm');
    const original = { type: 'file', path: filename, displayName: name };
    const { sessionId } = await hub.start({ settings, prompt: 'Keep this as a reference', attachments: [{ reference }] });
    const session = client.sessions.get(sessionId);
    const events = [];
    t.after(await hub.subscribe(sessionId, event => events.push(event)));
    assert.deepEqual(session.calls.find(([kind]) => kind === 'send')[1].attachments, [original]);
    assert.deepEqual(await readdir(attachmentDirectory), []);
    session.emit('user.message', { content: 'Keep this as a reference', attachments: [original] });
    assert.deepEqual(events.find(event => event.type === 'user.message').data.attachments, [name]);

    await hub.remove(sessionId);
    assert.equal((await stat(filename)).size, 19 * 1024 * 1024);
    const next = await hub.start({ settings, prompt: 'A separate turn' });
    const send = item => hub.send(next.sessionId, { prompt: 'Attach this', attachments: [item] });
    await assert.rejects(send({ path: filename, name }), { code: 'INVALID_INPUT' });
    await assert.rejects(send({ reference: randomUUID() }), { code: 'INVALID_INPUT' });
    await assert.rejects(send({ reference, path: filename }), { code: 'INVALID_INPUT' });
    await rm(filename);
    await assert.rejects(send({ reference }), { code: 'INVALID_INPUT', message: /may have moved/ });
    assert.equal(client.sessions.get(next.sessionId).calls.filter(([kind]) => kind === 'send').length, 1);
});

test('chat media exposes SDK images and sent files only to their owning session', async t => {
    const { hub, client } = await hubFixture(t);
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDb0AAAAASUVORK5CYII=';
    const { sessionId } = await hub.start({
        settings, prompt: 'Read my attachments',
        attachments: [
            { name: 'photo.png', mimeType: 'image/png', data: png },
            { name: 'notes.md', mimeType: 'application/octet-stream', data: Buffer.from('# Notes').toString('base64') },
            { name: 'plain.txt', mimeType: 'text/plain', data: Buffer.from('Hello').toString('base64') },
            { name: 'data.zip', mimeType: 'application/zip', data: 'UEs=' }
        ]
    });
    const other = await hub.start({ settings, prompt: 'Separate chat' });
    const session = client.sessions.get(sessionId);
    const events = [];
    t.after(await hub.subscribe(sessionId, event => events.push(event)));
    const { attachments } = session.calls.find(([kind]) => kind === 'send')[1];
    session.emit('user.message', { content: 'Read my attachments', attachments: [...attachments,
        { type: 'file', path: path.join(os.tmpdir(), 'outside.txt'), displayName: 'outside.txt' }
    ] });
    const [photo, markdown, text, download, outside] = events.find(event => event.type === 'user.message').data.attachments;
    assert.deepEqual([photo.preview, markdown.preview, text.preview, download.preview, outside],
        ['image', 'markdown', 'text', null, 'outside.txt']);
    assert.equal((await hub.readChatMedia(sessionId, markdown.id)).bytes.toString(), '# Notes');
    assert.equal((await hub.readChatMedia(sessionId, download.id)).mimeType, 'application/octet-stream');
    await assert.rejects(hub.readChatMedia(sessionId, attachments[1].path), { code: 'NOT_FOUND' });

    session.emit('session.binary_asset', { assetId: 'sha256:fixture', type: 'image', mimeType: 'image/png', data: png });
    session.emit('tool.execution_complete', { success: true, toolCallId: 'capture', result: {
        content: 'Captured', binaryResultsForLlm: [{ type: 'image', mimeType: 'image/png', assetId: 'sha256:fixture' }]
    } });
    session.emit('tool.execution_complete', { success: true, toolCallId: 'missing', result: {
        content: 'Captured', binaryResultsForLlm: [{ type: 'image', mimeType: 'image/png', omittedReason: 'size_limit' }]
    } }, { id: 'tool-image-missing' });
    session.emit('tool.execution_complete', { success: true, toolCallId: 'native', result: {
        content: 'Captured', contents: [{ type: 'image', mimeType: 'image/png', data: png }]
    } }, { id: 'tool-image-native' });
    const results = Object.fromEntries(events.filter(event => event.type === 'tool.execution_complete')
        .map(event => [event.data.toolCallId, event.data]));
    assert.equal(results.missing.mediaUnavailable, true);
    for (const media of [photo, results.capture.media[0], results.native.media[0]]) {
        assert.equal(media.sessionId, sessionId);
        assert.equal((await hub.readChatMedia(sessionId, media.id)).bytes.toString('base64'), png);
        await assert.rejects(hub.readChatMedia(other.sessionId, media.id), { code: 'NOT_FOUND' });
    }
    assert.ok(!JSON.stringify(events).includes(png), 'Image bytes stay out of transcript events');
});

test('setup cannot accept a new turn while checking whether its session can be deleted', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Set up the repository' });
    const session = client.sessions.get(sessionId);
    const checking = Promise.withResolvers();
    const checked = Promise.withResolvers();
    session.rpc.metadata.isProcessing = () => {
        checking.resolve();
        return checked.promise;
    };
    const removal = hub.remove(sessionId, { strict: true, requireIdle: true });
    await checking.promise;
    try {
        await assert.rejects(hub.send(sessionId, { prompt: 'One more request' }), { code: 'SESSION_BUSY' });
    } finally {
        checked.resolve({ processing: false });
        await removal;
    }
    assert.deepEqual(client.deleted, [sessionId]);
    assert.equal(session.calls.filter(([kind]) => kind === 'send').length, 1);
});

test('a step skill is invoked as a user slash command and shows the workbench request', async t => {
    const { hub, client } = await hubFixture(t);
    const started = await hub.start({ settings, prompt: 'Shape TEST 01', skill: 'grill-with-docs',
        generatedRequest: { kind: 'step', title: 'Shape', promptLength: 13 } });
    const session = client.sessions.get(started.sessionId);
    assert.deepEqual(session.calls.find(([kind]) => kind === 'command')[1], { name: 'mattpocock-skills:grill-with-docs', input: 'Shape TEST 01' });
    const [, sent] = session.calls.find(([kind]) => kind === 'send');
    assert.equal(sent.prompt, '<skill-context name="grill-with-docs">Shape TEST 01');
    assert.equal(sent.displayPrompt, 'Shape TEST 01');
    assert.deepEqual(normalizeEvent({ type: 'user.message', data: { content: sent.displayPrompt, clientTurnId: sent.clientTurnId } }).data.request, {
        kind: 'step', label: 'Skill request', title: 'Shape', skill: 'grill-with-docs', promptLength: 13, noteLength: undefined
    });

    for (const skill of ['missing', 'switched-off']) {
        await assert.rejects(hub.start({ previousSessionId: started.sessionId, reuse: true, settings, prompt: 'x', skill }), { code: 'SKILL_UNAVAILABLE' });
    }
    assert.equal(session.calls.filter(([kind]) => kind === 'send').length, 1, 'Unavailable skills must not send a prompt');
});

test('a step skill acknowledged before turn start is busy, but a turn already finished stays idle', async t => {
    const { hub, client } = await hubFixture(t);
    const input = { settings, prompt: 'Shape the idea', skill: 'grill-with-docs' };
    const { sessionId } = await hub.start(input);
    const session = client.sessions.get(sessionId);
    const snapshotStatus = async () => {
        let status;
        const unsubscribe = await hub.subscribe(sessionId, event => { status = event.data.status; });
        unsubscribe();
        return status;
    };
    assert.equal(await snapshotStatus(), 'busy', 'Do not expose Complete step between the send acknowledgment and turn start');
    session.emit('assistant.turn_start');
    session.emit('session.idle');
    assert.equal(await snapshotStatus(), 'idle');

    const send = session.send;
    session.send = async options => {
        session.emit('assistant.turn_start');
        session.emit('session.idle');
        return send(options);
    };
    await hub.start({ ...input, previousSessionId: sessionId, reuse: true });
    assert.equal(await snapshotStatus(), 'idle', 'A quick turn may finish before the send acknowledgment');

    session.send = send;
    session.emit('abort');
    await hub.start({ ...input, previousSessionId: sessionId, reuse: true });
    assert.equal(await snapshotStatus(), 'busy');
    const events = [];
    const unsubscribe = await hub.subscribe(sessionId, event => events.push(event));
    session.emit('assistant.turn_start');
    assert.equal(events.at(-1).data.resumed, true, 'An accepted skill can still resume a stopped session');
    unsubscribe();
});

test('slash completion lists enabled user skills and invokes the chosen command with its arguments', async t => {
    const { hub, client } = await hubFixture(t);
    client.rpc.skills = { discover: async () => ({ skills: [
        { name: 'project-skill', description: 'Project skill', enabled: true, userInvocable: true },
        { name: 'internal-skill', enabled: true, userInvocable: false }
    ] }) };
    assert.deepEqual(await hub.listSkills(), [{ name: 'project-skill', description: 'Project skill' }]);
    assert.equal(client.sessions.size, 0);

    const { sessionId } = await hub.start({ settings, prompt: 'Start' });
    const session = client.sessions.get(sessionId);
    const skill = 'mattpocock-skills:grill-with-docs';
    assert.deepEqual(await hub.listSkills(sessionId), [{ name: skill, description: '' }]);
    await assert.rejects(hub.send(sessionId, { prompt: '/different', skill }), { code: 'INVALID_INPUT' });
    const prompt = `/${skill} discuss scope`;
    await hub.send(sessionId, { prompt, skill });
    assert.deepEqual(session.calls.find(([kind]) => kind === 'command')[1], { name: skill, input: 'discuss scope' });
    assert.equal(session.calls.at(-1)[1].displayPrompt, prompt);
});

test('slash discovery recommends only eligible session skills for opted-in language adapters', async t => {
    const adapters = { javascriptTypescript: true };
    const { hub, client } = await hubFixture(t, { languageAdapters: async () => ({ ...adapters }) });
    const name = 'analyzing-dotnet-performance';
    const eligible = { name, enabled: true, userInvocable: true };
    client.rpc.skills = { discover: async () => ({ skills: [eligible] }) };
    const { sessionId } = await hub.start({ settings, prompt: 'Start' });
    const session = client.sessions.get(sessionId);
    const previousCalls = [...session.calls];
    let skills = [eligible, { ...eligible, name: 'another-skill' }];
    session.rpc.skills.list = async () => ({ skills });
    const normal = { name, description: '' };
    const other = { name: 'another-skill', description: '' };
    assert.deepEqual(await hub.listSkills(sessionId), [normal, other]);

    adapters.dotnet = true;
    assert.deepEqual(await hub.listSkills(), [normal], 'Project discovery is not a session catalog');
    assert.deepEqual(await hub.listSkills(sessionId), [{ ...normal, recommended: true }, other]);
    const qualified = `dotnet-tools:${name}`;
    skills = [{ ...eligible, name: qualified, commandName: qualified, declaredName: name }];
    assert.deepEqual(await hub.listSkills(sessionId), [{ name: qualified, description: '', recommended: true }]);
    for (const unavailable of [[], [{ ...eligible, enabled: false }], [{ ...eligible, userInvocable: false }]]) {
        skills = [...unavailable, { ...eligible, name: 'another-skill' }];
        assert.deepEqual(await hub.listSkills(sessionId), [other]);
    }

    skills = [eligible];
    adapters.dotnet = false;
    assert.deepEqual(await hub.listSkills(sessionId), [normal], 'Disabling the adapter preserves normal discovery');
    assert.deepEqual(session.calls, previousCalls, 'Listing never invokes a skill or sends a turn');
});

test('slash commands expose only supported built-ins and return text without sending a message', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Start' });
    const session = client.sessions.get(sessionId);
    session.rpc.commands.list = async filters => {
        assert.deepEqual(filters, { includeBuiltins: true, includeSkills: false, includeClientCommands: false });
        return { commands: [
            { name: 'usage', kind: 'builtin', description: 'Show usage', allowDuringAgentExecution: true },
            { name: 'allow-all', kind: 'builtin' },
            { name: 'context', kind: 'client' }
        ] };
    };
    assert.deepEqual(await hub.listCommands(sessionId), [
        { name: 'usage', description: 'Show usage', allowDuringAgentExecution: true, sendsMessage: false }
    ]);
    session.rpc.commands.invoke = async options => {
        session.calls.push(['command', options]);
        return { kind: 'text', text: '\u001b[1mSession usage\u001b[0m' };
    };
    for (const [command, prompt] of [['allow-all', '/allow-all'], ['usage', '/context'], ['usage', '/usage extra'], ['rename', '/rename']]) {
        await assert.rejects(hub.send(sessionId, { command, prompt }), { code: 'INVALID_INPUT' });
    }
    assert.deepEqual(await hub.send(sessionId, { command: 'usage', prompt: '/usage' }), { commandOutput: 'Session usage' });
    assert.deepEqual(session.calls.filter(([kind]) => kind === 'command'), [['command', { name: 'usage', input: '' }]]);
    assert.equal(session.calls.filter(([kind]) => kind === 'send').length, 1);
});

test('research submits the expanded prompt with its original slash text and turn ID', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Start' });
    const session = client.sessions.get(sessionId);
    session.rpc.commands.invoke = async options => {
        assert.deepEqual(options, { name: 'research', input: 'Markdown headings\nCompare styles.' });
        return { kind: 'agent-prompt', prompt: 'Run the research agent.' };
    };
    const prompt = '/research Markdown headings\nCompare styles.';
    await hub.send(sessionId, { command: 'research', prompt, clientTurnId: 'research-turn' });
    const [, sent] = session.calls.at(-1);
    assert.equal(sent.prompt, 'Run the research agent.');
    assert.equal(sent.displayPrompt, prompt);
    assert.equal(sent.clientTurnId, 'research-turn');
    session.rpc.commands.invoke = async () => ({ kind: 'show-dialog' });
    await assert.rejects(hub.send(sessionId, { command: 'research', prompt }), { code: 'COMMAND_UNAVAILABLE' });
    assert.equal(session.calls.filter(([kind]) => kind === 'send').length, 2);
});

test('a follow-up send carries its client turn ID through to the transcript', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Start' });
    const session = client.sessions.get(sessionId);
    const events = [];
    const unsubscribe = await hub.subscribe(sessionId, event => events.push(event));
    t.after(unsubscribe);
    session.send = ({ prompt, clientTurnId }) => {
        assert.equal(clientTurnId, 'turn-123');
        session.emit('user.message', { content: prompt, clientTurnId });
        return 'message-123';
    };
    assert.deepEqual(await hub.send(sessionId, { prompt: 'Follow up', clientTurnId: 'turn-123' }), { messageId: 'message-123' });
    assert.equal(events.at(-1).type, 'user.message');
    assert.equal(events.at(-1).data.clientTurnId, 'turn-123');
});

test('invalid settings and attachments are rejected before any session is touched', async t => {
    const { hub, client } = await hubFixture(t);
    for (const bad of [{ ...settings, model: 'missing' }, { ...settings, model: 'auto', effort: 'high' }, { ...settings, mode: 'shell' }, { ...settings, extra: 1 }]) {
        await assert.rejects(hub.start({ settings: bad, prompt: 'x' }), { code: 'INVALID_INPUT' });
    }
    await assert.rejects(hub.start({ settings, prompt: 'x', attachments: [{ name: 'a', mimeType: 'text/plain', data: '' }] }), { code: 'INVALID_INPUT' });
    await assert.rejects(hub.start({ previousSessionId: 'old', settings: { ...settings, model: 'missing' }, prompt: 'x' }), { code: 'INVALID_INPUT' });
    assert.equal(client.sessions.size, 0);
    assert.deepEqual(client.deleted, []);
});

test('session info projects context counts and only reports credits with known completeness', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const { rpc } = client.sessions.get(sessionId);
    assert.deepEqual(await hub.sessionInfo(sessionId), { context: null, cost: null, account: null, errors: [] });

    rpc.metadata.getContextAttribution = async () => ({ contextAttribution: {
        totalTokens: 173900, limit: 400000, promptTokenLimit: 315000, bufferTokens: 125000,
        categories: { systemPrompt: 15600, customInstructions: 1600, systemTools: 11300, mcpTools: 700, messages: 144700 },
        entries: [{ label: 'Not part of the popover' }]
    } });
    rpc.usage.getMetrics = async () => ({ aiCreditsStatus: 'partial', totalNanoAiu: 6754900000000, totalPremiumRequestCost: 10 });
    const context = {
        used: 173900, limit: 400000, reserve: 125000,
        systemPrompt: 15600, customInstructions: 1600, toolDefinitions: 12000, messages: 144700
    };
    assert.deepEqual(await hub.sessionInfo(sessionId), {
        context, cost: { credits: 6754.9, partial: true }, account: null, errors: []
    });

    rpc.usage.getMetrics = async () => ({ totalNanoAiu: 0, aiCreditsStatus: 'complete' });
    rpc.metadata.getContextAttribution = async () => { throw new Error('RPC failed'); };
    assert.deepEqual(await hub.sessionInfo(sessionId), {
        context: null, cost: { credits: 0, partial: false }, account: null, errors: ['Could not read context usage.']
    });
});

test('session info initializes tools once so a resumed session reports context before its next turn', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const { rpc } = client.sessions.get(sessionId);
    let initialized = 0;
    rpc.tools = { initializeAndValidate: async () => { initialized++; } };
    rpc.metadata.getContextAttribution = async () => ({ contextAttribution: initialized ? {
        totalTokens: 106452, limit: 272000, bufferTokens: 13600,
        categories: { systemPrompt: 6477, customInstructions: 414, systemTools: 7016, mcpTools: 87859, messages: 4686 }
    } : null });
    assert.equal((await hub.sessionInfo(sessionId)).context.used, 106452);
    assert.equal((await hub.sessionInfo(sessionId)).context.used, 106452);
    assert.equal(initialized, 1);
});

test('session info reinitializes tools after a mode or model change clears context attribution', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    const { rpc } = session;
    let ready = false;
    let initialized = 0;
    rpc.tools = { initializeAndValidate: async () => { initialized++; ready = true; } };
    rpc.metadata.getContextAttribution = async () => ({ contextAttribution: ready ? {
        totalTokens: 160386, limit: 272000, bufferTokens: 13600,
        categories: { systemPrompt: 6477, customInstructions: 414, systemTools: 7016, mcpTools: 0, messages: 4686 }
    } : null });
    // The runtime drops its built system prompt and tools whenever the mode or model changes.
    const setMode = rpc.mode.set;
    rpc.mode.set = async options => { ready = false; return setMode(options); };
    const setModel = session.setModel;
    session.setModel = async (...args) => { ready = false; return setModel(...args); };

    assert.equal((await hub.sessionInfo(sessionId)).context.used, 160386);
    await hub.configure(sessionId, { mode: 'interactive' });
    assert.equal((await hub.sessionInfo(sessionId)).context.used, 160386);
    await hub.configure(sessionId, { model: 'auto', effort: null });
    assert.equal((await hub.sessionInfo(sessionId)).context.used, 160386);
    assert.equal(initialized, 3);
});

test('session info shows the account plan and quota, refreshing once to learn the reset date', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const { rpc } = client.sessions.get(sessionId);
    const snapshot = { isUnlimitedEntitlement: false, remainingPercentage: 90.8, usedRequests: 92519.7, entitlementRequests: 1000000, tokenBasedBilling: true };
    let refreshes = 0;
    rpc.quota = {
        get: async () => ({ planTier: 'enterprise', isTbbUser: true, snapshots: { premium_interactions: snapshot } }),
        refresh: async () => {
            refreshes++;
            return { planTier: 'enterprise', isTbbUser: true, snapshots: { premium_interactions: { ...snapshot, remainingPercentage: 90.7, resetDateEpochMs: 1796083200000 } } };
        }
    };
    const expected = { plan: 'Copilot Enterprise', quota: { unit: 'credits', unlimited: false, usedPercent: 100 - 90.7, used: 92519.7, entitlement: 1000000, resetAt: 1796083200000 } };
    assert.deepEqual((await hub.sessionInfo(sessionId)).account, expected);
    assert.deepEqual((await hub.sessionInfo(sessionId)).account, { ...expected, quota: { ...expected.quota, usedPercent: 100 - 90.8, resetAt: null } });
    assert.equal(refreshes, 1);

    rpc.quota.get = async () => ({ planTier: 'unknown', snapshots: {} });
    assert.deepEqual((await hub.sessionInfo(sessionId)).account, { plan: null, quota: null });
});

test('session usage, compaction, and truncation notifications invalidate live metrics without replaying payloads', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    const observed = [];
    const unsubscribe = await hub.subscribe(sessionId, event => observed.push(event));
    session.emit('session.usage_info', { currentTokens: 12000 });
    session.emit('session.usage_info', { currentTokens: 4000 }, { agentId: 'delegated' });
    session.emit('session.compaction_complete', { success: true, summaryContent: 'Private summary' });
    session.emit('session.truncation', { tokensRemovedDuringTruncation: 8000 });
    unsubscribe();
    assert.deepEqual(observed.slice(1).map(({ type, data }) => ({ type, data })), [
        { type: 'session.usage_info', data: {} }, { type: 'session.compaction_complete', data: {} },
        { type: 'session.truncation', data: {} }
    ]);
    const reopened = [];
    const stop = await hub.subscribe(sessionId, event => reopened.push(event));
    assert.deepEqual(reopened[0].data.events, []);
    stop();
});

test('manual compaction rejects active or overlapping work and reports the SDK outcome', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    const busy = { code: 'SESSION_BUSY' };
    session.emit('assistant.turn_start');
    await assert.rejects(hub.compact(sessionId), busy);
    session.emit('session.idle');
    session.emit('permission.requested', { requestId: 'p1', permissionRequest: { kind: 'read' } });
    await assert.rejects(hub.compact(sessionId), busy);
    session.emit('permission.completed', { requestId: 'p1' });
    session.rpc.metadata.isProcessing = async () => ({ processing: true });
    await assert.rejects(hub.compact(sessionId), busy);
    session.rpc.metadata.isProcessing = async () => ({ processing: false });

    const sending = Promise.withResolvers();
    session.send = () => sending.promise;
    const delivery = hub.send(sessionId, { prompt: 'Queued message' });
    await assert.rejects(hub.compact(sessionId), busy);
    sending.resolve('queued');
    await delivery;

    const reused = hub.start({ settings, prompt: 'Continue the workflow', reuse: true, previousSessionId: sessionId });
    await assert.rejects(hub.restartConversation(sessionId, assert.fail, assert.fail), busy);
    await assert.rejects(hub.compact(sessionId), busy);
    assert.equal((await reused).sessionId, sessionId);

    const compacting = Promise.withResolvers();
    session.rpc.history.compact = options => {
        assert.deepEqual(options, { trigger: 'manual' });
        return compacting.promise;
    };
    const compact = hub.compact(sessionId);
    await assert.rejects(hub.compact(sessionId), busy);
    await assert.rejects(hub.send(sessionId, { prompt: 'Wait' }), busy);
    compacting.resolve({ success: true, tokensRemoved: 4200, summaryContent: 'Private summary' });
    assert.deepEqual(await compact, { tokensRemoved: 4200 });

    session.rpc.history.compact = async () => ({ success: false, tokensRemoved: 0 });
    await assert.rejects(hub.compact(sessionId), { code: 'COMPACTION_FAILED' });
});

test('delegated thinking and messages stream with attribution and replay as finalized entries', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    assert.equal(session.config.reasoningSummary, 'detailed');
    assert.equal(session.config.includeSubAgentStreamingEvents, true);

    const live = [];
    t.after(await hub.subscribe(sessionId, event => live.push(event)));
    const agent = { agentId: 'reviewer' };
    session.emit('assistant.reasoning_delta', { reasoningId: 'r1', deltaContent: 'Checking' }, agent);
    session.emit('assistant.reasoning', { reasoningId: 'r1', content: 'Checking coverage for edits.' }, agent);
    session.emit('assistant.message_delta', { messageId: 'm1', deltaContent: 'Review' }, agent);
    session.emit('assistant.message', { messageId: 'm1', content: 'Review complete.' }, agent);
    assert.deepEqual(live.slice(1).map(event => [event.type, event.agentId]), [
        ['assistant.reasoning_delta', 'reviewer'], ['assistant.reasoning', 'reviewer'],
        ['assistant.message_delta', 'reviewer'], ['assistant.message', 'reviewer']
    ]);

    const replay = [];
    t.after(await hub.subscribe(sessionId, event => replay.push(event)));
    assert.deepEqual(replay[0].data.events.map(event => [event.agentId, event.data.content]), [
        ['reviewer', 'Checking coverage for edits.'], ['reviewer', 'Review complete.']
    ]);
});

test('chat replay keeps finalized and lifecycle events, not live-only or unsupported events', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    const live = [];
    t.after(await hub.subscribe(sessionId, event => live.push(event)));
    session.emit('assistant.turn_start', {});
    session.emit('assistant.intent', { intent: 'Checking' });
    session.emit('assistant.message_delta', { messageId: 'narration', deltaContent: 'Found', phase: 'commentary' });
    session.emit('assistant.message', { messageId: 'narration', content: 'Found the file.', phase: 'commentary' });
    session.emit('assistant.message', { messageId: 'reply', content: 'Done.', phase: 'final' });
    session.emit('session.warning', { message: 'Main warning.' });
    session.emit('session.warning', { message: 'Delegated warning.' }, { agentId: 'worker' });
    session.emit('subagent.started', { toolCallId: 'worker-call' }, { agentId: 'worker' });
    session.emit('subagent.unrecognized', {}, { agentId: 'worker' });
    session.emit('assistant.turn_end', { parentToolCallId: 'worker-call' });
    session.emit('assistant.turn_end', {});

    assert.deepEqual(live.slice(1).map(event => event.type), [
        'assistant.turn_start', 'assistant.intent', 'assistant.message_delta', 'assistant.message',
        'assistant.message', 'session.warning', 'subagent.started', 'assistant.turn_end'
    ]);
    assert.equal(live.find(event => event.type === 'assistant.intent')?.data.intent, 'Checking');
    assert.equal(live.find(event => event.type === 'assistant.message_delta')?.data.delta, 'Found');
    const replay = [];
    t.after(await hub.subscribe(sessionId, event => replay.push(event)));
    assert.deepEqual(replay[0].data.events.map(event => [event.type, event.data.content]), [
        ['assistant.turn_start', undefined],
        ['assistant.message', 'Found the file.'],
        ['assistant.message', 'Done.'],
        ['session.warning', undefined],
        ['subagent.started', undefined],
        ['assistant.turn_end', undefined]
    ]);
});

test('subscribers get a replayable snapshot and answer permissions, questions, and plans', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    session.emit('assistant.message', { messageId: 'm1', content: 'Hello' });
    session.emit('model.call_start', {});
    session.emit('permission.requested', { requestId: 'p1', permissionRequest: { kind: 'shell', fullCommandText: 'npm test', intention: 'Run tests', canOfferSessionApproval: true } });

    const received = [];
    const unsubscribe = await hub.subscribe(sessionId, event => received.push(event));
    t.after(unsubscribe);
    const [snapshot] = received;
    assert.equal(snapshot.type, 'workbench.snapshot');
    assert.deepEqual(snapshot.data.events.map(event => event.type), ['assistant.message', 'permission.requested']);
    assert.deepEqual(snapshot.data.pending.map(item => [item.kind, item.requestId, item.detail]), [['permission', 'p1', 'npm test']]);

    await hub.respond(sessionId, { kind: 'permission', requestId: 'p1', decision: 'session' });
    assert.deepEqual(session.calls.at(-1), ['permission', { requestId: 'p1', result: { kind: 'approve-for-session' }, decisionContext: humanDecision }]);

    const question = { question: 'Which file?', choices: ['a.cs', 'b.cs'], requestId: 'q1' };
    session.emit('user_input.requested', { ...question, toolCallId: 'ask1' });
    assert.deepEqual(received.at(-1).data, { requestId: 'q1', toolCallId: 'ask1' });
    const answer = session.config.onUserInputRequest(question, { sessionId });
    assert.equal(received.at(-1).type, 'workbench.input');
    await assert.rejects(hub.respond(sessionId, { kind: 'plan', requestId: 'q1', approved: true }), { code: 'NOT_FOUND' });
    await hub.respond(sessionId, { kind: 'input', requestId: 'q1', answer: 'b.cs' });
    assert.deepEqual(await answer, { answer: 'b.cs', wasFreeform: false });
    assert.deepEqual(received.at(-1).data, { requestId: 'q1', kind: 'input', answer: 'b.cs' });
    const replay = [];
    t.after(await hub.subscribe(sessionId, event => replay.push(event)));
    assert.deepEqual(replay[0].data.events.find(item => item.type === 'user_input.requested')?.data, { requestId: 'q1', toolCallId: 'ask1' });

    const plan = session.config.onExitPlanModeRequest({ summary: 'Plan', actions: ['autopilot', 'interactive'], recommendedAction: 'autopilot', requestId: 'x1' }, { sessionId });
    await assert.rejects(hub.respond(sessionId, { kind: 'plan', requestId: 'x1', approved: true, selectedAction: 'other' }), { code: 'INVALID_INPUT' });
    await hub.respond(sessionId, { kind: 'plan', requestId: 'x1', approved: true, selectedAction: 'autopilot', feedback: 'Go' });
    assert.deepEqual(await plan, { approved: true, selectedAction: 'autopilot', feedback: 'Go' });
    assert.deepEqual(received.at(-1).data, { requestId: 'x1', kind: 'plan', approved: true, selectedAction: 'autopilot' });
});

test('delegated requests are routed to the owning chat without replaying permission history', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    const received = [];
    t.after(await hub.subscribe(sessionId, event => received.push(event)));
    session.emit('permission.requested', { requestId: 'delegated-read', permissionRequest: { kind: 'read', path: 'example.md' } }, { agentId: 'worker' });
    assert.equal(received.at(-1).type, 'permission.requested');
    assert.equal(received.at(-1).data.delegated, true);
    assert.equal(hub.activity()[sessionId].status, 'waiting');
    await hub.respond(sessionId, { kind: 'permission', requestId: 'delegated-read', decision: 'once' });
    assert.equal(session.calls.at(-1)[1].requestId, 'delegated-read');
    session.emit('permission.completed', { requestId: 'delegated-read', result: { kind: 'approved' } }, { agentId: 'worker' });
    assert.equal(received.at(-1).type, 'permission.completed');
    assert.equal(hub.activity()[sessionId].status, 'idle');
    session.emit('user_input.requested', { requestId: 'delegated-question', toolCallId: 'ask-call' }, { agentId: 'worker' });
    assert.equal(received.at(-1).type, 'user_input.requested');
    assert.equal(received.at(-1).data.delegated, true);
    const reopened = [];
    t.after(await hub.subscribe(sessionId, event => reopened.push(event)));
    assert.ok(!reopened[0].data.events.some(event => event.type === 'permission.requested'));
});

test('Standard Stop dismisses pending questions and plans without accepting a late answer', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    const events = [];
    t.after(await hub.subscribe(sessionId, event => events.push(event)));
    const question = session.config.onUserInputRequest({ question: 'Which file?', choices: ['a.cs'], requestId: 'q1' }, { sessionId });
    const plan = session.config.onExitPlanModeRequest({ summary: 'Plan', actions: [], requestId: 'p1' }, { sessionId });

    await hub.abort(sessionId);
    session.emit('abort');
    assert.deepEqual(events.filter(event => event.type === 'workbench.resolved').map(event => event.data),
        [{ kind: 'input', requestId: 'q1', dismissed: true }, { kind: 'plan', requestId: 'p1', dismissed: true }]);
    await assert.rejects(hub.respond(sessionId, { kind: 'input', requestId: 'q1', answer: 'a.cs' }), { code: 'NOT_FOUND' });
    await assert.rejects(hub.respond(sessionId, { kind: 'plan', requestId: 'p1', approved: true }), { code: 'NOT_FOUND' });
    assert.deepEqual(await question, { answer: 'The user closed this session.', wasFreeform: true });
    assert.deepEqual(await plan, { approved: false });
});

test('a stopped turn survives the trailing idle event and clears when another turn starts', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    const received = [];
    t.after(await hub.subscribe(sessionId, event => received.push(event)));
    session.emit('assistant.turn_start');
    assert.equal(hub.activity()[sessionId].status, 'busy');
    assert.equal(received.at(-1).data.resumed, undefined);
    await hub.abort(sessionId);
    assert.deepEqual(session.calls.at(-1), ['abort']);
    session.emit('abort');
    assert.equal(hub.activity()[sessionId].status, 'stopped');
    session.emit('session.idle');
    assert.equal(hub.activity()[sessionId].status, 'stopped');
    assert.equal(hub.busyCount(), 0);
    session.emit('assistant.turn_start');
    assert.equal(hub.activity()[sessionId].status, 'busy');
    assert.equal(received.at(-1).data.resumed, true);
    session.emit('session.idle');
    assert.equal(hub.activity()[sessionId].status, 'idle');
    session.emit('assistant.turn_start');
    assert.equal(received.at(-1).data.resumed, undefined);
});

test('reconnect restores a recorded stop, not an interrupted or subsequent turn', async t => {
    const { hub, client } = await hubFixture(t);
    const histories = {
        stopped: ['assistant.turn_start', 'abort', 'assistant.turn_end', 'session.idle'],
        continued: ['assistant.turn_start', 'abort', 'assistant.turn_start', 'assistant.turn_end'],
        interrupted: ['assistant.turn_start']
    };
    client.resumeSession = async (sessionId, config) => {
        const session = await client.createSession({ ...config, sessionId });
        session.getEvents = async () => histories[sessionId].map(type => ({ type, data: {} }));
        return session;
    };
    for (const [id, status] of Object.entries({ stopped: 'stopped', continued: 'idle', interrupted: 'idle' })) {
        const events = [];
        t.after(await hub.subscribe(id, event => events.push(event)));
        assert.equal(events[0].data.status, status);
        assert.equal(hub.activity()[id].status, status);
        assert.deepEqual(events[0].data.events.filter(event => event.data.resumed).map(event => event.type),
            id === 'continued' ? ['assistant.turn_start'] : []);
    }
});

test('concurrent subscribers receive the same complete history after a session attaches', async t => {
    const { hub, client } = await hubFixture(t);
    const loading = Promise.withResolvers();
    const history = Promise.withResolvers();
    const message = (id, content = id) => ({ id, type: 'assistant.message', data: { messageId: id, content } });
    client.resumeSession = async (sessionId, config) => {
        const session = await client.createSession({ ...config, sessionId });
        session.getEvents = () => {
            loading.resolve(config.onEvent);
            return history.promise;
        };
        return session;
    };
    const subscribe = async () => {
        const events = [];
        t.after(await hub.subscribe('replaying', event => events.push(event)));
        return events;
    };
    const first = subscribe();
    const emit = await loading.promise;
    const second = subscribe();
    await Promise.resolve();
    emit(message('overlap', 'from stream'));
    emit(message('live'));
    history.resolve([message('saved'), message('overlap', 'from history')]);
    for (const events of [await first, await second, await subscribe()]) {
        assert.deepEqual(events.map(event => event.type), ['workbench.snapshot']);
        assert.deepEqual(events[0].data.events.map(event => [event.id, event.data.content]), [
            ['saved', 'saved'], ['overlap', 'from history'], ['live', 'live']
        ]);
    }
});

test('attach uses saved turn order without losing a live start that has not settled', async t => {
    const { hub, client } = await hubFixture(t);
    const start = { id: 'start', type: 'assistant.turn_start', data: {} };
    const end = { id: 'end', type: 'assistant.turn_end', data: {} };
    const idle = { id: 'idle', type: 'session.idle', data: {} };
    const cases = {
        settled: { history: [start, idle], status: 'idle' },
        ended: { history: [start, end], status: 'idle' },
        active: { history: [start], status: 'busy' },
        'new-turn': { history: [start, idle], status: 'busy', extra: { ...start, id: 'next' } }
    };
    client.resumeSession = async (sessionId, config) => {
        const session = await client.createSession({ ...config, sessionId });
        const fixture = cases[sessionId];
        session.getEvents = async () => {
            config.onEvent(start);
            if (fixture.extra) config.onEvent(fixture.extra);
            return fixture.history;
        };
        return session;
    };
    for (const [id, { history, status, extra }] of Object.entries(cases)) {
        const subscribe = async () => {
            const snapshots = [];
            t.after(await hub.subscribe(id, event => snapshots.push(event)));
            return snapshots[0].data;
        };
        for (const snapshot of await Promise.all([subscribe(), subscribe()])) {
            assert.deepEqual(snapshot.events.map(event => event.id), [...history, ...(extra ? [extra] : [])].map(event => event.id), id);
            assert.equal(snapshot.status, status, id);
        }
    }
});

test('resuming a session restores only permission prompts the SDK reports as pending', async t => {
    const { hub, client } = await hubFixture(t);
    client.resumeSession = async (sessionId, config) => {
        const session = await client.createSession({ ...config, sessionId });
        session.getEvents = async () => ['still-pending', 'historical'].map(requestId => ({
            type: 'permission.requested', agentId: 'worker',
            data: { requestId, permissionRequest: { kind: 'read', path: `${requestId}.md` } }
        }));
        session.rpc.permissions.pendingRequests = async () => ({ items: [{ requestId: 'still-pending' }] });
        return session;
    };
    const received = [];
    t.after(await hub.subscribe('historical-session', event => received.push(event)));
    const { events, pending } = received[0].data;
    assert.deepEqual(events, []);
    assert.deepEqual(pending.map(item => item.requestId), ['still-pending']);
    assert.equal(pending[0].delegated, true);
    await assert.rejects(hub.respond('historical-session', { kind: 'permission', requestId: 'historical', decision: 'once' }), { code: 'NOT_FOUND' });
    const session = client.sessions.get('historical-session');
    session.rpc.permissions.handlePendingPermissionRequest = async () => ({ success: false });
    await assert.rejects(hub.respond('historical-session', { kind: 'permission', requestId: 'still-pending', decision: 'once' }), { code: 'NOT_FOUND' });
});

test('reconnect distinguishes delegated work cancelled at shutdown from a completed turn', async t => {
    const { hub, client } = await hubFixture(t);
    const event = (type, data = {}, agentId) => ({ type, data, agentId });
    const start = event('assistant.turn_start');
    const end = event('assistant.turn_end');
    const cancelled = event('subagent.completed', { toolCallId: 'delegated-work', cancelled: true }, 'worker');
    const shutdown = event('session.shutdown', { shutdownType: 'routine' });
    const histories = {
        stopped: [start, end, cancelled, shutdown],
        completed: [start, cancelled, end, shutdown],
        continued: [start, end, cancelled, shutdown, start, end],
        withoutShutdown: [start, end, cancelled],
        idle: [start, end, shutdown]
    };
    client.resumeSession = async (sessionId, config) => {
        const session = await client.createSession({ ...config, sessionId });
        session.getEvents = async () => histories[sessionId];
        return session;
    };
    for (const id of Object.keys(histories)) {
        const received = [];
        t.after(await hub.subscribe(id, event => received.push(event)));
        assert.equal(received[0].data.status, id === 'stopped' ? 'stopped' : 'idle', id);
        const resumedTurns = received[0].data.events.filter(event => event.data.resumed);
        assert.equal(resumedTurns.length, id === 'continued' ? 1 : 0, id);
    }
});

test('dashboard reads stopped history without attaching and switches to live status after reopening', async t => {
    const history = (...types) => types.map(type => ({ type, data: {} }));
    const stopped = history('assistant.turn_start', 'abort', 'session.idle');
    const cancelled = [
        ...history('assistant.turn_start', 'assistant.turn_end'),
        { type: 'subagent.completed', agentId: 'worker', data: { cancelled: true } },
        ...history('session.shutdown')
    ];
    const histories = { stopped, cancelled, completed: [...stopped, ...history('assistant.turn_start', 'assistant.turn_end')] };
    const { hub, client } = await hubFixture(t, { readSavedHistory: async id => histories[id] });
    client.resumeSession = async (id, config) => {
        const session = await client.createSession({ ...config, sessionId: id });
        session.getEvents = async () => histories[id];
        return session;
    };
    assert.deepEqual(await hub.activityFor('stopped'), { status: 'stopped', summary: null });
    assert.deepEqual(await hub.activityFor('cancelled'), { status: 'stopped', summary: null });
    assert.equal(await hub.activityFor('completed'), null);
    assert.equal(client.sessions.size, 0);
    t.after(await hub.subscribe('stopped', () => {}));
    client.sessions.get('stopped').emit('assistant.turn_start');
    assert.equal((await hub.activityFor('stopped')).status, 'busy');
});

test('resumed history restores an answered question from its own tool call', async t => {
    const { hub, client } = await hubFixture(t);
    const args = { question: 'Choose a color?', choices: ['Pink', 'Gold'] };
    const start = toolCallId => ({ type: 'tool.execution_start', data: { toolCallId, toolName: 'ask_user', arguments: args } });
    const end = (toolCallId, content) => ({ type: 'tool.execution_complete', data: { toolCallId, success: true, result: { content } } });
    client.resumeSession = async (sessionId, config) => {
        const session = await client.createSession({ ...config, sessionId });
        session.getEvents = async () => [start('answered'), start('unrelated'), end('answered', 'User selected: Gold'), end('unrelated', 'No selection')];
        return session;
    };
    const received = [];
    t.after(await hub.subscribe('historical-session', event => received.push(event)));
    const { events, pending } = received[0].data;
    assert.deepEqual(events.filter(event => event.type === 'workbench.input_history').map(event => event.data), [
        { requestId: 'history:answered', toolCallId: 'answered', ...args, allowFreeform: true, answer: 'Gold' }
    ]);
    assert.ok(events.some(event => event.type === 'tool.execution_complete' && event.data.toolCallId === 'unrelated'));
    assert.deepEqual(pending, []);
});

test('assisted permissions auto-approve judged-safe requests and prompt for the rest', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings: { ...settings, permissionMode: 'assisted' }, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    assert.equal(session.config.permissionMode, 'assisted');
    session.emit('permission.requested', { requestId: 'safe', permissionRequest: { kind: 'shell', fullCommandText: 'ls', assistedApproval: { recommendation: 'approve' } } });
    session.emit('permission.requested', { requestId: 'risky', permissionRequest: { kind: 'shell', fullCommandText: 'rm -rf build', assistedApproval: { recommendation: 'requireApproval', reason: 'Deletes files' } } });
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(session.calls.filter(call => call[0] === 'permission'), [['permission', {
        requestId: 'safe', result: { kind: 'approve-once' },
        decisionContext: { outcome: 'auto_approved', source: 'assisted_approval', surface: 'sdk', responseCapability: 'interactive' }
    }]]);
    const received = [];
    t.after(await hub.subscribe(sessionId, event => received.push(event)));
    assert.deepEqual(received[0].data.pending.map(item => [item.requestId, item.assisted]), [['risky', { recommendation: 'requireApproval', reason: 'Deletes files' }]]);
});

test('a failed assisted approval falls back to a pending permission card unless the request already completed', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings: { ...settings, permissionMode: 'assisted' }, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    const failures = [];
    session.rpc.permissions.handlePendingPermissionRequest = () => new Promise((resolve, reject) => failures.push(reject));
    const safe = { kind: 'shell', fullCommandText: 'ls', assistedApproval: { recommendation: 'approve' } };
    session.emit('permission.requested', { requestId: 'failed', permissionRequest: safe });
    session.emit('permission.requested', { requestId: 'finished', permissionRequest: safe });
    session.emit('permission.completed', { requestId: 'finished', result: { kind: 'approved' } });
    failures.forEach(reject => reject(new Error('rpc down')));
    await new Promise(resolve => setImmediate(resolve));

    const received = [];
    t.after(await hub.subscribe(sessionId, event => received.push(event)));
    assert.deepEqual(received[0].data.pending.map(item => [item.requestId, item.assisted]), [['failed', { recommendation: 'error', reason: 'Automatic approval failed.' }]]);
});

test('configure applies only changed settings to the live session', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    session.calls.length = 0;
    const result = await hub.configure(sessionId, { permissionMode: 'allow-all', model: 'auto', effort: null, agent: null });
    assert.deepEqual(session.calls, [['deselect'], ['permissions', { mode: 'allow-all' }], ['setModel', 'auto', { reasoningSummary: 'detailed', reasoningEffort: null }]]);
    assert.deepEqual(result.settings, { agent: null, mode: 'plan', permissionMode: 'allow-all', model: 'auto', effort: null, contextTier: null });
});

test('switching back to Standard clears an existing effort override on the same model', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings: { ...settings, effort: 'low' }, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    let runtimeEffort = session.config.reasoningEffort;
    session.setModel = async (_model, options) => {
        if (options.reasoningEffort !== undefined) runtimeEffort = options.reasoningEffort;
    };

    const result = await hub.configure(sessionId, { effort: null });
    assert.equal(result.settings.effort, null);
    assert.equal(runtimeEffort, null, 'Omitting the field keeps the old override in Copilot');
});

test('context sizes and prices follow the model tier for new and existing sessions', async t => {
    const { hub, client, saved } = await hubFixture(t);
    const listModels = client.listModels;
    client.listModels = async () => (await listModels()).map(model => model.id !== 'smart' ? model : {
        ...model, billing: { tokenPrices: { batchSize: 1_000_000, maxPromptTokens: 272_000, inputPrice: 200,
            longContext: { maxPromptTokens: 1_050_000, inputPrice: 400 } } }
    });
    client.rpc.models.listTokenPriceUnits = async () => ({ units: [{ modelId: 'smart', unit: 'ai_credits' }] });
    const model = (await hub.catalog()).models.find(model => model.id === 'smart');
    assert.deepEqual(model.contextSizes, { default: 272_000, long_context: 1_050_000 });
    assert.deepEqual(model.longContextPricing, { batchSize: 1_000_000, credits: { input: 400 } });
    const { sessionId } = await hub.start({ settings: { ...settings, contextTier: 'long_context' }, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    assert.equal(session.config.contextTier, 'long_context');
    let response = { status: 'confirmation_required' };
    session.rpc.model = { switchTo: async options => { session.calls.push(['switchTo', options]); return response; } };
    await assert.rejects(hub.configure(sessionId, { contextTier: 'default' }), /Compact the conversation/);
    assert.equal(saved.at(-1).contextTier, 'long_context');
    response = { modelId: 'smart' };
    const updated = await hub.configure(sessionId, { contextTier: 'default' });
    assert.deepEqual(session.calls.at(-1), ['switchTo', { modelId: 'smart', reasoningSummary: 'detailed',
        reasoningEffort: 'high', contextTier: 'default', runCompactionPreflight: true }]);
    assert.equal(updated.settings.contextTier, 'default');
    assert.equal(saved.at(-1).contextTier, 'default');
    await assert.rejects(hub.configure(sessionId, { model: 'auto', effort: null, contextTier: 'long_context' }), /does not support that context size/);
    assert.equal((await hub.configure(sessionId, { model: 'auto', effort: null })).settings.contextTier, null);
});

test('activity reports what the main agent last did and whether it waits on the user', async t => {
    const { hub, client } = await hubFixture(t);
    const { sessionId } = await hub.start({ settings, prompt: 'Go' });
    const session = client.sessions.get(sessionId);
    session.emit('assistant.turn_start', {});
    session.emit('assistant.intent', { intent: 'Exploring the undo button' });
    assert.deepEqual(hub.activity()[sessionId], { status: 'busy', summary: 'Exploring the undo button' });
    session.emit('tool.execution_start', { toolCallId: 't1', toolName: 'view', arguments: { path: '/repo/Assets/Undo/UndoButton.cs' } });
    assert.equal(hub.activity()[sessionId].summary, 'Reading UndoButton.cs');
    session.emit('tool.execution_start', { toolCallId: 't2', toolName: 'bash', arguments: { command: 'rm -rf /' }, parentToolCallId: 't1' });
    session.emit('tool.execution_start', { toolCallId: 't3', toolName: 'grep', arguments: {} }, { agentId: 'sub-1' });
    assert.equal(hub.activity()[sessionId].summary, 'Reading UndoButton.cs', 'subagent work does not replace the main agent summary');
    session.emit('assistant.message', { messageId: 'm1', content: '## Decisions\n- Sparkle: **Gold**' });
    assert.equal(hub.activity()[sessionId].summary, 'Decisions');
    session.config.onUserInputRequest({ question: 'Which colour?', choices: ['Gold'], requestId: 'q1' }, { sessionId });
    assert.deepEqual(hub.activity()[sessionId], { status: 'waiting', summary: 'Asks: Which colour?' });
    await hub.respond(sessionId, { kind: 'input', requestId: 'q1', answer: 'Gold' });
    session.emit('session.idle', {});
    assert.equal(hub.activity()[sessionId].status, 'idle');
    await hub.release(sessionId);
    assert.equal(hub.activity()[sessionId], undefined);
});

test('event normalization keeps chat-relevant events and bounds tool output', () => {
    assert.equal(normalizeEvent({ type: 'model.call_start', data: {} }), null);
    const tool = normalizeEvent({ type: 'tool.execution_complete', data: { toolCallId: 't', success: true, result: { content: 'x'.repeat(9000) } } });
    assert.ok(tool.data.result.length <= 4001);
    const started = normalizeEvent({ type: 'tool.execution_start', data: { toolCallId: 't', toolName: 'bash', arguments: { command: 'ls' } } });
    assert.equal(started.data.summary, 'ls');
    assert.equal(normalizeEvent({ type: 'subagent.started', agentId: 'a', data: { toolCallId: 't', agentName: 'explore', agentDisplayName: 'Explore' } }).data.displayName, 'Explore');
});

test('permission events retain explicit tool-call links for transcript placement', () => {
    const request = permissionRequest => normalizeEvent({
        type: 'permission.requested', data: { requestId: 'p', permissionRequest }
    }).data;
    const completion = data => normalizeEvent({
        type: 'permission.completed', data: { requestId: 'p', result: { kind: 'approved' }, ...data }
    }).data;
    assert.equal(request({ kind: 'write', fileName: 'example.md', toolCallId: 'patch' }).toolCallId, 'patch');
    assert.equal(completion({ toolCallId: 'patch' }).toolCallId, 'patch');
    assert.equal('toolCallId' in request({ kind: 'write', fileName: 'example.md' }), false);
    assert.equal('toolCallId' in completion({}), false);
});

test('delegated tool summaries describe the assignment without runtime labels', () => {
    const summary = args => normalizeEvent({
        type: 'tool.execution_start', data: { toolName: 'task', toolCallId: 'delegation', arguments: args }
    }).data.summary;
    assert.equal(summary({ agent_type: 'general-purpose', description: 'Fix findings', prompt: 'Long instructions' }), 'Fix findings');
    assert.equal(summary({ agent_type: 'any-future-type', name: 'Runtime name', prompt: 'Compare results' }), 'Compare results');
    assert.equal(summary({ agent_type: 'explore', name: 'Runtime name' }), '');
});

test('subagent dispatches identify a ticket only through an explicit tracker reference', () => {
    const source = '.scratch/example/issues/04-example.md';
    const normalize = prompt => normalizeEvent({
        type: 'tool.execution_start',
        data: { toolName: 'task', toolCallId: 'delegation', arguments: { description: 'Implement a ticket', prompt } }
    }).data.ticketSource;
    assert.equal(normalize(`${'Context '.repeat(60)}\r\nTicket: ${source}\r\nVerify the result.`), source);
    assert.equal(normalize(`Read ${source} before starting.`), undefined);
});

test('PowerShell output reads identify the originating command across replay and live events', () => {
    const normalizeLive = eventNormalizer();
    const normalizeSaved = replayNormalizer(undefined, normalizeLive);
    const start = (normalize, toolName, toolCallId, args, agentId) => normalize({
        type: 'tool.execution_start', agentId, data: { toolName, toolCallId, arguments: args }
    }).data;
    start(normalizeSaved, 'powershell', 'command-one', { command: 'Get-ChildItem\r\nGet-Date' });
    assert.equal(normalizeSaved({ type: 'tool.execution_complete', data: { toolCallId: 'command-one', success: true,
        result: { content: 'Command is still running.', structuredContent: { shellId: 'session-one' } }
    } }).data.shellCommand, true);
    start(normalizeLive, 'powershell', 'command-two', { command: 'Get-Location\nGet-Date', shellId: 'session-two' });
    start(normalizeLive, 'powershell', 'command-delegated', { command: 'Get-Date', shellId: 'session-one' }, 'child');
    const read = (id, shellId, agentId) => {
        const { summary, shellCommandCallId } = start(normalizeLive, 'read_powershell', id, { shellId }, agentId);
        return [summary, shellCommandCallId];
    };
    assert.deepEqual(read('read-one', 'session-one'), ['Get-ChildItem', 'command-one']);
    assert.deepEqual(read('read-two', 'session-two'), ['Get-Location', 'command-two']);
    assert.deepEqual(read('read-child', 'session-one', 'child'), ['Get-Date', 'command-delegated']);
    assert.deepEqual(read('unknown', 'unknown-session'), ['', undefined]);
    start(normalizeLive, 'powershell', 'newer', { command: 'Get-Item', shellId: 'session-two' });
    normalizeSaved({ type: 'tool.execution_complete', data: { toolCallId: 'command-two', success: true,
        result: { structuredContent: { shellId: 'session-two' } }
    } });
    assert.deepEqual(read('read-after-late-result', 'session-two'), ['Get-Item', 'newer']);
});

test('subagent communication summaries retain the target and distinguish reads from writes', () => {
    const normalize = (toolName, args) => normalizeEvent({
        type: 'tool.execution_start',
        data: { toolCallId: 'message-call', toolName, arguments: args }
    }).data;
    const read = normalize('read_agent', { agent_id: 'target', since_turn: 1 });
    assert.equal(read.title, 'Reading from subagent');
    assert.equal(read.targetAgentId, 'target');
    assert.equal(read.summary, '');
    const write = normalize('write_agent', { agent_id: 'target', message: 'Please continue.' });
    assert.equal(write.title, 'Writing to subagent');
    assert.equal(write.targetAgentId, 'target');
    assert.equal(write.summary, 'Please continue.');
});

test('a resumed subagent read result carries its explicit idle status into live and replayed transcript events', () => {
    for (const normalize of [eventNormalizer(), replayNormalizer()]) {
        const read = (detailedContent, success = true) => {
            normalize({ type: 'tool.execution_start', timestamp: '2026-12-09T11:33:40.993Z', data: {
                toolCallId: 'read', toolName: 'read_agent', arguments: { agent_id: 'agent-a' }
            } });
            return normalize({ type: 'tool.execution_complete', timestamp: '2026-12-09T11:33:45.276Z', data: {
                toolCallId: 'read', success, result: { detailedContent }
            } }).data.agentStatus;
        };
        for (const status of ['idle', 'completed', 'failed']) {
            assert.deepEqual(read(`<agent agent-a ${status}>`), { agentId: 'agent-a', status,
                requestedAt: '2026-12-09T11:33:40.993Z' });
        }
        assert.equal(read('<agent agent-a running>'), undefined);
        assert.equal(read('<agent agent-b idle>'), undefined);
        assert.equal(read('<agent agent-a idle>', false), undefined);
    }
});

test('subagent chat retains scoped prompts, summaries, bounded replies, and tool results', () => {
    const prompt = normalizeEvent({ type: 'user.message', agentId: 'sub', data: { content: 'Check the patch' } });
    assert.equal(prompt.agentId, 'sub');
    assert.equal(prompt.data.content, 'Check the patch');
    const delta = normalizeEvent({ type: 'assistant.message_delta', data: {
        parentToolCallId: 'task', messageId: 'reply', deltaContent: 'Reviewing'
    } });
    assert.deepEqual(delta.data, { parentToolCallId: 'task', messageId: 'reply', delta: 'Reviewing' });
    const reply = normalizeEvent({ type: 'assistant.message', agentId: 'sub', data: {
        messageId: 'reply', content: 'x'.repeat(9000), reasoningText: 'Reviewing the tests', apiCallId: 'call'
    } });
    assert.equal(reply.agentId, 'sub');
    assert.equal(reply.data.messageId, 'reply');
    assert.ok(reply.data.content.length <= 4001);
    assert.equal(reply.data.reasoningText, 'Reviewing the tests');
    assert.equal(reply.data.apiCallId, 'call');
    const tool = normalizeEvent({ type: 'tool.execution_complete', agentId: 'sub', data: {
        parentToolCallId: 'task', toolCallId: 'read', success: true, result: { content: 'file contents' }
    } });
    assert.equal(tool.agentId, 'sub');
    assert.equal(tool.data.parentToolCallId, 'task');
    assert.equal(tool.data.toolCallId, 'read');
    assert.equal(tool.data.result, 'file contents');
});

async function boardFixture(t, send) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'workbench-sessions-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const released = [];
    const board = createWorkbench(path.join(directory, 'state.json'), send, { release: async id => released.push(id) });
    await board.initialize();
    const state = await board.createWork({ revision: 0, workflow: 'feature', title: 'Chat', context: '' });
    return { board, released, state };
}

test('steps record their session, pass the session choice and note, and release the session on confirm', async t => {
    const sent = [];
    const { board, released, state } = await boardFixture(t, async input => {
        sent.push(input);
        return { messageId: 'm', sessionId: 'session-a' };
    });
    const work = state.items[0];
    const step = current => ({ revision: current.revision, workId: work.id, stepId: current.items[0].currentStepId });
    await assert.rejects(board.startStep({ ...step(state), session: 'continue' }), { code: 'INVALID_INPUT' });
    let next = await board.startStep({ ...step(state), session: 'new', settings: { mode: 'plan' }, note: 'Focus on tournaments' });
    assert.equal(next.items[0].sessionId, 'session-a');
    assert.match(sent[0].prompt, /Message from the user for this step:\n\nFocus on tournaments$/);
    assert.deepEqual([sent[0].previousSessionId, sent[0].reuse, sent[0].settings], [null, false, { mode: 'plan' }]);
    assert.equal(await board.ownsSession('session-a'), true);
    assert.equal(await board.ownsSession('other'), false);
    next = await board.confirmStep({ ...step(next), confirmed: true, notes: '' });
    assert.deepEqual(released, ['session-a']);
    await assert.rejects(board.startStep({ ...step(next), session: 'continue', note: 'Unexpected note' }), {
        code: 'INVALID_INPUT', message: '/to-spec does not accept a message before starting.'
    });
    await board.startStep({ ...step(next), session: 'continue' });
    assert.deepEqual([sent[1].previousSessionId, sent[1].reuse], ['session-a', true]);
});

test('agent rejections leave the step ready while uncertain delivery keeps the new session for recovery', async t => {
    let failure;
    const { board, state } = await boardFixture(t, async () => {
        throw failure;
    });
    const input = { revision: state.revision, workId: state.items[0].id, stepId: state.items[0].currentStepId };
    failure = Object.assign(new Error('Unknown model.'), { code: 'INVALID_INPUT' });
    await assert.rejects(board.startStep(input), { code: 'INVALID_INPUT' });
    let current = await board.getState();
    assert.equal(current.items[0].status, 'ready');
    failure = Object.assign(new Error('Wait for conversation compaction to finish.'), { code: 'SESSION_BUSY' });
    await assert.rejects(board.startStep({ ...input, revision: current.revision }), { code: 'SESSION_BUSY' });
    current = await board.getState();
    assert.equal(current.items[0].status, 'ready');
    failure = Object.assign(new Error('socket closed'), { code: 'DELIVERY_FAILED', sessionId: 'session-b' });
    await assert.rejects(board.startStep({ ...input, revision: current.revision }), { code: 'DELIVERY_FAILED' });
    current = await board.getState();
    assert.equal(current.items[0].status, 'delivery-uncertain');
    assert.equal(current.items[0].sessionId, 'session-b');
});

test('completion recovers an interrupted step only from its exact saved request', async t => {
    const { hub, client, attachmentDirectory } = await hubFixture(t);
    const artifact = path.join(attachmentDirectory, 'state.json');
    let checkpoint;
    const board = createWorkbench(artifact, async input => {
        checkpoint = await readFile(artifact, 'utf8');
        return hub.start(input);
    }, {
        findStepDelivery: checkpoint => hub.findStepDelivery(checkpoint)
    });
    const state = await board.createWork({ revision: 0, workflow: 'feature', title: 'Recover a continued step', context: '' });
    const first = await board.startStep({ revision: state.revision, workId: state.items[0].id, stepId: 'shape', settings });
    const work = first.items[0];
    const session = client.sessions.get(work.sessionId);
    const clientTurnId = session.calls.find(([kind]) => kind === 'send')[1].clientTurnId;
    await writeFile(artifact, checkpoint);
    const interrupted = await board.getState();
    assert.equal(interrupted.items[0].sessionId, work.sessionId);
    assert.equal(await board.ownsSession(work.sessionId), true);
    const event = {
        type: 'user.message', id: 'saved-request', timestamp: new Date().toISOString(),
        data: { clientTurnId: generatedTurnId({ kind: 'step', workId: work.id, stepId: 'shape' }) }
    };
    session.getEvents = async () => [event];
    const input = { revision: interrupted.revision, workId: work.id, stepId: 'shape', confirmed: true,
        requireDeliveryAcknowledgment: true, notes: 'Automatic handoff, not user verification.' };
    await assert.rejects(board.completeStep(input), { code: 'DELIVERY_VERIFICATION_REQUIRED' });
    event.data.clientTurnId = clientTurnId;
    const completed = await board.completeStep(input);
    assert.equal(completed.items[0].currentStepId, 'spec');
    assert.equal(completed.items[0].chatRestore.status, 'awaiting-confirmation');
    assert.equal(completed.items[0].sessionId, work.sessionId);
    assert.equal(session.calls.filter(([kind]) => kind === 'send').length, 1);
});

test('agent routes only reach sessions owned by open work items and the event stream needs the token', async t => {
    const { board, state } = await boardFixture(t, async () => ({ messageId: 'm', sessionId: 'session-c' }));
    await board.startStep({ revision: state.revision, workId: state.items[0].id, stepId: state.items[0].currentStepId });
    const calls = [];
    const hub = {
        catalog: async () => ({ models: [] }),
        send: async (id, input) => { calls.push(['send', id, input]); return { messageId: 'x' }; },
        sessionInfo: async id => { calls.push(['info', id]); return { context: null, cost: null, errors: [] }; },
        mcpInfo: async id => { calls.push(['mcp', id]); return { servers: [] }; },
        compact: async id => { calls.push(['compact', id]); return { tokensRemoved: 4200 }; },
        subscribe: async (id, listener) => { listener({ type: 'workbench.snapshot', data: { sessionId: id } }); return () => {}; },
        activity: () => ({ 'session-c': { status: 'busy', summary: 'Reading a.cs' }, 'someone-else': { status: 'idle', summary: 'Secret' } })
    };
    const live = await serveWorkbench(board, async () => {}, hub);
    t.after(() => live.close());
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const headers = { 'Content-Type': 'application/json', 'X-Workbench-Token': token };
    const activity = new URL('api/agent/activity', live.url);
    assert.equal((await fetch(activity)).status, 403);
    assert.deepEqual(await (await fetch(activity, { headers })).json(), { 'session-c': { status: 'busy', summary: 'Reading a.cs' } });
    const post = (body, route = 'send', requestHeaders = headers) =>
        fetch(new URL(`api/agent/${route}`, live.url), { method: 'POST', headers: requestHeaders, body: JSON.stringify(body) });
    assert.equal((await post({ sessionId: 'someone-else', prompt: 'hi' })).status, 404);
    assert.equal((await post({ sessionId: 'session-c', prompt: 'hi' })).status, 200);
    const info = id => new URL(`api/agent/info?${new URLSearchParams({ sessionId: id })}`, live.url);
    assert.equal((await fetch(info('session-c'))).status, 403);
    assert.equal((await fetch(info('someone-else'), { headers })).status, 404);
    assert.deepEqual(await (await fetch(info('session-c'), { headers })).json(), { context: null, cost: null, errors: [] });
    const mcp = id => new URL(`api/agent/mcp?${new URLSearchParams({ sessionId: id })}`, live.url);
    assert.equal((await fetch(mcp('session-c'))).status, 403);
    assert.equal((await fetch(mcp('someone-else'), { headers })).status, 404);
    assert.deepEqual(await (await fetch(mcp('session-c'), { headers })).json(), { servers: [] });
    assert.equal((await post({ sessionId: 'session-c' }, 'compact', { 'Content-Type': 'application/json' })).status, 403);
    assert.equal((await post({ sessionId: 'someone-else' }, 'compact')).status, 404);
    assert.deepEqual(await (await post({ sessionId: 'session-c' }, 'compact')).json(), { tokensRemoved: 4200 });
    assert.deepEqual(calls, [['send', 'session-c', { prompt: 'hi' }], ['info', 'session-c'], ['mcp', 'session-c'], ['compact', 'session-c']]);
    const events = new URL(`api/agent/events?${new URLSearchParams({ sessionId: 'session-c' })}`, live.url);
    assert.equal((await fetch(events)).status, 403);
    events.searchParams.set('token', token);
    const controller = new AbortController();
    const stream = await fetch(events, { signal: controller.signal });
    assert.equal(stream.headers.get('content-type'), 'text/event-stream');
    const reader = stream.body.getReader();
    const { value } = await reader.read();
    assert.match(new TextDecoder().decode(value), /^data: \{"type":"workbench.snapshot"/);
    controller.abort();
});
