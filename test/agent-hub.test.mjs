import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAgentHub, normalizeEvent } from '../src/agent-hub.mjs';
import { createWorkbench } from '../src/store.mjs';
import { serveWorkbench } from '../src/server.mjs';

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
        rpc: { agents: { discover: async () => ({ agents: [{ name: 'planner', displayName: 'Planner', description: 'Plans' }, { name: 'hidden', userInvocable: false }] }) } },
        async createSession(config) {
            const calls = [];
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
                        setMode: async options => calls.push(['permissions', options]),
                        handlePendingPermissionRequest: async options => calls.push(['permission', options])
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

async function hubFixture(t) {
    const attachmentDirectory = await mkdtemp(path.join(os.tmpdir(), 'workbench-attachments-'));
    t.after(() => rm(attachmentDirectory, { recursive: true, force: true }));
    const client = fakeClient();
    const saved = [];
    const hub = createAgentHub({
        repo: '/repo', attachmentDirectory, createClient: async () => client,
        preferences: { load: async () => ({ model: 'smart', effort: 'high' }), save: async settings => saved.push(settings) }
    });
    t.after(() => hub.stop());
    return { hub, client, saved, attachmentDirectory };
}

const settings = { agent: 'planner', mode: 'plan', permissionMode: 'manual', model: 'smart', effort: 'high' };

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
    assert.deepEqual(catalog.defaults, { agent: null, mode: 'interactive', permissionMode: 'manual', model: 'smart', effort: 'high' });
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
    assert.deepEqual(saved.at(-1), settings);

    const continued = await hub.start({ previousSessionId: first.sessionId, reuse: true, settings, prompt: 'Next step' });
    assert.equal(continued.sessionId, first.sessionId);
    assert.deepEqual(client.deleted, []);
    const second = await hub.start({ previousSessionId: first.sessionId, reuse: false, settings, prompt: 'Fresh' });
    assert.notEqual(second.sessionId, first.sessionId);
    assert.deepEqual(client.deleted, [first.sessionId]);
    assert.ok(session.calls.some(([kind]) => kind === 'disconnect'));
});

test('a step skill is invoked as a user slash command and shows the workbench request', async t => {
    const { hub, client } = await hubFixture(t);
    const started = await hub.start({ settings, prompt: 'Shape TEST 01', skill: 'grill-with-docs' });
    const session = client.sessions.get(started.sessionId);
    assert.deepEqual(session.calls.find(([kind]) => kind === 'command')[1], { name: 'mattpocock-skills:grill-with-docs', input: 'Shape TEST 01' });
    const [, sent] = session.calls.find(([kind]) => kind === 'send');
    assert.equal(sent.prompt, '<skill-context name="grill-with-docs">Shape TEST 01');
    assert.equal(sent.displayPrompt, 'Shape TEST 01');

    for (const skill of ['missing', 'switched-off']) {
        await assert.rejects(hub.start({ previousSessionId: started.sessionId, reuse: true, settings, prompt: 'x', skill }), { code: 'SKILL_UNAVAILABLE' });
    }
    assert.equal(session.calls.filter(([kind]) => kind === 'send').length, 1, 'Unavailable skills must not send a prompt');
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

test('Thinking summaries from delegated agents stream and replay without their chat messages', async t => {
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
    session.emit('assistant.message_delta', { messageId: 'm1', deltaContent: 'Extra message' }, agent);
    assert.deepEqual(live.slice(1).map(event => [event.type, event.agentId]), [
        ['assistant.reasoning_delta', 'reviewer'], ['assistant.reasoning', 'reviewer']
    ]);

    const replay = [];
    t.after(await hub.subscribe(sessionId, event => replay.push(event)));
    assert.deepEqual(replay[0].data.events.map(event => [event.agentId, event.data.content]), [
        ['reviewer', 'Checking coverage for edits.']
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
    assert.deepEqual(session.calls, [['deselect'], ['permissions', { mode: 'allow-all' }], ['setModel', 'auto', { reasoningSummary: 'detailed' }]]);
    assert.deepEqual(result.settings, { agent: null, mode: 'plan', permissionMode: 'allow-all', model: 'auto', effort: null });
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
    assert.equal(normalizeEvent({ type: 'assistant.message', agentId: 'sub', data: { content: 'inner' } }), null);
    const tool = normalizeEvent({ type: 'tool.execution_complete', data: { toolCallId: 't', success: true, result: { content: 'x'.repeat(9000) } } });
    assert.ok(tool.data.result.length <= 4001);
    const started = normalizeEvent({ type: 'tool.execution_start', data: { toolCallId: 't', toolName: 'bash', arguments: { command: 'ls' } } });
    assert.equal(started.data.summary, 'ls');
    assert.equal(normalizeEvent({ type: 'subagent.started', agentId: 'a', data: { toolCallId: 't', agentName: 'explore', agentDisplayName: 'Explore' } }).data.displayName, 'Explore');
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
