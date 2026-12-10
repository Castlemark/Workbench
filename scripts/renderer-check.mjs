import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { createDesktopUpdateNotifications } from '../src/desktop-update-notifications.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentHub, validateSettings } from '../src/agent-hub.mjs';
import { WorkbenchError } from '../src/errors.mjs';
import { serveWorkbench } from '../src/server.mjs';
import { workflowCatalog, workflows } from '../src/workflows.mjs';
import { createComputerUseFixture } from './fixtures/computer-use-acquisition.mjs';
import { releaseUrl, releaseZip, validSigner } from './fixtures/computer-use-release.mjs';
import manifest from '../package.json' with { type: 'json' };
import { checkComputerUseDownload, checkComputerUseRelease, checkUpdateNotifications } from './renderer-release-journeys.mjs';

const workflow = workflows[0];
const work = {
    id: 'fixture', title: 'Renderer fixture', workflow: workflow.id, context: '',
    status: 'awaiting-confirmation', currentStepId: workflow.start, sessionId: 'fixture-session',
    history: [], updatedAt: new Date(0).toISOString(),
    project: {
        source: '.scratch/fixture/spec.md', status: 'ready',
        tickets: Array.from({ length: 10 }, (_, index) => ({
            source: `.scratch/fixture/issues/${index + 1}-ticket.md`, title: `Ticket ${index + 1}`, status: 'ready',
            number: index + 1, ...([1, 3].includes(index) ? { blockedBy: [1] } : {})
        }))
    }
};
const queue = [work, ...[false, true].flatMap(completed => Array.from({ length: 24 }, (_, index) => ({
    ...work, id: `${completed}-${index}`, title: `${completed ? 'Completed' : 'Open'} fixture ${index + 1}`,
    status: completed ? 'completed' : 'ready',
    currentStepId: completed ? null : index === 0 ? 'implement-spec' : work.currentStepId,
    history: !completed && index === 0 ? [{ stepId: 'tickets', nextStepId: 'implement-spec' }] : [],
    sessionId: index === 0 ? work.sessionId : null
})))];
const catalog = { agents: [{ name: 'reviewer', displayName: 'Reviewer' }],
    models: [{ id: 'large', name: 'A very long example model label', efforts: ['medium'] }],
    defaults: { model: 'large' }, auth: { authenticated: true } };
let fixtureBranch;
let projectWorkflows = [];
let roadmapItems = [];
let roadmapRestriction = null;
let createWorkCalls = 0;
let rejectRoadmapCreation = false;
let rejectRoadmapDashboardRevision = false;
const getState = async () => ({ revision: 1, items: queue,
    workflows: ['freestyle', 'dashboard', 'setup'].includes(journey) ? workflowCatalog : workflows, projectWorkflows, references: {}, artifact: 'fixture',
    ...(fixtureBranch !== undefined ? { currentBranch: fixtureBranch } : {}) });
const stepStarts = [];
const freestyleSessions = new Map();
const emptyTurns = [];
const latestFreestyleSession = () => freestyleSessions.get(queue.at(-1)?.sessionId);
const freestyleTurns = () => latestFreestyleSession()?.turns ?? emptyTurns;
let freestyle = {};
let workflowDeliveryCalls = 0;
let workflowCommitCalls = 0;
let fixtureDeliveryMode = 'merge';
let prDeliveryCalls = 0;
let completionSummaryCalls = 0;
const fixtureCompareUrl = 'https://github.com/example/project/compare/main...workflow%2Ffixture?expand=1';
const completionSource = '.scratch/fixture/issues/workflow-completion-summary.md';
const completionPrompt = `Summarize the delivered workflow in "${completionSource}".`;
const completionGate = Promise.withResolvers();
const completionDocumentGate = Promise.withResolvers();
let rejectCompletion = true;
const failedCompletionSnapshot = new WorkbenchError('PROJECT_SCAN_ERROR', 'Could not scan workflows after saving completion.');
const savedCompletionSnapshotFailure = Object.assign(new WorkbenchError('COMPLETION_FOLLOWUP_FAILED',
    'Workflow acceptance was saved, but the dashboard could not refresh.'), { acceptance: 'saved' });
const rejectedCompletionSummary = new WorkbenchError('SUMMARY_FAILED', 'The agent did not write the completion summary.');
const unavailableCompletionSession = new WorkbenchError('SESSION_UNAVAILABLE', 'The summary session is unavailable.');
let failCompletionSnapshot = false;
let completionRejection;
let failCompletionStream = false;
const setupSkill = 'mattpocock-skills:setup-matt-pocock-skills';
const journey = process.argv[2];
if (journey === 'wayfinder-parallel' || journey === 'wayfinder-single') {
    Object.assign(work, {
        workflow: 'wayfinder', currentStepId: journey === 'wayfinder-single' ? 'one' : 'parallel', status: 'ready', sessionId: null,
        trackerFolder: '.scratch/fixture',
        history: [{ stepId: 'chart', nextStepId: journey === 'wayfinder-single' ? 'one' : 'parallel', confirmedAt: new Date(0).toISOString() }],
        project: { source: '.scratch/fixture/map.md', folder: '.scratch/fixture', tickets: [
            { source: '.scratch/fixture/issues/01-agent.md', number: 1, title: 'Investigate', type: 'task', status: 'open', blockedBy: [], wayfinder: true },
            { source: '.scratch/fixture/issues/02-human.md', number: 2, title: 'Choose preference', type: 'grilling', status: 'open', blockedBy: [], wayfinder: true }
        ] }
    });
}
if (journey === 'wayfinder-routing') {
    Object.assign(work, {
        workflow: 'wayfinder', currentStepId: 'one', status: 'choosing', sessionId: null,
        pendingOutcome: { confirmedAt: new Date(0).toISOString(), notes: 'Confirmed decision run.' },
        history: [{ stepId: 'chart', nextStepId: 'one', confirmedAt: new Date(0).toISOString() }],
        project: { source: '.scratch/fixture/map.md', folder: '.scratch/fixture', tickets: [
            { source: '.scratch/fixture/issues/01-agent.md', number: 1, title: 'Investigate', type: 'task', status: 'open', blockedBy: [], wayfinder: true }
        ] }
    });
}
if (journey === 'roadmap' || journey === 'dashboard') {
    app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
    app.commandLine.appendSwitch('disable-renderer-backgrounding');
}
const motionProfile = process.env.WORKBENCH_MOTION_PROFILE === '1';

async function sampleMotion(label, workload = () => delay(9000)) {
    if (!motionProfile) return;
    const before = new Map(app.getAppMetrics().map(process => [process.pid, process.cpu.cumulativeCPUUsage]));
    const start = performance.now();
    const details = await workload();
    const elapsedMs = performance.now() - start;
    const cpu = app.getAppMetrics().flatMap(process => {
        const previous = before.get(process.pid);
        const current = process.cpu.cumulativeCPUUsage;
        if (previous === undefined || current === undefined) return [];
        return [{ type: process.type, percentOfOneCore: +(100_000 * (current - previous) / elapsedMs).toFixed(2) }];
    });
    console.log('Motion profile:', JSON.stringify({ label, elapsedMs: Math.round(elapsedMs), cpu, ...details }));
}
const adapters = {};
let adapterSaveGate;
let adapterReloadGate;
let rejectAdapterSave = false;
let performanceSkillAvailable = true;
let skillInstalls = 0;
const rememberedWorkflows = new Map();
const workflowSelection = project => ({
    load: async () => rememberedWorkflows.get(project) ?? null,
    save: async workId => { rememberedWorkflows.set(project, workId); }
});
let dashboardRefreshGate;
let dashboardRefreshStarted;
let setup = journey === 'setup' ? { skill: setupSkill, sessionId: null } : null;
const setupId = 'repository-setup';
const board = {
    async inspectWayfinderRecovery(input) {
        assert.deepEqual(input, { revision: 1, workId: 'fixture' });
        return { journal: { status: 'rolled-back', fingerprint: 'fixture-fingerprint',
            changes: [{ source: '.scratch/fixture/map.md', state: 'before' }] }, claims: [], rejectedClaim: false };
    },
    async clearRolledBackWayfinderJournal(input) {
        assert.deepEqual(input, { revision: 1, workId: 'fixture', confirmed: true, fingerprint: 'fixture-fingerprint' });
        return getState();
    },
    async getState() {
        if (failCompletionSnapshot) throw failedCompletionSnapshot;
        dashboardRefreshStarted?.resolve();
        await dashboardRefreshGate?.promise;
        return getState();
    },
    async getRoadmapItems() { return roadmapItems; },
    async roadmapCreationRestriction() { return roadmapRestriction; },
    listProjectFiles: async () => ['docs/notes.txt'],
    async createWork(input) {
        createWorkCalls++;
        if (input.roadmapItemId && rejectRoadmapDashboardRevision) {
            rejectRoadmapDashboardRevision = false;
            throw new WorkbenchError('STALE_STATE', 'Dashboard changed elsewhere. Refresh before trying again.');
        }
        if (input.roadmapItemId && rejectRoadmapCreation) {
            rejectRoadmapCreation = false;
            roadmapItems = roadmapItems.map(item => item.id === input.roadmapItemId ? { ...item, id: 'second-refreshed' } : item);
            throw new WorkbenchError('STALE_ROADMAP', 'This roadmap selection is stale. Refresh the roadmap and reselect the item.');
        }
        if (input.workflow === 'freestyle') {
            assert.deepEqual(input, { revision: 1, workflow: 'freestyle', title: 'Freestyle fixture' });
        } else {
            assert.deepEqual(input, {
                revision: 1, workflow: 'feature', title: 'Edited roadmap title',
                context: 'Edited roadmap context', roadmapItemId: 'second-refreshed'
            });
        }
        const createdId = randomUUID();
        queue.push({ id: createdId, workflow: input.workflow, title: input.title, updatedAt: new Date().toISOString(),
            ...(input.workflow !== 'freestyle' && {
            context: input.context, currentStepId: workflows[0].start, history: [], status: 'ready', sessionId: null,
            messageId: null, error: null
        }) });
        if (input.roadmapItemId) roadmapItems = roadmapItems.filter(item => item.id !== input.roadmapItemId);
        return { ...await getState(), createdId };
    },
    async freestyleConversation(workId) {
        const item = queue.find(candidate => candidate.id === workId && candidate.workflow === 'freestyle');
        assert.ok(item);
        if (freestyle.creating) {
            freestyle.creating.selection.resolve('lookup');
            throw new WorkbenchError('STORAGE_BUSY', 'Another dashboard is writing.');
        }
        return { sessionId: item.sessionId ?? null };
    },
    async restartFreestyle({ workId, sessionId, confirmed }) {
        const item = queue.find(candidate => candidate.id === workId && candidate.workflow === 'freestyle');
        assert.ok(item);
        assert.equal(item.sessionId, sessionId);
        assert.equal(confirmed, true);
        delete item.sessionId;
        return { sessionId: null };
    },
    async sendFreestyle(workId, sendTurn) {
        const item = queue.find(candidate => candidate.id === workId && candidate.workflow === 'freestyle');
        assert.ok(item);
        const result = await sendTurn(item.sessionId, async sessionId => {
            item.sessionId = sessionId;
            freestyleSessions.set(sessionId, { turns: [] });
            return sessionId;
        });
        return { ...result, sessionId: item.sessionId };
    },
    skillSetup: {
        status: async () => setup,
        requireReady: async () => assert.equal(setup, null),
        ownsSession: id => setup?.sessionId === id,
        async start() {
            setup = { skill: setupSkill, sessionId: setupId };
            return { sessionId: setupId };
        },
        async finish() { setup = null; }
    },
    async startStep({ workId, session, settings, note, workflowBranch, humanInputs, ticketSource }) {
        const item = queue.find(item => item.id === workId);
        if (workflowBranch) {
            if (workflowBranch === 'main') throw new WorkbenchError('INVALID_INPUT', 'That branch name is already in use locally.');
            fixtureBranch = workflowBranch;
            Object.assign(item, { workflowBranch, targetBranch: 'main' });
        }
        const { agent } = validateSettings(settings, catalog);
        stepStarts.push({ session, agent, note, workflowBranch, ...(humanInputs ? { humanInputs } : {}), ...(ticketSource ? { ticketSource } : {}) });
        Object.assign(item, { status: 'awaiting-confirmation', sessionId: ['wayfinder-parallel', 'wayfinder-single'].includes(journey) ? 'fixture-session' : work.sessionId });
        if (journey === 'wayfinder-parallel') {
            item.wayfinderParallelClaims = item.project.tickets.map((ticket, index) => ({
                source: ticket.source, status: 'running', sessionId: index ? 'decision-session-2' : 'fixture-session'
            }));
            for (const ticket of item.project.tickets) ticket.status = 'claimed';
        }
        return getState();
    },
    async completeStep({ workId, stepId, notes, trackerFolder }) {
        const item = queue.find(item => item.id === workId);
        assert.equal(stepId, item.currentStepId);
        if (trackerFolder) item.trackerFolder = trackerFolder;
        item.chatRestore = { id: 'restore-fixture', stepId, sessionId: item.sessionId, status: item.status };
        item.history.push({ stepId, nextStepId: 'spec', notes });
        Object.assign(item, { status: 'ready', currentStepId: 'spec' });
        return getState();
    },
    async restoreChat({ workId, restoreId }) {
        const item = queue.find(candidate => candidate.id === workId);
        assert.equal(restoreId, item.chatRestore.id);
        item.history.pop();
        Object.assign(item, { status: item.chatRestore.status, currentStepId: item.chatRestore.stepId });
        delete item.chatRestore;
        return getState();
    },
    async updateOutcomeNotes({ workId, historyIndex, notes }) {
        queue.find(item => item.id === workId).history[historyIndex].notes = notes;
        return getState();
    },
    async finishWorkflow({ workId, stepId }) {
        assert.deepEqual({ workId, stepId }, { workId: 'false-2', stepId: 'review' });
        if (rejectCompletion) {
            rejectCompletion = false;
            throw Object.assign(new Error('Endpoint not found.'), { code: 'NOT_FOUND' });
        }
        if (completionRejection) {
            if (completionRejection === rejectedCompletionSummary) {
                Object.assign(queue.find(item => item.id === workId), { status: 'ready', currentStepId: null, completionSummary: completionSource });
            }
            throw completionRejection;
        }
        completionSummaryCalls += 1;
        publish(event('user.message', { content: completionPrompt, request: { kind: 'summary', label: 'Workflow summary request' } }));
        publish(event('assistant.message', { messageId: 'completion-progress', content: 'Checking the verified changes.' }));
        await completionGate.promise;
        fixtureBranch = 'workflow/fixture';
        Object.assign(queue.find(item => item.id === workId), { status: 'ready', currentStepId: null, completionSummary: completionSource,
            workflowBranch: 'workflow/fixture', targetBranch: 'main' });
        if (failCompletionSnapshot) throw savedCompletionSnapshotFailure;
        return getState();
    },
    workflowDeliveryMode: async () => journey === 'completion' ? fixtureDeliveryMode : undefined,
    async workflowDelivery(input) {
        if (input.action === 'commit') {
            assert.deepEqual(input, { revision: 1, workId: 'false-2', action: 'commit', confirmed: true });
            workflowCommitCalls += 1;
            return { commit: 'abc1234' };
        }
        if (input.action === 'pr') {
            assert.deepEqual(input, { revision: 1, workId: 'false-2', action: 'pr', confirmed: true });
            if (++prDeliveryCalls === 1) throw new WorkbenchError('INVALID_INPUT', 'Could not push workflow/fixture to origin.');
            return { url: fixtureCompareUrl };
        }
        assert.deepEqual(input, { revision: 1, workId: 'false-2', action: 'merge', confirmed: true });
        assert.equal(workflowCommitCalls, 1, 'Completion records are committed before merge');
        workflowDeliveryCalls += 1;
        fixtureBranch = 'main';
        return { merged: true };
    },
    ownsSession: async id => queue.some(item => item.sessionId === id || item.wayfinderParallelClaims?.some(claim => claim.sessionId === id)),
    async getProjectAttachment(file) {
        if (file === 'missing.txt') throw new WorkbenchError('NOT_FOUND', 'Project file not found.');
        if (file === 'README.md') {
            return { bytes: Buffer.from('# Fixture\n\n## Setup\n\nInstall the fixture.\n\n[Jump to details](#details)\n\n## Details\n\nMore about the fixture.'), mimeType: 'application/octet-stream' };
        }
        assert.equal(file, 'src/example.mjs');
        return {
            bytes: Buffer.from('padding\r\n'.repeat(100)
                + 'outside context\r\nbefore citation\r\nfirst line\r\n<script>literal source</script>\r\nthird line\r\nfourth line\r\noutside preview'),
            mimeType: 'application/octet-stream'
        };
    },
    async getDocument({ source }) {
        const contents = source === completionSource ? await completionDocumentGate.promise
            : source === '.scratch/fixture/issues/heading.md' ? '# Fixture\n\n## Setup\n\nTracker instructions.' : 'Preview contents';
        return { source, title: 'Preview fixture', status: 'ready', contents };
    }
};
Object.assign(queue.find(item => item.id === 'false-2'), {
    currentStepId: 'review', status: 'choosing', sessionId: work.sessionId,
    ...(journey === 'completion' ? { workflowBranch: 'workflow/fixture', targetBranch: 'main' } : {}),
    history: [{ stepId: 'review', nextStepId: 'fix' }, { stepId: 'fix', nextStepId: 'review' }]
});
if (['wayfinder-parallel', 'wayfinder-single', 'wayfinder-routing'].includes(journey)) queue.splice(1);
const event = (type, data) => ({ type, data, timestamp: new Date().toISOString() });
const rows = [
    event('user.message', { content: 'A plain message.' }),
    event('user.message', { content: 'The user clicked "Shape the idea" in Workbench, which invoked the "grilling" skill.' })
].concat(['one', 'two'].flatMap(toolCallId => [
    event('tool.execution_start', { toolCallId, toolName: 'view', title: 'Read path', summary: `${toolCallId}.md` }),
    event('tool.execution_complete', { toolCallId, success: true, result: 'Read completed' })
]));
rows.push(
    event('tool.execution_start', { toolCallId: 'search', toolName: 'powershell', title: 'Search files', summary: 'needle' }),
    event('tool.execution_complete', { toolCallId: 'search', success: true, result: 'One match' })
);
rows.push(event('assistant.message', {
    messageId: 'answer', content: '### Results\n\nFinished checking the files.\n\n> See [details](.scratch/fixture/issues/01-first.md) in `example.md` or [read the source](src/example.mjs#L103-L104).'
        + ' [Markdown heading](README.md#setup) [Website](https://example.com/fixture) [Tracker heading](.scratch/fixture/issues/heading.md#setup)'
        + ' [Moved heading](README.md#old-heading)'
        + ' [Unknown](src/private-example.js#setup) [Remote](file://host/example.txt) [Missing](missing.txt).'
}));
const readPair = (id, late = false) => {
    const requestId = `${id}-access`;
    const permission = event('permission.completed', { requestId, toolCallId: id, result: 'approve-once' });
    const action = event('tool.execution_complete', { toolCallId: id, success: true, result: `Read ${id}.md` });
    return [
        event('tool.execution_start', { toolCallId: id, toolName: 'view', title: 'Reading file', summary: `${id}.md` }),
        event('permission.requested', { requestId, kind: 'read', title: 'Read path', detail: `${id}.md` }),
        ...(late ? [action, permission] : [permission, action])
    ];
};
const patchPair = (toolCallId, files) => [
    event('tool.execution_start', { toolCallId, toolName: 'apply_patch', title: 'Applying patch' }),
    ...files.flatMap(file => [
        event('permission.requested', { requestId: file, toolCallId, kind: 'write', title: `Edit ${file}`, detail: file }),
        event('permission.completed', { requestId: file, toolCallId, result: 'approve-once' })
    ]),
    event('tool.execution_complete', { toolCallId, success: true, result: 'Updated files' })
];
rows.push(
    event('tool.execution_start', { toolCallId: 'shell', toolName: 'powershell', title: 'Running command', summary: 'npm test' }),
    event('permission.requested', { requestId: 'shell-access', toolCallId: 'shell', kind: 'shell', title: 'Run shell command', detail: 'npm test' }),
    event('permission.completed', { requestId: 'shell-access', result: 'approve-once' }),
    event('tool.execution_complete', { toolCallId: 'shell', success: true, result: 'Tests passed' }),
    ...patchPair('patch', ['a.md', 'b.md']),
    ...patchPair('patch-other', ['c.md', 'd.md']),
    event('tool.execution_start', { toolCallId: 'read-first', toolName: 'view', title: 'Reading file', summary: 'first.md' }),
    event('tool.execution_complete', { toolCallId: 'read-first', success: true, result: 'Read first file' }),
    event('tool.execution_start', { toolCallId: 'read-late', toolName: 'grep', title: 'Searching files', summary: 'needle' }),
    event('permission.requested', { requestId: 'read-access', kind: 'read', title: 'Read requested file', detail: 'requested.md' }),
    event('tool.execution_complete', { toolCallId: 'read-late', success: true, result: 'Read second file' }),
    event('permission.completed', { requestId: 'read-access', toolCallId: 'read-late', result: 'approve-once' }),
    event('tool.execution_start', { toolCallId: 'shell-other', toolName: 'powershell', title: 'Running command', summary: 'npm test' }),
    event('permission.requested', { requestId: 'unlinked-access', kind: 'shell', title: 'Run shell command', detail: 'npm test' }),
    event('permission.completed', { requestId: 'unlinked-access', result: 'approve-once' }),
    event('tool.execution_complete', { toolCallId: 'shell-other', success: true, result: 'Tests passed' }),
    ...readPair('alpha'),
    ...readPair('beta', true),
    ...readPair('gamma'),
    event('tool.execution_start', { toolCallId: 'separator', toolName: 'view', title: 'Reading file', summary: 'separator.md' }),
    event('tool.execution_complete', { toolCallId: 'separator', success: true, result: 'Not linked' }),
    ...readPair('delta')
);
rows.push(event('abort', {}));
let attached = false;
let live;
let window;
let releaseNotifications;
const openedReleases = [];
let publish;
let snapshotPending = [];
let sessionStatus = 'stopped';
let chatDesktopUse = false;
let savedChatDesktopUse = null;
const desktopUseState = () => ({ enabled: chatDesktopUse, saved: savedChatDesktopUse });
const changeChatDesktopUse = enabled => {
    chatDesktopUse = savedChatDesktopUse = enabled;
    return { desktopUse: desktopUseState(), settings: { mode: 'interactive', model: 'large', permissionMode: 'assisted' } };
};
const chatImageFixture = Promise.withResolvers();
const sent = [];
const responses = [];
const resumeAck = Promise.withResolvers();
const chatCatalog = Promise.withResolvers();
const chatSnapshot = Promise.withResolvers();
let pricingRequests = 0;
let checkHistoryPaging = false;
const firstHistoryPage = Promise.withResolvers();
const olderHistoryPage = Promise.withResolvers();
const historyRequests = [];
const hub = {
    busyCount: () => 0,
    async readChatMedia(sessionId, id) {
        assert.equal(sessionId, work.sessionId);
        if (id === 'image-fixture') {
            await chatImageFixture.promise;
            return {
                mimeType: 'image/png',
                bytes: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDb0AAAAASUVORK5CYII=', 'base64')
            };
        }
        assert.equal(id, 'markdown-fixture');
        return { mimeType: 'application/octet-stream', bytes: Buffer.from('# Attached notes\n\n![Outside](https://example.invalid/image.png)') };
    },
    enableDesktopForChat: async () => changeChatDesktopUse(true),
    disableDesktopForChat: async () => changeChatDesktopUse(false),
    catalog: async ({ includePricing }) => {
        if (journey === 'chat') await chatCatalog.promise;
        if (freestyle.creating) {
            await freestyle.creating.catalog.promise;
            return { ...catalog, auth: { authenticated: false } };
        }
        if (includePricing) {
            pricingRequests++;
            return { ...catalog, models: catalog.models.map(model => ({
                ...model, pricing: { batchSize: 1000, credits: { input: 0.1 } }
            })) };
        }
        return journey === 'chat' ? { ...catalog, defaults: { ...catalog.defaults, mode: 'plan' } } : catalog;
    },
    listSkills: async sessionId => {
        if (freestyle.skillDiscovery) await freestyle.skillDiscovery.promise;
        return [
            ...(journey === 'skill-recommendations' && sessionId === work.sessionId && performanceSkillAvailable
                ? [{ name: 'analyzing-dotnet-performance', recommended: adapters.dotnet === true }] : []),
            { name: 'fixture-skill', description: 'A fixture suggestion' },
            ...Array.from({ length: 12 }, (_, index) => ({ name: `example-${index}`, description: 'An example suggestion' }))
        ];
    },
    listCommands: async () => [],
    async olderHistory(id, before) {
        assert.equal(id, work.sessionId);
        historyRequests.push(before);
        if (before === 'older-fixture') {
            await firstHistoryPage.promise;
            return { before: 'earlier-fixture', events: Array.from({ length: 100 }, (_, index) =>
                event('user.message', { content: `Prefetched message ${index + 1}` })) };
        }
        if (before === 'earliest-fixture') {
            if (historyRequests.filter(cursor => cursor === before).length === 1) {
                throw new WorkbenchError('NOT_FOUND', 'Fixture history read failed');
            }
            return { before: null, events: [event('user.message', { content: 'Earliest fixture message' })] };
        }
        assert.equal(before, 'earlier-fixture');
        await olderHistoryPage.promise;
        return { before: 'earliest-fixture', events: [
            event('user.message', { content: 'Earlier page fixture' }),
            event('tool.execution_start', { toolCallId: 'earlier-tool', toolName: 'view', title: 'Read earlier file', summary: 'old.txt' }),
            event('tool.execution_complete', { toolCallId: 'earlier-tool', success: true, result: 'Earlier result' }),
            event('session.idle', {})
        ] };
    },
    respond: async (_id, answer) => { responses.push(answer); return {}; },
    async send(id, input, { firstTurn } = {}) {
        if (journey === 'freestyle') {
            if (firstTurn) freestyle.firstPermission = firstTurn.settings.permissionMode;
            id ??= await firstTurn.persistSessionId(`freestyle-${randomUUID()}`);
            const conversation = freestyleSessions.get(id);
            assert.ok(conversation);
            if (freestyle.creating) {
                freestyle.creating.reserved.resolve();
                await freestyle.creating.release.promise;
            }
            if (freestyle.rejectFirst) {
                freestyle.rejectFirst = false;
                throw new WorkbenchError('DELIVERY_FAILED', 'The agent did not record the message.');
            }
            if (freestyle.rejectPermission) {
                freestyle.rejectPermission = false;
                throw new WorkbenchError('PERMISSION_MODE_REJECTED', 'Copilot did not apply the selected permission mode.');
            }
            if (freestyle.rejectSkill) {
                freestyle.rejectSkill = false;
                throw new WorkbenchError('SKILL_UNAVAILABLE', 'The selected skill is unavailable.');
            }
            conversation.turns.push(event('user.message', { content: input.prompt, clientTurnId: input.clientTurnId }));
            freestyle.skill = input.skill;
            conversation.feed?.(conversation.turns.at(-1));
            return { messageId: `freestyle-${conversation.turns.length}` };
        }
        sent.push({ id, ...input });
        const message = event('user.message', { content: input.prompt, clientTurnId: input.clientTurnId });
        const resumed = event('assistant.turn_start', { resumed: true });
        rows.push(message, resumed);
        sessionStatus = 'busy';
        publish(resumed);
        publish(message);
        await resumeAck.promise;
        return { messageId: 'resumed' };
    },
    async abort(id) {
        freestyleSessions.get(id).feed(event('abort', {}));
        return {};
    },
    sessionInfo: async () => ({}),
    activityFor: async () => ({ status: journey === 'skill-recommendations' ? 'idle' : 'stopped' }),
    async subscribe(id, write, { paged } = {}) {
        if (failCompletionStream) throw new Error('Could not connect to the summary stream.');
        const conversation = freestyleSessions.get(id);
        if (conversation) {
            freestyle.creating?.selection.resolve('attach');
            if (freestyle.failRecovery) {
                write(event('workbench.history', { events: [
                    event('assistant.message', { messageId: 'freestyle-preview', content: 'Provisional Freestyle history' })
                ] }));
                throw new Error('Freestyle attach failed after loading history.');
            }
            if (freestyle.missing) throw new Error('Cannot resume the session: Saved session is missing.');
            conversation.feed = write;
            write(event('workbench.snapshot', { events: conversation.turns, pending: [],
                settings: { mode: 'interactive', permissionMode: 'allow-all' }, status: 'busy' }));
            return () => { if (conversation.feed === write) conversation.feed = undefined; };
        }
        if (journey === 'skill-recommendations') {
            write(event('workbench.snapshot', { events: [], pending: [], status: 'idle' }));
            return () => {};
        }
        if (id === setupId) {
            write(event('workbench.snapshot', { events: [
                event('user.message', { content: `The user clicked "Set up repository skills" in Workbench, which invoked the "${setupSkill}" skill.`,
                    request: { kind: 'setup', title: 'Set up repository skills', skill: setupSkill } }),
                event('assistant.message', { messageId: 'setup-reply', content: 'Repository configuration is ready.' })
            ], pending: [], status: 'idle' }));
            return () => {};
        }
        publish = write;
        if (checkHistoryPaging) {
            assert.equal(paged, true);
            write(event('workbench.snapshot', { events: rows, pending: [], status: 'idle', before: 'older-fixture' }));
            return () => {};
        }
        if (!attached && journey === 'chat') {
            write(event('workbench.history', { events: [
                event('assistant.message', { messageId: 'provisional', content: 'Provisional fixture history' })
            ] }));
            await chatSnapshot.promise;
        }
        const replayCount = attached || journey === 'completion' ? rows.length : journey === 'chat' ? 1 : 0;
        write(event('workbench.snapshot', { events: rows.slice(0, replayCount), pending: snapshotPending, status: sessionStatus,
            ...(journey === 'chat' ? { desktopUse: desktopUseState(), settings: { mode: 'interactive', model: 'large' } } : {}) }));
        if (!attached && journey !== 'completion') {
            rows.slice(replayCount).forEach(write);
            write(event('permission.requested', {
                requestId: 'delegated', title: 'Update file', delegated: true, canOfferSessionApproval: true,
                detail: '--- a/docs/example.md\n+++ b/docs/example.md\n@@ -1 +1 @@\n-Status: ready\n+Status: done\n First context line\n Second context line\n Third context line'
            }));
        }
        attached = true;
        return () => {};
    }
};

async function until(expression, attempts = 100) {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        const result = await window.webContents.executeJavaScript(expression);
        if (result) return result;
        await delay(30);
    }
    throw new Error(`Timed out: ${expression}`);
}

async function checkBubbleTails(contents) {
    for (const expanded of [false, true]) {
        await contents.executeJavaScript(`(() => {
            const user = [...document.querySelectorAll('#chat-log .chat-message.user')];
            const last = document.querySelector('#chat-log .chat-summary-stack').lastElementChild;
            last.open = ${expanded};
            document.querySelector('#chat-log .chat-request-details').open = ${expanded};
            if (${expanded}) {
                last.lastElementChild.style.maxHeight = 'none';
                last.lastElementChild.style.minHeight = '200vh';
            }
            for (const bubble of user) bubble.style.setProperty('--line', 'white');
            last.style.setProperty('--chat-stack-edge', 'white');
        })()`);
        for (const selector of ['.user:not(.chat-request-bubble)', '.chat-request-bubble', '.chat-summary-stack > :last-child']) {
            const { edge, bottom, direction, scale } = await contents.executeJavaScript(`(async () => {
                const bubble = document.querySelector(${JSON.stringify(`#chat-log ${selector}`)});
                bubble.scrollIntoView({ block: ${expanded} && !bubble.matches('.user') ? 'end' : 'center', behavior: 'instant' });
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const { left, right, bottom } = bubble.getBoundingClientRect();
                const user = bubble.matches('.user');
                return { edge: user ? right : left, bottom, direction: user ? 1 : -1, scale: devicePixelRatio };
            })()`);
            let rows;
            for (let attempt = 0; attempt < 5; attempt += 1) {
                const image = await contents.capturePage();
                const { width } = image.getSize();
                const bitmap = image.toBitmap();
                rows = Array.from({ length: 11 }, (_, i) => {
                    const x = Math.floor((edge + direction * (i - 5)) * scale);
                    const y = Math.round(bottom * scale);
                    return [-3, -2, -1, 0, 1, 2].filter(offset => bitmap[4 * ((y + offset) * width + x)] > 120);
                });
                if (rows[0].length) break;
                await delay(30);
            }
            // Fractional zoom can spread the edge over two pixels; compare its bottommost pixel.
            assert.ok(rows[0].length && rows.every(row => row.at(-1) === rows[0].at(-1)),
                `Tail bottom for ${selector} should line up (${expanded ? 'expanded' : 'collapsed'}, scale ${scale}): ${JSON.stringify(rows)}`);
        }
    }
    await contents.executeJavaScript(`(() => {
        const last = document.querySelector('#chat-log .chat-summary-stack').lastElementChild;
        last.lastElementChild.style.removeProperty('max-height');
        last.lastElementChild.style.removeProperty('min-height');
        last.open = document.querySelector('#chat-log .chat-request-details').open = false;
        last.style.removeProperty('--chat-stack-edge');
        for (const element of document.querySelectorAll('#chat-log .chat-message.user')) element.style.removeProperty('--line');
    })()`);
}

let computerUseFixture;
let computerUseReleaseFixture;
const acquisition = { retrievals: 0, policy: undefined };
const openedWebLinks = [];
const webLinkDispatch = new EventEmitter();
async function openDashboard(desktopWindow = journey === 'dashboard') {
    const project = { path: 'fixture', name: 'Renderer project', available: true };
    const zoomFactor = desktopWindow ? 1.2 : 1.25;
    let active = false;
    const projectHub = computerUseFixture ? createAgentHub({
        repo: project.path, computerUse: { ...computerUseFixture, policy: () => acquisition.policy,
            createFixtureClient: async () => assert.fail('Settings opt-in must not create an SDK session') }
    }) : hub;
    let motionMode = 'system';
    let appearanceMode;
    if (journey === 'update-notifications') {
        let checks = 0;
        releaseNotifications = createDesktopUpdateNotifications({
            version: '1.0.0', platform: 'win32', arch: 'x64',
            fetch: async () => Response.json(checks++ === 0 ? [] : [{
                tag_name: 'v1.1.0', draft: false, prerelease: false, published_at: '2026-01-01T00:00:00Z',
                assets: [{ name: 'Workbench-Setup-1.1.0-win-x64.exe', state: 'uploaded', size: 1024 }]
            }]),
            openExternal: async url => openedReleases.push(url)
        });
    }
    live = await serveWorkbench(null, error => {
        if (journey === 'completion' &&
            [failedCompletionSnapshot, savedCompletionSnapshotFailure, rejectedCompletionSummary, unavailableCompletionSession].includes(error)) return;
        if (journey !== 'freestyle' || !['DELIVERY_FAILED', 'SKILL_UNAVAILABLE'].includes(error.code)) throw error;
    }, null, {
        list: async () => ({ current: active ? project.path : null, lastOpened: project.path, busy: 0, projects: [project] }),
        open: async ({ path }) => {
            assert.equal(path, project.path);
            live.setProject(board, projectHub, workflowSelection(project.path));
            active = true;
            return { changed: true, name: project.name };
        }
    }, {
        desktopWindow,
        openExternal: async url => {
            openedWebLinks.push(url);
            webLinkDispatch.emit('open', url);
        },
        ...(['freestyle', 'links'].includes(journey) && !desktopWindow ? { onLastTabClosed() {} } : {}),
        computerUse: computerUseReleaseFixture ?? computerUseFixture,
        updates: releaseNotifications,
        motionPreference: {
            load: async () => motionMode,
            set: async mode => { motionMode = mode; }
        },
        appearancePreference: {
            load: async () => appearanceMode,
            set: async value => { appearanceMode = value; }
        },
        ...(journey === 'skill-recommendations' ? { installSkills: async () => { skillInstalls += 1; } } : {}),
        languageAdapters: {
            load: async () => {
                if (adapterReloadGate && adapterReloadGate.skip-- === 0) {
                    const { started, release } = adapterReloadGate;
                    adapterReloadGate = undefined;
                    started.resolve();
                    await release.promise;
                }
                return { ...adapters };
            },
            set: async (key, enabled) => {
                if (adapterSaveGate) {
                    const gate = adapterSaveGate;
                    adapterSaveGate = undefined;
                    await gate.promise;
                }
                if (rejectAdapterSave) {
                    rejectAdapterSave = false;
                    throw new WorkbenchError('INVALID_INPUT', 'Fixture settings save rejected.');
                }
                adapters[key] = enabled;
            }
        },
        desktopZoom: desktopWindow ? action => {
            if (action) window.webContents.setZoomFactor(action === 'reset' ? 1 : 1.3);
            return window.webContents.getZoomFactor();
        } : undefined,
        ...(journey === 'chat' ? { dictation: { status: async () => ({ installed: true }) } } : {}),
        checkSetup: async () => ({ ready: true, authenticated: true, missingSkills: [] })
    });
    window = new BrowserWindow({ show: false, width: journey === 'freestyle' ? 1000 : 750, height: 760,
        ...(desktopWindow ? {
            titleBarStyle: 'hidden',
            titleBarOverlay: process.platform === 'darwin' ? true : { color: '#101119', symbolColor: '#eeedf5', height: 36 }
        } : {}),
        webPreferences: { partition: desktopWindow ? 'workbench-renderer-test-desktop' : 'workbench-renderer-test',
            backgroundThrottling: false, zoomFactor } });
    const contents = window.webContents;
    const sideTabStream = journey === 'links' && !desktopWindow ? Promise.withResolvers() : null;
    const webRequest = contents.session.webRequest;
    if (sideTabStream) {
        const stream = new URL('/api/side-tab/events', live.url);
        webRequest.onResponseStarted({ urls: [`${stream.href}*`] }, ({ statusCode, webContentsId }) => {
            if (webContentsId === contents.id) sideTabStream.resolve(statusCode);
        });
    }
    try {
        await window.loadURL(live.url);
        if (sideTabStream) assert.equal(await Promise.race([sideTabStream.promise, delay(5000, null, { ref: false })]),
            200, 'The side tab opened its authenticated event stream');
    } finally {
        if (sideTabStream) webRequest.onResponseStarted(null);
    }
    assert.ok(Math.abs(contents.getZoomFactor() - zoomFactor) < 0.001, 'The starting window zoom applies on first load');
    contents.debugger.attach();
    await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    await until(`document.querySelector('#welcome-projects button:not(:disabled)')?.textContent.includes('Renderer project')`);
    if (['setup', 'dashboard'].includes(journey)) {
        assert.ok(await contents.executeJavaScript(`!document.querySelector('#workflow-button')?.checkVisibility()`),
            'The welcome screen does not expose a workflow picker');
    }
    assert.equal(await contents.executeJavaScript(`document.querySelector('body > header').classList.contains('desktop-titlebar')`),
        desktopWindow, 'Only the desktop view opts into the custom title bar');
    if (journey === 'setup') await checkHeaderSettings(contents, false, false);
    await contents.executeJavaScript(`document.querySelector('#welcome-projects button').click()`);
    return contents;
}

async function checkHeaderSettings(contents, desktop, inProject) {
    const originalZoom = contents.getZoomFactor();
    const popupGaps = await contents.executeJavaScript(`(() => {
        const header = document.querySelector('body > header').getBoundingClientRect();
        const gear = document.querySelector('#settings-button').getBoundingClientRect();
        return ['#project-button', '#settings-button'].map(selector => {
            const button = document.querySelector(selector);
            button.click();
            const popup = document.getElementById(button.getAttribute('popovertarget')).getBoundingClientRect();
            button.click();
            return [Math.round(popup.top - header.bottom) + 0, Math.round(popup.right - gear.right) + 0];
        });
    })()`);
    assert.deepEqual(popupGaps, [[8, 0], [8, 0]], 'Both popovers align to the same header edges');
    await contents.executeJavaScript(`(() => {
        const button = document.querySelector('#settings-button');
        button.focus();
        button.click();
    })()`);
    await until(`document.querySelector('#settings-menu:popover-open')
        && document.querySelector('#settings-version').textContent === ${JSON.stringify(manifest.version)}`);
    assert.deepEqual(await contents.executeJavaScript(`[
        document.querySelector('#settings-runtime').textContent,
        document.querySelector('#settings-zoom').hidden,
        document.querySelectorAll('#setup-panel').length
    ]`), [desktop ? 'Desktop app' : 'Browser / VS Code side tab', !desktop, 1]);
    const adapter = "document.querySelector('#settings-javascript-typescript')";
    const dotnet = "document.querySelector('#settings-dotnet')";
    await until(`${adapter} && !${adapter}.disabled`);
    assert.equal(await contents.executeJavaScript(`${adapter}.checked`), false);
    assert.equal(await contents.executeJavaScript(`${dotnet}?.checked`), false);
    assert.ok(await contents.executeJavaScript(`(() => {
        const group = document.querySelector('.settings-language');
        const rows = [...group.querySelectorAll('label')];
        const tracks = rows.map(row => row.lastElementChild.getBoundingClientRect());
        return group.querySelector('h3').textContent === 'Language analysis'
            && tracks[0].right === tracks[1].right && rows.every((row, index) => {
                const text = row.firstElementChild.getBoundingClientRect();
                return text.right < tracks[index].left && text.top < tracks[index].bottom && text.bottom > tracks[index].top;
            });
    })()`), 'Language switches sit beside their labels and align at the trailing edge');
    if (desktop) {
        await contents.executeJavaScript(`${dotnet}.focus()`);
        for (const type of ['keyDown', 'keyUp']) {
            await contents.debugger.sendCommand('Input.dispatchKeyEvent', {
                type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32
            });
        }
    } else {
        await contents.executeJavaScript(`${dotnet}.labels[0].firstElementChild.click()`);
    }
    await until(`!${dotnet}.disabled && ${dotnet}.checked && !${adapter}.checked`);
    for (const enabled of [true, false]) {
        await contents.executeJavaScript(`${adapter}.labels[0].firstElementChild.click()`);
        await until(`!${adapter}.disabled && ${adapter}.checked === ${enabled}`);
        await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
        await until(`!document.querySelector('#settings-menu').matches(':popover-open')`);
        await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
        await until(`document.querySelector('#settings-menu:popover-open') && !${adapter}.disabled`);
        assert.equal(await contents.executeJavaScript(`${adapter}.checked`), enabled);
        assert.equal(await contents.executeJavaScript(`${dotnet}.checked`), true);
    }
    await contents.executeJavaScript(`${dotnet}.click()`);
    await until(`!${dotnet}.disabled && !${dotnet}.checked && !${adapter}.checked`);
    const save = adapterSaveGate = Promise.withResolvers();
    const reload = adapterReloadGate = { skip: 1, started: Promise.withResolvers(), release: Promise.withResolvers() };
    try {
        await contents.executeJavaScript(`${dotnet}.click(); document.querySelector('#settings-button').click()`);
        await until(`!document.querySelector('#settings-menu').matches(':popover-open')`);
        await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
        await until(`document.querySelector('#settings-status').textContent.startsWith('Loading settings')`);
        save.resolve();
        await reload.started.promise;
        assert.ok(await contents.executeJavaScript(`${dotnet}.disabled && ${adapter}.disabled`),
            'Reopening during a save keeps both switches disabled until the queued load finishes');
    } finally {
        save.resolve();
        reload.release.resolve();
    }
    await until(`!${dotnet}.disabled && ${dotnet}.checked && !${adapter}.checked`);
    rejectAdapterSave = true;
    await contents.executeJavaScript(`${dotnet}.click()`);
    await until(`!${dotnet}.disabled && ${dotnet}.checked &&
        document.querySelector('#settings-language-status').textContent.includes('Fixture settings save rejected')`);
    await contents.executeJavaScript(`${dotnet}.click()`);
    await until(`!${dotnet}.disabled && !${dotnet}.checked`);
    await until(`document.querySelector('#settings-setup #setup-panel #welcome-copilot-status')?.textContent === 'Copilot signed in'
        && document.querySelector('#welcome-skills-status').textContent === 'Matt Pocock skills ready'`);
    assert.ok(await contents.executeJavaScript(`Boolean(document.querySelector(
        '#settings-setup > #setup-panel ~ section #settings-computer-use-heading'
    )?.checkVisibility())`));
    if (inProject) assert.ok(await contents.executeJavaScript(`document.querySelector('#dashboard')
        && document.querySelector('#settings-menu:popover-open')`));
    if (desktop) {
        assert.ok(await contents.executeJavaScript(`['in', 'out'].every(direction => {
            const button = document.querySelector('#settings-zoom [data-zoom="' + direction + '"]');
            const stroke = getComputedStyle(button.querySelector('.symbol-icon'), '::before');
            return stroke.visibility === 'visible' && stroke.width === '12px'
                && Math.abs(parseFloat(stroke.left) - button.clientWidth / 2) < 1
                && Math.abs(parseFloat(stroke.top) - button.clientHeight / 2) < 1;
        })`));
        await contents.executeJavaScript(`document.querySelector('#settings-zoom [data-zoom="in"]').click()`);
        await until(`document.querySelector('#settings-zoom-value').value === '130%'`);
        assert.ok(Math.abs(contents.getZoomFactor() - 1.3) < 0.001);
        await contents.executeJavaScript(`document.querySelector('#settings-zoom [data-zoom="reset"]').click()`);
        await until(`document.querySelector('#settings-zoom-value').value === '100%'`);
        contents.setZoomFactor(originalZoom);
    }
    await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
    await until(`!document.querySelector('#settings-menu').matches(':popover-open')`);
    if (!inProject) await until(`document.querySelector('.welcome-grid > #setup-panel')`);
}

async function checkDashboardFit(contents) {
    assert.ok(await contents.executeJavaScript(`(() => {
        const body = document.body.getBoundingClientRect();
        return ['body > header', '#dashboard'].every(selector => {
            const rect = document.querySelector(selector).getBoundingClientRect();
            return Math.abs(rect.left - body.left) < 1 && Math.abs(rect.right - body.right) < 1;
        });
    })()`), 'The header and dashboard fill the viewport width');
    const { narrow, area, queue } = await contents.executeJavaScript(`(() => {
        const padding = selector => getComputedStyle(document.querySelector(selector)).padding;
        return { narrow: matchMedia('(max-width: 700px)').matches, area: padding('#active'), queue: padding('.workspace > aside') };
    })()`);
    assert.equal(area, narrow ? '10px' : '15px', 'Work area uses half its previous inset on every side');
    assert.equal(queue, '8px 12px 12px', 'Work queue keeps half its previous top and side insets');
    const shortPanel = await contents.insertCSS('#dashboard > .workspace > * { display: none; }');
    try {
        const layout = await contents.executeJavaScript(`(() => {
            const rect = selector => document.querySelector(selector).getBoundingClientRect();
            const logo = rect('.brand');
            const picker = rect('#project-button');
            return {
                logoTopOffset: Math.round(logo.top - picker.top),
                logoBottomOffset: Math.round(logo.bottom - picker.bottom),
                bottomGap: Math.round(innerHeight - rect('#dashboard > .workspace').bottom)
            };
        })()`);
        assert.ok((layout.logoTopOffset === 0 && layout.logoBottomOffset === 0)
            || (layout.logoTopOffset < 0 && layout.logoBottomOffset < 0),
        'The logo aligns with the project picker or precedes it when the header wraps');
        assert.ok(Math.abs(layout.bottomGap - 12) <= 1,
            `The work panel fills the viewport with a 12px inset (measured ${layout.bottomGap}px)`);
    } finally {
        await contents.removeInsertedCSS(shortPanel);
    }
}

async function checkSetup(contents) {
    await until(`document.querySelector('#active > #chat-dialog[open]') && !document.querySelector('#chat-send').disabled`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#chat-tickets').hidden`));
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const header = getComputedStyle(document.querySelector('body > header'));
        const dashboard = getComputedStyle(document.querySelector('#dashboard'));
        return [header.paddingBlockStart, header.paddingBlockEnd, dashboard.paddingBlockEnd];
    })()`), ['4px', '4px', '12px'], 'The side-tab dashboard uses compact header and bottom padding');
    await checkDashboardFit(contents);
    assert.ok(await contents.executeJavaScript(`(() => {
        const chat = document.querySelector('#active > #chat-dialog');
        return !chat.matches(':modal') && document.querySelector('#new-work-button').disabled
            && document.querySelector('#workflow-button').disabled
            && [...document.querySelectorAll('.workflow-card')].every(button => button.disabled)
            && chat.querySelector('#chat-eyebrow').textContent.includes('/${setupSkill}');
    })()`), 'Unconfigured repositories show an inline skill chat and disable workflow creation');
    const tallWorkArea = await contents.insertCSS('#active:has(> [data-presentation="inline"][open]) { min-height: 1100px; }');
    try {
        const gap = await contents.executeJavaScript(`(() => {
            const active = document.querySelector('#active');
            const dialog = active.querySelector('#chat-dialog');
            return active.getBoundingClientRect().bottom - parseFloat(getComputedStyle(active).paddingBottom)
                - dialog.getBoundingClientRect().bottom;
        })()`);
        assert.ok(Math.abs(gap) < 1, `The embedded setup chat fills a tall work area (gap: ${gap}px)`);
    } finally {
        await contents.removeInsertedCSS(tallWorkArea);
    }
    await contents.executeJavaScript(`document.querySelector('#chat-send').click()`);
    await until(`document.querySelector('#chat-log').textContent.includes('Repository configuration is ready.')
        && !document.querySelector('#chat-finish-complete').disabled`);
    const scrollFixture = await contents.insertCSS('#chat-log { max-height: 24px; } #dashboard { min-height: 150vh; }');
    try {
        await until(`(() => {
            const log = document.querySelector('#chat-log');
            return log.scrollHeight > log.clientHeight && !log.hasAttribute('data-scrolling');
        })()`);
        const thumbColors = `(() => {
            const log = document.querySelector('#chat-log');
            return [log, log.parentElement].map(element => getComputedStyle(element, '::-webkit-scrollbar-thumb').backgroundColor);
        })()`;
        const idle = await contents.executeJavaScript(thumbColors);
        assert.ok(await contents.executeJavaScript(`(() => {
            const canvas = document.createElement('canvas');
            const context = canvas.getContext('2d');
            context.fillStyle = getComputedStyle(document.querySelector('#chat-log'), '::-webkit-scrollbar-thumb').backgroundColor;
            context.fillRect(0, 0, 1, 1);
            return Math.abs(context.getImageData(0, 0, 1, 1).data[3] / 255 - 1 / 3) < 0.01;
        })()`), 'Idle scrollbar thumbs retain one-third opacity');
        await contents.executeJavaScript(`(() => {
            const log = document.querySelector('#chat-log');
            log.scrollTop = log.scrollTop > 0 ? 0 : log.scrollHeight;
        })()`);
        await until(`document.querySelector('#chat-log').hasAttribute('data-scrolling')`);
        const [transcriptThumb, dialogThumb] = await contents.executeJavaScript(thumbColors);
        assert.notEqual(transcriptThumb, idle[0], 'Scrolling reveals the nested transcript thumb');
        assert.equal(dialogThumb, idle[1], 'The transcript does not reveal its parent scrollbar');
        await until(`!document.querySelector('#chat-log').hasAttribute('data-scrolling')`);
        assert.deepEqual(await contents.executeJavaScript(thumbColors), idle, 'The nested thumb dims when idle');
        await contents.executeJavaScript('document.scrollingElement.scrollTop = 100');
        await until(`(() => {
            const page = document.scrollingElement;
            return page.scrollTop > 0 && page.hasAttribute('data-scrolling')
                && getComputedStyle(page, '::-webkit-scrollbar-thumb').backgroundColor !== 'rgba(0, 0, 0, 0)';
        })()`);
        await until(`!document.scrollingElement.hasAttribute('data-scrolling')`);
    } finally {
        await contents.removeInsertedCSS(scrollFixture);
    }
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const composer = document.querySelector('#chat-composer').getBoundingClientRect();
        const dialog = document.querySelector('#chat-dialog');
        const frame = dialog.getBoundingClientRect();
        const style = getComputedStyle(dialog);
        return [
            composer.left - frame.left - parseFloat(style.borderLeftWidth),
            frame.right - composer.right - parseFloat(style.borderRightWidth),
            frame.bottom - composer.bottom - parseFloat(style.borderBottomWidth)
        ].map(Math.round);
    })()`), [16, 16, 16], 'The composer uses the existing bottom inset on both sides');
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const panel = document.querySelector('#chat-finish').getBoundingClientRect();
        const composer = document.querySelector('#chat-composer');
        const box = composer.getBoundingClientRect();
        const style = getComputedStyle(composer);
        return {
            touching: Math.abs(panel.bottom - box.top) < 0.5,
            aligned: Math.abs(panel.left - box.left) < 0.5 && Math.abs(panel.right - box.right) < 0.5,
            corners: [style.borderStartStartRadius, style.borderStartEndRadius]
        };
    })()`), { touching: true, aligned: true, corners: ['0px', '0px'] },
    'The finish panel joins both sides of the composer without rounded corners breaking the seam');
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    await contents.executeJavaScript(`document.querySelector('#chat-finish-complete').click()`);
    await until(`document.querySelector('#active > #chat-dialog').getAnimations()
        .some(animation => animation.animationName === 'surface-dismiss')`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#new-work-button').disabled`),
        'Workflow creation stays disabled while setup exits');
    await until(`document.querySelector('.workflow-graph .step.current')`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#new-work-button').disabled
        && !document.querySelector('#workflow-button').disabled && !document.querySelector('#chat-dialog').open`),
    'Finishing setup restores the normal dashboard and unlocks workflow creation');
    await checkWorkflowPicker(contents);
}

function inputControls(contents) {
    const pointer = (type, x, y, options = {}) => contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, ...options });
    const clickAt = async (x, y) => {
        await pointer('mousePressed', x, y, { button: 'left', clickCount: 1 });
        await pointer('mouseReleased', x, y, { button: 'left', clickCount: 1 });
    };
    const escape = async () => {
        for (const type of ['keyDown', 'keyUp']) {
            await contents.debugger.sendCommand('Input.dispatchKeyEvent', {
                type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27
            });
        }
    };
    return { pointer, clickAt, escape };
}

async function checkWorkflowPicker(contents) {
    const originalWidth = await contents.executeJavaScript('innerWidth');
    const callsBefore = createWorkCalls;
    assert.ok(await contents.executeJavaScript(`(() => {
        const title = document.querySelector('.home-link');
        const button = document.querySelector('#workflow-button');
        const project = document.querySelector('#project-picker');
        return button.checkVisibility() && !button.disabled && button.textContent.includes('Pick your path')
            && Boolean(title.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING)
            && Boolean(button.compareDocumentPosition(project) & Node.DOCUMENT_POSITION_FOLLOWING)
            && !document.querySelector('#dashboard .workflow-card');
    })()`), 'The workflow picker precedes the project picker and replaces the dashboard catalog');
    const key = async (key, code, windowsVirtualKeyCode) => {
        for (const type of ['keyDown', 'keyUp']) {
            await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode });
        }
    };
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: 1000, height: 500, deviceScaleFactor: 0, mobile: false
    });
    await contents.executeJavaScript(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
    await contents.executeJavaScript(`document.querySelector('#workflow-button').focus()`);
    await key(' ', 'Space', 32);
    await until(`document.querySelector('#workflow-menu').matches(':popover-open')`);
    const pickerPosition = await contents.executeJavaScript(`(() => {
        const button = document.querySelector('#workflow-button').getBoundingClientRect();
        const menu = document.querySelector('#workflow-menu').getBoundingClientRect();
        return { buttonLeft: button.left, buttonBottom: button.bottom, menuLeft: menu.left, menuTop: menu.top };
    })()`);
    assert.ok(Math.abs(pickerPosition.menuLeft - pickerPosition.buttonLeft) <= 1
        && pickerPosition.menuTop >= pickerPosition.buttonBottom,
    `The workflow panel opens below and aligned with its trigger: ${JSON.stringify(pickerPosition)}`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const menu = document.querySelector('#workflow-menu');
        const cards = [...menu.querySelectorAll('.workflow-card')];
        const cardRects = cards.map(card => card.getBoundingClientRect());
        return { open: menu.matches(':popover-open'),
            reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
            twoColumns: cardRects.length > 1 && Math.abs(cardRects[0].top - cardRects[1].top) < 1
                && cardRects[0].left !== cardRects[1].left,
            titles: cards.map(card => card.querySelector('h3').textContent),
            descriptions: cards.map(card => card.querySelector('p').textContent) };
    })()`), { open: true, reducedMotion: true, twoColumns: true,
        titles: workflowCatalog.map(flow => flow.title),
        descriptions: workflowCatalog.map(flow => flow.description) },
    'Keyboard opens the full two-column catalog when reduced motion is requested');
    const { root } = await contents.debugger.sendCommand('DOM.getDocument');
    const { nodeId } = await contents.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#workflow-button' });
    const { nodes } = await contents.debugger.sendCommand('Accessibility.getPartialAXTree', { nodeId });
    assert.ok(nodes[0].properties.some(property => property.name === 'expanded' && property.value.value === true),
        'The open state is exposed to assistive technology');
    await key('Tab', 'Tab', 9);
    await until(`document.activeElement === document.querySelector('#workflow-menu .workflow-card')`);
    assert.ok(await contents.executeJavaScript(`document.activeElement === document.querySelector('#workflow-menu .workflow-card')`),
        'Tab reaches the first workflow from the trigger');
    await until(`!document.querySelector('#workflow-preview').hidden`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const card = document.querySelector('#workflow-menu .workflow-card');
        const preview = document.querySelector('#workflow-preview');
        return {
            inPopover: preview.parentElement === document.querySelector('#workflow-menu'),
            description: card.getAttribute('aria-describedby'),
            title: preview.getAttribute('aria-label'),
            steps: [...preview.querySelectorAll('.step strong')].map(node => node.textContent),
            disabled: [...preview.querySelectorAll('.step')].every(node => node.disabled),
            fittedWidth: Math.abs(preview.getBoundingClientRect().width - Math.min(
                preview.querySelector('.workflow-graph').getBoundingClientRect().width + 32, innerWidth - 16)) <= 1,
            visible: !preview.hidden
        };
    })()`), { inPopover: true, description: 'workflow-preview',
        title: `${workflowCatalog[0].title} workflow preview`,
        steps: workflowCatalog[0].steps.map(step => step.title), disabled: true, fittedWidth: true, visible: true },
    'Focusing a guided workflow shows its read-only graph in the picker top layer');
    await key('Escape', 'Escape', 27);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#workflow-preview').hidden
        && document.querySelector('#workflow-menu').matches(':popover-open')
        && !document.activeElement.hasAttribute('aria-describedby')`),
    'Escape dismisses the graph preview without closing the picker');
    await key('Escape', 'Escape', 27);
    await until(`!document.querySelector('#workflow-menu').matches(':popover-open')
        && document.activeElement === document.querySelector('#workflow-button')`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#workflow-menu').matches(':popover-open')
        && document.activeElement === document.querySelector('#workflow-button')
        && !document.querySelector('#new-work-dialog').open`),
    'Escape dismisses the picker and returns focus without starting work');
    await contents.executeJavaScript(`document.querySelector('#workflow-button').click()`);
    const hoverPoint = await contents.executeJavaScript(`(() => {
        const rect = document.querySelector('#workflow-menu .workflow-card:nth-child(2)').getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...hoverPoint });
    await until(`!document.querySelector('#workflow-preview').hidden`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const preview = document.querySelector('#workflow-preview');
        const rect = preview.getBoundingClientRect();
        return preview.getAttribute('aria-label') === ${JSON.stringify(`${workflowCatalog[1].title} workflow preview`)}
            && rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
    })()`), 'Hovering another workflow shows its graph within the viewport');
    for (const id of ['optimization', 'simplification']) {
        const title = workflowCatalog.find(flow => flow.id === id).title;
        await contents.executeJavaScript(`[...document.querySelectorAll('#workflow-menu .workflow-card')]
            .find(card => card.querySelector('h3').textContent === ${JSON.stringify(title)}).focus()`);
        await until(`!document.querySelector('#workflow-preview').hidden &&
            document.querySelector('#workflow-preview').getAttribute('aria-label') === ${JSON.stringify(`${title} workflow preview`)}`);
        assert.ok(await contents.executeJavaScript(`(() => {
            const preview = document.querySelector('#workflow-preview');
            return getComputedStyle(preview).backgroundColor === (() => {
                    const probe = document.createElement('span');
                    probe.style.color = 'var(--work-surface)';
                    preview.append(probe);
                    const result = getComputedStyle(probe).color;
                    probe.remove();
                    return result;
                })();
        })()`), `${id} preview uses the normal surface rather than its bright accent`);
    }
    await inputControls(contents).clickAt(2, 2);
    await until(`!document.querySelector('#workflow-menu').matches(':popover-open')`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#workflow-preview').hidden
        && !document.querySelector('#new-work-dialog').open`),
        'Clicking outside dismisses the picker without starting work');
    await contents.executeJavaScript(`document.querySelector('#workflow-button').click(); document.querySelector('#workflow-button').click()`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#workflow-menu').matches(':popover-open')`),
        'The trigger also closes the picker');
    await contents.executeJavaScript(`document.querySelector('#workflow-button').click();
        document.querySelector('#workflow-menu .workflow-card:last-child').focus()`);
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.ok(await contents.executeJavaScript(`document.querySelector('#workflow-preview').hidden`),
        'Freestyle has no graph preview');
    await contents.executeJavaScript(`[...document.querySelectorAll('#workflow-menu .workflow-card')]
        .find(card => card.querySelector('h3').textContent === 'Find a way').click()`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#workflow-menu').matches(':popover-open')
        && document.querySelector('#new-work-dialog').open
        && document.querySelector('#workflow').value === 'wayfinder'
        && document.querySelector('#title').type === 'text'
        && document.querySelector('#context').tagName === 'TEXTAREA'
        && document.activeElement === document.querySelector('#title')`),
    'Selecting Wayfinder opens the shared goal-and-context creation form');
    await contents.executeJavaScript(`document.querySelector('#new-work-close').click()`);
    assert.equal(createWorkCalls, callsBefore, 'Selecting and cancelling Wayfinder does not create work');
    await contents.executeJavaScript(`document.querySelector('#workflow-button').click()`);
    await until(`document.querySelector('#workflow-menu').matches(':popover-open')`);
    await contents.executeJavaScript(`document.querySelector('#workflow-menu .workflow-card:last-child').focus()`);
    await new Promise(resolve => setTimeout(resolve, 450));
    await contents.executeJavaScript(`
        document.querySelector('#workflow-menu .workflow-card:last-child').click()`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#workflow-menu').matches(':popover-open')
        && document.querySelector('#new-work-dialog').open && document.querySelector('#workflow').value === 'freestyle'
        && document.activeElement === document.querySelector('#title')`),
    'Selecting Freestyle opens the existing creation dialog with the selected workflow and title focused');
    await contents.executeJavaScript(`document.querySelector('#new-work-close').click()`);
    assert.equal(createWorkCalls, callsBefore, 'Browsing and cancelling do not create work');
    await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: 380, height: 400, deviceScaleFactor: 0, mobile: false
    });
    const triggerCenter = await contents.executeJavaScript(`(() => {
        const { left, top, width, height } = document.querySelector('#workflow-button').getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
    })()`);
    await inputControls(contents).clickAt(triggerCenter.x, triggerCenter.y);
    await until(`document.querySelector('#workflow-menu').matches(':popover-open')`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const menu = document.querySelector('#workflow-menu');
        const scroll = menu.querySelector('.scroll-popover-body');
        const cards = [...menu.querySelectorAll('.workflow-card')];
        const cardRects = cards.map(card => card.getBoundingClientRect());
        const rect = menu.getBoundingClientRect();
        const button = document.querySelector('#workflow-button').getBoundingClientRect();
        return menu.matches(':popover-open') && rect.left >= 0 && rect.right <= innerWidth
            && rect.top >= 0 && rect.bottom <= innerHeight && scroll.scrollHeight > scroll.clientHeight
            && rect.top >= button.bottom && rect.left < button.right && rect.right > button.left
            && scroll.scrollWidth <= scroll.clientWidth
            && cardRects.length > 1 && cardRects[1].top > cardRects[0].top
            && Math.abs(cardRects[0].left - cardRects[1].left) < 1;
    })()`), 'The narrow picker stays below its trigger within the viewport and scrolls a single column');
    await contents.executeJavaScript(`document.querySelector('#workflow-menu .workflow-card').focus()`);
    await until(`!document.querySelector('#workflow-preview').hidden`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const preview = document.querySelector('#workflow-preview');
        const rect = preview.getBoundingClientRect();
        const graph = preview.querySelector('.graph-viewport');
        return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight
            && graph.scrollWidth > graph.clientWidth && getComputedStyle(graph).overflowX === 'auto';
    })()`), 'The narrow preview stays visible and allows horizontal graph scrolling');
    await key('Escape', 'Escape', 27);
    await contents.executeJavaScript(`document.querySelector('#workflow-menu .scroll-popover-body').scrollTop = 10000`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#workflow-menu .scroll-popover-body').scrollTop > 0`),
        'The last choices are reachable by scrolling');
    await key('Escape', 'Escape', 27);
    await until(`!document.querySelector('#workflow-menu').matches(':popover-open')`);
    await contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    await until(`innerWidth === ${originalWidth}`);
}

const resolveCssColor = `(scope, value) => {
    const probe = document.createElement('span');
    probe.style.color = value;
    scope.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
}`;

async function checkWorkflowListScrollbar(contents) {
    const shortQueue = await contents.insertCSS('.item-list { min-height: 0; max-height: 70px; }');
    try {
        assert.deepEqual(await contents.executeJavaScript(`Array.from(
            document.querySelectorAll('.workspace > aside .item-list'), list => {
                const queue = list.closest('aside').getBoundingClientRect();
                const card = list.querySelector('.item').getBoundingClientRect();
                const border = parseFloat(getComputedStyle(list.closest('aside')).borderRightWidth);
                return [list.scrollHeight > list.clientHeight,
                    Math.round(card.left - queue.left), Math.round(queue.right - border - card.right)];
            })`), [[true, 12, 12], [true, 12, 12]], 'Both workflow lists keep equal card insets when scrolling');
        assert.ok(await contents.executeJavaScript(`Array.from(document.querySelectorAll('.workspace > aside .item-list'), list => {
            const track = getComputedStyle(list, '::-webkit-scrollbar-track').backgroundColor;
            return track !== 'rgba(0, 0, 0, 0)' && track !== 'transparent'
                && parseFloat(getComputedStyle(list, '::-webkit-scrollbar-track').borderTopLeftRadius) > 0
                && getComputedStyle(list, '::-webkit-scrollbar-corner').backgroundColor === track;
        })`), 'Scrollbar tracks and corners have a visible background');
        await contents.executeJavaScript(`(() => {
            const list = document.querySelector('#open-work .item-list');
            list.scrollTop = list.scrollHeight;
        })()`);
        await until(`(() => {
            const list = document.querySelector('#open-work .item-list');
            return list.scrollTop > 0 && list.hasAttribute('data-scrolling')
                && getComputedStyle(list, '::-webkit-scrollbar-thumb').backgroundColor !== 'rgba(0, 0, 0, 0)';
        })()`);
        await until(`(() => {
            const list = document.querySelector('#open-work .item-list');
            const context = document.createElement('canvas').getContext('2d');
            context.fillStyle = getComputedStyle(list, '::-webkit-scrollbar-thumb').backgroundColor;
            context.fillRect(0, 0, 1, 1);
            return !list.hasAttribute('data-scrolling')
                && Math.abs(context.getImageData(0, 0, 1, 1).data[3] / 255 - 1 / 3) < 0.01;
        })()`);
        await contents.executeJavaScript(`document.querySelector('#open-work .item-list').scrollTop = 0`);
    } finally {
        await contents.removeInsertedCSS(shortQueue);
    }
}

const arrowEndLengths = `path => {
    const segments = [...path.getAttribute('d').matchAll(/[MLQ] ([^MLQ]+)/g)]
        .map(([, coordinates]) => coordinates.trim().split(/\\s+/).map(Number));
    const [start, firstBend] = segments;
    const lastBend = segments.at(-2);
    const end = segments.at(-1);
    const marker = document.getElementById(path.getAttribute('marker-end').slice(5, -1));
    const tip = marker.firstElementChild.getBBox();
    return [firstBend[0] - start[0], end[0] + tip.x + tip.width - Number(marker.getAttribute('refX')) - lastBend.at(-2)];
}`;

async function checkDashboard(contents) {
    await until(`document.querySelector('#project-list .project-option[aria-current="true"]')`);
    await assertWorkflowLabelsClear(contents, false);
    assert.ok(await contents.executeJavaScript(`(() => {
        const button = document.querySelector('#workflow-button');
        const title = document.querySelector('.home-link').getBoundingClientRect();
        const project = document.querySelector('#project-button').getBoundingClientRect();
        const rect = button.getBoundingClientRect();
        return button.checkVisibility() && !button.disabled && button.textContent.includes('Pick your path')
            && (rect.top > title.top || rect.left >= title.right)
            && (project.top > rect.top || rect.right <= project.left);
    })()`), 'The workflow picker is available between the title and project picker');
    await checkWorkflowPicker(contents);
    await checkDashboardFit(contents);
    const titlebar = await contents.executeJavaScript(`(() => {
        const header = document.querySelector('.desktop-titlebar');
        const logo = header.querySelector('.home-link');
        const picker = header.querySelector('.project-picker');
        const drag = element => getComputedStyle(element).getPropertyValue('-webkit-app-region');
        const overlay = navigator.windowControlsOverlay?.getTitlebarAreaRect();
        return {
            regions: [drag(header), drag(logo), drag(picker), drag(header.querySelector('#workflow-button'))],
            clear: Boolean(overlay?.width && logo.getBoundingClientRect().left >= overlay.left
                && picker.getBoundingClientRect().right <= overlay.right
                && header.getBoundingClientRect().bottom >= overlay.bottom)
        };
    })()`);
    assert.deepEqual(titlebar, { regions: ['drag', 'no-drag', 'no-drag', 'no-drag'], clear: true });
    const headerSize = await contents.executeJavaScript(`(() => {
        const header = document.querySelector('.desktop-titlebar');
        const controls = [...header.querySelectorAll('.brand, h1, #project-button, #refresh')];
        const size = () => controls.map(control => {
            const { width, height } = control.getBoundingClientRect();
            return [width, height];
        });
        const compact = { height: header.getBoundingClientRect().height, contents: size() };
        header.style.paddingBlock = '16px';
        const regularHeight = header.getBoundingClientRect().height;
        const regularContents = size();
        header.style.removeProperty('padding-block');
        return { saved: Math.round(regularHeight - compact.height), unchanged: JSON.stringify(compact.contents) === JSON.stringify(regularContents) };
    })()`);
    assert.deepEqual(headerSize, { saved: 24, unchanged: true }, 'The desktop header saves 24px without shrinking its contents');
    assert.equal(await contents.executeJavaScript(`getComputedStyle(document.querySelector('#dashboard')).paddingBlockEnd`),
        '12px', 'The dashboard keeps only a small bottom inset');
    const scroll = await contents.executeJavaScript(`(() => {
        const header = document.querySelector('.desktop-titlebar');
        const page = document.querySelector('#dashboard');
        const root = document.scrollingElement;
        const before = header.getBoundingClientRect().top;
        page.scrollTop = 200;
        const result = {
            rootOverflow: root.scrollHeight - root.clientHeight,
            contentScrolled: page.scrollTop > 0,
            startsBelowTitlebar: page.getBoundingClientRect().top >= header.getBoundingClientRect().bottom,
            pinned: header.getBoundingClientRect().top === before
        };
        page.scrollTop = 0;
        return result;
    })()`);
    assert.deepEqual(scroll, { rootOverflow: 0, contentScrolled: true, startsBelowTitlebar: true, pinned: true },
        'The desktop scrollbar belongs to the content below the title bar, not the window');
    contents.setZoomFactor(1);
    const originalContentSize = window.getContentSize();
    window.setContentSize(1157, 768);
    await until('document.documentElement.clientWidth === 1157');
    const scrollbarStartsBelowTitlebar = await contents.executeJavaScript(`(() => {
        const header = document.querySelector('.desktop-titlebar').getBoundingClientRect();
        const page = document.querySelector('#dashboard');
        const { right, top } = page.getBoundingClientRect();
        const x = right - 2;
        const hit = document.elementFromPoint(x, header.bottom - 2);
        return header.right === right && top === header.bottom
            && Boolean(hit?.closest('.desktop-titlebar'))
            && page.scrollHeight > page.clientHeight;
    })()`);
    assert.equal(scrollbarStartsBelowTitlebar, true, 'The right edge above the content scrollbar is part of the title bar');
    const { pointer } = inputControls(contents);
    await until(`document.documentElement.hasAttribute('data-scrollbars-ready')`);
    const rail = await contents.executeJavaScript(`(() => {
        const page = document.querySelector('#dashboard');
        const { right, top, bottom } = page.getBoundingClientRect();
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = (${resolveCssColor})(page, 'var(--muted)');
        ctx.fillRect(0, 0, 1, 1);
        const [red, green, blue] = ctx.getImageData(0, 0, 1, 1).data;
        return { x: right - (page.offsetWidth - page.clientWidth) / 2, top: top + 8, bottom: bottom - 8,
            scale: devicePixelRatio, width: page.clientWidth, thumbColor: [blue, green, red] };
    })()`);
    const thumbPosition = async () => {
        const image = await contents.capturePage();
        const { width, height } = image.getSize();
        const bitmap = image.toBitmap();
        const x = Math.floor(rail.x * rail.scale);
        let run = 0;
        for (let y = Math.ceil(rail.top * rail.scale); y < Math.min(height, rail.bottom * rail.scale); y++) {
            const offset = 4 * (y * width + x);
            run = rail.thumbColor.every((channel, i) => Math.abs(bitmap[offset + i] - channel) <= 6) ? run + 1 : 0;
            if (run === 4) return (y - run + 1) / rail.scale;
        }
        return null;
    };
    const waitForPaintedThumb = async message => {
        let top = await thumbPosition();
        for (let attempt = 0; top === null && attempt < 10; attempt++) {
            await delay(30);
            top = await thumbPosition();
        }
        assert.notEqual(top, null, message);
        return top;
    };
    await pointer('mouseMoved', 200, rail.top + 10);
    await until(`!document.querySelector('#dashboard').matches('[data-scrolling], [data-scrollbar-hover]')`);
    await delay(200);
    assert.equal(await thumbPosition(), null, 'The idle scrollbar is not painted at full opacity');
    await pointer('mouseWheel', 200, rail.top + 10, { deltaX: 0, deltaY: 400 });
    await until(`document.querySelector('#dashboard[data-scrolling]')?.scrollTop > 0`);
    await waitForPaintedThumb('Scrolling paints the native thumb');
    assert.equal(await contents.executeJavaScript(`document.querySelector('#dashboard').clientWidth`), rail.width);
    await until(`!document.querySelector('#dashboard').hasAttribute('data-scrolling')`);
    await delay(200);
    assert.equal(await thumbPosition(), null, 'The scrollbar dims again after scrolling');
    await pointer('mouseMoved', rail.x, rail.top);
    await until(`(() => {
        const page = document.querySelector('#dashboard');
        return page.hasAttribute('data-scrollbar-hover');
    })()`);
    const thumbTop = await waitForPaintedThumb('Hovering the scrollbar track reveals the thumb');
    const scrollBeforeDrag = await contents.executeJavaScript(`document.querySelector('#dashboard').scrollTop`);
    await pointer('mouseMoved', rail.x, thumbTop + 8);
    await pointer('mousePressed', rail.x, thumbTop + 8, { button: 'left', buttons: 1, clickCount: 1 });
    await delay(50);
    await pointer('mouseMoved', rail.x, thumbTop + 48, { button: 'left', buttons: 1 });
    await until(`document.querySelector('#dashboard').scrollTop !== ${scrollBeforeDrag}`);
    await until(`!document.querySelector('#dashboard').hasAttribute('data-scrolling')`);
    await delay(200);
    assert.notEqual(await thumbPosition(), null, 'The scrollbar stays visible while held during a drag');
    await pointer('mouseReleased', rail.x, thumbTop + 48, { button: 'left', clickCount: 1 });
    await pointer('mouseMoved', 200, rail.top + 10);
    await until(`!document.querySelector('#dashboard').matches('[data-scrolling], [data-scrollbar-hover]')`);
    await delay(200);
    assert.equal(await thumbPosition(), null, 'The scrollbar dims after release and pointer exit');
    await contents.executeJavaScript(`document.querySelector('#dashboard').scrollTop = 0`);
    await checkWorkflowListScrollbar(contents);
    await checkHeaderSettings(contents, true, true);
    window.setContentSize(...originalContentSize);
    contents.setZoomFactor(1.25);
    await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: 2400, height: 760, deviceScaleFactor: 0, mobile: false
    });
    await until(`document.documentElement.clientWidth > 1540`);
    const wideLayout = await contents.executeJavaScript(`(() => {
        const viewport = document.documentElement.clientWidth;
        const edges = (selector, rightEdge = viewport) => {
            const {left, right} = document.querySelector(selector).getBoundingClientRect();
            return [Math.round(left), Math.round(rightEdge - right) + 0];
        };
        return {
            edges: [edges('body > header'), edges('#dashboard'),
                edges('#dashboard > .workspace', document.querySelector('#dashboard').clientWidth)],
            workAreaPadding: getComputedStyle(document.querySelector('#active')).padding
        };
    })()`);
    assert.deepEqual(wideLayout, { edges: [[0, 0], [0, 0], [38, 38]], workAreaPadding: '15px' });
    assert.ok(await contents.executeJavaScript(`(() => {
        const title = document.querySelector('.active-heading .active-title').getBoundingClientRect();
        const close = document.querySelector('.active-heading .close-toggle').getBoundingClientRect();
        const centerY = rect => rect.top + rect.height / 2;
        return Math.abs(centerY(title) - centerY(close)) <= 1 && close.left >= title.right;
    })()`), 'Close is vertically centered beside the active title');
    await until(`document.querySelector('#project-list .project-option[aria-current="true"]')`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const name = document.querySelector('#project-list .project-option[aria-current="true"] .project-option-name');
        return name.textContent === 'Renderer project' && ['none', 'normal'].includes(getComputedStyle(name, '::after').content);
    })()`), 'The current project retains its selected state without a checkmark');
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const button = document.querySelector('#project-button');
        const menu = document.querySelector('#project-menu');
        button.click();
        const open = menu.matches(':popover-open') && getComputedStyle(button.querySelector('.project-chevron')).rotate === '0deg';
        const animationCount = menu.getAnimations().length + button.querySelector('.project-chevron').getAnimations().length;
        menu.hidePopover();
        return { open, animationCount };
    })()`), { open: true, animationCount: 0 }, 'Reduced motion opens the picker and flips its chevron immediately');
    await contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    await until(`document.documentElement.clientWidth < 700`);
    await contents.executeJavaScript(`(() => {
        const row = document.querySelector('[data-work-id="fixture"] .item-select');
        row.focus();
        const viewport = document.querySelector('.graph-viewport');
        window.dashboardFixture = { row, viewport, card: document.querySelector('.workflow-card') };
    })()`);
    await until(`!document.querySelector('#refresh').hasAttribute('aria-busy')`);
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    const pickerTransitionAngle = `(() => {
        const menu = document.querySelector('#project-menu');
        const chevron = document.querySelector('#project-button .project-chevron');
        const transitions = menu.getAnimations().map(animation => animation.transitionProperty);
        const rotation = chevron.getAnimations().find(animation => animation.transitionProperty === 'rotate');
        if (!rotation || !transitions.includes('opacity') || !transitions.includes('transform')) return null;
        const time = rotation.currentTime;
        rotation.currentTime = rotation.effect.getComputedTiming().duration / 2;
        const angle = getComputedStyle(chevron).rotate;
        rotation.currentTime = time;
        return angle;
    })()`;
    await contents.executeJavaScript(`document.querySelector('#project-button').click()`);
    assert.equal(await until(pickerTransitionAngle), '90deg', 'The chevron rotates counterclockwise from up to down');
    await until(`getComputedStyle(document.querySelector('#project-menu')).opacity === '1'
        && !document.querySelector('#project-button .project-chevron').getAnimations().length`);
    await contents.executeJavaScript(`document.querySelector('#project-menu').hidePopover()`);
    assert.equal(await until(pickerTransitionAngle), '90deg', 'The chevron returns along the same arc');
    await until(`getComputedStyle(document.querySelector('#project-menu')).display === 'none'
        && getComputedStyle(document.querySelector('#project-button .project-chevron')).rotate === '180deg'`);
    // This check needs actual iteration events from the hidden test window.
    contents.beginFrameSubscription(true, () => {});
    try {
        queue.find(item => item.id === 'false-4').title = 'Changed outside the active view';
        dashboardRefreshGate = Promise.withResolvers();
        try {
            await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
            await until(`document.querySelector('#refresh[aria-busy="true"] svg')?.getAnimations().length`);
            await until(`document.querySelector('#refresh[aria-busy="true"] svg')
                ?.getAnimations()[0]?.effect.getComputedTiming().currentIteration >= 1`);
            assert.ok(await contents.executeJavaScript(`(() => {
                const button = document.querySelector('header #project-button + #refresh');
                const { width, height } = button.getBoundingClientRect();
                return width > 0 && width === height && !document.querySelector('.status-row');
            })()`), 'Refresh is a square header icon and the status row is removed');
        } finally {
            dashboardRefreshGate.resolve();
            dashboardRefreshGate = undefined;
        }
        await until(`document.querySelector('[data-work-id="false-4"] .item-select').textContent === 'Changed outside the active view'`);
        await until(`!document.querySelector('#refresh svg').getAnimations().length`);
        await contents.executeJavaScript(`(() => {
            const button = document.querySelector('#refresh');
            button.dataset.turns = '0';
            button.querySelector('svg').addEventListener('animationiteration', () => {
                button.dataset.turns = String(Number(button.dataset.turns) + 1);
            });
            document.querySelector('#refresh-status').textContent = '';
            button.click();
        })()`);
        await until(`document.querySelector('#refresh-status').textContent === 'Dashboard refreshed.'`);
        await until(`!document.querySelector('#refresh svg').getAnimations().length`);
        assert.equal(await contents.executeJavaScript(`document.querySelector('#refresh').dataset.turns`), '1',
            'A fast manual refresh makes exactly one turn');
    } finally {
        contents.endFrameSubscription();
    }
    dashboardRefreshGate = Promise.withResolvers();
    dashboardRefreshStarted = Promise.withResolvers();
    try {
        await Promise.race([
            dashboardRefreshStarted.promise,
            delay(4500, undefined, { ref: false }).then(() => assert.fail('Background refresh did not start'))
        ]);
        assert.ok(await contents.executeJavaScript(`(() => {
            const button = document.querySelector('#refresh');
            return !button.hasAttribute('aria-busy') && !button.querySelector('svg').getAnimations().length;
        })()`), 'A background refresh does not animate the button');
    } finally {
        dashboardRefreshGate.resolve();
        dashboardRefreshGate = dashboardRefreshStarted = undefined;
    }
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    assert.ok(await contents.executeJavaScript(`(() => {
        const { row, viewport, card } = window.dashboardFixture;
        return document.activeElement === row && viewport === document.querySelector('.graph-viewport')
            && card === document.querySelector('.workflow-card');
    })()`), 'An unrelated refresh preserves queue focus, the catalogue, and the active graph');
    const graphScroll = await contents.executeJavaScript(`(() => {
        const viewport = document.querySelector('.graph-viewport');
        const context = document.querySelector('.work-context');
        const removed = new Set();
        const observer = new MutationObserver(records => records.forEach(record =>
            record.removedNodes.forEach(node => removed.add(node))));
        observer.observe(viewport.parentNode, { childList: true });
        Object.assign(window.dashboardFixture, { context, removed, observer });
        viewport.scrollLeft = viewport.scrollWidth;
        viewport.focus({ preventScroll: true });
        return viewport.scrollLeft;
    })()`);
    assert.ok(graphScroll > 0, 'The fixture graph overflows the narrow viewport');
    work.title = 'Updated renderer fixture';
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('.active-title').textContent === 'Updated renderer fixture'`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const { viewport, context, removed, observer } = window.dashboardFixture;
        observer.disconnect();
        return !removed.has(viewport) && !removed.has(context)
            && viewport === document.querySelector('.graph-viewport')
            && context === document.querySelector('.work-context') && document.activeElement === viewport;
    })()`), 'Changing the dashboard heading leaves the focused graph and work context mounted');
    work.project = { ...work.project, tickets: [{ ...work.project.tickets[0], title: 'Updated graph ticket' }, ...work.project.tickets.slice(1)] };
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('.graph-viewport')?.textContent.includes('Updated graph ticket')`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const viewport = document.querySelector('.graph-viewport');
        return [viewport.scrollLeft, document.activeElement === viewport];
    })()`), [graphScroll, true], 'A same-work redraw restores graph scroll and focus');
    await contents.executeJavaScript(`document.querySelector('.graph-viewport').scrollLeft = 0`);
    const refreshCenter = await contents.executeJavaScript(`(() => {
        document.querySelector('#refresh-status').textContent = '';
        const { left, top, width, height } = document.querySelector('#refresh').getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
    })()`);
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...refreshCenter });
    await until(`(() => {
        const tip = document.querySelector('#workbench-tooltip[role="tooltip"]:not([hidden])');
        return tip?.textContent.includes('workflow and ticket updates')
            && tip.textContent.includes('after editing a spec or ticket outside Workbench')
            && document.querySelector('#refresh').getAttribute('aria-describedby') === tip.id;
    })()`);
    for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]]) {
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...refreshCenter, button: 'left', buttons, clickCount: 1 });
    }
    await until(`document.querySelector('#refresh-status')?.checkVisibility()
        && document.querySelector('#refresh-status').textContent === 'Dashboard refreshed.'`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#workbench-tooltip').hidden`),
        'The tooltip clears when refresh feedback appears');
    assert.equal(await contents.executeJavaScript(`document.querySelector('#refresh svg').getAnimations().length`), 0,
        'Reduced motion leaves only the refresh status');
    await contents.executeJavaScript(`(() => {
        const context = document.querySelector('#active .work-context');
        context.open = true;
        context.querySelector('.context-heading button').click();
        const draft = context.querySelector('#context-editor');
        draft.value = 'Unsaved context';
        draft.dispatchEvent(new Event('input'));
        document.querySelector('#refresh').click();
    })()`);
    await until(`document.querySelector('#refresh-status').textContent === 'Finish your current action or edits before refreshing.'`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#context-editor').value`), 'Unsaved context');
    await contents.executeJavaScript(`document.querySelector('#context-editor').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        document.querySelector('#active .work-context').open = false`);
    assert.equal(await contents.executeJavaScript(`(() => {
        const node = document.querySelector('.workflow-graph .step.current');
        const graph = node.closest('.workflow-graph');
        const edges = graph.querySelector('.graph-edges');
        const tickets = graph.querySelector('.node-tickets');
        return node.getBoundingClientRect().width > 0 && edges.clientWidth === graph.clientWidth
            && edges.querySelectorAll('[data-from="tickets"] path').length === 2
            && edges.querySelector('[data-from="implement"][data-to="implement"] path').getTotalLength() > 0
            && tickets.clientHeight > 0 && tickets.scrollHeight > tickets.clientHeight;
    })()`), true);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const rows = [...document.querySelectorAll('#active .node-tickets li')].slice(0, 2);
        return rows.map(row => {
            const icon = row.querySelector('svg');
            return [icon.parentElement.dataset.ticketState, icon.getAnimations().length];
        });
    })()`), [['ready', 0], ['blocked', 0]], 'Workflow card tickets show static ready and blocked icons');
    const dashboardArrowEnds = await contents.executeJavaScript(`(() => {
        const path = document.querySelector('#active .graph-edge[data-from="tickets"][data-to="implement-spec"] > path');
        return (${arrowEndLengths})(path);
    })()`);
    assert.ok(dashboardArrowEnds[0] > 0 && Math.abs(dashboardArrowEnds[0] - dashboardArrowEnds[1]) < 0.1,
        `Bent dashboard arrow ends have equal visible lengths: ${dashboardArrowEnds}`);
    await contents.executeJavaScript(`document.querySelector('[data-work-id="false-0"] .item-select').click()`);
    await until(`document.querySelector('.workflow-graph .step.skipped[data-step-id="implement"]')`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const svg = document.querySelector('.workflow-graph .graph-edges');
        const dotted = svg.querySelectorAll('.graph-edge:is([data-from="implement"], [data-to="implement"]) > path');
        const grey = (${resolveCssColor})(svg, 'var(--muted)');
        const confirmed = svg.querySelector('[data-from="tickets"][data-to="implement-spec"] > path');
        const future = svg.querySelector('[data-from="implement-spec"][data-to="review"] > path');
        return dotted.length === 3 && Array.from(dotted).every(path => {
            const markerId = path.getAttribute('marker-end').slice(5, -1);
            const stroke = getComputedStyle(path).stroke;
            return getComputedStyle(path).strokeDasharray !== 'none' && stroke === grey
                && getComputedStyle(path).strokeWidth === getComputedStyle(future).strokeWidth
                && getComputedStyle(document.getElementById(markerId).firstElementChild).fill === stroke;
        }) && confirmed.parentElement.matches('.taken')
            && getComputedStyle(confirmed).strokeDasharray === 'none' && getComputedStyle(future).strokeDasharray === 'none';
    })()`), 'Incoming, outgoing, and loop arrows at the skipped step are dotted grey; other paths are unchanged');
    await contents.executeJavaScript(`document.querySelector('[data-work-id="fixture"] .item-select').click()`);
    await contents.executeJavaScript(`document.querySelector('#open-work summary').click()`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#open-work').open`), false);
    await contents.executeJavaScript(`document.querySelector('#open-work summary').click()`);
    assert.equal(await contents.executeJavaScript(`(() => {
        const [open, completed] = document.querySelectorAll('aside details .item-list');
        open.scrollTop = open.scrollHeight;
        const independent = open.scrollTop > 0 && completed.scrollTop === 0;
        completed.scrollTop = completed.scrollHeight;
        return independent && completed.scrollTop > 0;
    })()`), true);
    await contents.executeJavaScript(`document.querySelector('.workflow-graph .spec-link').focus()`);
    const previewText = await until(`(() => {
        const body = document.querySelector('#document-preview:not([hidden]) article');
        return body?.textContent !== 'Loading preview...' && body?.textContent;
    })()`);
    assert.equal(previewText.trim(), 'Preview contents');
    assert.equal(await contents.executeJavaScript(`(() => {
        const panel = document.querySelector('#document-preview');
        const {left, top, right, bottom} = panel.getBoundingClientRect();
        return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
    })()`), true);
    await contents.executeJavaScript(`document.querySelector('#document-preview .preview-fullscreen').focus()`);
    assert.ok(await contents.executeJavaScript(`document.activeElement.matches('#document-preview .preview-fullscreen')`));
    await contents.debugger.sendCommand('Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27
    });
    assert.deepEqual(await contents.executeJavaScript(`[
        document.querySelector('#document-preview').hidden, document.activeElement.className
    ]`), [true, 'spec-link']);
    const { clickAt, escape } = inputControls(contents);
    await contents.executeJavaScript(`(() => {
        const link = document.querySelector('.workflow-graph .spec-link');
        link.blur();
        link.focus();
    })()`);
    await until(`!document.querySelector('#document-preview').hidden`);
    await clickAt(4, 4);
    await until(`document.querySelector('#document-preview').hidden`);
    for (const dismiss of [() => clickAt(4, 4), escape]) {
        await contents.executeJavaScript(`document.querySelector('#new-work-button').click()`);
        await until(`document.querySelector('#new-work-dialog').matches(':modal')`);
        await dismiss();
        await until(`!document.querySelector('#new-work-dialog').open`);
    }
    const itemButton = id => `document.querySelector('[data-work-id="${id}"] .item-select')`;
    const selectWorkflow = id => contents.executeJavaScript(`${itemButton(id)}.click()`);
    const selectedWorkflow = id => until(`${itemButton(id)}?.getAttribute('aria-pressed') === 'true'`);
    await selectWorkflow('false-4');
    await until(`(async () => {
        const token = document.querySelector('meta[name="workbench-token"]').content;
        const response = await fetch('/api/state', { headers: { 'X-Workbench-Token': token } });
        return (await response.json()).lastOpenWorkflow === 'false-4';
    })()`);
    await selectWorkflow('true-0');
    await selectedWorkflow('true-0');
    await window.loadURL(live.url);
    await selectedWorkflow('false-4');
    live.setProject(board, hub, workflowSelection('another-repository'));
    await window.loadURL(live.url);
    await selectedWorkflow('fixture');
    queue.find(item => item.id === 'false-4').closed = true;
    live.setProject(board, hub, workflowSelection('fixture'));
    await window.loadURL(live.url);
    await selectedWorkflow('fixture');
    work.status = 'ready';
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    const readyNode = `document.querySelector('#active-content > .graph-viewport .session-node:has(.session-head[data-state="next"])')`;
    await until(readyNode);
    await contents.executeJavaScript(`${readyNode}.scrollIntoView({ block: 'center', inline: 'center' })`);
    await until(`${readyNode}.getAnimations().some(animation => animation.animationName === 'up-next-pulse' && animation.playState === 'running')`);
    await sampleMotion('dashboard visible idle');
    await contents.executeJavaScript(`(() => {
        const node = ${readyNode};
        window.readyPulse = node.getAnimations().find(animation => animation.animationName === 'up-next-pulse');
        const viewport = node.closest('.graph-viewport');
        viewport.scrollLeft = viewport.scrollWidth;
    })()`);
    await until(`window.readyPulse.playState === 'paused' && !window.readyPulse.pending`);
    await sampleMotion('dashboard offscreen idle');
    const pausedAt = await contents.executeJavaScript('window.readyPulse.currentTime');
    await delay(80);
    assert.equal(await contents.executeJavaScript('window.readyPulse.currentTime'), pausedAt,
        'The offscreen ready pulse keeps the same animation phase');
    assert.ok(await contents.executeJavaScript(`${readyNode}.getAnimations({ subtree: true })
        .some(animation => animation.animationName === 'pickaxe-ready' && animation.playState === 'paused')`),
    'The offscreen pickaxe pauses with its card');
    await contents.executeJavaScript(`${readyNode}.scrollIntoView({ block: 'nearest', inline: 'center' })`);
    await until(`window.readyPulse.playState === 'running' && window.readyPulse.currentTime > ${pausedAt}`);
    assert.ok(await contents.executeJavaScript(`${readyNode}.getAnimations().includes(window.readyPulse)`),
        'Returning to view resumes the same animation');
    await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false
    });
    await contents.executeJavaScript(`document.querySelector('#chat-dialog').showModal()`);
    await until(`getComputedStyle(document.querySelector('#chat-dialog')).transform === 'none'`);
    const closeHit = await contents.executeJavaScript(`(() => {
        const header = document.querySelector('.desktop-titlebar');
        const chat = document.querySelector('#chat-dialog');
        const close = document.querySelector('#chat-close');
        const { top, right, width, height } = close.getBoundingClientRect();
        const x = right - width / 2;
        const y = top + height / 2;
        return {
            overlapsTitlebar: y < header.getBoundingClientRect().bottom
                && ![...header.querySelectorAll('.home-link, .project-picker')].some(control => {
                    const bounds = control.getBoundingClientRect();
                    return x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom;
                }),
            regions: [header, chat, close.closest('.chat-header')].map(element => getComputedStyle(element).getPropertyValue('-webkit-app-region')),
            closeAtPoint: close.contains(document.elementFromPoint(x, y))
        };
    })()`);
    assert.deepEqual(closeHit, { overlapsTitlebar: true, regions: ['drag', 'none', 'no-drag'], closeAtPoint: true },
        'The chat header masks the drag region beneath its close button without including the modal backdrop');
}

async function checkRoadmapFold(contents) {
    assert.equal(await contents.executeJavaScript(`document.querySelector('#roadmap-browser').open`), false,
        'The roadmap section starts folded');
    await contents.executeJavaScript(`document.documentElement.dataset.motionPreference = 'reduce';
        document.querySelector('#roadmap-browser summary').click()`);
    await until(`getComputedStyle(document.querySelector('#roadmap-browser'), '::details-content').contentVisibility === 'visible'`);
    // Hidden renderer windows may sample frames slowly; lengthen the fold to observe its intermediate layout.
    await contents.executeJavaScript(`document.documentElement.dataset.motionPreference = 'system';
        document.documentElement.style.setProperty('--fold-duration', '2s')`);
    await contents.executeJavaScript(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
    const expandedHeight = await contents.executeJavaScript(`document.querySelector('#roadmap-browser').getBoundingClientRect().height`);
    await contents.executeJavaScript(`document.querySelector('#roadmap-browser summary').click()`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#roadmap-browser').open`), false,
        'The roadmap section can fold');
    await until(`(() => {
        const roadmap = document.querySelector('#roadmap-browser');
        const height = roadmap.getBoundingClientRect().height;
        return height < ${expandedHeight} - 2 && height > roadmap.querySelector('summary').getBoundingClientRect().height + 2;
    })()`, 400);
    await until(`(() => {
        const roadmap = document.querySelector('#roadmap-browser');
        return roadmap.getBoundingClientRect().height <= roadmap.querySelector('summary').getBoundingClientRect().height + 1;
    })()`, 400);
    await contents.executeJavaScript(`document.documentElement.style.removeProperty('--fold-duration')`);
    await contents.executeJavaScript(`document.querySelector('#roadmap-browser summary').click()`);
    await until(`getComputedStyle(document.querySelector('#roadmap-browser'), '::details-content').contentVisibility === 'visible'`);
}

async function checkRoadmapScrollFades(contents) {
    const items = roadmapItems;
    roadmapItems = Array.from({ length: 12 }, (_, index) => ({
        id: `scroll-${index}`,
        title: `Roadmap item ${index + 1}`,
        context: Array.from({ length: 20 }, (_, line) => `Paragraph ${line + 1}: roadmap details.`).join('\n\n')
    }));
    await contents.executeJavaScript(`document.querySelector('#roadmap-refresh').click()`);
    await until(`document.querySelectorAll('#roadmap-items .roadmap-item').length === 12`);
    await contents.executeJavaScript(`document.querySelector('#roadmap-items .roadmap-item').click()`);
    const panels = {
        items: `document.querySelector('#roadmap-items')`,
        preview: `document.querySelector('#roadmap-preview').parentElement`
    };
    await until(`!document.querySelector('#roadmap-preview').hidden
        && [${panels.items}, ${panels.preview}].every(panel => {
            return panel.scrollHeight - panel.clientHeight > 64;
        })`);
    assert.ok(await contents.executeJavaScript(`[${panels.items}, ${panels.preview}]
        .every(panel => getComputedStyle(panel).maskImage === 'none')`),
    'Roadmap scroll surfaces keep their content unmasked');
    roadmapItems = items;
    await contents.executeJavaScript(`document.querySelector('#roadmap-refresh').click()`);
    await until(`document.querySelectorAll('#roadmap-items .roadmap-item').length === 2`);
}

async function checkRoadmapPicker(contents) {
    await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: 1400, height: 900, deviceScaleFactor: 0, mobile: false
    });
    roadmapItems = [
        { id: 'first', title: 'Repeat', context: 'First item details.' },
        { id: 'second', title: 'Repeat', context: 'Second item details. [Ticket](.scratch/fixture/issues/heading.md)\n\n### Nested detail\n\n```md\n## not an item\n```\n' }
    ];
    const creates = createWorkCalls;
    roadmapRestriction = 'Cannot create from the roadmap on a detached or unnamed Git branch. The roadmap is still available for reference; create the work item manually.';
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    await contents.executeJavaScript(`(() => {
        document.documentElement.dataset.motionPreference = 'system';
        document.querySelector('#title').value = 'Keep this draft';
        document.querySelector('#context').value = 'Keep this context';
        document.querySelector('#new-work-button').click();
    })()`);
    await until(`document.querySelector('#new-work-dialog').matches(':modal')
        && document.querySelectorAll('#roadmap-items .roadmap-item').length === 2`);
    await checkRoadmapFold(contents);
    await checkRoadmapScrollFades(contents);
    const previewPanel = `document.querySelector('.roadmap-preview-panel')`;
    const previewReveal = `${previewPanel}.getAnimations().find(animation => animation.animationName === 'surface-reveal')`;
    await until(previewReveal + ' !== undefined');
    await contents.executeJavaScript(`window.roadmapPreviewReveal = ${previewReveal}`);
    const items = roadmapItems;
    roadmapItems = [];
    await contents.executeJavaScript(`document.querySelector('#roadmap-refresh').click()`);
    await until(`${previewPanel}.hidden && getComputedStyle(${previewPanel}).display === 'none'
        && !${previewPanel}.getAnimations().includes(window.roadmapPreviewReveal)`);
    roadmapItems = items;
    await contents.executeJavaScript(`document.querySelector('#roadmap-refresh').click()`);
    await until(`Boolean(${previewReveal}) && (${previewReveal}) !== window.roadmapPreviewReveal`);
    const refreshAlongsideHint = `(() => {
        const hint = document.querySelector('.roadmap-items-heading .hint').getBoundingClientRect();
        const refresh = document.querySelector('#roadmap-refresh').getBoundingClientRect();
        return hint.right <= refresh.left && hint.top < refresh.bottom && refresh.top < hint.bottom;
    })()`;
    assert.ok(await contents.executeJavaScript(refreshAlongsideHint),
        'The roadmap refresh action sits alongside the draft hint');
    await contents.executeJavaScript(`document.querySelectorAll('#roadmap-items .roadmap-item')[1].click()`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#roadmap-status').textContent.includes('detached')
        && !document.querySelector('#roadmap-status').hidden
        && !document.querySelector('#create-submit').disabled
        && document.querySelector('#title').value === 'Keep this draft'
        && document.querySelector('#roadmap-preview').textContent.includes('Second item details')`),
    'Without a named branch, the roadmap remains readable and manual creation remains available');
    roadmapRestriction = null;
    await contents.executeJavaScript(`document.querySelector('#roadmap-refresh').click()`);
    await until(`document.querySelectorAll('#roadmap-items .roadmap-item').length === 2
        && document.querySelector('#roadmap-status').hidden`);
    assert.deepEqual(await contents.executeJavaScript(`[...document.querySelectorAll('#roadmap-items .roadmap-item')]
        .map(button => button.getAttribute('aria-label'))`), [
        'Roadmap item 1: Repeat', 'Roadmap item 2: Repeat'
    ]);
    await contents.executeJavaScript(`document.querySelectorAll('#roadmap-items .roadmap-item')[1].click()`);
    await until(`document.querySelector('#roadmap-preview-title').textContent === 'Repeat'
        && !document.querySelector('#roadmap-preview').hidden`);
    const preview = await contents.executeJavaScript(`({
        text: document.querySelector('#roadmap-preview').textContent,
        html: document.querySelector('#roadmap-preview').innerHTML,
        pressed: [...document.querySelectorAll('#roadmap-items .roadmap-item')].map(button => button.getAttribute('aria-pressed')),
        title: document.querySelector('#title').value,
        context: document.querySelector('#context').value
    })`);
    assert.ok(preview.text.includes('Second item details.') && preview.text.includes('Nested detail')
        && preview.text.includes('## not an item') && !preview.text.includes('First item details.'));
    assert.match(preview.html, /<h3>Nested detail<\/h3>/);
    assert.deepEqual(preview.pressed, ['false', 'true']);
    assert.deepEqual([preview.title, preview.context], ['Repeat', roadmapItems[1].context]);
    await contents.executeJavaScript(`document.querySelector('#roadmap-preview a').focus()`);
    await until(`!document.querySelector('#document-preview').hidden &&
        document.querySelector('#document-preview article').textContent.includes('Tracker instructions.')`);
    const previewHit = await contents.executeJavaScript(`(() => {
        const panel = document.querySelector('#document-preview');
        const rect = panel.getBoundingClientRect();
        const x = rect.right - 12, y = rect.top + 20;
        const hit = document.elementFromPoint(x, y);
        return { right: rect.right, dialogRight: document.querySelector('#new-work-dialog').getBoundingClientRect().right,
            visible: rect.right <= innerWidth && rect.bottom <= innerHeight && (hit === panel || panel.contains(hit)) };
    })()`);
    assert.ok(previewHit.right > previewHit.dialogRight && previewHit.visible,
        `The document preview remains visible and interactive beyond the creation dialog: ${JSON.stringify(previewHit)}`);
    await contents.executeJavaScript(`document.querySelector('#document-preview .preview-fullscreen').focus()`);
    await inputControls(contents).escape();
    const dismissal = await contents.executeJavaScript(`({
        hidden: document.querySelector('#document-preview').hidden,
        dialogOpen: document.querySelector('#new-work-dialog').open,
        restored: document.activeElement === document.querySelector('#roadmap-preview a'),
        active: document.activeElement.outerHTML.slice(0, 200)
    })`);
    assert.ok(dismissal.hidden && dismissal.dialogOpen && dismissal.restored,
        `Escape dismisses the preview and restores focus without closing the creation dialog: ${JSON.stringify(dismissal)}`);
    await contents.executeJavaScript(`document.querySelector('#roadmap-preview a').blur()`);
    await contents.executeJavaScript(`(async () => {
        const { attachTip } = await import('/tooltip.mjs');
        const close = document.querySelector('#new-work-close');
        close.dataset.tip = 'A long tooltip in the creation dialog that extends past the edge of its scrolling surface.';
        attachTip(close);
        close.focus();
    })()`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const tip = document.querySelector('#workbench-tooltip');
        const dialog = document.querySelector('#new-work-dialog');
        return tip.matches(':popover-open') && dialog.contains(tip)
            && tip.getBoundingClientRect().right > dialog.getBoundingClientRect().right;
    })()`), 'Tooltips in the scrolling dialog use the top layer beyond its edge');
    await contents.executeJavaScript(`document.querySelector('#new-work-close').blur();
        delete document.querySelector('#new-work-close').dataset.tip`);
    await contents.executeJavaScript(`document.querySelector('#new-work-close').click()`);
    await until(`!document.querySelector('#new-work-dialog').open`);
    await contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    assert.deepEqual(await contents.executeJavaScript(`[
        document.querySelector('#title').value,
        document.querySelector('#context').value
    ]`), ['Repeat', roadmapItems[1].context]);
    assert.equal(createWorkCalls, creates, 'Browsing and cancelling do not create a work item');
    await contents.executeJavaScript(`document.querySelector('#title').value = '';
        document.querySelector('#context').value = ''`);

    await contents.executeJavaScript(`(() => {
        const option = document.createElement('option');
        option.value = 'freestyle';
        option.textContent = 'Freestyle';
        document.querySelector('#workflow').append(option);
    })()`);
    await contents.executeJavaScript(`document.querySelector('#new-work-button').click()`);
    await until(`document.querySelectorAll('#roadmap-items .roadmap-item').length === 2`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#roadmap-browser').open`), false,
        'The roadmap starts folded when reopening the dialog');
    await contents.executeJavaScript(`document.querySelector('#roadmap-browser summary').click()`);
    await contents.executeJavaScript(`document.querySelectorAll('#roadmap-items .roadmap-item')[1].click()`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#roadmap-concurrency-warning').hidden
        && document.querySelector('#roadmap-concurrency-warning').textContent.includes('Concurrent changes')`),
    'Roadmap creation warns about concurrent external changes');
    assert.deepEqual(await contents.executeJavaScript(`[
        document.querySelector('#title').value,
        document.querySelector('#context').value,
        document.querySelector('#create-submit').textContent
    ]`), ['Repeat', roadmapItems[1].context, 'Create and remove from roadmap →']);
    const wide = window.getContentSize();
    window.setContentSize(480, 720);
    await until(`document.documentElement.clientWidth <= 620`);
    assert.ok(await contents.executeJavaScript(refreshAlongsideHint),
        'The refresh action stays alongside the draft hint in the narrow layout');
    assert.ok(await contents.executeJavaScript(`(() => {
        const items = document.querySelector('.roadmap-items-panel').getBoundingClientRect();
        const preview = document.querySelector('.roadmap-preview-panel').getBoundingClientRect();
        return preview.top >= items.bottom;
    })()`), 'The narrow layout stacks the roadmap panels');
    await contents.executeJavaScript(`document.documentElement.dataset.motionPreference = 'reduce'`);
    assert.equal(await contents.executeJavaScript(`getComputedStyle(document.querySelector('#roadmap-clear')).animationName`), 'none',
        'The selection control respects reduced motion');
    assert.equal(await contents.executeJavaScript(`getComputedStyle(document.querySelector('.roadmap-preview-panel')).animationName`), 'none',
        'The roadmap preview panel respects reduced motion');
    await contents.executeJavaScript(`document.querySelector('#roadmap-browser summary').click()`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const roadmap = document.querySelector('#roadmap-browser');
        return !roadmap.open && roadmap.getBoundingClientRect().height <= roadmap.querySelector('summary').getBoundingClientRect().height + 1;
    })()`), 'Reduced motion collapses the roadmap immediately');
    assert.ok(await contents.executeJavaScript(`document.querySelector('#title').value === 'Repeat'
        && document.querySelectorAll('#roadmap-items .roadmap-item')[1].getAttribute('aria-pressed') === 'true'
        && !document.querySelector('#roadmap-clear').hidden`), 'Folding retains the roadmap selection and draft');
    await contents.executeJavaScript(`document.querySelector('#roadmap-browser summary').click()`);
    await contents.executeJavaScript(`delete document.documentElement.dataset.motionPreference`);
    window.setContentSize(...wide);
    await contents.executeJavaScript(`document.querySelector('#title').value = 'Edited draft';
        document.querySelectorAll('#roadmap-items .roadmap-item')[1].click()`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#title').value`), 'Edited draft',
        'Previewing the selected item again does not overwrite the edited draft');

    roadmapRestriction = 'Cannot create from the roadmap on a detached or unnamed Git branch. Create the work item manually.';
    await contents.executeJavaScript(`document.querySelector('#roadmap-refresh').click()`);
    await until(`document.querySelector('#roadmap-status').textContent.includes('detached')`, 400);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#create-submit').disabled
        && !document.querySelector('#roadmap-clear').hidden`),
    'A previously selected item cannot be submitted after the branch becomes unavailable');
    await contents.executeJavaScript(`document.querySelector('#create-form').dispatchEvent(new Event('submit', { cancelable: true }))`);
    assert.equal(createWorkCalls, creates);
    roadmapRestriction = null;
    await contents.executeJavaScript(`document.querySelector('#roadmap-refresh').click()`);
    await until(`document.querySelectorAll('#roadmap-items .roadmap-item').length === 2
        && document.querySelector('#roadmap-status').hidden`);
    roadmapItems = [];
    await contents.executeJavaScript(`document.querySelector('#roadmap-refresh').click()`);
    await until(`document.querySelector('#roadmap-status').textContent.includes('No roadmap items')`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('.roadmap-preview-panel').hidden
        && !document.querySelector('#roadmap-clear').hidden`),
    'An empty refreshed roadmap remains compact and a selection can still be cleared');
    roadmapItems = [
        { id: 'first', title: 'Repeat', context: 'First item details.' },
        { id: 'second', title: 'Repeat', context: 'Second item details.\n\n### Nested detail\n\n```md\n## not an item\n```\n' }
    ];
    await contents.executeJavaScript(`document.querySelector('#roadmap-refresh').click()`);
    await until(`document.querySelectorAll('#roadmap-items .roadmap-item').length === 2`);

    rejectRoadmapDashboardRevision = true;
    await contents.executeJavaScript(`document.querySelector('#create-form').requestSubmit()`);
    await until(`!document.querySelector('#create-error').hidden
        && document.querySelector('#create-error').textContent.includes('Dashboard changed elsewhere')`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#roadmap-status').textContent.includes('selection is stale')`),
        'A stale dashboard revision does not claim the roadmap selection is stale');
    rejectRoadmapCreation = true;
    await contents.executeJavaScript(`document.querySelector('#roadmap-browser').open = false;
        document.querySelector('#create-form').requestSubmit()`);
    await until(`!document.querySelector('#create-error').hidden
        && document.querySelector('#create-error').textContent.includes('stale')
        && !document.querySelector('#roadmap-refresh').hidden && document.querySelector('#roadmap-browser').open`);
    await contents.executeJavaScript(`document.querySelector('#roadmap-refresh').click()`);
    await until(`document.querySelectorAll('#roadmap-items .roadmap-item').length === 2`);
    await contents.executeJavaScript(`document.querySelectorAll('#roadmap-items .roadmap-item')[1].click()`);

    await contents.executeJavaScript(`(() => {
        const workflow = document.querySelector('#workflow');
        workflow.value = 'freestyle';
        workflow.dispatchEvent(new Event('change'));
    })()`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#create-submit').disabled
        && !document.querySelector('#roadmap-freestyle-warning').hidden`),
    'A roadmap selection is retained and blocks Freestyle submission with an explanation');
    await contents.executeJavaScript(`document.querySelector('#create-form').dispatchEvent(new Event('submit', { cancelable: true }))`);
    assert.equal(createWorkCalls, creates + 2, 'The guided-only selection is rejected before the create request');
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#create-error').hidden`));

    await contents.executeJavaScript(`(() => {
        const workflow = document.querySelector('#workflow');
        workflow.value = 'feature';
        workflow.dispatchEvent(new Event('change'));
        document.querySelector('#roadmap-clear').click();
    })()`);
    assert.deepEqual(await contents.executeJavaScript(`[
        document.querySelector('#title').value,
        document.querySelector('#context').value,
        document.querySelector('#create-submit').textContent,
        document.querySelector('#roadmap-clear').hidden
    ]`), ['Repeat', roadmapItems[1].context, 'Create work item →', true],
    'Clearing restores manual creation and keeps the prefilled draft');

    await contents.executeJavaScript(`(() => {
        document.querySelectorAll('#roadmap-items .roadmap-item')[1].click();
        document.querySelector('#title').value = 'Edited roadmap title';
        document.querySelector('#context').value = 'Edited roadmap context';
        document.querySelector('#create-form').requestSubmit();
    })()`);
    await until(`!document.querySelector('#new-work-dialog').open
        && document.querySelector('#open-work .item-list').textContent.includes('Edited roadmap title')`);
    assert.equal(createWorkCalls, creates + 3);
    assert.equal(roadmapItems.length, 1, 'Successful creation removes only the selected roadmap item');

    await contents.executeJavaScript(`document.querySelector('#new-work-button').click()`);
    await until(`document.querySelectorAll('#roadmap-items .roadmap-item').length === 1`);
    assert.equal(await contents.executeJavaScript(`document.querySelectorAll('#roadmap-items .roadmap-item')[0].textContent.trim()`),
        '1Repeat', 'The remaining duplicate heading stays available after creation');
    await contents.executeJavaScript(`document.querySelector('#new-work-close').click()`);
    await until(`!document.querySelector('#new-work-dialog').open`);
    const created = queue.findIndex(item => item.title === 'Edited roadmap title');
    if (created >= 0) queue.splice(created, 1);
    roadmapItems = [];
}

async function checkSkillRecommendations(contents) {
    const option = `document.querySelector('#chat-skill-options [role="option"] strong')`;
    const group = `document.querySelector('#chat-skill-options [role="group"]')`;
    const input = `document.querySelector('#chat-input')`;
    const suggest = async draft => {
        await contents.executeJavaScript(`${input}.value = ''; ${input}.focus()`);
        await contents.insertText(draft);
    };
    const open = async () => {
        const button = `[...document.querySelectorAll('button')].find(button => button.textContent === 'Open chat')`;
        await until(button + '?.outerHTML');
        await contents.executeJavaScript(button + '.click()');
        await until(`document.querySelector('#chat-dialog').open && !${input}.disabled && !${input}.readOnly`);
    };
    const close = async () => {
        await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
        await until(`!document.querySelector('#chat-dialog').open`);
    };
    const toggleDotnet = async enabled => {
        const dotnet = `document.querySelector('#settings-dotnet')`;
        await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
        await until(`document.querySelector('#settings-menu:popover-open') && !${dotnet}.disabled`);
        await contents.executeJavaScript(`${dotnet}.click()`);
        await until(`!${dotnet}.disabled && ${dotnet}.checked === ${enabled}`);
        await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
    };

    await toggleDotnet(true);
    await open();
    await suggest('/analyzing');
    await until(`${option}?.textContent === '/analyzing-dotnet-performance'`);
    assert.equal(await contents.executeJavaScript(`${group}?.getAttribute('aria-label')`), 'Recommended for language adapters');
    assert.ok(await contents.executeJavaScript(`${group}.firstElementChild.checkVisibility()`), 'The group label is visible');
    assert.equal(await contents.executeJavaScript(`${group}.querySelector('[aria-selected="true"] strong').textContent`),
        '/analyzing-dotnet-performance');
    assert.deepEqual([skillInstalls, sent.length], [0, 0], 'Showing a recommendation does not install or invoke a skill');
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await until(`${input}.value === '/analyzing-dotnet-performance ' && !document.querySelector('#chat-skill-menu:popover-open')`);
    assert.deepEqual([skillInstalls, sent.length], [0, 0], 'Accepting a suggestion only updates the draft');

    performanceSkillAvailable = false;
    await suggest('/fixture');
    await until(`${option}?.textContent === '/fixture-skill'`);
    assert.equal(await contents.executeJavaScript(`Boolean(${group})`), false, 'Unrelated skills remain outside the group');
    await suggest('/analyzing');
    await until(`document.querySelector('#chat-skill-status').textContent === 'No matching slash entries.'`);
    assert.equal(await contents.executeJavaScript(`Boolean(${group})`), false, 'Unavailable skills are not suggested');
    await close();

    performanceSkillAvailable = true;
    await toggleDotnet(false);
    await open();
    await suggest('/analyzing');
    await until(`${option}?.textContent === '/analyzing-dotnet-performance'`);
    assert.equal(await contents.executeJavaScript(`Boolean(${group})`), false, 'Disabling .NET restores normal discovery');
}

async function checkAppearance(contents) {
    const media = (scheme, forced = 'none') => contents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [
        { name: 'prefers-color-scheme', value: scheme }, { name: 'forced-colors', value: forced },
        { name: 'prefers-reduced-motion', value: 'reduce' }
    ] });
    const canvasColor = () => contents.executeJavaScript('getComputedStyle(document.documentElement).backgroundColor');
    const select = async (id, value) => {
        await contents.executeJavaScript(`(() => {
            const select = document.querySelector('#settings-${id}');
            select.value = ${JSON.stringify(value)};
            select.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await until(`!document.querySelector('#settings-${id}').disabled
            && document.documentElement.dataset.${id === 'contrast' ? 'contrast' : 'appearance'} === ${JSON.stringify(value)}`);
    };
    await media('light');
    assert.equal(await canvasColor(), 'rgb(16, 17, 25)', 'Existing installations stay dark by default');
    await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
    await until(`document.querySelector('#settings-menu:popover-open #settings-color-scheme')?.checkVisibility()`);
    await select('color-scheme', 'system');
    assert.equal(await canvasColor(), 'rgb(246, 245, 250)', 'System appearance uses a light OS preference');
    await media('dark');
    assert.equal(await canvasColor(), 'rgb(16, 17, 25)', 'System appearance changes when the OS changes');
    await select('color-scheme', 'light');
    await select('contrast', 'high');
    assert.equal(await canvasColor(), 'rgb(255, 255, 255)', 'Light high contrast uses a white canvas regardless of OS appearance');
    for (const route of ['/', '/ticket.html']) {
        assert.match(await (await fetch(new URL(route, live.url))).text(),
            /<html\b[^>]*data-appearance="light" data-contrast="high"/, 'New pages receive both saved preferences before rendering');
    }
    await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
    rows.length = 0;
    const add = (type, data) => rows.push(event(type, data));
    add('assistant.reasoning', { reasoningId: 'appearance-thinking', content: 'Consider the colors.' });
    for (const [kind, name] of [['read', 'view'], ['edit', 'apply_patch'], ['shell', 'powershell'],
        ['ask', 'exit_plan_mode'], ['agent', 'task'], ['other', 'custom_tool']]) {
        add('tool.execution_start', { toolCallId: kind, toolName: name, title: `Color fixture: ${kind}` });
        add('tool.execution_complete', { toolCallId: kind, success: true, result: 'Finished' });
    }
    for (const outcome of ['approve-once', 'denied']) {
        add('permission.requested', { requestId: outcome, kind: 'read', title: `Color fixture: ${outcome}` });
        add('permission.completed', { requestId: outcome, result: outcome });
    }
    rows.push(...readPair('appearance-a'), ...readPair('appearance-b'));
    for (const toolCallId of ['group-a', 'group-b']) {
        add('tool.execution_start', { toolCallId, toolName: 'apply_patch', title: 'Color fixture: grouped edits' });
        add('tool.execution_complete', { toolCallId, success: true, result: 'Finished' });
    }
    add('tool.execution_start', { toolCallId: 'failed-color', toolName: 'view', title: 'Color fixture: failed' });
    add('tool.execution_complete', { toolCallId: 'failed-color', success: false, error: 'Failed' });
    add('tool.execution_start', { toolCallId: 'running-color', toolName: 'powershell', title: 'Color fixture: running' });
    attached = true;
    sessionStatus = 'busy';
    await contents.executeJavaScript(`Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Open chat').click()`);
    await until(`document.querySelector('#chat-log .chat-tool.running > summary')?.textContent.includes('Color fixture: running')
        && document.querySelector('#chat-log .chat-group[data-kind="edit"]') && document.querySelector('#chat-log .chat-pair-group')`);
    for (const [scheme, forced, color] of [
        ['dark', 'none', 'rgb(255, 154, 61)'],
        ['light', 'none', 'rgb(136, 63, 12)'],
        ['dark', 'active', null]
    ]) {
        await media(scheme, forced);
        const focus = await contents.executeJavaScript(`(() => {
            Object.assign(document.documentElement.dataset, { appearance: ${JSON.stringify(scheme)}, contrast: 'system' });
            const draft = document.querySelector('.chat-composer textarea');
            const composer = draft.closest('.chat-composer');
            const summary = document.querySelector('#chat-log .chat-tool > summary');
            const outline = node => {
                const { outlineWidth, outlineStyle, outlineColor, outlineOffset } = getComputedStyle(node);
                return [outlineWidth, outlineStyle, outlineColor, outlineOffset];
            };
            draft.focus();
            const composerFocus = outline(composer);
            const draftOutline = outline(draft)[1];
            summary.focus();
            const probe = document.createElement('span');
            probe.style.cssText = 'color: Highlight; forced-color-adjust: none';
            document.body.append(probe);
            const systemHighlight = getComputedStyle(probe).color;
            probe.remove();
            return { composerFocus, draftOutline, controlFocus: outline(summary), composerBlur: outline(composer)[1], systemHighlight };
        })()`);
        assert.equal(focus.draftOutline, 'none', 'The draft does not get a second focus outline');
        assert.equal(focus.composerBlur, 'none', 'The composer indicator clears when focus leaves');
        assert.deepEqual(focus.controlFocus, focus.composerFocus, 'The composer and keyboard controls share one focus indicator');
        const [width, style, ink, offset] = focus.controlFocus;
        assert.equal(style, 'solid');
        assert.ok(parseFloat(width) > 0 && parseFloat(width) <= 1, `Expected a thin focus outline, got ${width}`);
        assert.equal(parseFloat(offset), -parseFloat(width));
        assert.equal(ink, color ?? focus.systemHighlight);
    }
    for (const [scheme, contrast, forced] of [['dark', 'system', 'none'], ['light', 'system', 'none'],
        ['dark', 'high', 'none'], ['light', 'high', 'none'], ['dark', 'high', 'active'], ['light', 'high', 'active']]) {
        await media(forced === 'active' ? (scheme === 'dark' ? 'light' : 'dark') : scheme, forced);
        const result = await contents.executeJavaScript(`(() => {
            Object.assign(document.documentElement.dataset, { appearance: ${JSON.stringify(scheme)}, contrast: ${JSON.stringify(contrast)} });
            const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
            const rgba = color => {
                ctx.clearRect(0, 0, 1, 1);
                ctx.fillStyle = color;
                ctx.fillRect(0, 0, 1, 1);
                return [...ctx.getImageData(0, 0, 1, 1).data].map(v => v / 255);
            };
            const background = node => {
                const [r, g, b, a] = rgba(getComputedStyle(node).backgroundColor);
                if (a === 1 || !node.parentElement) return [r, g, b];
                return background(node.parentElement).map((channel, index) => a * [r, g, b][index] + (1 - a) * channel);
            };
            const luminance = rgb => rgb.slice(0, 3).reduce((total, c, i) =>
                total + (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][i], 0);
            const contrast = (color, back) => {
                const [a, b] = [luminance(rgba(color)), luminance(back)];
                return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
            };
            const log = document.querySelector('#chat-log');
            const types = new Map();
            const measurements = [];
            for (const state of [false, true]) {
                for (const row of log.querySelectorAll('.chat-summary-stack > details')) row.open = state;
                const nodes = log.querySelectorAll('summary :is(.chat-tool-title, .chat-request-outcome, .chat-group-count, .chat-tool-icon)');
                for (const node of nodes) {
                    if (!node.checkVisibility()) continue;
                    const row = node.closest('details');
                    const icon = node.matches('.chat-tool-icon');
                    const title = node.matches('.chat-tool-title');
                    const failure = icon && row.classList.contains('failed');
                    const color = getComputedStyle(node, failure ? '::before' : null).color;
                    const kind = row.dataset.kind ?? 'thinking';
                    if (title && !state && !types.has(kind)) types.set(kind, color);
                    measurements.push({ name: node.closest('summary').textContent, icon, ratio: contrast(color, background(node)), open: state });
                }
            }
            const forced = matchMedia('(forced-colors: active)').matches;
            const followsForcedPalette = !forced || (${resolveCssColor})(document.body, 'CanvasText') === getComputedStyle(log).color;
            return { forced, followsForcedPalette, kinds: types.size, distinct: new Set(types.values()).size, measurements };
        })()`);
        assert.equal(result.forced, forced === 'active');
        assert.ok(result.followsForcedPalette, 'Windows forced colors override the Workbench palette');
        assert.equal(result.kinds, 8);
        if (forced === 'none') assert.equal(result.distinct, 8, 'Each summary category keeps a distinct title color');
        for (const { name, icon, ratio, open } of result.measurements) {
            const minimum = icon ? 3 : contrast === 'high' && forced === 'none' ? 7 : 4.5;
            assert.ok(ratio >= minimum, `${scheme}/${contrast}/${forced} ${open ? 'open' : 'closed'} ${name}: ${ratio.toFixed(2)} < ${minimum}`);
        }
    }
}

async function checkToolBurst(contents) {
    const count = 120;
    const files = Array.from({ length: count }, (_, index) => `File ${index}.md`);
    for (const pinned of [false, true]) {
        await contents.executeJavaScript(`(() => {
            const log = document.querySelector('#chat-log');
            log.scrollTop = ${pinned ? 'log.scrollHeight' : '0'};
            const { get } = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
            window.toolBatchReads = 0;
            window.toolPreviewWrites = 0;
            window.toolPreviewObserver = new MutationObserver(records => {
                window.toolPreviewWrites += records.filter(({ target }) =>
                    target.matches('.chat-group > summary > .chat-tool-summary')).length;
            });
            window.toolPreviewObserver.observe(log, { subtree: true, attributes: true, attributeFilter: ['title'] });
            Object.defineProperty(log, 'scrollHeight', { configurable: true, get() {
                window.toolBatchReads++;
                return get.call(this);
            } });
        })()`);
        for (const [index, summary] of files.entries()) {
            const toolCallId = `batch-${pinned}-${index}`;
            publish(event('tool.execution_start', { toolCallId, toolName: 'view', title: 'Read burst fixture', summary }));
            publish(event('tool.execution_complete', { toolCallId, success: true, result: 'Burst result' }));
        }
        const boundary = `Tool burst boundary ${pinned}`;
        publish(event('assistant.message', { messageId: boundary, content: boundary }));
        await until(`document.querySelector('#chat-log .chat-message:last-child')?.dataset.text === ${JSON.stringify(boundary)}`);
        const burst = await contents.executeJavaScript(`(() => {
            const log = document.querySelector('#chat-log');
            delete log.scrollHeight;
            window.toolPreviewObserver.disconnect();
            const stack = log.lastElementChild.previousElementSibling;
            return { reads: window.toolBatchReads, previewWrites: window.toolPreviewWrites,
                preview: stack.querySelector('.chat-group > summary > .chat-tool-summary')?.title,
                badge: stack.querySelector('.chat-group > summary > .chat-group-count')?.textContent,
                results: [...stack.querySelectorAll('.chat-tool-result')].filter(node => node.textContent === 'Burst result').length,
                preserved: ${pinned ? 'log.scrollHeight - log.clientHeight - log.scrollTop <= 1' : 'log.scrollTop === 0'} };
        })()`);
        assert.equal(burst.results, count, 'Tool results render before the following reply');
        assert.equal(burst.preview, files.join(' \u00b7 '), 'The group preview preserves all files in order');
        assert.equal(burst.badge, `\u00d7${count}`);
        assert.ok(burst.preserved, 'A tool burst honors the reader’s scroll position');
        assert.ok(burst.reads < 12, `A tool burst must not measure scroll geometry per tool: ${burst.reads} reads`);
        assert.ok(burst.previewWrites < count / 2,
            `A tool burst must not rebuild the group preview per tool: ${burst.previewWrites} writes`);
    }
}

async function checkChat(contents) {
    const { pointer, clickAt, escape } = inputControls(contents);
    const open = async () => {
        await until(`Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Open chat')?.outerHTML`);
        await contents.executeJavaScript(`Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Open chat').click()`);
        if (!attached) {
            await until(`document.querySelector('#chat-log').textContent.includes('Provisional fixture history')`);
            assert.ok(await contents.executeJavaScript(`document.querySelector('#chat-input').readOnly
                && document.querySelector('#chat-send').disabled && document.querySelector('#chat-attach').disabled
                && [...document.querySelectorAll('#chat-dialog .chat-picker-group select')].every(select => select.disabled)`));
            assert.equal(await contents.executeJavaScript(
                `document.querySelector('#chat-desktop-computer-use-control').getClientRects().length`), 0,
            'The desktop switch takes no space while the chat state is unknown');
            chatSnapshot.resolve();
        }
        await until(`document.querySelector('#chat-log .chat-group-count')?.textContent === '\\u00d72'
            && document.querySelector('#chat-log .chat-message.assistant')?.textContent.includes('Finished checking the files.')`);
    };
    const transcript = () => contents.executeJavaScript(`Array.from(document.querySelector('#chat-log').children, row => row.textContent)`);
    await open();
    assert.ok(await contents.executeJavaScript(`(() => {
        const tickets = document.querySelector('#chat-tickets');
        return !tickets.hidden && !tickets.open;
    })()`), 'Ticket graph starts folded outside implementation');
    const replySpacing = await contents.executeJavaScript(`(() => {
        const reply = document.querySelector('#chat-log > .chat-message.assistant');
        const [heading, paragraph, quote] = [...reply.children]
            .filter(child => !child.matches('.chat-timestamp')).map(child => child.getBoundingClientRect());
        const { top, bottom } = reply.getBoundingClientRect();
        return { outer: [heading.top - top, bottom - quote.bottom].map(gap => Math.round(gap) + 0),
            inner: [paragraph.top - heading.bottom, quote.top - paragraph.bottom] };
    })()`);
    assert.deepEqual(replySpacing.outer, [0, 0], 'Only the transcript row gap separates agent Markdown from neighboring rows');
    assert.ok(replySpacing.inner.every(gap => gap > 0), 'Agent Markdown keeps spacing between blocks');
    assert.ok(!(await transcript()).some(text => text.includes('Provisional fixture history')));
    assert.ok(await contents.executeJavaScript(`performance.getEntriesByName('workbench.chat.authoritative.dom').length > 0`));
    chatCatalog.resolve();
    await until(`document.querySelector('#chat-model').value === 'large' && !document.querySelector('#chat-model').disabled`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-dialog').dataset.mode`), 'interactive');
    await until(`getComputedStyle(document.querySelector('#chat-dialog')).transform === 'none'`);
    const chatPopupGaps = () => contents.executeJavaScript(`(() => {
        const { top, bottom } = document.querySelector('#chat-dialog').getBoundingClientRect();
        return [top, document.documentElement.clientHeight - bottom].map(Math.round);
    })()`);
    assert.deepEqual(await chatPopupGaps(), [16, 16], 'The chat popup leaves 16px above and below');
    await until(`document.querySelector('#chat-pending-requests .permission h3')?.textContent === 'Update file'`);
    return checkChatTranscript(contents, { open, transcript, chatPopupGaps, pointer, clickAt, escape });
}

async function checkLinkOpening(contents) {
    const { pointer, clickAt, escape } = inputControls(contents);
    const dispatch = async script => {
        const [opened] = await Promise.all([
            once(webLinkDispatch, 'open', { signal: AbortSignal.timeout(3000) }),
            contents.executeJavaScript(script)
        ]);
        return opened[0];
    };
    const viewerSize = window.getContentSize();
    window.setContentSize(560, 480);
    await until(`document.querySelector('.workflow-graph .spec-link')`);
    const modifiedAndDownload = await contents.executeJavaScript(`(() => {
        const spec = document.querySelector('.workflow-graph .spec-link');
        const download = document.createElement('a');
        download.href = 'https://example.com/download-fixture';
        download.download = 'fixture.txt';
        document.querySelector('#dashboard').append(download);
        const canceledByWorkbench = (link, options) => {
            let canceled;
            window.addEventListener('click', event => {
                canceled = event.defaultPrevented;
                event.preventDefault();
            }, { once: true });
            link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...options }));
            return canceled;
        };
        const result = [canceledByWorkbench(spec, { ctrlKey: true }), canceledByWorkbench(download)];
        download.remove();
        return result;
    })()`);
    assert.deepEqual(modifiedAndDownload, [false, false], 'Workbench leaves modified internal clicks and downloads alone');
    await contents.executeJavaScript(`(() => {
        document.documentElement.dataset.motionPreference = 'reduce';
        document.querySelector('.workflow-graph .spec-link').focus();
    })()`);
    await until(`!document.querySelector('#document-preview').hidden
        && getComputedStyle(document.querySelector('#document-preview')).animationName === 'none'`);
    await contents.executeJavaScript(`document.querySelector('.workflow-graph .spec-link').click()`);
    await until(`location.pathname === '/ticket.html' && !document.querySelector('#ticket-contents').hidden
        && document.activeElement.id === 'ticket-title'`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const back = document.querySelector('#document-back');
        const { left, top, width, height } = back.getBoundingClientRect();
        return back.contains(document.elementFromPoint(left + width / 2, top + height / 2))
            && document.querySelector('#document-scroll').getBoundingClientRect().bottom <= innerHeight;
    })()`), 'Back stays visible in a short window');
    const ticket = work.project.tickets[0];
    const previousTitle = ticket.title;
    try {
        ticket.title = 'Redrawn while the document is open';
        await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
        await until(`document.querySelector('.workflow-graph .node-tickets a')?.textContent === 'Redrawn while the document is open'`);
    } finally {
        ticket.title = previousTitle;
    }
    await escape();
    await until(`location.pathname === '/'`);
    assert.ok(await contents.executeJavaScript(`document.activeElement.matches('.workflow-graph .spec-link')`),
        'Returning from the viewer focuses the replacement link in the redrawn graph');
    const domUrl = await dispatch(`(() => {
        const link = document.createElement('a');
        link.href = 'https://example.com/dom-fixture';
        document.querySelector('#dashboard').append(link);
        link.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
        link.remove();
        delete document.documentElement.dataset.motionPreference;
    })()`);
    assert.equal(domUrl, 'https://example.com/dom-fixture');
    assert.deepEqual(openedWebLinks, ['https://example.com/dom-fixture'], 'DOM-built web links use the dispatcher, but downloads do not');
    window.setContentSize(...viewerSize);
    await until(`Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Open chat')`);
    await contents.executeJavaScript(`Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Open chat').click()`);
    await until(`document.querySelector('#chat-log .chat-message.assistant')?.textContent.includes('Finished checking the files.')
        && getComputedStyle(document.querySelector('#chat-dialog')).transform === 'none'`);
    const replyLink = title => `[...document.querySelectorAll('#chat-log a')].find(link => link.textContent === ${JSON.stringify(title)})`;
    const ticketLink = `document.querySelector('#chat-log a[href^="/ticket.html"]')`;
    const ticketPoint = await contents.executeJavaScript(`(() => {
        const link = ${ticketLink};
        link.scrollIntoView({ block: 'center' });
        const { left, top, width, height } = link.getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
    })()`);
    await pointer('mouseMoved', ticketPoint.x, ticketPoint.y);
    await until(`(() => {
        const preview = document.querySelector('#document-preview');
        const { left, right, top, bottom } = preview.getBoundingClientRect();
        return !preview.hidden && preview.querySelector('article').textContent.trim() === 'Preview contents'
            && preview.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
    })()`);
    await contents.executeJavaScript(`document.querySelector('#chat-input').value = 'Unsent ticket draft'`);
    await clickAt(ticketPoint.x, ticketPoint.y);
    await until(`(() => {
        const back = document.querySelector('#document-back');
        const { left, top, width, height } = back.getBoundingClientRect();
        const x = left + width / 2, y = top + height / 2;
        return document.querySelector('#ticket-title').textContent === 'Preview fixture'
            && back.contains(document.elementFromPoint(x, y));
    })()`);
    await contents.executeJavaScript(`document.querySelector('#document-back').click()`);
    await until(`location.pathname === '/' && document.querySelector('#chat-dialog').matches(':modal')
        && document.querySelector('#chat-input').value === 'Unsent ticket draft' && ${ticketLink}.checkVisibility()`);
    const sourceLink = `document.querySelector('#chat-log a[href^="/ticket.html#file="]')`;
    await contents.executeJavaScript(`(() => {
        const fetchNormally = window.fetch;
        const gate = Promise.withResolvers();
        window.sourceReads = 0;
        window.releaseSource = () => {
            window.fetch = fetchNormally;
            gate.resolve();
        };
        window.fetch = (url, options) => {
            if (!url.startsWith('/api/project-files/attachment?path=src%2Fexample.mjs')) return fetchNormally(url, options);
            window.sourceReads += 1;
            return gate.promise.then(() => fetchNormally(url, options));
        };
        ${sourceLink}.focus();
    })()`);
    await until(`window.sourceReads === 1 && !document.querySelector('#document-preview').hidden`);
    await contents.executeJavaScript(`${sourceLink}.click(); window.releaseSource()`);
    await until(`document.querySelector('#document-overlay').open && document.querySelector('#ticket-contents mark')`);
    assert.equal(await contents.executeJavaScript('window.sourceReads'), 1, 'An open shares its in-flight preview read');
    await escape();
    await until(`location.pathname === '/' && document.activeElement === ${sourceLink}`);
    await contents.executeJavaScript('document.querySelector("#chat-close").focus({ preventScroll: true })');
    const sourcePreview = `(() => {
        const panel = document.querySelector('#document-preview');
        const code = panel.querySelector('pre');
        return !panel.hidden && panel.querySelector('h3').textContent === 'src/example.mjs'
            && panel.querySelector('.hint').textContent === 'Lines 103-104'
            && code?.textContent === 'outside context\\nbefore citation\\nfirst line\\n<script>literal source</script>\\nthird line\\nfourth line'
            && code.querySelector('mark')?.textContent === 'first line\\n<script>literal source</script>'
            && !code.querySelector('script');
    })()`;
    await contents.executeJavaScript(`${sourceLink}.focus({ preventScroll: true })`);
    await until(sourcePreview);
    await escape();
    await until(`document.querySelector('#document-preview').hidden && document.activeElement === ${sourceLink}`);
    await contents.executeJavaScript(`document.querySelector('#chat-input').focus({ preventScroll: true })`);
    await contents.executeJavaScript(`${sourceLink}.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))`);
    await until(sourcePreview);
    await contents.executeJavaScript(`${sourceLink}.click()`);
    await until(`document.querySelector('#document-overlay').open
        && document.querySelector('#ticket-title').textContent === 'src/example.mjs'
        && document.querySelector('#ticket-source').textContent === 'Lines 103-104'
        && document.querySelector('#ticket-contents pre > mark')?.textContent === 'first line\\n<script>literal source</script>'
        && document.querySelector('#ticket-contents pre').textContent.endsWith('outside preview')
        && !document.querySelector('#ticket-contents script')`);
    const sourceBack = await contents.executeJavaScript(`(() => {
        const back = document.querySelector('#document-back');
        const { left, top, width, height } = back.getBoundingClientRect();
        const x = left + width / 2, y = top + height / 2;
        return { x, y, clickable: back.contains(document.elementFromPoint(x, y)) };
    })()`);
    assert.ok(sourceBack.clickable, 'Back is clickable after scrolling to a distant source citation');
    await clickAt(sourceBack.x, sourceBack.y);
    await until(`location.pathname === '/' && document.querySelector('#chat-dialog').matches(':modal')
        && document.querySelector('#chat-input').value === 'Unsent ticket draft' && document.activeElement === ${sourceLink}`);
    await pointer('mouseMoved', 1, 1);
    await contents.executeJavaScript(`document.querySelector('#chat-close').focus({ preventScroll: true }); ${sourceLink}.click()`);
    await until(`document.activeElement.id === 'ticket-title' && document.querySelector('#document-overlay').open`);
    await escape();
    await until(`!document.querySelector('#document-overlay').open && document.querySelector('#chat-dialog').open`);
    await contents.executeJavaScript(`${replyLink('Moved heading')}.click()`);
    await until(`document.querySelector('#document-overlay').open
        && document.querySelector('#ticket-source').textContent.includes('heading was not found')
        && document.querySelector('#ticket-contents').textContent.includes('Install the fixture.')
        && !document.querySelector('#link-error-dialog').open`);
    await escape();
    await until(`location.pathname === '/'`);
    await contents.executeJavaScript(`${replyLink('Markdown heading')}.click()`);
    await until(`document.querySelector('#document-overlay').open
        && document.querySelector('#ticket-source').textContent === 'Setup'
        && document.querySelector('#ticket-contents article, #ticket-contents div')?.textContent.includes('Install the fixture.')`);
    await contents.executeJavaScript(`document.querySelector('#ticket-contents a').focus()`);
    await until(`!document.querySelector('#document-preview').hidden
        && document.querySelector('#document-preview .hint').textContent === 'Details'`);
    await contents.executeJavaScript(`document.querySelector('#document-preview .preview-fullscreen').focus()`);
    await escape();
    await until(`document.querySelector('#document-preview').hidden && document.querySelector('#document-overlay').open
        && document.activeElement === document.querySelector('#ticket-contents a')`);
    await contents.executeJavaScript(`document.querySelector('#ticket-contents a').click()`);
    await until(`location.hash.includes('heading=details') && document.querySelector('#ticket-source').textContent === 'Details'`);
    await escape();
    await until(`location.hash.includes('heading=setup') && document.querySelector('#ticket-source').textContent === 'Setup'`);
    await contents.executeJavaScript('history.forward()');
    await until(`location.hash.includes('heading=details') && document.querySelector('#ticket-source').textContent === 'Details'`);
    await escape();
    await until(`location.hash.includes('heading=setup') && document.querySelector('#ticket-source').textContent === 'Setup'`);
    await escape();
    await until(`!document.querySelector('#document-overlay').open && document.querySelector('#chat-dialog').open`);
    await contents.executeJavaScript(`${replyLink('Tracker heading')}.scrollIntoView(); ${replyLink('Tracker heading')}.focus()`);
    await until(`!document.querySelector('#document-preview').hidden
        && document.querySelector('#document-preview .hint').textContent === 'Setup'
        && document.querySelector('#document-preview article').textContent.includes('Tracker instructions.')`);
    await contents.executeJavaScript(`(() => {
        const json = Response.prototype.json;
        const gate = Promise.withResolvers();
        Response.prototype.json = async function (...args) {
            const url = new URL(this.url || '/', location.href);
            if (url.pathname !== '/api/document' || url.searchParams.get('source') !== '.scratch/fixture/issues/heading.md') {
                return json.apply(this, args);
            }
            Response.prototype.json = json;
            const data = await json.apply(this, args);
            window.releaseTrackerDocument = () => {
                delete window.releaseTrackerDocument;
                gate.resolve();
                // Observe the viewer after the resumed read's microtasks settle.
                return new Promise(resolve => setTimeout(resolve, 0));
            };
            await gate.promise;
            return data;
        };
        const open = document.querySelector('#document-preview .preview-fullscreen');
        open.focus();
        open.click();
    })()`);
    await until(`typeof window.releaseTrackerDocument === 'function'`);
    await escape();
    await until(`document.querySelector('#document-preview').hidden && document.querySelector('#chat-dialog').open`);
    await contents.executeJavaScript('window.releaseTrackerDocument()');
    assert.equal(await contents.executeJavaScript('location.pathname'), '/', 'A dismissed preview cannot finish opening fullscreen');
    await contents.executeJavaScript(`document.querySelector('#chat-close').focus(); ${replyLink('Tracker heading')}.focus()`);
    await until(`!document.querySelector('#document-preview').hidden
        && document.querySelector('#document-preview .hint').textContent === 'Setup'`);
    await contents.executeJavaScript(`document.querySelector('#document-preview .preview-fullscreen').click()`);
    await until(`document.querySelector('#document-overlay').open && location.hash.includes('heading=setup')
        && document.querySelector('#ticket-source').textContent === 'Setup'`);
    await escape();
    await until(`!document.querySelector('#document-overlay').open && document.querySelector('#chat-dialog').open`);
    assert.equal(await dispatch(`${replyLink('Website')}.click()`), 'https://example.com/fixture');
    window.setContentSize(560, 370);
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    await contents.executeJavaScript(`${replyLink('Unknown')}.click()`);
    await until(`document.querySelector('#link-error-dialog').matches(':modal')
        && document.querySelector('#link-error-title').textContent === 'Link format not supported'`);
    await until(`(() => {
        const dialog = document.querySelector('#link-error-dialog');
        const body = document.querySelector('#link-error-scroll');
        return body.scrollHeight > body.clientHeight
            && getComputedStyle(dialog).transitionProperty.includes('opacity')
            && getComputedStyle(dialog).maskImage === 'none';
    })()`);
    await contents.executeJavaScript(`(() => {
        const body = document.querySelector('#link-error-scroll');
        body.scrollTop = body.scrollHeight;
    })()`);
    assert.ok(await contents.executeJavaScript(`Array.from(document.querySelectorAll('#link-error-dialog .dialog-actions > button')).every(button => {
        const { left, top, width, height } = button.getBoundingClientRect();
        return width > 0 && height > 0 && button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    })`), 'Both issue actions remain clickable while the short dialog body scrolls');
    const issuePreview = await contents.executeJavaScript(`(() => {
        const dialog = document.querySelector('#link-error-dialog');
        return {
            heights: [...dialog.querySelectorAll('.dialog-actions > button')].map(button => button.getBoundingClientRect().height),
            explanation: dialog.querySelector('#link-error-message').textContent,
            visible: dialog.querySelector('#link-issue-preview').checkVisibility(),
            title: dialog.querySelector('#link-issue-title').textContent,
            body: dialog.querySelector('#link-issue-body').textContent
        };
    })()`);
    assert.ok(issuePreview.visible);
    assert.ok(issuePreview.heights[0] > 0 && issuePreview.heights[0] === issuePreview.heights[1], 'The dialog buttons have matching heights');
    assert.match(issuePreview.explanation, /File link with a fragment/);
    assert.equal(openedWebLinks.length, 2, 'Only the user can choose to open the issue draft');
    const draftIssue = new URL(await dispatch(`document.querySelector('#link-open-issue').focus(); document.querySelector('#link-open-issue').click()`));
    assert.equal(`${draftIssue.origin}${draftIssue.pathname}`, 'https://github.com/Castlemark/Workbench/issues/new');
    assert.equal(draftIssue.searchParams.get('title'), issuePreview.title);
    assert.equal(draftIssue.searchParams.get('body'), issuePreview.body);
    assert.match(issuePreview.body, /src\/example\.js#section/);
    assert.doesNotMatch(draftIssue.href, /private-example/);
    await escape();
    await until(`!document.querySelector('#link-error-dialog').open && document.querySelector('#chat-dialog').open`);
    await contents.executeJavaScript(`${replyLink('Unknown')}.click()`);
    await until(`document.querySelector('#link-error-dialog').matches(':modal')
        && document.querySelector('#link-error-scroll').scrollTop === 0`);
    await escape();
    await until(`!document.querySelector('#link-error-dialog').open && document.querySelector('#chat-dialog').open`);
    window.setContentSize(...viewerSize);
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    const historyBeforeFailure = await contents.executeJavaScript('history.length');
    for (const [label, title, explanation] of [
        ['Remote', 'Link blocked', 'another computer'],
        ['Missing', 'File not found', 'Project file not found']
    ]) {
        await contents.executeJavaScript(`${replyLink(label)}.click()`);
        await until(`document.querySelector('#link-error-dialog').matches(':modal')
            && document.querySelector('#link-error-title').textContent === ${JSON.stringify(title)}
            && document.querySelector('#link-error-message').textContent.includes(${JSON.stringify(explanation)})
            && document.querySelector('#link-issue-preview').hidden
            && document.querySelector('#link-open-issue').hidden
            && !document.querySelector('#document-overlay').open`);
        await escape();
        await until(`!document.querySelector('#link-error-dialog').open && document.querySelector('#chat-dialog').open`);
    }
    assert.equal(await contents.executeJavaScript('history.length'), historyBeforeFailure, 'Failed links do not add a viewer history entry');
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await until(`!document.querySelector('#chat-dialog').open`);

    await window.loadURL(new URL('/ticket.html#file=README.md&line=4&endLine=2', live.url).href);
    await until(`document.querySelector('#link-error-dialog').matches(':modal')
        && getComputedStyle(document.querySelector('#link-error-dialog')).transitionDuration === '0s'
        && document.querySelector('#link-error-title').textContent === 'Link format not supported'
        && document.querySelector('#link-issue-preview').checkVisibility()
        && document.querySelector('#link-open-issue').checkVisibility()`);
    await escape();
    await until(`!document.querySelector('#link-error-dialog').open && document.activeElement.id === 'ticket-title'`);
    await contents.executeJavaScript(`document.querySelector('#document-back').click()`);
    await until(`location.pathname === '/' && !document.querySelector('#dashboard').hidden`);
    await window.loadURL(new URL('/ticket.html#file=..%2FREADME.md', live.url).href);
    await until(`document.querySelector('#ticket-title').textContent === 'Link blocked'
        && !document.querySelector('#document-error').hidden && !document.querySelector('#link-error-dialog').open`);
}

async function checkChatTranscript(contents, { open, transcript, chatPopupGaps, pointer, clickAt, escape }) {
    await contents.executeJavaScript(`document.querySelector('#chat-log').scrollTop = document.querySelector('#chat-log').scrollHeight`);
    assert.ok(await contents.executeJavaScript(`['#chat-log', '#chat-pending-requests']
        .every(selector => getComputedStyle(document.querySelector(selector)).maskImage === 'none')`),
    'Transcript and pending requests keep their content unmasked');
    const requestScrollLayout = await contents.executeJavaScript(`(async () => {
        const panel = document.querySelector('#chat-pending-requests');
        const frame = panel.parentElement;
        const limit = panel.style.maxBlockSize;
        const position = panel.scrollTop;
        try {
            panel.style.maxBlockSize = '60px';
            panel.scrollTop = 24;
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const bodyStyle = getComputedStyle(panel);
            const frameStyle = getComputedStyle(frame);
            return {
                scrolling: panel.scrollTop > 0,
                insideBorder: parseFloat(frameStyle.borderTopWidth) > 0
                    && panel.getBoundingClientRect().top >= frame.getBoundingClientRect().top + parseFloat(frameStyle.borderTopWidth) - 0.5,
                solidFrame: frameStyle.maskImage === 'none' && frameStyle.backgroundColor !== 'rgba(0, 0, 0, 0)',
                transparentBody: bodyStyle.backgroundColor === 'rgba(0, 0, 0, 0)'
            };
        } finally {
            panel.style.maxBlockSize = limit;
            panel.scrollTop = position;
        }
    })()`);
    assert.deepEqual(requestScrollLayout, { scrolling: true, insideBorder: true, solidFrame: true, transparentBody: true },
        'The request content scrolls inside its solid panel frame');
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const dialog = document.querySelector('#chat-dialog');
        const log = dialog.querySelector('.chat-log');
        const button = dialog.querySelector('.permission button.primary');
        const summary = log.querySelector('.chat-tool-summary:not([hidden])');
        const quote = log.querySelector('.chat-message.assistant blockquote');
        return {
            chrome: getComputedStyle(dialog).backgroundColor,
            transcript: getComputedStyle(log).backgroundColor,
            summary: getComputedStyle(summary).color,
            quote: getComputedStyle(quote).borderLeftColor,
            link: getComputedStyle(quote.querySelector('a')).color,
            code: getComputedStyle(quote.querySelector('code')).backgroundColor,
            permission: [getComputedStyle(button).backgroundColor, getComputedStyle(button).color]
        };
    })()`), {
        chrome: 'rgb(27, 27, 39)',
        transcript: 'rgb(27, 27, 39)',
        summary: 'rgb(172, 170, 190)',
        quote: 'rgb(116, 112, 131)',
        link: 'rgb(157, 200, 255)',
        code: 'rgb(36, 36, 49)',
        permission: ['rgb(245, 164, 206)', 'rgb(37, 23, 35)']
    }, 'Chat chrome, summaries, Markdown details, and request actions retain their original colors');
    assert.ok(await contents.executeJavaScript(`(() => {
        const row = document.querySelector('#chat-pending-requests .permission .permission-row');
        const preview = row.querySelector('pre').getBoundingClientRect();
        const controls = [...row.querySelectorAll('button')].map(button => button.getBoundingClientRect());
        return controls.length === 3 && row.querySelector('button.primary').textContent === 'Allow for this session'
            && controls.every((button, index) =>
            button.left >= preview.right && button.width < preview.width
            && Math.abs(button.height - controls[0].height) < 0.5
            && (index === 0 || button.top >= controls[index - 1].bottom));
    })()`), 'Permission buttons stack at equal heights and highlight session approval when offered');
    await contents.executeJavaScript(`document.querySelector('#chat-pending-requests .permission button.primary').click()`);
    await until(`document.querySelector('#chat-pending-reveal').inert && !document.querySelector('#chat-pending-requests').firstElementChild`);
    assert.deepEqual(responses.at(-1), { requestId: 'delegated', kind: 'permission', decision: 'session' });
    const streamed = await transcript();
    assert.match(streamed.join(' '), /Read paths/);
    assert.match(streamed.join(' '), /Finished checking the files/);
    const requestOrder = await contents.executeJavaScript(`Array.from(
        [...document.querySelectorAll('#chat-log .chat-summary-stack')].at(-1).querySelectorAll(':scope > details > summary'),
        summary => [Array.from(summary.querySelectorAll('.chat-tool-title'), title => title.textContent).join(' + '),
            summary.querySelector('.chat-tool-summary:not([hidden])')?.textContent ?? null])`);
    assert.deepEqual(requestOrder, [
        ['Run shell command + Running command', 'npm test'],
        ['Edit files + Applying patch', null],
        ['Reading file', 'first.md'], ['Read requested file + Searching files', 'needle'],
        ['Running command', 'npm test'], ['Run shell command', 'npm test'],
        ['Read path + Reading file', 'alpha.md \u00b7 beta.md \u00b7 gamma.md'], ['Reading file', 'separator.md'],
        ['Read path + Reading file', 'delta.md']
    ]);
    const checkDependentActions = () => contents.executeJavaScript(`(() => {
        const titles = [...document.querySelectorAll('#chat-log .chat-pair-group > summary')];
        const groups = titles.map(summary => {
            const group = summary.parentElement;
            const closed = !group.open;
            summary.click();
            const items = [...group.lastElementChild.children];
            const rows = items.map(row => [
                row.firstElementChild.querySelector('.chat-tool-title').textContent,
                row.firstElementChild.querySelector('.chat-tool-summary')?.textContent ?? null
            ]);
            const heading = [...summary.children].filter(element => !element.matches('.chat-group-count, .chat-tool-summary'))
                .map(element => element.dataset.icon ?? element.textContent.trim());
            const [requestTint, actionTint, groupTint] = [items[0], items[1], group]
                .map(element => getComputedStyle(element).getPropertyValue('--tool-tint'));
            const tint = groupTint === requestTint ? 'request' : groupTint === actionTint ? 'action' : 'other';
            const count = summary.querySelector('.chat-group-count:not([hidden])')?.textContent ?? null;
            return { closed, count, heading, tint, rows };
        });
        const rows = [...document.querySelectorAll('#chat-log .chat-dependent-action')];
        const branches = rows.map(row => {
            const request = row.previousElementSibling;
            const summary = row.firstElementChild;
            const title = element => element.querySelector('.chat-tool-title').getBoundingClientRect().left;
            const branch = getComputedStyle(summary, '::after');
            const parentSummary = request.firstElementChild;
            const chevron = getComputedStyle(parentSummary, '::before');
            const chevronCenter = parseFloat(getComputedStyle(parentSummary).paddingInlineStart)
                + parseFloat(chevron.marginInlineStart) + parseFloat(chevron.width) / 2;
            const branchCenter = parseFloat(branch.insetInlineStart) + parseFloat(branch.borderInlineStartWidth) / 2;
            const branchMidline = parseFloat(branch.insetBlockStart) + parseFloat(branch.blockSize)
                + parseFloat(branch.borderBlockEndWidth) / 2;
            const centered = Math.abs(branchMidline - summary.getBoundingClientRect().height / 2) < 0.4;
            summary.click();
            const opensIndependently = row.open && !request.open;
            summary.click();
            return [summary.querySelector('.chat-tool-title').textContent,
                request.matches('details.chat-request') && Math.abs(title(summary) - title(parentSummary) - 21) < 1,
                centered && Math.abs(branchCenter - chevronCenter) < 1 && branch.borderInlineStartStyle === 'solid'
                    && branch.borderBlockEndStyle === 'solid' && branch.borderInlineStartWidth === chevron.borderRightWidth
                    && branch.borderBlockEndWidth === chevron.borderBottomWidth,
                opensIndependently];
        });
        titles.forEach(summary => summary.click());
        return { groups, branches };
    })()`);
    const dependentActions = {
        groups: [
            { closed: true, count: null, heading: ['shell', 'Run shell command', '+', 'shell', 'Running command'],
                tint: 'action', rows: [['Run shell command', 'npm test'], ['Running command', 'npm test']] },
            { closed: true, count: '\u00d72', heading: ['fileEdit', 'Edit files', '+', 'edit', 'Applying patch'],
                tint: 'action', rows: [
                    ['Edit files', 'a.md \u00b7 b.md'], ['Applying patch', null],
                    ['Edit files', 'c.md \u00b7 d.md'], ['Applying patch', null]
                ] },
            { closed: true, count: null, heading: ['fileTree', 'Read requested file', '+', 'search', 'Searching files'],
                tint: 'action', rows: [['Read requested file', 'requested.md'], ['Searching files', 'needle']] },
            { closed: true, count: '\u00d73', heading: ['fileTree', 'Read path', '+', 'read', 'Reading file'],
                tint: 'request', rows: ['alpha.md', 'beta.md', 'gamma.md']
                    .flatMap(file => [['Read path', file], ['Reading file', file]]) },
            { closed: true, count: null, heading: ['fileTree', 'Read path', '+', 'read', 'Reading file'],
                tint: 'request', rows: [['Read path', 'delta.md'], ['Reading file', 'delta.md']] }
        ],
        branches: [
            ['Running command', true, true, true],
            ['Applying patch', true, true, true],
            ['Applying patch', true, true, true],
            ['Searching files', true, true, true],
            ...Array.from({ length: 4 }, () => ['Reading file', true, true, true])
        ]
    };
    assert.deepEqual(await checkDependentActions(), dependentActions);
    assert.ok(await contents.executeJavaScript(`(() => {
        const selectors = ['.chat-group-items', '.chat-pair-items', '.chat-tool-result',
            '.chat-request > .chat-summary-detail', '.chat-request-details > pre'];
        return selectors.every(selector => Array.from(document.querySelectorAll('#chat-log ' + selector)).some(body => {
            const disclosure = body.parentElement;
            const wasOpen = disclosure.open;
            disclosure.open = true;
            const { marginBlockStart, marginBlockEnd } = getComputedStyle(body);
            disclosure.open = wasOpen;
            return marginBlockStart === marginBlockEnd && parseFloat(marginBlockEnd) > 0;
        }));
    })()`), 'Expanded transcript summaries have matching top and bottom spacing');
    const [readEdge, searchEdge] = await contents.executeJavaScript(`Array.from(
        document.querySelectorAll('#chat-log .chat-summary-stack > details'), row => getComputedStyle(row).borderInlineStartColor
    )`);
    assert.ok(readEdge && searchEdge);
    assert.notEqual(readEdge, searchEdge);
    assert.ok(await contents.executeJavaScript(`(() => {
        const log = document.querySelector('#chat-log');
        const limit = log.querySelector('.chat-summary-stack').getBoundingClientRect().width;
        const users = [...log.querySelectorAll('.chat-message.user')];
        return users.some(bubble => bubble.querySelector('p')?.textContent === 'Session stopped')
            && users.every(bubble => bubble.getBoundingClientRect().width < limit);
    })()`), 'Plain messages, stop markers, and folded skill requests size to their content');
    await checkBubbleTails(contents);
    await contents.executeJavaScript(`document.querySelector('#chat-log .chat-group > summary').click()`);
    await until(`(() => {
        const group = document.querySelector('#chat-log .chat-group');
        return group.open && parseFloat(getComputedStyle(group).borderInlineStartWidth) > 0
            && group.querySelector('.chat-group-items').getBoundingClientRect().height > 0;
    })()`);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await open();
    assert.deepEqual(await transcript(), streamed);
    console.log('Fixture chat timings (ms):', await contents.executeJavaScript(`({
        firstMessageBeforeCatalog: Math.round(performance.getEntriesByName('workbench.chat.authoritative.dom')[0].duration),
        reopenedTranscript: Math.round(performance.getEntriesByName('workbench.chat.authoritative.dom').at(-1).duration),
        replay: Math.round(performance.getEntriesByName('workbench.chat.snapshot.replay').at(-1).duration),
        replayEvents: performance.getEntriesByName('workbench.chat.snapshot.replay').at(-1).detail.count
    })`));
    assert.deepEqual(await checkDependentActions(), dependentActions);
    const [chatX, chatY, logY, outsideY] = await contents.executeJavaScript(`(() => {
        document.body.style.minHeight = '200vh';
        window.scrollTo(0, 0);
        const { left, width, top } = document.querySelector('#chat-dialog').getBoundingClientRect();
        const log = document.querySelector('#chat-log');
        log.scrollTop = 0;
        return [Math.floor(left + width / 2), Math.ceil(top + 12), Math.ceil(log.getBoundingClientRect().top + 20), Math.floor(top / 2)];
    })()`);
    await pointer('mouseWheel', chatX, logY, { deltaX: 0, deltaY: 400 });
    await until(`document.querySelector('#chat-log').scrollTop > 0`);
    await contents.executeJavaScript(`document.querySelector('#chat-log').scrollTop = document.querySelector('#chat-log').scrollHeight`);
    await pointer('mouseWheel', chatX, logY, { deltaX: 0, deltaY: 400 });
    await pointer('mouseWheel', chatX, chatY, { deltaX: 0, deltaY: 400 });
    await delay(200);
    assert.equal(await contents.executeJavaScript('window.scrollY'), 0, 'Wheel input inside chat never scrolls the dashboard');
    await clickAt(chatX, outsideY);
    await until(`!document.querySelector('#chat-dialog').open`);
    await pointer('mouseWheel', chatX, chatY, { deltaX: 0, deltaY: 400 });
    await until('window.scrollY > 0');
    await contents.executeJavaScript(`document.body.style.removeProperty('min-height'); window.scrollTo(0, 0)`);
    await open();
    await escape();
    await until(`!document.querySelector('#chat-dialog').open`);
    await open();
    assert.ok(await contents.executeJavaScript(`(() => {
        const attach = document.querySelector('#chat-attach');
        const wasDisabled = attach.disabled;
        attach.disabled = false;
        const enabledOpacity = Number(getComputedStyle(attach).opacity);
        attach.disabled = true;
        const disabledOpacity = Number(getComputedStyle(attach).opacity);
        attach.disabled = wasDisabled;
        return disabledOpacity < enabledOpacity;
    })()`), 'The disabled attachment button is visibly dimmed');
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'forced-colors', value: 'active' }]
    });
    await until(`matchMedia('(forced-colors: active)').matches`);
    assert.equal(await contents.executeJavaScript(`getComputedStyle(document.querySelector('#chat-log')).maskImage`), 'none');
    assert.ok(await contents.executeJavaScript(`parseFloat(getComputedStyle(document.querySelector('#chat-log .chat-group')).borderInlineStartWidth) > 0`));
    assert.deepEqual(await contents.executeJavaScript(`[
        getComputedStyle(document.querySelector('.chat-header .pickaxe-tool')).animationName,
        getComputedStyle(document.querySelector('.chat-header .pickaxe-stop')).opacity
    ]`), ['none', '1']);
    await until(`!document.querySelector('#chat-continue-controls').hidden && !document.querySelector('#chat-continue').disabled`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const row = document.querySelector('#chat-continue-controls');
        row.style.width = '310px';
        const [hint, button] = row.children;
        const bounds = row.getBoundingClientRect();
        const text = hint.getBoundingClientRect();
        const action = button.getBoundingClientRect();
        row.style.removeProperty('width');
        return text.right <= action.left && action.right <= bounds.right + 1
            && text.top >= action.top && text.bottom <= action.bottom
            && text.height <= parseFloat(getComputedStyle(hint).lineHeight) + 1;
    })()`), 'The hint and button fit on one line at 310px');
    assert.deepEqual(await contents.executeJavaScript(`['input', 'dictate', 'send'].map(name =>
        document.querySelector('#chat-' + name).disabled)`), [true, true, true]);
    await contents.executeJavaScript(`(() => {
        document.querySelector('#chat-input').value = 'Keep this draft';
        document.querySelector('#chat-composer').requestSubmit();
        const resume = document.querySelector('#chat-continue');
        resume.click();
        resume.click();
    })()`);
    await until(`document.querySelector('#chat-status').textContent === 'Working'`);
    assert.deepEqual(await contents.executeJavaScript(`['input', 'dictate', 'send'].map(name =>
        document.querySelector('#chat-' + name).disabled)`), [true, true, true]);
    assert.equal(sent.length, 1);
    const { clientTurnId, ...request } = sent[0];
    assert.ok(clientTurnId);
    assert.deepEqual(request, {
        id: work.sessionId,
        prompt: 'Continue where you left off. If applicable, restart cancelled subagents so they may continue their work',
        attachments: [],
        resume: true
    });
    const checkResumeDisclosure = async () => {
        await until(`document.querySelector('#chat-log [data-resume="request"] details')`);
        assert.deepEqual(await contents.executeJavaScript(`(() => {
            const bubbles = [...document.querySelectorAll('#chat-log [data-resume]')];
            const details = bubbles[0].querySelector('details');
            const preview = details.querySelector('pre');
            const hidden = !details.open && getComputedStyle(details, '::details-content').contentVisibility === 'hidden';
            const limit = document.querySelector('#chat-log .chat-summary-stack').getBoundingClientRect().width;
            const foldedWidth = bubbles[0].getBoundingClientRect().width;
            details.querySelector('summary').click();
            const expandedWidth = bubbles[0].getBoundingClientRect().width;
            return [bubbles.length, details.querySelector('summary').textContent, hidden, details.open, preview.textContent,
                foldedWidth < limit && expandedWidth <= limit + 1];
        })()`), [1, 'Session resumed', true, true, request.prompt, true]);
    };
    await checkResumeDisclosure();
    resumeAck.resolve();
    await until(`!document.querySelector('#chat-input').disabled`);
    await until(`performance.getEntriesByName('workbench.chat.delivery.frame').length > 0`);
    const deliveryTiming = await contents.executeJavaScript(`(() => {
        const entries = performance.getEntriesByType('measure').filter(entry => entry.name.startsWith('workbench.chat.delivery.'));
        const traceId = entries.find(entry => entry.detail.kind === 'resume').detail.traceId;
        return entries.filter(entry => entry.detail.traceId === traceId).map(entry => ({
            stage: entry.detail.stage, duration: entry.duration, detail: entry.detail
        }));
    })()`);
    const deliveryStages = deliveryTiming.map(entry => entry.stage);
    assert.deepEqual([...deliveryStages].sort(), ['accepted', 'frame', 'received', 'rendered', 'submitted']);
    assert.ok(deliveryStages.indexOf('received') < deliveryStages.indexOf('rendered')
        && deliveryStages.indexOf('rendered') < deliveryStages.indexOf('accepted'),
        'Transcript receipt and DOM rendering are measured even before the send response arrives');
    assert.ok(deliveryTiming.every(entry => entry.duration >= 0
        && !('prompt' in entry.detail) && !('token' in entry.detail)));
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-input').value`), 'Keep this draft');
    const composerTop = await contents.executeJavaScript(`document.querySelector('#chat-input').getBoundingClientRect().top`);
    const autocompleteLayout = [];
    for (const [draft, option] of [['/fixture', '/fixture-skill'], ['<notes', 'docs/notes.txt']]) {
        await contents.executeJavaScript(`document.querySelector('#chat-input').value = ''`);
        await contents.executeJavaScript(`document.querySelector('#chat-input').focus()`);
        await contents.insertText(draft);
        await until(`document.querySelector('#chat-skill-options [aria-selected="true"] strong')?.textContent === ${JSON.stringify(option)}`);
        autocompleteLayout.push(await contents.executeJavaScript(`(() => {
            const panel = document.querySelector('#chat-skill-menu');
            const menu = panel.getBoundingClientRect();
            const input = document.querySelector('#chat-input').getBoundingClientRect();
            const wedge = getComputedStyle(panel, '::after');
            const style = getComputedStyle(panel);
            return { aboveDraft: menu.bottom <= input.top, visible: menu.top >= 0 && menu.height > 0,
                draftStayedPut: Math.abs(input.top - ${composerTop}) < 1,
                wedgePointsToDraft: wedge.clipPath !== 'none' && parseFloat(wedge.bottom) < 0
                    && wedge.backgroundColor === style.backgroundColor && style.overflow === 'visible' };
        })()`));
        if (draft.startsWith('/')) {
            contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
            contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
        } else {
            const { x, y } = await contents.executeJavaScript(`(() => {
                const { left, top, width, height } = document.querySelector('#chat-title').getBoundingClientRect();
                return { x: left + width / 2, y: top + height / 2 };
            })()`);
            await clickAt(x, y);
        }
        await until(`!document.querySelector('#chat-skill-menu').checkVisibility() && document.querySelector('#chat-dialog').open`);
    }
    assert.deepEqual(autocompleteLayout, Array.from({ length: 2 }, () => ({
        aboveDraft: true, visible: true, draftStayedPut: true, wedgePointsToDraft: true
    })), 'Slash and project-file suggestions point to the draft without moving it');
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    await contents.executeJavaScript(`const input = document.querySelector('#chat-input'); input.value = ''; input.focus();`);
    await contents.insertText('/example');
    await until(`document.querySelector('#chat-skill-options li:last-child strong')?.textContent === '/example-11'`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const list = document.querySelector('.chat-skill-menu-body');
        const panel = list.parentElement;
        const viewport = list.getBoundingClientRect();
        const frame = panel.getBoundingClientRect();
        const row = list.querySelector('[aria-selected="true"]').getBoundingClientRect();
        const border = getComputedStyle(panel);
        return [row.left - frame.left - parseFloat(border.borderLeftWidth),
            frame.right - row.right - parseFloat(border.borderRightWidth),
            viewport.top - frame.top - parseFloat(border.borderTopWidth),
            frame.bottom - viewport.bottom - parseFloat(border.borderBottomWidth)].map(Math.round);
    })()`), [12, 12, 12, 12], 'The scrollbar gutter and other three autocomplete insets match');
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Up' });
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Up' });
    await until(`document.querySelector('#chat-skill-options li:last-child').getAttribute('aria-selected') === 'true'`);
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await until(`!document.querySelector('#chat-skill-menu').checkVisibility()`);
    const highDraft = await contents.insertCSS(`.chat-input-wrap { top: ${4 - composerTop}px; }`);
    try {
        await contents.executeJavaScript(`document.querySelector('#chat-input').value = ''`);
        await contents.insertText('/fixture');
        await until(`(() => {
            const panel = document.querySelector('#chat-skill-menu:popover-open');
            if (!panel) return false;
            const input = document.querySelector('#chat-input').getBoundingClientRect();
            const wedge = getComputedStyle(panel, '::after');
            return panel.getBoundingClientRect().top >= input.bottom
                && parseFloat(wedge.top) < 0 && wedge.transform === 'none';
        })()`);
        contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
        contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
        await until(`!document.querySelector('#chat-skill-menu').checkVisibility()`);
    } finally {
        await contents.removeInsertedCSS(highDraft);
    }
    assert.equal(await contents.executeJavaScript(`document.activeElement.id`), 'chat-input');
    assert.equal(await contents.executeJavaScript(`getComputedStyle(document.querySelector('#chat-effort').closest('label')).display`), 'none');
    await contents.executeJavaScript(`document.querySelector('#chat-model').focus()`);
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await until(`document.querySelector('.chat-picker-menu:popover-open')?.textContent.includes('Reasoning effort')`);
    assert.equal(pricingRequests, 0, 'Opening chat and model options does not request pricing');
    await contents.executeJavaScript(`document.querySelector('.chat-picker-menu:popover-open .picker-pricing > summary').click()`);
    await until(`document.querySelector('.chat-picker-menu:popover-open .picker-pricing dl')?.textContent.includes('0.1')`);
    assert.equal(pricingRequests, 1);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await open();
    await checkResumeDisclosure();
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    await contents.executeJavaScript(`document.querySelector('#chat-log [data-resume="request"] details').open = false`);
    await until(`!document.querySelector('#chat-log [data-resume="request"]').getAnimations({ subtree: true })
        .some(animation => animation instanceof CSSTransition)`);
    await contents.executeJavaScript(`document.querySelector('#chat-log .chat-request-details pre').textContent +=
        ' Read the project context and clarify the constraints before writing the specification.'.repeat(4)`);
    const horizontal = await contents.executeJavaScript(`Array.from(
        document.querySelectorAll('#chat-log .chat-request-bubble'), bubble => {
        const summary = bubble.querySelector('summary');
        const collapsed = bubble.getBoundingClientRect();
        const transition = () => bubble.getAnimations().find(animation => ['inline-size', 'width'].includes(animation.transitionProperty));
        summary.click();
        const opening = transition();
        if (!opening) return 'No opening width transition';
        const openingAnimations = bubble.getAnimations({ subtree: true })
            .filter(animation => animation instanceof CSSTransition);
        const seek = fraction => openingAnimations.forEach(animation => {
            animation.currentTime = animation.effect.getTiming().duration * fraction;
        });
        seek(0.05);
        const openingStart = bubble.getBoundingClientRect();
        seek(0.5);
        const middle = bubble.getBoundingClientRect();
        opening.finish();
        const expanded = bubble.getBoundingClientRect();
        summary.click();
        const closing = transition();
        if (!closing) return 'No closing width transition';
        closing.currentTime = closing.effect.getTiming().duration / 2;
        const closingMiddle = bubble.getBoundingClientRect();
        closing.finish();
        const foldedAgain = bubble.getBoundingClientRect();
        return { widths: [collapsed, openingStart, middle, expanded, closingMiddle, foldedAgain].map(rect => rect.width),
            fixedRight: [middle, closingMiddle].every(rect => Math.abs(rect.right - collapsed.right) < 1) };
    })`);
    assert.equal(horizontal.length, 2);
    for (const result of horizontal) {
        assert.equal(typeof result, 'object', String(result));
        const [collapsed, openingStart, opening, expanded, closing, foldedAgain] = result.widths;
        assert.ok(openingStart >= collapsed - 1 && openingStart < collapsed + (expanded - collapsed) * 0.1
            && Math.abs(opening - (collapsed + expanded) / 2) < 1
            && closing > collapsed && closing < expanded && Math.abs(foldedAgain - collapsed) < 1
            && result.fixedRight, JSON.stringify(result));
    }
    const emit = (type, data, timestamp = new Date().toISOString(), agentId) => {
        const next = { type, data, timestamp, ...(agentId ? { agentId } : {}) };
        rows.push(next);
        publish(next);
    };
    const measureArrival = async (selector, publish, label) => {
        await contents.executeJavaScript(`(() => {
            const animate = Element.prototype.animate;
            Element.prototype.animate = function (...args) {
                const animation = animate.apply(this, args);
                if (this.matches(${JSON.stringify(selector)}) && args[0][0].blockSize) {
                    Element.prototype.animate = animate;
                    animation.pause();
                }
                return animation;
            };
        })()`);
        publish();
        await until(`document.querySelector(${JSON.stringify(selector)})?.getAnimations().some(animation => animation.playState === 'paused')`);
        const heights = await contents.executeJavaScript(`(() => {
            const node = document.querySelector(${JSON.stringify(selector)});
            const animation = node.getAnimations().find(animation => animation.playState === 'paused');
            const heights = [0, .5, 1].map(fraction => {
                animation.currentTime = animation.effect.getTiming().duration * fraction;
                return node.getBoundingClientRect().height;
            });
            animation.finish();
            return heights;
        })()`);
        const [start, middle, end] = heights;
        assert.ok(start < middle && middle < end, `${label} grows through an intermediate height: ${heights}`);
        return heights;
    };
    const motionMessage = '#chat-log > .chat-message.assistant[data-text="Transcript motion fixture"]';
    await measureArrival(motionMessage,
        () => emit('assistant.message', { messageId: 'motion-message', content: 'Transcript motion fixture' }), 'New message');
    const motionTool = (id, title) => emit('tool.execution_start', { toolCallId: id, toolName: 'view', title });
    await until(`document.querySelector(${JSON.stringify(motionMessage)})`);
    const motionStack = `${motionMessage} + .chat-summary-stack`;
    motionTool('motion-first', 'Read first fixture');
    await until(`document.querySelector(${JSON.stringify(motionStack)})?.getAnimations().length === 0`);
    const logScroll = `document.querySelector('#chat-log').scrollTop`;
    await contents.executeJavaScript(`${logScroll} = 0`);
    const oldHeight = await contents.executeJavaScript(`document.querySelector(${JSON.stringify(motionStack)}).getBoundingClientRect().height`);
    const [joiningHeight] = await measureArrival(motionStack,
        () => motionTool('motion-second', 'Read second fixture'), 'Summary joining a bubble');
    assert.ok(Math.abs(joiningHeight - oldHeight) < 1, 'The bubble grows from its previous height');
    assert.equal(await contents.executeJavaScript(logScroll), 0, 'Joining a bubble does not scroll a reader back to the bottom');
    await contents.executeJavaScript(`${logScroll} = document.querySelector('#chat-log').scrollHeight`);
    const pinnedMessage = '#chat-log > .chat-message.assistant[data-text="Pinned transcript fixture"]';
    await measureArrival(pinnedMessage,
        () => emit('assistant.message', { messageId: 'pinned-message', content: 'Pinned transcript fixture' }), 'Pinned message');
    await until(`(() => {
        const log = document.querySelector('#chat-log');
        return log.scrollHeight - log.clientHeight - log.scrollTop <= 1;
    })()`);
    const latestCompletion = new Date(Date.now() - 70_000).toISOString();
    const earlierCompletion = new Date(Date.now() - 180_000).toISOString();
    const stackTime = `document.querySelector(${JSON.stringify(motionStack + ' > time')})`;
    assert.equal(await contents.executeJavaScript(`${stackTime} === null`), true, 'Running-only summaries have no completion timestamp');
    emit('tool.execution_complete', { toolCallId: 'motion-second', success: true }, earlierCompletion);
    await until(`${stackTime}?.dateTime === ${JSON.stringify(earlierCompletion)}`);
    emit('tool.execution_complete', { toolCallId: 'motion-first', success: true }, latestCompletion);
    await until(`${stackTime}?.dateTime === ${JSON.stringify(latestCompletion)}`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const time = ${stackTime};
        const originalNow = Date.now;
        try {
            Date.now = () => Date.parse(time.dateTime) + 3600000;
            document.dispatchEvent(new Event('visibilitychange'));
            return time.firstElementChild.textContent === 'an hour ago';
        } finally {
            Date.now = originalNow;
            document.dispatchEvent(new Event('visibilitychange'));
        }
    })()`), 'Relative time refreshes without changing the saved timestamp');
    const timestampLayout = await contents.executeJavaScript(`(() => {
        const time = ${stackTime};
        const bottomGap = () => time.getBoundingClientRect().top - time.parentElement.getBoundingClientRect().bottom;
        const narrow = bottomGap();
        const log = document.querySelector('#chat-log');
        log.style.width = '820px';
        const wide = bottomGap();
        log.style.removeProperty('width');
        time.focus({ preventScroll: true });
        const [relative, exact] = time.children;
        const fade = exact.getAnimations().find(animation => animation.transitionProperty === 'opacity');
        if (fade) fade.finish();
        const result = { narrow, wide, relative: relative.textContent, exact: exact.textContent,
            animated: Boolean(fade), visible: Number(getComputedStyle(exact).opacity) };
        time.blur();
        return result;
    })()`);
    assert.ok(timestampLayout.narrow >= -0.5 && timestampLayout.wide >= -0.5
        && timestampLayout.animated && timestampLayout.visible === 1,
        JSON.stringify(timestampLayout));
    assert.equal(timestampLayout.relative, 'a minute ago');
    assert.match(timestampLayout.exact, /^\d{2}:\d{2}:\d{2} - \d{2}\/\d{2}\/\d{4}$/);
    await pointer('mouseMoved', 1, 1);
    await until(`getComputedStyle(${stackTime}).opacity === '0'`);
    const hoverTimestamp = async expression => {
        const [x, y] = await contents.executeJavaScript(`(() => {
            const node = ${expression};
            node.scrollIntoView({ block: 'center' });
            const { left, top, width, height } = node.getBoundingClientRect();
            return [left + width / 2, top + height / 2];
        })()`);
        await pointer('mouseMoved', x, y);
    };
    await hoverTimestamp(`${stackTime}.parentElement`);
    await until(`getComputedStyle(${stackTime}).opacity === '1'`);
    assert.equal(await contents.executeJavaScript(`getComputedStyle(${stackTime}.firstElementChild).opacity`), '1');
    await hoverTimestamp(stackTime);
    await until(`getComputedStyle(${stackTime}.lastElementChild).opacity === '1'`);
    await pointer('mouseMoved', 1, 1);
    await until(`getComputedStyle(${stackTime}).opacity === '0'`);
    const userTimestamp = new Date(Date.now() - 86400_000).toISOString();
    emit('user.message', { content: 'Timestamped user fixture' }, userTimestamp);
    await until(`Array.from(document.querySelectorAll('#chat-log > .chat-message.user')).some(bubble =>
        bubble.querySelector('p')?.textContent === 'Timestamped user fixture'
        && bubble.querySelector('time')?.dateTime === ${JSON.stringify(userTimestamp)})`);
    const assistantTimestamp = new Date(Date.now() - 31 * 86400_000).toISOString();
    emit('assistant.message', { messageId: 'timestamp-message', content: 'Timestamped assistant fixture' }, assistantTimestamp);
    await until(`document.querySelector('[data-text="Timestamped assistant fixture"] > time')?.dateTime === ${JSON.stringify(assistantTimestamp)}`);
    assert.deepEqual(await contents.executeJavaScript(`Array.from(document.querySelectorAll('#chat-log > .chat-message > time'))
        .filter(time => [${JSON.stringify(userTimestamp)}, ${JSON.stringify(assistantTimestamp)}].includes(time.dateTime))
        .map(time => time.querySelector('.chat-timestamp-relative').textContent)`), ['a day ago', 'a month ago']);

    const delegate = (id, assignment = id, result, agentId) => {
        if (assignment) emit('tool.execution_start', { toolCallId: id, toolName: 'task', title: 'task', summary: assignment });
        emit('subagent.started', { toolCallId: id, name: 'runtime-profile', displayName: 'Runtime profile' }, undefined, agentId);
        if (assignment) emit('tool.execution_complete', { toolCallId: id, success: true, result });
    };
    const activeDelegates = (count, names) => until(`(() => {
        const list = document.querySelector('#chat-subagents');
        const labels = [...list.querySelectorAll('.chat-subagent-name')].map(button => button.textContent);
        return list.hidden === ${count === 0} && JSON.stringify(labels) === ${JSON.stringify(JSON.stringify(names))}
            && (${count} === 0 || document.querySelector('#chat-delegated-count').textContent ===
                ${JSON.stringify(`${count} delegated ${count === 1 ? 'task' : 'tasks'} running`)});
    })()`);
    const openDelegatePreview = async (label, state) => {
        await until(`(() => {
            const summary = [...document.querySelectorAll('#chat-log [data-launch-state="${state}"] > summary')]
                .find(item => item.querySelector('.chat-tool-summary')?.textContent === ${JSON.stringify(label)});
            if (!summary) return false;
            const group = summary.closest('.chat-group-items')?.parentElement;
            if (group) group.open = true;
            if (!summary.checkVisibility()) return false;
            summary.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
            return true;
        })()`);
        await until(`document.querySelector('#subagent-preview:popover-open .subagent-preview-body')?.textContent.includes('Partial result to retain')`);
    };
    delegate('Finished assignment', null, undefined, 'resumed-agent');
    delegate('Cancelled assignment');
    delegate('Failed assignment');
    delegate('Interrupted assignment');
    emit('assistant.message', { parentToolCallId: 'Interrupted assignment', messageId: 'partial', content: 'Partial result to retain' });
    await activeDelegates(4, ['Subagent', 'Cancelled assignment', 'Failed assignment', 'Interrupted assignment']);
    emit('subagent.completed', { toolCallId: 'Finished assignment' });
    emit('subagent.completed', { toolCallId: 'Cancelled assignment', cancelled: true });
    emit('subagent.failed', { toolCallId: 'Failed assignment', error: 'Fixture failure' });
    await activeDelegates(1, ['Interrupted assignment']);
    emit('tool.execution_start', { toolCallId: 'resume-message', toolName: 'write_agent',
        title: 'Writing to subagent', targetAgentId: 'resumed-agent', summary: 'Please continue.' });
    emit('tool.execution_complete', { toolCallId: 'resume-message', success: true });
    emit('user.message', { content: 'Please continue.' }, undefined, 'resumed-agent');
    emit('tool.execution_start', { toolCallId: 'resumed-tool', toolName: 'view', title: 'Reading file' },
        undefined, 'resumed-agent');
    await activeDelegates(2, ['Interrupted assignment', 'Subagent']);
    emit('system.notification', { kind: 'agent_idle', agentId: 'resumed-agent' });
    await activeDelegates(1, ['Interrupted assignment']);
    assert.deepEqual(await contents.executeJavaScript(`Array.from(
        document.querySelectorAll('#chat-log [data-launch-state]'), row =>
            [row.firstElementChild.querySelector('.chat-tool-summary').textContent, row.dataset.launchState])`), [
        ['Subagent', 'done'], ['Cancelled assignment', 'cancelled'],
        ['Failed assignment', 'failed'], ['Interrupted assignment', 'running']
    ]);
    await contents.executeJavaScript(`document.querySelector('#chat-subagents').open = true`);
    await until(`document.querySelector('.chat-subagent-name').checkVisibility()`);
    const activityGap = `(() => {
        const activity = document.querySelector('#chat-activity');
        const composer = document.querySelector('#chat-composer').getBoundingClientRect();
        return composer.top - activity.getBoundingClientRect().bottom + parseFloat(getComputedStyle(activity).paddingBottom);
    })()`;
    const delegatedActivityGap = await contents.executeJavaScript(activityGap);
    const runningTitles = `[
        document.querySelector('#chat-log [data-launch-state="running"] > summary > .chat-tool-title'),
        document.querySelector('.chat-subagent-name')
    ]`;
    const shine = await contents.executeJavaScript(`${runningTitles}.map(title => {
        const animation = title.getAnimations().find(animation => animation.animationName === 'chat-shimmer');
        if (!animation) return null;
        const time = animation.currentTime;
        const phases = [0, .25, .5, .75].map(phase => {
            animation.currentTime = animation.effect.getTiming().duration * phase;
            const style = getComputedStyle(title);
            return [style.backgroundPosition, getComputedStyle(title, '::before').backgroundImage.match(/ at ([^,]+),/)?.[1],
                style.backgroundColor !== 'rgba(0, 0, 0, 0)'];
        });
        animation.currentTime = time;
        return { phases, clip: getComputedStyle(title).backgroundClip, glowLayer: getComputedStyle(title, '::before').zIndex };
    })`);
    for (const effect of shine) {
        assert.ok(effect, 'Running summaries and task labels both use the shine');
        assert.equal(effect.clip, 'text', 'Only the letter sweep paints on the title');
        assert.ok(effect.phases.every(([, , hasBaseFill]) => hasBaseFill), 'The letters retain their base fill throughout the sweep');
        assert.equal(effect.glowLayer, '-1', 'The orbiting glow paints behind the letters');
        assert.equal(new Set(effect.phases.map(([position]) => position)).size, 4, 'The letter shine still sweeps');
        assert.deepEqual(effect.phases.map(([, position]) => position), ['93% 50%', '50% 98%', '7% 50%', '50% 2%'],
            'The background light passes through all four sides of the title');
    }
    assert.ok(delegatedActivityGap >= 8, `Expanded delegated tasks leave room above the composer: ${delegatedActivityGap}px`);
    for (const feature of [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'forced-colors', value: 'active' }]) {
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [feature] });
        assert.deepEqual(await contents.executeJavaScript(`${runningTitles}.map(title =>
            [getComputedStyle(title).backgroundImage, getComputedStyle(title).animationName])`), [['none', 'none'], ['none', 'none']]);
        if (feature.name === 'prefers-reduced-motion') {
            assert.deepEqual(await contents.executeJavaScript(`(() => {
                const indicator = getComputedStyle(document.querySelector('.chat-subagent-indicator'));
                return [indicator.animationName, parseFloat(indicator.borderTopWidth) > 0];
            })()`), ['none', true], 'The running subagent keeps a static indicator with reduced motion');
        }
    }
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    const checkOffscreenShimmer = async selector => {
        const title = `document.querySelector(${JSON.stringify(selector)})`;
        await contents.executeJavaScript(`${title}.scrollIntoView({ block: 'center' })`);
        await until(`${title}.getAnimations().some(animation => animation.animationName === 'chat-shimmer' && animation.playState === 'running')`);
        await contents.executeJavaScript(`(() => {
            const title = ${title};
            const log = title.closest('.chat-log');
            window.shimmerProbe = {
                animation: title.getAnimations().find(animation => animation.animationName === 'chat-shimmer'),
                filler: document.createElement('div')
            };
            window.shimmerProbe.filler.style.cssText = 'height: 200vh; flex: none';
            log.append(window.shimmerProbe.filler);
            log.scrollTop = log.scrollHeight;
        })()`);
        await until(`window.shimmerProbe.animation.playState === 'paused' && !window.shimmerProbe.animation.pending`);
        const phase = await contents.executeJavaScript('window.shimmerProbe.animation.currentTime');
        if (motionProfile && selector.startsWith('#chat-log')) {
            await sampleMotion('chat offscreen shimmer paused');
            const css = await contents.insertCSS(`.chat-tool > summary[data-motion-offscreen] > .chat-tool-title {
                animation-play-state: running !important;
            }`);
            await until(`window.shimmerProbe.animation.playState === 'running'`);
            await sampleMotion('chat offscreen shimmer forced running');
            await contents.removeInsertedCSS(css);
        } else {
            await delay(80);
            assert.equal(await contents.executeJavaScript('window.shimmerProbe.animation.currentTime'), phase);
        }
        await contents.executeJavaScript(`(() => {
            window.shimmerProbe.filler.remove();
            ${title}.scrollIntoView({ block: 'center' });
        })()`);
        await until(`${title}.getAnimations().includes(window.shimmerProbe.animation)
            && window.shimmerProbe.animation.playState === 'running'`);
        assert.ok(await contents.executeJavaScript(`window.shimmerProbe.animation.currentTime >= ${phase}`),
            'An offscreen shimmer resumes without restarting');
    };
    await checkOffscreenShimmer('#chat-log [data-launch-state="running"] > summary > .chat-tool-title');
    await pointer('mouseMoved', 1, 1);
    const subagentBounds = `(() => {
        const panel = document.querySelector('#subagent-preview');
        const transcript = panel.querySelector('.chat-log');
        const { top, bottom, height } = panel.getBoundingClientRect();
        return { top, bottom, height, wedge: panel.dataset.wedge, overflowing: transcript.scrollHeight > transcript.clientHeight,
            viewport: document.documentElement.clientHeight };
    })()`;
    for (const above of [false, true]) {
        await contents.executeJavaScript(`(() => {
            const trigger = document.querySelector('.chat-subagent-name');
            const viewport = document.documentElement.clientHeight;
            const { x, width, height } = trigger.getBoundingClientRect();
            trigger.getBoundingClientRect = () => new DOMRect(x, ${above} ? viewport - 40 : viewport * 0.48, width, height);
            trigger.click();
        })()`);
        await until(`document.querySelector('#subagent-preview:popover-open')`);
        const short = await contents.executeJavaScript(subagentBounds);
        assert.equal(short.wedge, above ? 'bottom' : 'top');
        assert.equal(short.overflowing, false, 'A short subagent transcript does not need to scroll');
        await contents.executeJavaScript(`(() => {
            const filler = document.createElement('div');
            filler.id = 'subagent-size-fixture';
            filler.className = 'chat-message assistant markdown-body';
            for (let index = 0; index < 60; index += 1) {
                const paragraph = document.createElement('p');
                paragraph.textContent = 'A paragraph from a long subagent response.';
                filler.append(paragraph);
            }
            document.querySelector('#subagent-preview .chat-log').append(filler);
            document.querySelector('#chat-log').dispatchEvent(new Event('scroll'));
        })()`);
        const long = await contents.executeJavaScript(subagentBounds);
        assert.ok(await contents.executeJavaScript(`(() => {
            const message = document.querySelector('#subagent-size-fixture');
            return message.clientHeight > message.parentElement.clientHeight && message.scrollHeight === message.clientHeight;
        })()`), 'A long assistant message stays full height instead of scrolling on its own');
        assert.equal(long.wedge, short.wedge, 'Growing does not flip the preview');
        assert.ok(long.overflowing && long.height > short.height, JSON.stringify({ short, long }));
        assert.ok(above
            ? Math.abs(long.bottom - short.bottom) < 1 && Math.abs(long.top - 8) < 1
            : Math.abs(long.top - short.top) < 1 && Math.abs(long.viewport - long.bottom - 8) < 1,
        'The preview grows to the viewport margin without moving its anchored edge');
        await contents.executeJavaScript(`document.querySelector('#subagent-preview .chat-log').scrollTop = 100`);
        await until(`document.querySelector('#subagent-preview .chat-log[data-scrolling]')?.scrollTop > 0`);
        await until(`!document.querySelector('#subagent-preview .chat-log').hasAttribute('data-scrolling')`);
        await contents.executeJavaScript(`(() => {
            document.querySelector('#subagent-size-fixture').remove();
            delete document.querySelector('.chat-subagent-name').getBoundingClientRect;
        })()`);
        await escape();
        await until(`!document.querySelector('#subagent-preview:popover-open')`);
    }
    await contents.executeJavaScript(`document.querySelector('.chat-subagent-name').click()`);
    await until(`document.querySelector('#subagent-preview:popover-open')`);
    await contents.executeJavaScript(`(() => {
        const row = document.querySelector('#chat-log [data-launch-state="running"]').cloneNode(true);
        row.dataset.motionFixture = '';
        document.querySelector('#subagent-preview .chat-log').prepend(row);
    })()`);
    await checkOffscreenShimmer('#subagent-preview [data-motion-fixture] > summary > .chat-tool-title');
    await contents.executeJavaScript(`document.querySelector('#subagent-preview [data-motion-fixture]').remove()`);
    sessionStatus = 'stopped';
    emit('abort', {});
    await activeDelegates(0, []);
    await until(`!document.querySelector('#subagent-preview:popover-open')`);
    await openDelegatePreview('Interrupted assignment', 'cancelled');
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const preview = document.querySelector('#subagent-preview');
        const message = preview.querySelector('.chat-message.assistant');
        return [getComputedStyle(preview).backgroundColor, getComputedStyle(message).color];
    })()`), ['rgb(27, 27, 39)', 'rgb(238, 237, 245)'], 'Subagent previews keep the legacy transcript palette');
    const subagentCorners = await contents.executeJavaScript(`(async () => {
        const log = document.querySelector('#subagent-preview .chat-log');
        const cornersClear = () => {
            const { left, right, bottom } = log.getBoundingClientRect();
            return [left + 1, right - 1].every(x => !log.contains(document.elementFromPoint(x, bottom - 1)));
        };
        const short = cornersClear();
        const filler = document.createElement('div');
        filler.style.cssText = 'height: 200vh; flex: none';
        log.append(filler);
        log.scrollTop = log.scrollHeight;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const result = { short, scrollTop: log.scrollTop, corners: cornersClear(), height: log.clientHeight };
        filler.remove();
        return result;
    })()`);
    assert.ok(subagentCorners.short && subagentCorners.scrollTop > 0 && subagentCorners.corners,
        'Both bottom corners stay rounded with a short transcript and after scrolling to the bottom: ' + JSON.stringify(subagentCorners));
    await escape();
    await until(`!document.querySelector('#subagent-preview:popover-open') && document.querySelector('#chat-dialog').open`);
    await openDelegatePreview('Interrupted assignment', 'cancelled');
    await clickAt(chatX, chatY);
    await until(`!document.querySelector('#subagent-preview:popover-open') && document.querySelector('#chat-dialog').open`);
    await openDelegatePreview('Interrupted assignment', 'cancelled');
    sessionStatus = 'busy';
    emit('assistant.turn_start', {});
    await until(`document.querySelector('#chat-status').textContent === 'Working'`);
    await activeDelegates(0, []);
    const longDispatch = 'Dispatch output\n'.repeat(60).trimEnd();
    delegate('Interrupted assignment', undefined, longDispatch);
    await activeDelegates(1, ['Interrupted assignment']);
    await until(`document.querySelectorAll('#chat-log [data-launch-state="running"]').length === 1`);

    // The pending permission is not in replay history; it must come from the snapshot.
    const delegatedToolIds = { toolCallId: 'delegated-read', parentToolCallId: 'Interrupted assignment' };
    snapshotPending = [
        { kind: 'permission', requestId: 'completed-delegated', delegated: true, ...delegatedToolIds,
            title: 'Read delegated file', detail: 'docs/fixture.md' },
        { kind: 'permission', requestId: 'restored-delegated', delegated: true, toolCallId: 'delegated-edit',
            parentToolCallId: 'Interrupted assignment', title: 'Update delegated file', detail: 'docs/example.md' }
    ];
    const restoredPermission = `document.querySelector('#chat-pending-requests .permission')`;
    try {
        await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
        await open();
        await until(`${restoredPermission}?.querySelector('h3')?.textContent === 'Read delegated file'`);
    } finally {
        snapshotPending = [];
    }
    await activeDelegates(1, ['Interrupted assignment']);
    await openDelegatePreview('Interrupted assignment', 'running');
    const dispatchSummary = `Array.from(document.querySelectorAll('#subagent-preview .chat-tool > summary'))
        .find(summary => summary.querySelector('.chat-tool-title')?.textContent === 'Dispatch details'
            && summary.nextElementSibling?.textContent === ${JSON.stringify(longDispatch)})`;
    const assertDispatchLayout = async () => {
        await until(`Boolean(${dispatchSummary})`);
        await contents.executeJavaScript(`if (!(${dispatchSummary}).parentElement.open) (${dispatchSummary}).click()`);
        await until(`(() => {
            const output = (${dispatchSummary})?.parentElement.querySelector('.chat-summary-detail');
            return output?.checkVisibility() && output.clientHeight > 0 && output.clientHeight <= 260
                && output.scrollHeight > output.clientHeight && parseFloat(getComputedStyle(output).marginInlineStart) === 8;
        })()`);
    };
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const preview = document.querySelector('#subagent-preview:popover-open');
        return {
            mainCanAnswer: ${restoredPermission}.querySelector('button.primary').matches(':enabled'),
            previewControls: Array.from(preview.querySelectorAll('button, input, select, textarea'), control => control.textContent)
        };
    })()`), { mainCanAnswer: true, previewControls: [] }, 'Only main chat can answer the pending delegated permission');

    const delegatedTool = `Array.from(document.querySelectorAll('#subagent-preview:popover-open .chat-tool')).find(row =>
        row.querySelector('.chat-tool-summary')?.textContent === 'Read delegated fixture')`;
    const assertDelegatedResult = async () => {
        await until(`(${delegatedTool})?.querySelector('.chat-tool-result')?.textContent === 'Delegated fixture contents'`);
        await contents.executeJavaScript(`(${delegatedTool}).querySelector('summary').click()`);
        await until(`(${delegatedTool})?.querySelector('.chat-tool-result')?.checkVisibility()`);
        assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-log').textContent.includes('Read delegated fixture')`),
            false, 'The child tool belongs in the owning preview, not main chat');
    };
    emit('tool.execution_start', { ...delegatedToolIds, toolName: 'read', title: 'Read file', summary: 'Read delegated fixture' });
    await until(`(${delegatedTool})?.querySelector('.chat-tool-result')?.textContent === 'Running\\u2026'
        && document.querySelector('#chat-subagents .chat-subagent-activity')?.textContent.includes('Read delegated fixture')`);
    emit('permission.completed', { requestId: 'completed-delegated', toolCallId: delegatedToolIds.toolCallId, result: 'approve-once' });
    await until(`${restoredPermission}?.querySelector('h3')?.textContent === 'Update delegated file'`);
    assert.equal(await contents.executeJavaScript(`Array.from(document.querySelectorAll(
        '#chat-log .chat-request, #subagent-preview .chat-request')).some(row => row.textContent.includes('Read delegated file'))`),
    false, 'A delegated permission clears only its matching card without adding a transcript summary');
    emit('tool.execution_complete', { ...delegatedToolIds, success: true, result: 'Delegated fixture contents' });
    await assertDelegatedResult();
    await assertDispatchLayout();

    for (const pinned of [false, true]) {
        await contents.executeJavaScript(`(() => {
        const log = document.querySelector('#subagent-preview .chat-log');
        const main = document.querySelector('#chat-log');
        main.scrollTop = 0;
        log.scrollTop = ${pinned ? 'log.scrollHeight' : '0'};
        const { get } = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
        window.delegateBatchReads = 0;
        Object.defineProperty(log, 'scrollHeight', { configurable: true, get() {
            window.delegateBatchReads++;
            return get.call(this);
        } });
    })()`);
        for (let index = 0; index < 12; index++) {
            const toolCallId = `delegate-burst-${pinned}-${index}`;
            emit('tool.execution_start', { parentToolCallId: 'Interrupted assignment', toolCallId,
                toolName: 'view', title: 'Delegated burst' });
            emit('tool.execution_complete', { parentToolCallId: 'Interrupted assignment', toolCallId,
                success: true, result: `Delegated burst result ${pinned}` });
        }
        emit('assistant.message', { parentToolCallId: 'Interrupted assignment',
            messageId: `delegate-boundary-${pinned}`, content: `Delegated burst boundary ${pinned}` });
        await until(`document.querySelector('#subagent-preview .chat-log').textContent.includes('Delegated burst boundary ${pinned}')`);
        const delegateBurst = await contents.executeJavaScript(`(() => {
        const log = document.querySelector('#subagent-preview .chat-log');
        delete log.scrollHeight;
        return { reads: window.delegateBatchReads, mainScrollTop: document.querySelector('#chat-log').scrollTop,
            preserved: ${pinned ? 'log.scrollHeight - log.clientHeight - log.scrollTop <= 1' : 'log.scrollTop === 0'},
            results: [...log.querySelectorAll('.chat-tool-result')].filter(row => row.textContent === 'Delegated burst result ${pinned}').length };
    })()`);
        assert.equal(delegateBurst.results, 12, 'Delegated tools complete before the following reply');
        assert.ok(delegateBurst.preserved, 'A delegated tool burst preserves the preview reader’s scroll position');
        assert.equal(delegateBurst.mainScrollTop, 0, 'A delegated tool burst does not scroll the main transcript');
        assert.ok(delegateBurst.reads < 12, `A delegated burst batches scroll measurements: ${delegateBurst.reads}`);
    }

    await contents.executeJavaScript(`(() => {
        const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
        const frames = new Map();
        let id = 0;
        window.requestAnimationFrame = callback => { frames.set(--id, callback); return id; };
        window.cancelAnimationFrame = id => id < 0 ? frames.delete(id) : cancel.call(window, id);
        window.runDelegateFrame = () => {
            const callbacks = [...frames.values()];
            frames.clear();
            for (const callback of callbacks) callback(performance.now());
        };
        window.restoreDelegateFrames = () => {
            window.requestAnimationFrame = request;
            window.cancelAnimationFrame = cancel;
            delete window.runDelegateFrame;
            delete window.restoreDelegateFrames;
        };
    })()`);
    const child = `document.querySelector('#subagent-preview .chat-log')`;
    const childReply = `${child}.querySelector('[data-text^="Delegated stream"]')`;
    const childReasoning = `${child}.querySelector('[data-text^="Delegated reasoning"]')`;
    const delegated = { parentToolCallId: 'Interrupted assignment' };
    try {
        emit('assistant.message_delta', { ...delegated, messageId: 'delegate-stream', delta: 'Delegated stream **first**' });
        emit('assistant.reasoning_delta', { ...delegated, reasoningId: 'delegate-reasoning', delta: 'Delegated reasoning\n\n**body**' });
        await until(`${childReply} && ${childReasoning}`);
        assert.equal(await contents.executeJavaScript(`${childReply}.querySelector('strong')`), null,
            'Delegated reply chunks wait for a frame');
        assert.equal(await contents.executeJavaScript(`${childReasoning}.querySelector('.chat-tool-summary')`), null,
            'Delegated reasoning chunks wait for a frame');
        await contents.executeJavaScript('window.runDelegateFrame()');
        assert.equal(await contents.executeJavaScript(`${childReply}.querySelector('strong')?.textContent`), 'first');
        assert.equal(await contents.executeJavaScript(`${childReasoning}.lastElementChild.childElementCount`), 0,
            'Collapsed delegated reasoning defers its body');
        await contents.executeJavaScript(`${childReasoning}.open = true`);
        await until(`${childReasoning}.lastElementChild.querySelector('strong')?.textContent === 'body'`);
        await contents.executeJavaScript(`(() => {
            const log = ${child}, { get } = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
            window.delegateStreamReads = 0;
            Object.defineProperty(log, 'scrollHeight', { configurable: true, get() {
                window.delegateStreamReads++;
                return get.call(this);
            } });
        })()`);
        for (let index = 0; index < 12; index++) {
            emit('assistant.message_delta', { ...delegated, messageId: 'delegate-stream', delta: ' stale' });
        }
        await until(`${childReply}.dataset.text.endsWith(${JSON.stringify(' stale'.repeat(12))})`);
        assert.ok(await contents.executeJavaScript(`window.delegateStreamReads < 4`),
            'Delegated stream chunks do not repeatedly measure scroll geometry before rendering');
        await contents.executeJavaScript(`delete ${child}.scrollHeight`);
        emit('assistant.message', { ...delegated, messageId: 'delegate-stream', content: 'Delegated stream **final**' });
        await until(`${childReply}.querySelector('strong')?.textContent === 'final'`);
        await contents.executeJavaScript('window.runDelegateFrame()');
        assert.equal(await contents.executeJavaScript(`${childReply}.querySelector('strong')?.textContent`), 'final',
            'The delegated final reply supersedes queued chunks');

        emit('assistant.message_delta', { ...delegated, messageId: 'delegate-hidden', delta: 'Hidden delegate **retained**' });
        await until(`${child}.querySelector('[data-text^="Hidden delegate"]')`);
        await contents.executeJavaScript(`${childReasoning}.querySelector('summary').focus()`);
        await escape();
        await until(`!document.querySelector('#subagent-preview:popover-open') && document.querySelector('#chat-dialog').open`);
        await contents.executeJavaScript('window.runDelegateFrame()');
        await openDelegatePreview('Interrupted assignment', 'running');
        assert.equal(await contents.executeJavaScript(`${child}.querySelector('[data-text^="Hidden delegate"] strong')?.textContent`),
            'retained', 'A detached preview retains queued streamed content');
        await contents.executeJavaScript(`${childReasoning}.querySelector('summary').focus()`);
    } finally {
        await contents.executeJavaScript('window.restoreDelegateFrames()');
    }

    await escape();
    await until(`!document.querySelector('#subagent-preview:popover-open') && document.querySelector('#chat-dialog').open`);
    await contents.executeJavaScript(`${restoredPermission}.querySelector('button.primary').click()`);
    await until(`!${restoredPermission}`);
    assert.deepEqual(responses.at(-1), { requestId: 'restored-delegated', kind: 'permission', decision: 'once' });

    sessionStatus = 'idle';
    emit('session.idle', {});
    await activeDelegates(0, []);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await open();
    await activeDelegates(0, []);
    await openDelegatePreview('Interrupted assignment', 'cancelled');
    await assertDelegatedResult();
    await assertDispatchLayout();
    await escape();
    await until(`!document.querySelector('#subagent-preview:popover-open') && document.querySelector('#chat-dialog').open`);
    emit('user.message', { content: 'Continue again.' }, undefined, 'resumed-agent');
    await activeDelegates(1, ['Subagent']);
    emit('tool.execution_start', { toolCallId: 'stale-read', toolName: 'read_agent',
        title: 'Reading from subagent', targetAgentId: 'resumed-agent' });
    emit('tool.execution_complete', { toolCallId: 'stale-read', success: true,
        agentStatus: { agentId: 'resumed-agent', status: 'idle', requestedAt: '2020-01-01T00:00:00Z' } });
    await until(`document.querySelector('#chat-log').textContent.includes('Reading from subagent')`);
    await activeDelegates(1, ['Subagent']);
    emit('tool.execution_start', { toolCallId: 'read-resumed', toolName: 'read_agent',
        title: 'Reading from subagent', targetAgentId: 'resumed-agent' });
    emit('tool.execution_complete', { toolCallId: 'read-resumed', success: true,
        agentStatus: { agentId: 'resumed-agent', status: 'idle', requestedAt: new Date().toISOString() } });
    await activeDelegates(0, []);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await open();
    await activeDelegates(0, []);
    emit('user.message', { content: 'Continue again after idle.' }, undefined, 'resumed-agent');
    await activeDelegates(1, ['Subagent']);
    emit('session.idle', {});
    await activeDelegates(1, ['Subagent']);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await open();
    await activeDelegates(1, ['Subagent']);
    emit('system.notification', { kind: 'agent_idle', agentId: 'other-agent' });
    await activeDelegates(1, ['Subagent']);
    emit('system.notification', { kind: 'agent_completed', agentId: 'resumed-agent', status: 'failed' });
    await activeDelegates(0, []);
    assert.equal(await contents.executeJavaScript(`Array.from(document.querySelectorAll('#chat-log [data-launch-state]'))
        .find(row => row.querySelector('.chat-tool-summary')?.textContent === 'Subagent')?.dataset.launchState`), 'failed');
    emit('user.message', { content: 'Continue after failure.' }, undefined, 'resumed-agent');
    await activeDelegates(1, ['Subagent']);
    emit('session.resume', { interrupted: false });
    await activeDelegates(1, ['Subagent']);
    emit('session.resume', { interrupted: true });
    await activeDelegates(0, []);
    assert.equal(await contents.executeJavaScript(`Array.from(document.querySelectorAll('#chat-log [data-launch-state]'))
        .find(row => row.querySelector('.chat-tool-summary')?.textContent === 'Subagent')?.dataset.launchState`), 'cancelled');
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await open();
    await activeDelegates(0, []);
    delegate('Replacement assignment', 'Replacement assignment', undefined, 'replacement-agent');
    await activeDelegates(1, ['Replacement assignment']);
    emit('subagent.completed', { toolCallId: 'Replacement assignment' }, undefined, 'replacement-agent');
    await activeDelegates(0, []);

    const sdkOffer = { requestId: 'sdk-download', title: '.NET 10 SDK', reason: 'Roslyn needs an SDK.', source: 'Microsoft' };
    const sdkCard = '#chat-pending-requests .chat-card.download';
    const sdkButtons = `Array.from(document.querySelectorAll('${sdkCard} button'), button => button.textContent)`;
    emit('workbench.download', sdkOffer);
    await until(`document.querySelector('${sdkCard}')?.textContent.includes('Roslyn needs an SDK.')`);
    assert.deepEqual(await contents.executeJavaScript(sdkButtons), ['Decline', 'Download']);
    await contents.executeJavaScript(`document.querySelector('${sdkCard} button.primary').click()`);
    await until(`document.querySelector('${sdkCard} button.primary')?.disabled`);
    for (const [phase, label] of [['downloading', 'Downloading'], ['installing', 'Installing'], ['verifying', 'Verifying']]) {
        emit('workbench.download-progress', { ...sdkOffer, phase });
        await until(`document.querySelector('${sdkCard} [role=status]')?.textContent.startsWith('${label}')`);
        assert.deepEqual(await contents.executeJavaScript(sdkButtons), ['Cancel']);
        if (phase === 'downloading') {
            await contents.executeJavaScript(`document.querySelector('${sdkCard} button').focus()`);
        } else {
            assert.equal(await contents.executeJavaScript(`document.activeElement === document.querySelector('${sdkCard} button')`),
                true, 'Progress updates preserve keyboard focus on Cancel');
        }
    }
    assert.equal(responses.at(-1)?.decision, 'approve');
    await contents.executeJavaScript(`document.querySelector('${sdkCard} button').click()`);
    await until(`document.querySelector('${sdkCard} button')?.disabled`);
    for (let attempt = 0; attempt < 100 && responses.at(-1)?.decision !== 'cancel'; attempt++) await delay(10);
    assert.equal(responses.at(-1)?.decision, 'cancel');
    emit('workbench.resolved', { kind: 'download', requestId: sdkOffer.requestId, outcome: 'cancelled' });
    await until(`!document.querySelector('#chat-pending-reveal:not([inert])')
        && [...document.querySelectorAll('#chat-log .chat-request-outcome')].some(node => node.textContent === 'Download cancelled')`);
    for (const [outcome, label] of [['ready', 'Verified'], ['failed', 'Download failed'], ['declined', 'Download declined']]) {
        const requestId = `sdk-download-${outcome}`;
        emit('workbench.download', { ...sdkOffer, requestId });
        emit('workbench.resolved', { kind: 'download', requestId, outcome });
        await until(`[...document.querySelectorAll('#chat-log .chat-request-outcome')].some(node => node.textContent === '${label}')`);
    }
    const packageOffer = { requestId: 'nuget-restore', action: 'restore', title: 'Restore project dependencies',
        reason: 'Restore Example.csproj using its configured feeds?', source: 'Project configuration and NuGet feeds' };
    emit('workbench.download', packageOffer);
    await until(`document.querySelector('${sdkCard}')?.textContent.includes('RESTORE APPROVAL')`);
    assert.deepEqual(await contents.executeJavaScript(sdkButtons), ['Decline', 'Approve restore and network access']);
    await contents.executeJavaScript(`document.querySelector('${sdkCard} button.primary').click()`);
    await until(`document.querySelector('${sdkCard} button.primary')?.disabled`);
    for (let attempt = 0; attempt < 100 && responses.at(-1)?.requestId !== packageOffer.requestId; attempt++) await delay(10);
    assert.equal(responses.at(-1)?.requestId, packageOffer.requestId);
    assert.equal(responses.at(-1)?.decision, 'approve');
    for (const [phase, label] of [['restoring', 'Restoring'], ['verifying', 'Verifying']]) {
        emit('workbench.download-progress', { ...packageOffer, phase });
        await until(`document.querySelector('${sdkCard} [role=status]')?.textContent.startsWith('${label}')`);
    }
    emit('workbench.resolved', { kind: 'download', requestId: packageOffer.requestId, action: 'restore', outcome: 'ready' });
    await until(`!document.querySelector('${sdkCard}')
        && [...document.querySelectorAll('#chat-log .chat-request-outcome')].some(node => node.textContent === 'Restore verified')`);

    await contents.executeJavaScript(`document.querySelector('#chat-input').value = 'Keep this composer draft'`);
    emit('permission.requested', { requestId: 'pager-permission', kind: 'read', title: 'Read paged file', detail: 'example.md' });
    emit('assistant.message', { messageId: 'pager-marker', content: 'Pager transcript marker' });
    emit('workbench.input', { requestId: 'pager-question', question: 'Which option should we use?', choices: [], allowFreeform: true });
    const pendingPage = (type, position) => until(`(() => {
        const cards = [...document.querySelectorAll('#chat-pending-reveal:not([inert]) #chat-pending-requests > .chat-card')];
        const pagers = document.querySelectorAll('#chat-pending-requests .chat-request-pager');
        return cards.length === 1 && cards[0].classList.contains(${JSON.stringify(type)})
            && pagers.length === ${position ? 1 : 0}
            && (pagers[0]?.querySelector('[role="status"]').textContent ?? '') === ${JSON.stringify(position)};
    })()`);
    const turnPage = direction => contents.executeJavaScript(
        `document.querySelector('.chat-request-pager button[aria-label="${direction} request"]').click()`);
    const assertRequestCorner = type => contents.executeJavaScript(`(() => {
        const panel = document.querySelector('.chat-pending-frame');
        const log = document.querySelector('#chat-log');
        const radius = parseFloat(getComputedStyle(panel).borderTopLeftRadius);
        return { overlap: log.getBoundingClientRect().bottom - panel.getBoundingClientRect().top, radius };
    })()`).then(({ overlap, radius }) => assert.ok(overlap >= radius - 0.5,
        `The transcript reaches behind the ${type} panel corner: ${overlap}px of ${radius}px`));
    const requestSlide = () => contents.executeJavaScript(`(() => {
        const reveal = document.querySelector('#chat-pending-reveal');
        const slide = reveal.getAnimations().find(animation => animation.transitionProperty === 'grid-template-rows');
        if (!slide) return null;
        const top = fraction => {
            slide.currentTime = slide.effect.getTiming().duration * fraction;
            return reveal.getBoundingClientRect().top;
        };
        const early = top(0.25);
        const log = document.querySelector('#chat-log');
        // The log's padding can overflow its flex container when the request takes most of the available height.
        const transcriptBottom = () => Math.min(log.getBoundingClientRect().bottom, log.parentElement.getBoundingClientRect().bottom);
        const earlyBottom = transcriptBottom();
        const panel = document.querySelector('#chat-pending-requests');
        const scrollbarVisible = panel.offsetWidth - panel.clientWidth > 2;
        const delta = top(0.75) - early;
        const logDelta = transcriptBottom() - earlyBottom;
        slide.finish();
        return { delta, logDelta, scrollbarVisible };
    })()`);
    await pendingPage('permission', '1/2');
    const composerLocked = `['input', 'send', 'dictate', 'attach'].every(name => document.querySelector('#chat-' + name).disabled)`;
    assert.ok(await contents.executeJavaScript(composerLocked), 'A permission request locks the main composer');
    const openingRequest = await requestSlide();
    assert.ok(openingRequest.delta < -1, 'The first request slides up out of the composer');
    assert.ok(Math.abs(openingRequest.logDelta - openingRequest.delta) < 1, 'The transcript shrinks as the first request opens');
    assert.equal(openingRequest.scrollbarVisible, false, 'No scrollbar flashes as the permission panel opens');
    await until(`document.querySelector('#chat-finish-reveal').offsetHeight === 0`);
    await assertRequestCorner('permission');
    assert.ok(await contents.executeJavaScript(`(() => {
        const pager = document.querySelector('.chat-request-pager');
        const nav = pager.getBoundingClientRect();
        const heading = pager.parentElement.getBoundingClientRect();
        const primary = document.querySelector('#chat-pending-requests button.primary');
        const [deny, allow] = primary.parentElement.children;
        return primary.textContent === 'Allow once' && pager.firstElementChild.disabled
            && Math.abs(deny.getBoundingClientRect().top - allow.getBoundingClientRect().top) < 0.5
            && Math.abs(heading.right - nav.right) < 1 && Math.abs(heading.top - nav.top) < 1
            && [...document.querySelectorAll('#chat-pending-requests button')].every(button =>
                Math.abs(button.getBoundingClientRect().height - primary.getBoundingClientRect().height) < 0.5);
    })()`), 'The pager stays in the top-right, short previews use a horizontal row, and Allow once is the fallback');
    await turnPage('Next');
    await pendingPage('question', '2/2');
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-pending-requests .question .primary').textContent`),
        'Answer', 'Without a recommendation, freeform Answer stays primary');
    assert.equal(await contents.executeJavaScript(`getComputedStyle(
        document.querySelector('#chat-pending-requests .chat-card.question textarea')
    ).backgroundColor`), 'rgb(16, 17, 25)', 'Question inputs keep the legacy transcript surface');
    await until(`!document.querySelector('#chat-finish-reveal').getAnimations().length`);
    const requestLayout = await contents.executeJavaScript(`(() => {
        const panel = document.querySelector('.chat-pending-frame');
        const log = document.querySelector('#chat-log');
        const composer = document.querySelector('#chat-composer');
        log.scrollTop = 0;
        const top = panel.getBoundingClientRect().top;
        log.scrollTop = log.scrollHeight;
        const bounds = panel.getBoundingClientRect();
        const box = composer.getBoundingClientRect();
        return { pinned: log.scrollTop > 0 && !log.contains(panel) && bounds.top === top,
            attached: Math.abs(box.top - bounds.bottom) < 0.5
                && Math.abs(box.left - bounds.left) < 0.5 && Math.abs(box.right - bounds.right) < 0.5 };
    })()`);
    assert.ok(requestLayout.pinned, 'The request stays pinned while the transcript scrolls');
    assert.ok(requestLayout.attached, 'The request panel touches the composer and matches its width');
    await assertRequestCorner('question');
    const fieldGrowth = () => contents.executeJavaScript(`(() => {
        const panel = document.querySelector('#chat-pending-requests');
        const reveal = document.querySelector('#chat-pending-reveal');
        const log = document.querySelector('#chat-log');
        const field = panel.querySelector('textarea');
        const height = () => field.getBoundingClientRect().height;
        const initial = height();
        const panelBefore = reveal.offsetHeight;
        const logBefore = log.clientHeight;
        const draft = field.value;
        field.value = 'Answer line\\n'.repeat(4);
        const growing = height();
        const panelAfter = reveal.offsetHeight;
        const logAfter = log.clientHeight;
        field.value = 'Answer line\\n'.repeat(100);
        const capped = height();
        field.scrollTop = field.scrollHeight;
        const scrollable = field.scrollTop > 0;
        field.value = draft;
        return { initial, growing, capped, panelBefore, panelAfter, logBefore, logAfter, restored: log.clientHeight, scrollable };
    })()`);
    const checkFieldGrowth = async ({ panelCanGrow }) => {
        const { initial, growing, capped, panelBefore, panelAfter, logBefore, logAfter, restored, scrollable } = await fieldGrowth();
        assert.ok(growing > initial && growing < capped, 'The field grows before reaching its cap');
        if (panelCanGrow) {
            assert.ok(panelAfter > panelBefore, 'The request panel grows with the field when it has room');
            assert.ok(Math.abs((logBefore - logAfter) - (panelAfter - panelBefore)) <= 1 && restored === logBefore,
                `The transcript gives the request panel room and takes it back when the field shrinks: ${JSON.stringify({
                    logBefore, logAfter, restored, panelBefore, panelAfter })}`);
        }
        assert.ok(Math.abs(capped - 3 * initial) < 1 && scrollable, 'The field scrolls at three times its starting height');
    };
    assert.ok(await contents.executeJavaScript(composerLocked), 'A question keeps the composer locked');
    await checkFieldGrowth({ panelCanGrow: true });
    await contents.executeJavaScript(`document.querySelector('.chat-card.question textarea').value = 'Keep this answer'`);
    emit('workbench.plan', { requestId: 'pager-plan', summary: 'Plan for the pager fixture.\n\nFirst phase.\n\nSecond phase.\n\nThird phase.', actions: [] });
    await pendingPage('question', '2/3');
    await turnPage('Next');
    await pendingPage('plan', '3/3');
    assert.ok(await contents.executeJavaScript(composerLocked), 'A plan keeps the composer locked');
    await checkFieldGrowth({ panelCanGrow: false });
    assert.ok(await contents.executeJavaScript(`document.querySelector('button[aria-label="Next request"]').disabled`));
    await turnPage('Previous');
    await pendingPage('question', '2/3');
    assert.equal(await contents.executeJavaScript(`document.querySelector('.chat-card.question textarea').value`), 'Keep this answer');
    emit('permission.completed', { requestId: 'pager-permission', result: 'approve-once' });
    await pendingPage('question', '1/2');
    await contents.executeJavaScript(`document.querySelector('.chat-card.question button[type="submit"]').click()`);
    await pendingPage('plan', '');
    const resizedRequest = await contents.executeJavaScript(`(() => {
        const reveal = document.querySelector('#chat-pending-reveal');
        const [resize, ...other] = reveal.getAnimations({ subtree: true })
            .filter(animation => !(animation.timeline instanceof ScrollTimeline));
        if (!resize || other.length || !resize.effect.getKeyframes().every(frame => frame.blockSize)) return false;
        const height = fraction => {
            resize.currentTime = resize.effect.getTiming().duration * fraction;
            return reveal.getBoundingClientRect().height;
        };
        const early = height(0.25);
        const panel = document.querySelector('#chat-pending-requests');
        const scrollArea = [panel.clientWidth, panel.clientHeight];
        const grows = height(0.75) > early + 1;
        resize.finish();
        return { grows, scrollArea, settledScrollArea: [panel.clientWidth, panel.clientHeight] };
    })()`);
    assert.ok(resizedRequest.grows, 'Answering an intermediate question animates only the panel height');
    assert.ok(resizedRequest.settledScrollArea[1] >= resizedRequest.scrollArea[1],
        'The request scroll area has at least as much room once growth finishes');
    assert.equal(responses.at(-1)?.requestId, 'pager-question');
    assert.equal(responses.at(-1)?.answer, 'Keep this answer');
    emit('workbench.resolved', { requestId: 'pager-plan', kind: 'plan', approved: true });
    await until(`document.querySelector('#chat-pending-reveal').inert`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#chat-input').disabled
        && document.querySelector('#chat-input').value === 'Keep this composer draft'`), 'Resolving the last request restores the untouched draft');
    const closingRequest = await requestSlide();
    assert.ok(closingRequest.delta > 1, 'The final request slides down into the composer');
    assert.ok(Math.abs(closingRequest.logDelta - closingRequest.delta) < 1,
        `The transcript grows as the final request closes: ${JSON.stringify(closingRequest)}`);
    assert.equal(closingRequest.scrollbarVisible, false, 'No scrollbar flashes as the request panel closes');
    await until(`(() => {
        const transcript = document.querySelector('#chat-log').textContent;
        const permission = transcript.indexOf('Read paged file');
        const marker = transcript.indexOf('Pager transcript marker');
        const answer = transcript.indexOf('Keep this answer');
        return !document.querySelector('#chat-pending-requests').firstElementChild && permission >= 0 && permission < marker && marker < answer;
    })()`);
    const permissionSize = window.getContentSize();
    window.setContentSize(560, 480);
    emit('permission.requested', { requestId: 'long-shell-permission', kind: 'shell', title: 'Run shell command',
        detail: `Write-Output "${'unbroken'.repeat(22)}"\n${'Write-Output "example text"\n'.repeat(5)}`,
        intention: 'Check the output of the fixture command.',
        assisted: { recommendation: 'excluded' }, canOfferSessionApproval: true });
    await pendingPage('permission', '');
    await until(`!document.querySelector('#chat-pending-reveal').getAnimations().length`);
    const permissionBounds = await contents.executeJavaScript(`(() => {
        const panel = document.querySelector('#chat-pending-requests');
        const bounds = panel.getBoundingClientRect();
        const composer = document.querySelector('#chat-composer').getBoundingClientRect();
        const frame = panel.parentElement.getBoundingClientRect();
        const buttons = [...panel.querySelectorAll('.dialog-actions button')].map(button => {
            const rect = button.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
            return { label: button.textContent, visible: rect.width > 0 && rect.top >= bounds.top - 1
                && rect.bottom <= bounds.bottom + 1 && rect.left >= composer.left && rect.right <= composer.right
                && button.contains(hit) };
        });
        return { buttons, aligned: Math.abs(frame.left - composer.left) < 1 && Math.abs(frame.right - composer.right) < 1 };
    })()`);
    assert.deepEqual(permissionBounds, {
        buttons: ['Deny', 'Allow for this session', 'Allow once'].map(label => ({ label, visible: true })),
        aligned: true
    }, 'Long shell commands keep the frame aligned and every permission button fully visible');
    window.setContentSize(...permissionSize);
    emit('permission.completed', { requestId: 'long-shell-permission', result: 'approve-once' });
    await until(`document.querySelector('#chat-pending-reveal').inert`);
    const longScope = `solutions/${'VeryLongProjectName'.repeat(16)}.slnx`;
    const scopeChoice = requestId => emit('workbench.input', {
        requestId, question: 'Choose a .NET solution or project to analyze.',
        choices: ['app/App.slnx', longScope], allowFreeform: false, dotnetScope: true
    });
    const clickScopeButton = label => contents.executeJavaScript(`(() => {
        const card = document.querySelector('#chat-pending-requests .question');
        const button = [...card.querySelectorAll('button')].find(item => item.textContent === ${JSON.stringify(label)});
        button?.click();
        return Boolean(button);
    })()`);
    const pendingReveal = `document.querySelector('#chat-pending-reveal')`;
    const requestFits = `(() => {
        const panel = document.querySelector('#chat-pending-requests');
        return panel.scrollWidth <= panel.clientWidth + 1;
    })()`;
    await contents.executeJavaScript(`${pendingReveal}.style.maxInlineSize = '240px'`);
    scopeChoice('dotnet-scope-select');
    await pendingPage('question', '');
    assert.equal(await contents.executeJavaScript(`!!document.querySelector('#chat-pending-requests textarea')`), false);
    assert.ok(await contents.executeJavaScript(requestFits), 'An unbroken scope path wraps without horizontal scrolling');
    assert.ok(await clickScopeButton('app/App.slnx'));
    await until(`document.querySelector('#chat-pending-reveal').inert`);
    assert.deepEqual(responses.at(-1), { requestId: 'dotnet-scope-select', kind: 'input', answer: 'app/App.slnx' });
    scopeChoice('dotnet-scope-dismiss');
    await pendingPage('question', '');
    assert.ok(await clickScopeButton('Dismiss'), 'A scope choice can be dismissed from the attached card');
    await until(`document.querySelector('#chat-pending-reveal').inert &&
        [...document.querySelectorAll('#chat-log .chat-request-outcome')].some(item => item.textContent === 'Dismissed')`);
    assert.deepEqual(responses.at(-1), { requestId: 'dotnet-scope-dismiss', kind: 'input', dismissed: true });

    const buildOffer = { requestId: 'narrow-build', action: 'build', title: 'Run .NET build',
        reason: `Build ${longScope} without automatic restore?`, source: 'Project and imported MSBuild tasks' };
    emit('workbench.download', buildOffer);
    await pendingPage('download', '');
    assert.ok(await contents.executeJavaScript(requestFits), 'A build with a long target fits the shared narrow request panel');
    assert.deepEqual(await contents.executeJavaScript(sdkButtons), ['Decline', 'Approve build and network access']);
    snapshotPending = [{ ...buildOffer, kind: 'download', phase: 'building' }];
    try {
        await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
        await open();
        await until(`document.querySelector('${sdkCard} [role=status]')?.textContent.startsWith('Building')`);
        assert.deepEqual(await contents.executeJavaScript(sdkButtons), ['Cancel'],
            'The live snapshot restores progress over a build offer replayed from history');
    } finally {
        snapshotPending = [];
    }
    emit('workbench.resolved', { kind: 'download', requestId: buildOffer.requestId, action: 'build', outcome: 'declined' });
    await until(`${pendingReveal}.inert`);
    await contents.executeJavaScript(`${pendingReveal}.style.removeProperty('max-inline-size')`);

    emit('workbench.plan', { requestId: 'long-plan', summary: 'Plan detail.\n\n'.repeat(30), actions: [] });
    await pendingPage('plan', '');
    await requestSlide();
    assert.ok(await contents.executeJavaScript(`(() => {
        const panel = document.querySelector('#chat-pending-requests');
        const dialog = panel.closest('dialog');
        panel.scrollTop = panel.scrollHeight;
        return panel.scrollTop > 0 && panel.offsetWidth - panel.clientWidth > 2
            && Math.abs(panel.offsetHeight - Math.min(dialog.clientHeight * 0.4, 320)) < 2;
    })()`), 'Oversized requests still scroll at the existing height cap');
    const dismissedRequests = `[...document.querySelectorAll('#chat-log .chat-request-outcome')].filter(node => node.textContent === 'Dismissed').length`;
    const beforeDismiss = await contents.executeJavaScript(dismissedRequests);
    emit('workbench.resolved', { requestId: 'long-plan', kind: 'plan', dismissed: true });
    await until(`!document.querySelector('#chat-pending-requests').firstElementChild && ${dismissedRequests} === ${beforeDismiss + 1}`);

    for (const [index, question, answer] of [[1, 'Which tracker?', 'Local Markdown'], [2, 'Use default labels?', 'Yes']]) {
        emit('workbench.input_history', { requestId: `setup-question-${index}`, question, answer, choices: [answer] });
    }

    sessionStatus = 'busy';
    emit('assistant.turn_start', {});
    emit('assistant.intent', { intent: 'Checking the setup' });
    await until(`document.querySelector('#chat-log > .chat-message.assistant.chat-progress:last-child')?.textContent === 'Checking the setup'`);
    emit('assistant.intent', { intent: 'Verifying the result' });
    emit('assistant.reasoning_delta', { reasoningId: 'progress-reasoning', delta: '**Readable** reasoning' });
    await until(`Array.from(document.querySelectorAll('#chat-log .chat-reasoning > summary .chat-tool-summary'))
        .some(node => node.textContent === 'Readable reasoning')`);
    emit('assistant.reasoning', { reasoningId: 'progress-reasoning', content: '**Readable** reasoning fixture.\n\nMore detail here.' });
    emit('permission.requested', { requestId: 'stack-anchor', kind: 'read', title: 'Delegated stack fixture', delegated: true });
    for (const [index, title] of ['Reading the setup', 'Verifying the setup'].entries()) {
        const toolCallId = `activity-tool-${index}`;
        emit('tool.execution_start', { toolCallId, toolName: 'view', title });
        emit('tool.execution_complete', { toolCallId, success: true, result: `Result ${index}` });
        if (index === 0) {
            await until(`Array.from(document.querySelectorAll('#chat-log > .chat-summary-stack')).some(stack =>
                stack.querySelector('.chat-reasoning')?.textContent.includes('Readable reasoning fixture.')
                && stack.textContent.includes('Reading the setup'))`);
            emit('permission.completed', { requestId: 'stack-anchor', result: 'approve-once' });
            emit('assistant.message_delta', { messageId: 'saved-commentary', delta: 'Checking the next file.' });
            emit('assistant.message', { messageId: 'saved-commentary', phase: 'commentary', content: 'Checking the next file.' });
        }
    }
    emit('assistant.message', { messageId: 'progress-reply', content: 'Here is the result.' });
    await until(`document.querySelector('#chat-log > .chat-progress:last-child')?.textContent === 'Verifying the result'
        && Array.from(document.querySelectorAll('#chat-log > .chat-message.assistant.markdown-body')).some(row => row.dataset.text === 'Checking the next file.')
        && document.querySelector('#chat-log > .chat-progress').previousElementSibling?.dataset.text === 'Here is the result.'`);
    sessionStatus = 'idle';
    emit('assistant.turn_end', {});
    const finishedProgress = `!document.querySelector('#chat-log .chat-progress')
        && Array.from(document.querySelectorAll('#chat-log > .chat-message.assistant')).some(row => row.dataset.text === 'Here is the result.')`;
    const verifyNarration = async () => {
        await until(finishedProgress);
        assert.deepEqual(await contents.executeJavaScript(`(() => {
            const group = Array.from(document.querySelectorAll('#chat-log .chat-group.chat-request'))
                .find(row => row.firstElementChild.querySelector('.chat-tool-title')?.textContent === 'Questions');
            return [...group.lastElementChild.children].map(row => {
                const summary = row.firstElementChild;
                return [summary.querySelector('.chat-tool-summary').textContent, summary.querySelector('.chat-request-outcome').textContent];
            });
        })()`), [['Which tracker?', 'Local Markdown'], ['Use default labels?', 'Yes']],
        'Consecutive questions share a group and keep their separate answers in order');
        assert.deepEqual(await contents.executeJavaScript(`(async () => {
            const preview = Array.from(document.querySelectorAll('#chat-log .chat-reasoning > summary .chat-tool-summary'))
                .find(node => node.textContent === 'Readable reasoning fixture.');
            const details = preview.closest('details');
            if (!details.open) {
                const toggled = new Promise(resolve => details.addEventListener('toggle', resolve, { once: true }));
                details.open = true;
                await toggled;
            }
            const result = [preview.title, details.lastElementChild.lastElementChild.textContent];
            details.open = false;
            return result;
        })()`), ['Readable reasoning fixture.', 'More detail here.'],
        'Thinking previews show only the first line without replacing the full details');
        assert.deepEqual(await contents.executeJavaScript(`(() => {
            const narration = Array.from(document.querySelectorAll('#chat-log > .chat-message.assistant.markdown-body'))
                .find(row => row.dataset.text === 'Checking the next file.');
            return [narration?.previousElementSibling?.textContent.includes('Reading the setup'),
                narration?.checkVisibility(), narration?.nextElementSibling?.textContent.includes('Verifying the setup')];
        })()`), [true, true, true]);
    };
    await verifyNarration();
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await open();
    await verifyNarration();
    emit('user.message', { content: 'Attachment preview fixture', attachments: [{
        sessionId: work.sessionId, id: 'markdown-fixture', preview: 'markdown', name: 'notes.md'
    }] });
    emit('assistant.turn_start', {});
    emit('tool.execution_start', { toolCallId: 'capture-fixture', toolName: 'computer_use', title: 'Capture fixture' });
    emit('tool.execution_complete', { toolCallId: 'capture-fixture', success: true, media: [{
        sessionId: work.sessionId, id: 'image-fixture', preview: 'image', name: 'screenshot.png'
    }] });
    emit('assistant.turn_end', {});
    await until(`document.querySelector('.chat-media-item summary') && document.querySelector('[aria-label="Download screenshot.png"]')`);
    await contents.executeJavaScript(`(() => {
        document.querySelector('.chat-media-item summary').click();
        document.querySelector('[aria-label="Download screenshot.png"]').closest('details').open = true;
    })()`);
    const imageFrameSize = `document.querySelector('[aria-label="Download screenshot.png"]')
        .parentElement.querySelector('.chat-media-body').getBoundingClientRect().height`;
    let loadingFrame;
    try {
        loadingFrame = await contents.executeJavaScript(imageFrameSize);
        assert.ok(loadingFrame > 0, 'An open screenshot reserves space before its bytes arrive');
    } finally {
        chatImageFixture.resolve();
    }
    await until(`document.querySelector('.chat-media-item h1')?.textContent === 'Attached notes'
        && document.querySelector('img[alt="screenshot.png"]')?.naturalWidth === 1`);
    assert.equal(await contents.executeJavaScript(imageFrameSize), loadingFrame, 'A loaded screenshot keeps the reserved space');
    assert.equal(await contents.executeJavaScript(`document.querySelector('.chat-media-item img')`), null);
    emit('assistant.turn_start', {});
    emit('tool.execution_start', { toolCallId: 'diff-fixture', toolName: 'apply_patch', title: 'Update fixture' });
    const firstDiff = { added: 1, removed: 1, patches: [{ name: 'fixture.md', text: '@@ -1 +1 @@\n-before\n+after', added: 1, removed: 1 }] };
    emit('tool.execution_complete', {
        toolCallId: 'diff-fixture', success: true, modifiedFiles: ['fixture.md'],
        diffStats: firstDiff, turnDiff: firstDiff
    });
    await until(`document.querySelector('#chat-turn-diff button')?.getAttribute('aria-label') === '1 added, 1 removed'`);
    await until(`document.querySelector('#chat-log .chat-diff-button')`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-log .chat-modified-files').textContent`), 'fixture.md');
    await contents.executeJavaScript(`document.querySelector('#chat-log .chat-diff-button').click()`);
    await until(`document.querySelector('#diff-preview:popover-open .file-change')`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const change = document.querySelector('#diff-preview .file-change');
        return ['h4', '.diff-removed', '.diff-added'].map(selector => change.querySelector(selector).textContent);
    })()`), ['fixture.md', '-before', '+after']);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#diff-preview .file-change button') === null`), true,
        'Captured diffs are previewed in Workbench only');
    await escape();
    await until(`!document.querySelector('#diff-preview:popover-open') && document.querySelector('#chat-dialog').open`);
    await contents.executeJavaScript(`document.querySelector('#chat-turn-diff button').click()`);
    await until(`document.querySelector('#diff-preview:popover-open .diff-added')?.textContent === '+after'`);
    emit('assistant.turn_end', {});
    emit('assistant.turn_start', {});
    const patches = Array.from({ length: 13 }, (_, index) => ({
        name: `fixture-with-a-long-filename-${index}.md`, text: '@@ -1 +1 @@\n-before\n+after',
        added: index === 12 ? 8 : 10, removed: index === 12 ? 3 : 5
    }));
    emit('tool.execution_start', { toolCallId: 'multi-diff-fixture', toolName: 'apply_patch', title: 'Update fixtures' });
    emit('tool.execution_complete', {
        toolCallId: 'multi-diff-fixture', success: true, modifiedFiles: patches.map(patch => patch.name),
        diffStats: { added: 128, removed: 63, patches },
        turnDiff: { added: 2, removed: 0, patches: [{ name: 'net.md', text: '@@ -0,0 +1,2 @@\n+one\n+two', added: 2, removed: 0 }] }
    });
    await until(`document.querySelector('#chat-turn-diff button')?.getAttribute('aria-label') === '2 added, 0 removed'
        && document.querySelector('#diff-preview:popover-open .file-change h4')?.textContent === 'net.md'`);
    await until(`[...document.querySelectorAll('#chat-log .chat-modified-files')].some(item => item.textContent === '13 files changed')`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const [single, multiple] = [...document.querySelectorAll('#chat-log .chat-modified-files')].slice(-2)
            .map(item => item.closest('summary'));
        const totals = multiple.querySelectorAll('.chat-diff-button');
        const height = element => Math.round(element.getBoundingClientRect().height);
        const collapsedHeight = height(multiple);
        multiple.click();
        return [collapsedHeight, height(single), height(multiple),
            totals.length, totals[0].getAttribute('aria-label'),
            multiple.parentElement.querySelectorAll('.chat-file-changes .file-change').length];
    })()`), [28, 28, 28, 1, '128 added, 63 removed', 13]);
    emit('user.message', { content: 'Start a new request' });
    await until(`document.querySelector('#chat-turn-diff').hidden && !document.querySelector('#diff-preview:popover-open')`);
    emit('assistant.turn_start', {});
    emit('assistant.intent', { intent: 'About to stop' });
    await until(`document.querySelector('#chat-log > .chat-progress')?.textContent === 'About to stop'`);
    assert.ok(await contents.executeJavaScript(activityGap) >= 8, 'The intent line leaves room above the composer');
    const workingLabel = `document.querySelector('#chat-intent > span')`;
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const label = ${workingLabel};
        const animation = label.getAnimations().find(animation => animation.animationName === 'chat-shimmer');
        if (!animation) return null;
        const time = animation.currentTime;
        animation.currentTime = animation.effect.getTiming().duration / 4;
        const style = getComputedStyle(label);
        const result = [style.backgroundImage.startsWith('none, radial-gradient'),
            style.backgroundImage.includes('at 50% 98%'), style.color === getComputedStyle(label.parentElement).color];
        animation.currentTime = time;
        return result;
    })()`), [true, true, true], 'The Working label reuses the orbit without animating its text color');
    emit('abort', {});
    await until(`!document.querySelector('#chat-log .chat-progress')`);
    assert.equal(await contents.executeJavaScript(`getComputedStyle(${workingLabel}).animationName`), 'none');
    const closedChat = `document.querySelector('#chat-dialog[open][data-read-only="true"]')
        && document.querySelector('#chat-status').textContent === 'Closed'
        && document.querySelector('.chat-header .pickaxe').dataset.motion === 'released'
        && document.querySelector('#chat-info-button').hidden
        && document.querySelector('#chat-stop').hidden
        && document.querySelector('#chat-attach').disabled
        && document.querySelector('#chat-input').readOnly`;
    const closedIcon = `Array.from(document.querySelectorAll('.chat-header :is(.pickaxe-pause, .pickaxe-lock)'), icon =>
        [getComputedStyle(icon).animationName, Number(getComputedStyle(icon).opacity)])`;
    publish(event('workbench.released', {}));
    await until(closedChat);
    const readOnlyLayout = await contents.executeJavaScript(`(() => {
        const log = document.querySelector('#chat-log');
        const badge = document.querySelector('#chat-read-only');
        const badgeRect = badge.getBoundingClientRect();
        const composer = document.querySelector('#chat-composer').getBoundingClientRect();
        const visibleHeight = log.clientHeight;
        const clearance = parseFloat(getComputedStyle(log).paddingBlockEnd);
        const transcriptEdge = log.getBoundingClientRect().bottom;
        badge.hidden = true;
        const hiddenHeight = log.clientHeight;
        badge.hidden = false;
        return { visibleHeight, hiddenHeight, clearance, badgeHeight: badgeRect.height,
            transcriptGap: transcriptEdge - composer.top, badgeGap: badgeRect.bottom - composer.top,
            centerOffset: (badgeRect.left + badgeRect.right - composer.left - composer.right) / 2 };
    })()`);
    assert.equal(readOnlyLayout.visibleHeight, readOnlyLayout.hiddenHeight, 'Only the read-only badge is outside the scrollport layout');
    assert.ok(Math.abs(readOnlyLayout.transcriptGap) < 1 && Math.abs(readOnlyLayout.badgeGap) < 1
        && Math.abs(readOnlyLayout.centerOffset) < 1 && readOnlyLayout.clearance > readOnlyLayout.badgeHeight,
        `The badge keeps its position while the transcript scrolls behind it and can clear it: ${JSON.stringify(readOnlyLayout)}`);
    assert.deepEqual(await contents.executeJavaScript(`${closedIcon}.map(([animation]) => animation)`), ['none', 'pickaxe-lock-in']);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    sessionStatus = 'stopped';
    await contents.executeJavaScript(`document.querySelector('[data-work-id="true-0"] .item-select').click()`);
    await until(`document.querySelector('.open-chat')?.textContent === 'View last chat'`);
    await contents.executeJavaScript(`document.querySelector('.open-chat').click()`);
    await until(`(${closedChat}) && document.querySelector('#chat-restore').hidden
        && document.querySelector('#chat-log').textContent.includes('Here is the result.')`);
    emit('assistant.turn_start', {});
    emit('assistant.intent', { intent: 'Background work fixture' });
    emit('permission.requested', { requestId: 'archive-test', kind: 'read', title: 'Archived request', detail: 'fixture.md' });
    await until(`document.querySelector('#chat-pending-requests').textContent.includes('Archived request')`);
    assert.ok(await contents.executeJavaScript(`(${closedChat}) && !document.querySelector('#chat-log .chat-progress')
        && !document.querySelector('#chat-pending-reveal').checkVisibility()`));
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    assert.deepEqual(await contents.executeJavaScript(closedIcon), [['none', 0], ['none', 1]]);
    emit('subagent.selected', { agent: 'unavailable-reviewer' });
    emit('assistant.message', { messageId: 'old-profile', content: 'Previous profile selected.' });
    await until(`document.querySelector('#chat-log').textContent.includes('Previous profile selected.')`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('[data-text="Previous profile selected."]').getAnimations().length`), 0,
        'Live arrivals skip animation with reduced motion');
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const time = document.querySelector('[data-text="Previous profile selected."] > time');
        time.focus({ preventScroll: true });
        const exact = time.lastElementChild;
        const result = [getComputedStyle(exact).opacity, exact.getAnimations().length];
        time.blur();
        return result;
    })()`), ['1', 0], 'Reduced motion shows the exact time without fading');
    const agentPicker = `(() => {
        const select = document.querySelector('#chat-agent');
        const selected = select.selectedOptions[0];
        return { label: selected?.textContent, value: select.value, width: select.getBoundingClientRect().width,
            unavailable: [...select.options].filter(option => option.hidden && option.disabled).map(option => option.value) };
    })()`;
    const previousAgent = await contents.executeJavaScript(agentPicker);
    assert.equal(previousAgent.label, 'unavailable-reviewer (unavailable)');
    assert.equal(previousAgent.value, 'unavailable-reviewer');
    assert.deepEqual(previousAgent.unavailable, ['unavailable-reviewer'], 'The old profile is displayed but not offered as a choice');
    fixtureBranch = 'main';
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('#refresh-status').textContent === 'Dashboard refreshed.'`);
    await until(`document.querySelector('#project-branch:not([hidden]) #project-branch-name')?.textContent === 'main'`);
    await contents.executeJavaScript(`(() => {
        document.querySelector('#chat-close').click();
        document.querySelector('[data-work-id="false-0"] .item-select').click();
        document.querySelector('#active-content > .graph-viewport .step.current').click();
    })()`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#chat-dialog #workbench-tooltip:not([hidden])')`),
        `Opening chat must not show the previous-session tooltip (focused: ${await contents.executeJavaScript('document.activeElement.id')})`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const previous = document.querySelector('#chat-session-title');
        previous.focus();
        const visible = document.querySelector('#chat-dialog #workbench-tooltip:not([hidden])')?.textContent.includes('previous conversation');
        document.querySelector('#chat-close').focus();
        return visible && !document.querySelector('#chat-dialog #workbench-tooltip:not([hidden])');
    })()`), 'The previous-session tooltip still appears on deliberate focus and hides on blur');
    await until(`document.querySelector('#chat-dialog').open && !document.querySelector('#chat-send').disabled`);
    const firstTicket = `document.querySelector('#chat-tickets [data-ticket-source=".scratch/fixture/issues/1-ticket.md"]')`;
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const tickets = document.querySelector('#chat-tickets');
        const graph = tickets.querySelector('.workflow-graph');
        const edge = graph.querySelector('.graph-edge[data-from=".scratch/fixture/issues/1-ticket.md"][data-to=".scratch/fixture/issues/2-ticket.md"]');
        return [tickets.open, graph.querySelectorAll('.ticket-graph-node').length, Boolean(edge),
            ${firstTicket}.dataset.state];
    })()`), [true, 10, true, 'ready'], 'Implementation opens the dependency graph with every ticket');
    await contents.executeJavaScript(`(${firstTicket}).querySelector('a').dispatchEvent(
        new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))`);
    await until(`document.querySelector('#document-preview:popover-open article')?.textContent.includes('Preview contents')`);
    assert.equal(await contents.executeJavaScript(`Boolean(document.querySelector('#subagent-preview:popover-open'))`), false);
    await contents.executeJavaScript(`(${firstTicket}).querySelector('a').dispatchEvent(
        new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }))`);
    await until(`!document.querySelector('#document-preview:popover-open')`);
    const arrowGeometry = await contents.executeJavaScript(`(async () => {
        const { createTicketGraph } = await import('/graph.mjs');
        const tickets = document.querySelector('#chat-tickets');
        const panel = tickets.cloneNode(false);
        panel.open = true;
        panel.append(tickets.querySelector('summary').cloneNode(true));
        tickets.after(panel);
        const previousMotion = document.documentElement.dataset.motionPreference;
        document.documentElement.dataset.motionPreference = 'reduce';
        try {
            const blockers = [[], [1], [1, 2], [2], [1], [2, 3, 4, 5]];
            const titles = ['01: Ticket', '#2 Ticket', 'Ticket', '40: Not ticket four', '5-day plan', 'Ticket'];
            const fixtureTickets = blockers.map((blockedBy, index) => ({
                source: String(index + 1), number: index + 1, title: titles[index], status: 'ready', blockedBy
            }));
            const paint = createTicketGraph(panel, () => {});
            paint(fixtureTickets);
            const graph = panel.querySelector('.workflow-graph');
            const cards = [...graph.querySelectorAll('.ticket-graph-node')];
            const occupied = new Map();
            const visibleCrossings = new Set();
            for (const edge of graph.querySelectorAll('.graph-edge')) {
                const path = edge.querySelector('path');
                for (let distance = 0; distance <= path.getTotalLength(); distance++) {
                    const point = path.getPointAtLength(distance);
                    const pixel = Math.round(point.x) + ',' + Math.round(point.y);
                    const previous = occupied.get(pixel);
                    const name = edge.dataset.from + '->' + edge.dataset.to;
                    if (previous && previous !== name) visibleCrossings.add(previous + ' and ' + name);
                    occupied.set(pixel, name);
                    for (const card of cards) {
                        if ([edge.dataset.from, edge.dataset.to].includes(card.dataset.ticketSource)) continue;
                        if (point.x > card.offsetLeft && point.x < card.offsetLeft + card.offsetWidth
                            && point.y > card.offsetTop && point.y < card.offsetTop + card.offsetHeight) {
                            return { crossing: edge.dataset.from + ' -> ' + edge.dataset.to + ' crosses ' + card.dataset.ticketSource };
                        }
                    }
                }
            }
            const straight = [['2', '3'], ['3', '6']].map(([from, to]) =>
                !graph.querySelector('.graph-edge[data-from="' + from + '"][data-to="' + to + '"] path').getAttribute('d').includes('Q'));
            const shortShafts = [...graph.querySelectorAll('.graph-edge > path')].flatMap(path => {
                const commands = [...path.getAttribute('d').matchAll(/([MLQ]) ([^MLQ]+)/g)]
                    .map(([, command, value]) => ({ command, point: value.trim().split(/\\s+/).map(Number).slice(-2) }));
                const before = commands.at(-2);
                const end = commands.at(-1).point;
                const shaft = Math.hypot(end[0] - before.point[0], end[1] - before.point[1]);
                return before.command === 'Q' && (!Number.isFinite(shaft) || shaft < 10)
                    ? [path.parentElement.dataset.from + ' -> ' + path.parentElement.dataset.to] : [];
            });
            const node = source => cards.find(card => card.dataset.ticketSource === source);
            const highlighted = () => [...graph.querySelectorAll('.ticket-edge-highlight')]
                .map(edge => edge.dataset.from + '->' + edge.dataset.to).sort();
            node('1').querySelector('a').focus();
            const focused = highlighted();
            node('3').dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
            const hovered = highlighted();
            const faded = getComputedStyle(graph.querySelector('.graph-edge[data-from="1"][data-to="2"]')).opacity;
            const reducedMotion = getComputedStyle(graph.querySelector('.graph-edge')).transitionDuration;
            node('3').dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
            const restored = highlighted();
            node('3').querySelector('a').focus();
            paint(fixtureTickets.map(ticket => ticket.source === '3' ? { ...ticket, status: 'in-progress' } : ticket));
            const updated = highlighted();
            node('3').querySelector('a').blur();
            const cleared = [graph.classList.contains('has-ticket-highlight'), highlighted()];
            node('3').dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'touch' }));
            const touch = graph.classList.contains('has-ticket-highlight');
            const labels = fixtureTickets.map(ticket => node(ticket.source).querySelector('a').textContent);
            return { labels, crossing: null, visibleCrossings: [...visibleCrossings], straight, shortShafts,
                focused, hovered, faded, reducedMotion, restored, updated, cleared, touch };
        } finally {
            if (previousMotion === undefined) delete document.documentElement.dataset.motionPreference;
            else document.documentElement.dataset.motionPreference = previousMotion;
            panel.remove();
        }
    })()`);
    assert.deepEqual(arrowGeometry.labels, ['#01 Ticket', '#02 Ticket', '#03 Ticket',
        '#04 40: Not ticket four', '#05 5-day plan', '#06 Ticket']);
    assert.equal(arrowGeometry.crossing, null, 'Rendered ticket connectors do not pass behind unrelated cards');
    assert.deepEqual(arrowGeometry.visibleCrossings, [], 'Rendered ticket connectors do not cross in the Wayfinder graph');
    assert.deepEqual(arrowGeometry.straight, [true, true], 'Aligned ticket connectors use straight lanes');
    assert.deepEqual(arrowGeometry.shortShafts, [], 'Ticket connectors leave room before their arrowheads');
    assert.deepEqual(arrowGeometry.focused, ['1->2', '1->3', '1->5'], 'Keyboard focus highlights a ticket’s connections');
    assert.deepEqual(arrowGeometry.hovered, ['1->3', '2->3', '3->6'], 'Pointer hover highlights only the hovered ticket’s connections');
    assert.equal(arrowGeometry.faded, '0.16', 'Unrelated connections are de-emphasized');
    assert.equal(arrowGeometry.reducedMotion, '0s', 'Reduced motion removes the highlight transition');
    assert.deepEqual(arrowGeometry.restored, arrowGeometry.focused, 'Leaving a ticket restores keyboard focus highlighting');
    assert.deepEqual(arrowGeometry.updated, arrowGeometry.hovered, 'Status refresh preserves the highlighted connections');
    assert.deepEqual(arrowGeometry.cleared, [false, []], 'Leaving and blurring clears the highlight');
    assert.equal(arrowGeometry.touch, false, 'Touch pointer entry does not leave a hover highlight behind');
    const ticketArrowEnds = await contents.executeJavaScript(`(() => {
        const path = document.querySelector('#chat-tickets .graph-edge[data-to=".scratch/fixture/issues/4-ticket.md"] > path');
        return (${arrowEndLengths})(path);
    })()`);
    assert.ok(ticketArrowEnds[0] > 0 && Math.abs(ticketArrowEnds[0] - ticketArrowEnds[1]) < 0.1,
        `Bent ticket arrow ends have equal visible lengths: ${ticketArrowEnds}`);
    assert.equal(await contents.executeJavaScript(`(() => {
        const first = ${firstTicket};
        const next = first.parentElement.querySelector('[data-ticket-source=".scratch/fixture/issues/3-ticket.md"]');
        return next.offsetTop - first.offsetTop - first.offsetHeight;
    })()`), 26, 'Adjacent tickets in a column have a 26px vertical gap');
    const graphSizes = await contents.executeJavaScript(`(() => {
        const dialog = document.querySelector('#chat-dialog');
        const tickets = document.querySelector('#chat-tickets');
        const viewport = tickets.querySelector('.ticket-graph-viewport');
        const send = document.querySelector('#chat-send');
        const measure = () => {
            const bottom = dialog.getBoundingClientRect().bottom;
            const canReachSend = send.getBoundingClientRect().bottom <= bottom ||
                getComputedStyle(dialog).overflowY === 'auto';
            send.scrollIntoView({ block: 'nearest', behavior: 'instant' });
            const result = {
                chat: dialog.clientHeight,
                section: tickets.offsetHeight,
                scrolls: viewport.scrollHeight > viewport.clientHeight,
                sendReachable: canReachSend && send.getBoundingClientRect().bottom <= bottom,
            };
            dialog.scrollTop = 0;
            return result;
        };
        const normal = measure();
        dialog.style.height = '480px';
        const compact = measure();
        dialog.style.removeProperty('height');
        return { normal, compact };
    })()`);
    assert.ok(graphSizes.compact.chat < graphSizes.normal.chat, 'The fixture measures two different chat heights');
    for (const { chat, section, sendReachable } of Object.values(graphSizes)) {
        assert.ok(Math.abs(section - chat / 3) <= 1, `The ${section}px Tickets section occupies one-third of the ${chat}px chat`);
        assert.ok(sendReachable, `The send button is reachable in the ${chat}px chat`);
    }
    assert.ok(graphSizes.compact.scrolls, 'The graph still scrolls when the tickets do not fit');
    const resizeHandle = `document.querySelector('#chat-tickets .ticket-graph-resize')`;
    const heightRatio = `document.querySelector('#chat-tickets').offsetHeight / document.querySelector('#chat-dialog').clientHeight`;
    const [gripX, gripY] = await contents.executeJavaScript(`(() => {
        const rect = (${resizeHandle}).getBoundingClientRect();
        return [Math.round(rect.left + rect.width / 2), Math.round(rect.top + rect.height / 2)];
    })()`);
    await pointer('mousePressed', gripX, gripY, { button: 'left', clickCount: 1 });
    await pointer('mouseMoved', gripX, gripY + 30, { buttons: 1 });
    await pointer('mouseReleased', gripX, gripY + 30, { button: 'left', clickCount: 1 });
    assert.ok(await contents.executeJavaScript(`${heightRatio} > 1 / 3`), 'Dragging the handle grows the graph');
    for (const [key, code, ratio] of [['End', 35, .9], ['Home', 36, .15]]) {
        await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code });
        await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
        assert.ok(await contents.executeJavaScript(key === 'End' ? `${heightRatio} <= ${ratio} + .003`
            : `Math.abs(${heightRatio} - ${ratio}) <= .003`),
        `${key} respects the ${ratio * 100}% height limit`);
    }
    await contents.executeJavaScript(`document.querySelector('#chat-tickets').style.removeProperty('--tickets-resized-height')`);
    const shortGraph = await contents.executeJavaScript(`(async () => {
        const { createTicketGraph } = await import('/graph.mjs');
        const tickets = document.querySelector('#chat-tickets');
        const panel = tickets.cloneNode(false);
        panel.removeAttribute('id');
        panel.style.inlineSize = '220px';
        panel.append(tickets.querySelector('summary').cloneNode(true));
        tickets.after(panel);
        try {
            createTicketGraph(panel, () => {})(${JSON.stringify(work.project.tickets.slice(0, 1))});
            const viewport = panel.querySelector('.ticket-graph-viewport');
            const graph = viewport.firstElementChild;
            const node = graph.querySelector('.ticket-graph-node');
            const frame = getComputedStyle(viewport.parentElement);
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            return {
                viewport: viewport.clientHeight,
                content: graph.offsetHeight,
                scrolls: viewport.scrollHeight > viewport.clientHeight,
                belowCap: panel.offsetHeight < panel.closest('dialog').clientHeight / 3,
                insets: [node.offsetTop, graph.offsetHeight - node.offsetTop - node.offsetHeight],
                mask: getComputedStyle(viewport).maskImage,
                frame: [parseFloat(frame.borderRightWidth) > 0, frame.maskImage, frame.overflow]
            };
        } finally {
            panel.remove();
        }
    })()`);
    assert.ok(shortGraph.content > 0 && shortGraph.viewport === shortGraph.content && !shortGraph.scrolls && shortGraph.belowCap,
        `A short ticket graph fits without blank space or vertical scrolling: ${JSON.stringify(shortGraph)}`);
    assert.equal(shortGraph.insets[1], shortGraph.insets[0], 'The ticket canvas has equal top and bottom padding');
    assert.equal(shortGraph.mask, 'none', 'The graph content remains unmasked');
    assert.deepEqual(shortGraph.frame, [true, 'none', 'clip'], 'The graph keeps its surrounding frame');
    const [previewVisible, previewDivider, headerDivider] = await contents.executeJavaScript(`(() => {
        const preview = document.querySelector('#chat-start');
        const header = document.querySelector('#chat-dialog .chat-header');
        return [preview.checkVisibility(), ...[preview, header].map(element => getComputedStyle(element).borderBlockEnd)];
    })()`);
    assert.ok(previewVisible && parseFloat(previewDivider) > 0 && previewDivider === headerDivider,
        'The skill request preview has a visible divider matching the chat header');
    const skillInput = `['input', 'dictate'].map(name => {
        const element = document.querySelector('#chat-' + name);
        return [element.checkVisibility(), element.disabled];
    })`;
    assert.deepEqual(await contents.executeJavaScript(skillInput), [[false, true], [false, true]],
        'Other step skills still start without text or voice input');
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const error = document.querySelector('#chat-error');
        return [error.hidden, error.textContent];
    })()`), [true, ''], 'An unavailable inherited agent profile does not show a composer error');
    await contents.executeJavaScript(`document.querySelector('#chat-send').click()`);
    const branchAnswer = async name => {
        await until(`Boolean(document.querySelector('.workflow-branch-question textarea'))`);
        await contents.executeJavaScript(`(() => {
            const card = document.querySelector('.workflow-branch-question');
            card.querySelector('textarea').value = ${JSON.stringify(name)};
            card.querySelector('form').requestSubmit();
        })()`);
    };
    assert.equal(stepStarts.length, 0, 'Workbench asks before sending the first skill');
    await branchAnswer('main');
    await until(`document.querySelector('.workflow-branch-question [role="alert"]')?.textContent.includes('already in use')`);
    assert.equal(stepStarts.length, 0, 'A rejected branch does not send the skill');
    assert.equal(await contents.executeJavaScript(`document.querySelector('.workflow-branch-question textarea').value`), 'main');
    await branchAnswer('workflow/first');
    const startOutcome = await until(`document.querySelector('#chat-log .chat-start-feedback .chat-error')?.textContent
        || (document.querySelector('#chat-start').hidden && 'started')`);
    assert.equal(startOutcome, 'started', 'A previous unavailable agent profile must not block starting the next step');
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-start').getClientRects().length`), 0,
        'The preview and its divider no longer take up space after starting');
    await until(`document.querySelector('#chat-log').getAttribute('aria-busy') === 'false'`);
    const tickets = queue.find(item => item.id === 'false-0').project.tickets;
    await contents.executeJavaScript(`(${firstTicket}).dataset.testIdentity = 'original'; document.querySelector('#chat-tickets').open = false`);
    tickets[0] = { ...tickets[0], status: 'claimed', worktree: 'fixture-ticket-worktree' };
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`(${firstTicket})?.dataset.state === 'active'`);
    assert.deepEqual(await contents.executeJavaScript(`[
        (${firstTicket}).dataset.testIdentity, (${firstTicket}).textContent.includes('Worktree: fixture-ticket-worktree'),
        document.querySelector('#chat-tickets').open
    ]`), ['original', true, false], 'Tracker refresh updates the same node without reopening the section');
    await contents.executeJavaScript(`document.querySelector('#chat-tickets').open = true`);
    const ticketIcon = `(${firstTicket}).querySelector('.ticket-state svg')`;
    assert.equal(await contents.executeJavaScript(`${ticketIcon}.getAnimations().length`), 0,
        'Reduced motion keeps the in-progress ticket icon static');
    emit('tool.execution_start', { toolCallId: 'ticket-agent', toolName: 'task', summary: 'Implement fixture ticket',
        ticketSource: tickets[0].source });
    emit('subagent.started', { toolCallId: 'ticket-agent', name: 'runtime-profile' });
    emit('assistant.message', { parentToolCallId: 'ticket-agent', messageId: 'ticket-agent-reply', content: 'Ticket agent result' });
    emit('subagent.completed', { toolCallId: 'ticket-agent' });
    await until(`document.querySelector('#chat-log [data-launch-state="done"]')?.textContent.includes('Implement fixture ticket') ||
        [...document.querySelectorAll('#chat-log [data-launch-state="done"]')].some(row => row.textContent.includes('Implement fixture ticket'))`);
    const ticketCenter = await contents.executeJavaScript(`(() => {
        const node = ${firstTicket};
        node.scrollIntoView({ block: 'center', inline: 'center' });
        const { left, top, width, height } = node.getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
    })()`);
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...ticketCenter });
    await until(`document.querySelector('#subagent-preview:popover-open')?.textContent.includes('Ticket agent result')`);
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    await until(`${ticketIcon}.getAnimations().some(animation => animation.animationName === 'spin' && animation.playState === 'running')`);
    tickets[0] = { ...tickets[0], status: 'resolved', worktree: undefined };
    const animated = await contents.executeJavaScript(`new Promise(resolve => {
        const node = ${firstTicket};
        const observer = new MutationObserver(() => {
            if (node.dataset.state !== 'done') return;
            observer.disconnect();
            clearTimeout(timeout);
            resolve(node.getAnimations().length > 0);
        });
        const timeout = setTimeout(() => { observer.disconnect(); resolve(false); }, 2500);
        observer.observe(node, { attributes: true, attributeFilter: ['data-state'] });
        document.querySelector('#refresh').click();
    })`);
    assert.equal(animated, true, 'An open ticket graph animates status changes during implementation');
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    await contents.executeJavaScript(`document.querySelector('#chat-tickets').open = false`);
    await until(`!document.querySelector('#subagent-preview:popover-open')`);
    await contents.executeJavaScript(`(() => {
        document.querySelector('#chat-close').click();
        document.querySelector('[data-work-id="false-1"] .item-select').click();
        document.querySelector('#active-content > .graph-viewport .step.current').click();
    })()`);
    await until(`document.querySelector('#chat-dialog').open && !document.querySelector('#chat-send').disabled`);
    const defaultAgent = await contents.executeJavaScript(agentPicker);
    assert.equal(defaultAgent.label, 'Agent');
    assert.deepEqual(defaultAgent.unavailable, []);
    assert.ok(defaultAgent.width > 40 && previousAgent.width > defaultAgent.width,
        'The closed picker makes room for its default and unavailable labels');
    assert.deepEqual(await contents.executeJavaScript(skillInput), [[true, false], [true, false]],
        'Grill with docs enables the draft and microphone before starting');
    await contents.executeJavaScript(`(() => {
        const picker = document.querySelector('#chat-agent');
        picker.value = 'reviewer';
        picker.dispatchEvent(new Event('change'));
        document.querySelector('#chat-input').focus();
    })()`);
    assert.equal((await contents.executeJavaScript(agentPicker)).label, 'Reviewer');
    await contents.insertText('/stop and compare the two approaches');
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-skill-menu').matches(':popover-open')`), false);
    const skillRequest = { kind: 'step', workId: 'false-1', stepId: work.currentStepId };
    rows.push({ ...event('user.message', { content: 'Earlier attempt at the same step', request: skillRequest }),
        timestamp: '2020-01-01T00:00:00.000Z' });
    await contents.executeJavaScript(`document.querySelector('#chat-send').click()`);
    await branchAnswer('workflow/second');
    await until(`document.querySelector('#chat-start').hidden`);
    await until(`document.querySelector('#chat-log').getAttribute('aria-busy') === 'false'`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#chat-log .chat-start-feedback .chat-start-progress')?.checkVisibility()`),
        'The temporary skill request stays visible after the snapshot while its transcript entry is still pending');
    assert.deepEqual(stepStarts, [
        { session: 'continue', agent: null, note: undefined, workflowBranch: 'workflow/first' },
        { session: 'new', agent: 'reviewer', note: '/stop and compare the two approaches', workflowBranch: 'workflow/second' }
    ]);
    emit('user.message', { content: 'Another workflow request', request: { kind: 'step', workId: work.id, stepId: work.currentStepId } });
    await until(`document.querySelector('#chat-log').textContent.includes('Another workflow request')`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#chat-log .chat-start-feedback')?.checkVisibility()`),
        'An unrelated transcript request does not dismiss the pending skill request');
    const draft = note => `Decisions ready.\n\n\`\`\`workbench-handoff\n${note}\n\`\`\``;
    emit('assistant.message', { messageId: 'older-handoff', content: draft('A different work item.') });
    emit('user.message', { content: 'Shape the idea', request: skillRequest });
    await until(`!document.querySelector('#chat-log .chat-start-feedback')
        && document.querySelector('#chat-log').textContent.includes('Shape the idea')`);
    emit('assistant.turn_start', {});
    projectWorkflows = ['proposed', 'corrected'].map(name => ({
        folder: `.scratch/${name}`, source: `.scratch/${name}/spec.md`, tickets: []
    }));
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    const note = '- Keep **saved files only**.';
    emit('assistant.message', { messageId: 'shape-without-tracker', content: draft('Decisions recorded; write the spec next.') });
    sessionStatus = 'idle';
    emit('session.idle', {});
    await until(`!document.querySelector('#chat-finish-complete').disabled
        && document.querySelector('#chat-log').textContent.includes('Decisions ready.')`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-finish-tracker').hidden`), true,
        'Grill with docs without a tracker does not offer unrelated tracker folders');
    const desktopSwitch = `document.querySelector('#chat-desktop-computer-use')`;
    await until(`${desktopSwitch}.matches(':enabled') && !${desktopSwitch}.closest('label').hidden`);
    assert.match(await contents.executeJavaScript(`${desktopSwitch}.getAttribute('aria-description')`), /app access is requested separately/i);
    const toolbarSize = window.getContentSize();
    try {
        window.setContentSize(460, 760);
        await until(`document.querySelector('.chat-composer').clientWidth < 480`);
        assert.ok(await contents.executeJavaScript(`(() => {
            const toolbar = document.querySelector('.chat-toolbar');
            const bounds = toolbar.getBoundingClientRect();
            return ['#chat-desktop-computer-use-control', '#chat-mode', '#chat-permissions', '#chat-send'].every(selector => {
                const control = toolbar.querySelector(selector);
                const rect = control.getBoundingClientRect();
                return rect.width > 0 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1
                    && control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
            });
        })()`), 'The narrow toolbar fits and keeps both Mode and Permissions reachable');
        await contents.executeJavaScript(`document.querySelector('#chat-permissions').click()`);
        await until(`document.querySelector('#chat-picker-menu:popover-open .picker-section-header[aria-expanded="true"]')
            ?.textContent.includes('Permissions')`);
        await escape();
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'forced-colors', value: 'active' }]
        });
        assert.deepEqual(await contents.executeJavaScript(`[
            getComputedStyle(${desktopSwitch}).opacity,
            ${desktopSwitch}.getBoundingClientRect().width > 0,
            ${desktopSwitch}.nextElementSibling.checkVisibility()
        ]`), ['1', true, false], 'Forced colors show the native checkbox instead of the decorative track');
    } finally {
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
        });
        window.setContentSize(...toolbarSize);
    }
    await contents.executeJavaScript(`${desktopSwitch}.click()`);
    await until(`${desktopSwitch}.checked && !${desktopSwitch}.disabled
        && document.querySelector('#chat-permissions').value === 'assisted' && !document.querySelector('#chat-permissions').disabled`);
    assert.equal(chatDesktopUse, true);
    await contents.executeJavaScript(`${desktopSwitch}.click()`);
    await until(`!${desktopSwitch}.checked && !${desktopSwitch}.disabled`);
    assert.equal(chatDesktopUse, false);
    emit('assistant.turn_start', {});
    emit('assistant.message', { messageId: 'missing-tracker', content: draft('Tracker folder: .scratch/missing\n\nNo spec or map exists yet.')
        .replace('Decisions ready.', 'Decisions ready; tracker planned.') });
    sessionStatus = 'idle';
    emit('session.idle', {});
    await until(`!document.querySelector('#chat-finish-complete').disabled
        && document.querySelector('#chat-log').textContent.includes('Decisions ready; tracker planned.')`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-finish-tracker').hidden`), true,
        'A proposed path without a spec or map does not show the tracker picker after grilling');
    emit('assistant.turn_start', {});
    emit('assistant.message', { messageId: 'legitimate-handoff', content: draft(`Tracker folder: .scratch/proposed\n\n${note}`) });
    sessionStatus = 'idle';
    emit('session.idle', {});
    await until(`!document.querySelector('#chat-finish-complete').disabled
        && document.querySelector('#chat-log').textContent.includes('Decisions ready.')`);
    const tracker = `document.querySelector('#chat-finish-tracker:not([hidden]) select')`;
    await until(`${tracker}?.options.length === 3 && ${tracker}.value === '.scratch/proposed'`);
    assert.ok(await contents.executeJavaScript(`${tracker}.closest('#chat-finish-details[inert]') !== null`),
        'The valid preselection is hidden under More');
    await contents.executeJavaScript(`document.querySelector('#chat-finish-more').click()`);
    assert.ok(await contents.executeJavaScript(`${tracker}.closest('#chat-finish-details:not([inert])') !== null`));
    await contents.executeJavaScript(`${tracker}.value = '.scratch/corrected'; ${tracker}.dispatchEvent(new Event('change', { bubbles: true }))`);
    await contents.executeJavaScript(`document.querySelector('#chat-finish-more').click()`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#chat-finish-details').inert
        && !document.querySelector('#chat-log').textContent.includes('saved files only')
        && !document.querySelector('#chat-log').textContent.includes('A different work item.')`));
    await contents.executeJavaScript(`document.querySelector('#chat-finish-complete').click()`);
    const disclosure = `document.querySelector('.timeline details')`;
    await until(`${disclosure}?.querySelector('.timeline-notes')?.textContent.includes('saved files only')`);
    await until(`(${closedChat}) && !document.querySelector('#chat-restore').disabled
        && document.querySelector('#chat-restore').checkVisibility()`);
    assert.equal(queue.find(item => item.id === skillRequest.workId).trackerFolder, '.scratch/corrected');
    projectWorkflows = [];
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const detail = ${disclosure};
        const note = detail.querySelector('.timeline-notes');
        const before = !detail.open && !note.checkVisibility();
        detail.querySelector('summary').click();
        return [before, detail.open, note.querySelector('strong').textContent];
    })()`), [true, true, 'saved files only']);
    await contents.executeJavaScript(`${disclosure}.querySelector('.outcome-notes button').click()`);
    const editor = `${disclosure}.querySelector('textarea')`;
    assert.equal(await contents.executeJavaScript(`${editor}.value`), note);
    await contents.executeJavaScript(`${editor}.value += '\\n- Verify references.'; ${editor}.dispatchEvent(new Event('input'));
        ${disclosure}.querySelector('.outcome-notes button.primary').click()`);
    await until(`${disclosure}?.querySelector('.timeline-notes')?.textContent.includes('Verify references.')`);
    await contents.executeJavaScript(`document.querySelector('.open-chat').click()`);
    await until(`(${closedChat}) && document.querySelector('#chat-restore').checkVisibility()`);
    await contents.executeJavaScript(`document.querySelector('#chat-restore').click()`);
    await until(`document.querySelector('#chat-dialog[open][data-read-only="false"]') && document.querySelector('#chat-restore').hidden
        && !document.querySelector('#chat-input').readOnly && document.querySelector('#chat-log').textContent.includes('Decisions ready.')`);
    assert.equal(queue.find(item => item.id === skillRequest.workId).currentStepId, skillRequest.stepId);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);

    await contents.executeJavaScript(`document.querySelector('[data-work-id="fixture"] .item-select').click()`);
    const showChat = `Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Open chat')`;
    await until(`${showChat}?.checkVisibility()`);
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    const popup = `document.querySelector('#chat-dialog')`;
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        ${showChat}.click();
        const dialog = ${popup};
        const open = dialog.matches(':modal') && dialog.checkVisibility() && !dialog.getAnimations().length;
        document.querySelector('#chat-close').click();
        return [open, !dialog.open && !dialog.checkVisibility() && !dialog.getAnimations().length];
    })()`), [true, true], 'Reduced motion opens and closes the chat immediately with the close button');
    for (const dismiss of [escape, () => clickAt(5, 5)]) {
        await contents.executeJavaScript(`${showChat}.click()`);
        await until(`${popup}.matches(':modal')`);
        await dismiss();
        await until(`!${popup}.open && !${popup}.checkVisibility()`);
    }
    checkHistoryPaging = true;
    await contents.executeJavaScript(`${showChat}.click()`);
    await until(`document.querySelector('.chat-history-status')?.textContent.startsWith('Loading older')`);
    assert.deepEqual(historyRequests, ['older-fixture'], 'Prefetch starts without scrolling or clicking');
    assert.ok(await contents.executeJavaScript(`(() => {
        const log = document.querySelector('#chat-log');
        log.scrollTop = log.clientHeight * 2;
        const anchor = log.querySelector('.chat-history-pager').nextElementSibling;
        const top = anchor.getBoundingClientRect().top;
        document.querySelector('#chat-input').value = 'Unsent paging draft';
        window.verifyHistoryAnchor = () => anchor.isConnected && Math.abs(anchor.getBoundingClientRect().top - top) <= 1;
        return log.scrollTop > 0 && !log.textContent.includes('Prefetched message 1');
    })()`));
    firstHistoryPage.resolve();
    await until(`document.querySelector('#chat-log').textContent.includes('Prefetched message 100')`);
    assert.ok(await contents.executeJavaScript(`window.verifyHistoryAnchor()`));
    assert.deepEqual(historyRequests, ['older-fixture'], 'Stop prefetching once the buffer is full');
    await contents.executeJavaScript(`(() => {
        const log = document.querySelector('#chat-log');
        log.scrollTop = log.clientHeight * 3;
    })()`);
    await until(`document.querySelector('.chat-history-status')?.textContent.startsWith('Loading older')`);
    assert.deepEqual(historyRequests, ['older-fixture', 'earlier-fixture'], 'Fetch while the reader is still three screens from the top');
    olderHistoryPage.resolve();
    await until(`!document.querySelector('.chat-history-pager button').hidden`);
    assert.deepEqual(historyRequests, ['older-fixture', 'earlier-fixture', 'earliest-fixture'], 'Keep fetching if a page leaves the buffer low');
    await contents.executeJavaScript(`document.querySelector('.chat-history-pager button').click()`);
    await until(`document.querySelector('.chat-history-status')?.textContent === 'No more history available'`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#chat-log').textContent.includes('Earliest fixture message')
        && document.querySelector('#chat-log .chat-tool-result').textContent === 'Earlier result'
        && document.querySelector('#chat-input').value === 'Unsent paging draft'`));
    await checkToolBurst(contents);
    await sampleMotion('chat streaming', async () => {
        const chunk = '\n- **Animation profile**: parse and display this chunk.';
        const chunks = 120;
        await contents.executeJavaScript(`(() => {
            window.profileRenders = 0;
            const observer = new MutationObserver(records => {
                for (const { target } of records) {
                    if (target.matches?.('.chat-message.assistant[data-text*="Animation profile"]')) window.profileRenders++;
                }
            });
            observer.observe(document.querySelector('#chat-log'), { subtree: true, childList: true });
        })()`);
        for (let index = 0; index < chunks; index++) {
            emit('assistant.message_delta', { messageId: 'motion-profile', delta: chunk });
            await delay(8);
        }
        const content = chunk.repeat(chunks);
        emit('assistant.message', { messageId: 'motion-profile', content });
        await until(`(() => {
            const message = [...document.querySelectorAll('#chat-log .chat-message.assistant')]
                .find(node => node.dataset.text === ${JSON.stringify(content)});
            return message?.querySelectorAll('li').length === ${chunks};
        })()`);
        return { chunks, messageMutations: await contents.executeJavaScript('window.profileRenders') };
    });
    await contents.executeJavaScript(`(() => {
        const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
        const frames = new Map();
        let id = 0;
        window.requestAnimationFrame = callback => { frames.set(--id, callback); return id; };
        window.cancelAnimationFrame = id => id < 0 ? frames.delete(id) : cancel.call(window, id);
        window.runReplyFrame = () => {
            const callbacks = [...frames.values()];
            frames.clear();
            for (const callback of callbacks) callback(performance.now());
        };
        window.restoreReplyFrames = () => {
            window.requestAnimationFrame = request;
            window.cancelAnimationFrame = cancel;
            delete window.runReplyFrame;
            delete window.restoreReplyFrames;
        };
    })()`);
    const reply = prefix => `document.querySelector('#chat-log [data-text^="${prefix}"]')`;
    const delta = (messageId, text) => publish(event('assistant.message_delta', { messageId, delta: text }));
    try {
        assert.deepEqual(await contents.executeJavaScript(`(async () => {
            const { createTranscriptRenderer } = await import('/chat-transcript.mjs');
            const main = document.createElement('div'), observer = document.createElement('div');
            main.className = observer.className = 'chat-log';
            document.body.append(main, observer);
            try {
                const renderer = createTranscriptRenderer({ log: main, summaryIcon: () => document.createElement('span') });
                const live = renderer.createTranscript(main, { surface: 'live' });
                const preview = renderer.createTranscript(observer);
                live.renderEvent({ type: 'assistant.message_delta', data: { messageId: 'live', delta: '**discarded**' } });
                preview.renderEvent({ type: 'assistant.message_delta', data: { messageId: 'observer', delta: '**retained**' } });
                renderer.dropQueuedTranscriptRenders(main);
                window.runReplyFrame();
                return [main.querySelector('strong')?.textContent ?? null, observer.querySelector('strong')?.textContent ?? null];
            } finally {
                main.remove();
                observer.remove();
            }
        })()`), [null, 'retained'], 'Resetting the main transcript does not discard another feed’s queued content');
        await contents.executeJavaScript(`${logScroll} = 0`);
        delta('frame-test', 'Batch fixture');
        delta('frame-test', ' **latest**');
        await until(`${reply('Batch fixture')}?.dataset.text === 'Batch fixture **latest**'`);
        assert.equal(await contents.executeJavaScript(`${reply('Batch fixture')}.querySelector('strong')`), null,
            'The stream accumulates text before painting a frame');
        await contents.executeJavaScript('window.runReplyFrame()');
        assert.equal(await contents.executeJavaScript(`${reply('Batch fixture')}.querySelector('strong')?.textContent`), 'latest');
        assert.equal(await contents.executeJavaScript(logScroll), 0, 'A batched reply does not move an unpinned reader');

        await contents.executeJavaScript(`${logScroll} = document.querySelector('#chat-log').scrollHeight`);
        delta('frame-test', ' not final');
        await until(`${reply('Batch fixture')}.dataset.text.endsWith('not final')`);
        publish(event('assistant.message', { messageId: 'frame-test', content: 'Batch fixture **final**' }));
        await until(`${reply('Batch fixture')}.querySelector('strong')?.textContent === 'final'`);
        await contents.executeJavaScript('window.runReplyFrame()');
        assert.equal(await contents.executeJavaScript(`${reply('Batch fixture')}.querySelector('strong')?.textContent`), 'final',
            'A final event paints immediately and supersedes queued text');
        assert.ok(await contents.executeJavaScript(`(() => {
            const log = document.querySelector('#chat-log');
            return log.scrollHeight - log.clientHeight - log.scrollTop <= 1;
        })()`), 'A batched reply keeps a pinned reader at the bottom');

        delta('end-test', 'Turn end fixture **retained**');
        await until(reply('Turn end fixture'));
        publish(event('assistant.turn_end', {}));
        await until(`${reply('Turn end fixture')}.querySelector('strong')?.textContent === 'retained'`);

        const reasoning = reply('Reasoning batch fixture');
        const reasoningDelta = text => publish(event('assistant.reasoning_delta', { reasoningId: 'reasoning-batch', delta: text }));
        reasoningDelta('Reasoning batch fixture');
        reasoningDelta(' ready\n\n**Deferred** body');
        await until(`${reasoning}?.dataset.text.endsWith('body')`);
        assert.equal(await contents.executeJavaScript(`${reasoning}.querySelector('.chat-tool-summary') !== null`), false,
            'Reasoning chunks wait for the same frame queue as replies');
        await contents.executeJavaScript('window.runReplyFrame()');
        assert.deepEqual(await contents.executeJavaScript(`[${reasoning}.querySelector('.chat-tool-summary').textContent,
            ${reasoning}.lastElementChild.childElementCount]`), ['Reasoning batch fixture ready', 0],
        'The collapsed block renders only its latest summary');
        await contents.executeJavaScript(`${reasoning}.open = true`);
        await until(`${reasoning}.lastElementChild.querySelector('strong')?.textContent === 'Deferred'`);
        reasoningDelta(' first');
        reasoningDelta(' second');
        await until(`${reasoning}.dataset.text.endsWith('first second')`);
        assert.equal(await contents.executeJavaScript(`${reasoning}.lastElementChild.textContent.includes('first second')`), false);
        await contents.executeJavaScript('window.runReplyFrame()');
        assert.equal(await contents.executeJavaScript(`${reasoning}.lastElementChild.textContent.includes('first second')`), true);
        reasoningDelta(' obsolete');
        await until(`${reasoning}.dataset.text.endsWith('obsolete')`);
        publish(event('assistant.reasoning', { reasoningId: 'reasoning-batch', content: 'Reasoning batch fixture final\n\n**Final** body' }));
        await until(`${reasoning}.lastElementChild.querySelector('strong')?.textContent === 'Final'`);
        await contents.executeJavaScript('window.runReplyFrame()');
        assert.equal(await contents.executeJavaScript(`${reasoning}.lastElementChild.textContent.includes('obsolete')`), false,
            'Final reasoning replaces queued content immediately');

        const choices = ['Keep it manual', 'Use the fast path (RECOMMENDED)', 'Use the stable path (recommended)'];
        const requestId = 'recommended-question';
        publish(event('workbench.input', { requestId, question: 'Which path should we use?', choices, allowFreeform: true }));
        await until(`document.querySelector('#chat-pending-requests .question .chat-choices button')`);
        assert.deepEqual(await contents.executeJavaScript(`Array.from(
            document.querySelectorAll('#chat-pending-requests .question button'),
            button => [button.textContent, button.classList.contains('primary')]
        )`), [[choices[0], false], [choices[1], true], [choices[2], false], ['Answer', false]],
        'The first case-insensitive match is the only primary button and choices keep their order');
        await contents.executeJavaScript(`document.querySelector('#chat-pending-requests .question .chat-choices .primary').click()`);
        await until(`document.querySelector('#chat-pending-reveal').inert`);
        assert.equal(responses.at(-1)?.requestId, requestId);
        assert.equal(responses.at(-1)?.answer, choices[1]);

        await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
            width: 1200, height: 1400, deviceScaleFactor: 1, mobile: false
        });
        try {
            assert.deepEqual(await chatPopupGaps(), [16, 16], 'The chat popup keeps the same margins in a tall viewport');
        } finally {
            await contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
        }

        delta('close-test', 'Closed fixture **not painted**');
        await until(reply('Closed fixture'));
        await contents.executeJavaScript(`window.closedReply = ${reply('Closed fixture')}; document.querySelector('#chat-close').click()`);
        await contents.executeJavaScript('window.runReplyFrame()');
        assert.equal(await contents.executeJavaScript(`window.closedReply.querySelector('strong')`), null,
            'Closing discards queued renders');
    } finally {
        await contents.executeJavaScript('window.restoreReplyFrames(); delete window.closedReply');
    }
}

async function checkCompletion(contents) {
    const { clickAt, escape } = inputControls(contents);
    const transitionArrows = () => contents.executeJavaScript(`Array.from(
        document.querySelectorAll('#active .graph-edge > .graph-transition-flow'), path => {
            const edge = path.parentElement;
            const animation = path.getAnimations()[0];
            let moves = false;
            if (animation) {
                animation.currentTime = 0;
                const start = parseFloat(getComputedStyle(path).strokeDashoffset);
                animation.currentTime = 500;
                moves = parseFloat(getComputedStyle(path).strokeDashoffset) < start;
            }
            return [edge.dataset.from, edge.dataset.to, edge.classList.contains('taken'), moves];
        })`);
    const reducedMotion = value => contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value }]
    });
    const branchingStep = queue.find(item => item.id === 'false-1');
    Object.assign(branchingStep, {
        currentStepId: 'tickets', status: 'ready',
        history: [{ stepId: 'shape', nextStepId: 'spec' }, { stepId: 'spec', nextStepId: 'tickets' }]
    });
    await reducedMotion('no-preference');
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`!document.querySelector('#refresh').matches('[aria-busy="true"]')`);
    await contents.executeJavaScript(`document.querySelector('[data-work-id="false-1"] .item-select').click()`);
    await until(`document.querySelector('.step.current strong')?.textContent === 'Slice the work'`);
    assert.deepEqual(await transitionArrows(), [['spec', 'tickets', true, true]],
        'The confirmed arrow leads into an unstarted step even when that step branches');
    branchingStep.status = 'awaiting-confirmation';
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`!document.querySelector('#refresh').matches('[aria-busy="true"]')`);
    assert.deepEqual(await transitionArrows(), [], 'An ongoing step does not animate its paths');
    await contents.executeJavaScript(`document.querySelector('[data-work-id="false-0"] .item-select').click()`);
    const readyBackground = await contents.executeJavaScript(`getComputedStyle(document.querySelector('.step.current')).backgroundColor`);
    await reducedMotion('no-preference');
    assert.deepEqual(await transitionArrows(), [['tickets', 'implement-spec', true, true]],
        'The arrow into the unstarted step animates even when it has only one outgoing path');
    await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
    const motionSwitch = `document.querySelector('#settings-menu:popover-open #settings-motion:not([hidden]) input[role="switch"]')`;
    await until(`${motionSwitch}?.checked === false`);
    const toggleMotion = () => contents.executeJavaScript(`${motionSwitch}.click()`);
    const motionAllowed = () => contents.executeJavaScript(`import('/motion.mjs').then(module => module.motionAllowed())`);
    await toggleMotion();
    await until(`document.documentElement.dataset.motionPreference === 'reduce' && !${motionSwitch}.disabled && ${motionSwitch}.checked`);
    assert.deepEqual(await transitionArrows(), [['tickets', 'implement-spec', true, false]],
        'The app preference turns off CSS animation even if the system allows motion');
    assert.equal(await motionAllowed(), false, 'The same preference reduces JavaScript motion');
    assert.match(await (await fetch(live.url)).text(), /<html\b[^>]*data-motion-preference="reduce"/,
        'A new page gets the saved preference before rendering');
    await toggleMotion();
    await until(`document.documentElement.dataset.motionPreference === 'system' && !${motionSwitch}.disabled && !${motionSwitch}.checked`);
    assert.deepEqual(await transitionArrows(), [['tickets', 'implement-spec', true, true]]);
    await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
    await reducedMotion('reduce');
    assert.deepEqual(await transitionArrows(), [['tickets', 'implement-spec', true, false]]);
    assert.equal(await motionAllowed(), false, 'Follow system honors the OS preference');
    await contents.executeJavaScript(`(() => {
        document.querySelector('[data-work-id="false-2"] .item-select').click();
    })()`);
    const choiceBackgrounds = await contents.executeJavaScript(`Array.from(
        document.querySelectorAll('.workflow-graph :is(.step, .graph-end).candidate'), node => getComputedStyle(node).backgroundColor
    )`);
    assert.deepEqual(choiceBackgrounds, [readyBackground, readyBackground], 'Both branch choices match the ready step background');
    const choiceColors = await contents.executeJavaScript(`(() => {
        const context = document.createElement('canvas').getContext('2d');
        const luminance = color => {
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3)
                .map(channel => channel / 255)
                .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        return Array.from(document.querySelectorAll('.graph-transition-flow'), dash => {
            const color = getComputedStyle(dash).stroke;
            const base = luminance(getComputedStyle(dash.previousElementSibling).stroke);
            const overlay = luminance(color);
            return { color, contrast: (base + 0.05) / (overlay + 0.05) };
        });
    })()`);
    assert.equal(new Set(choiceColors.map(({ color }) => color)).size, 2, 'The dash colors adapt to each arrow');
    assert.ok(choiceColors.every(({ contrast }) => contrast >= 3), `Moving dashes are darker and contrast with their arrows: ${JSON.stringify(choiceColors)}`);
    assert.deepEqual(await transitionArrows(), [['review', '$complete', false, false], ['review', 'fix', true, false]]);
    await reducedMotion('no-preference');
    assert.deepEqual(await transitionArrows(), [['review', '$complete', false, true], ['review', 'fix', true, true]]);
    await contents.executeJavaScript(`document.querySelector('button.graph-end').click()`);
    const completionDialog = '#complete-workflow-dialog';
    await until(`document.querySelector('${completionDialog}').open`);
    await until(`document.activeElement.id === 'finish-and-deliver'`);
    await until(`(() => {
        const icon = document.querySelector('#finish-and-deliver .git-branch-icon');
        return icon.getBoundingClientRect().width === 16 && icon.querySelector('use').getBBox().width > 0;
    })()`);
    await until(`document.querySelector('#workbench-tooltip:not([hidden])')?.textContent.includes('fast-forward main')`);
    await contents.executeJavaScript(`document.querySelector('#finish-workflow-only').focus()`);
    await until(`document.querySelector('#workbench-tooltip:not([hidden])')?.textContent.includes('stay on the workflow branch')`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const dialog = document.querySelector('${completionDialog}');
        const chat = document.querySelector('#chat-dialog');
        return dialog.querySelector('.chat-header .chat-heading h2')?.textContent === 'Open fixture 3'
            && getComputedStyle(dialog).borderTopWidth === getComputedStyle(chat).borderTopWidth
            && getComputedStyle(dialog, '::backdrop').backgroundColor === getComputedStyle(chat, '::backdrop').backgroundColor
            && dialog.querySelector('.chat-header .dialog-close').checkVisibility();
    })()`), 'Completion confirmation uses the chat frame, header, and close control');
    const confirmationSize = await contents.executeJavaScript(`(() => {
        const dialog = document.querySelector('${completionDialog}');
        const actions = dialog.querySelector('.dialog-actions');
        return {
            height: dialog.getBoundingClientRect().height,
            spaceBelowActions: dialog.getBoundingClientRect().bottom - actions.getBoundingClientRect().bottom
        };
    })()`);
    assert.ok(confirmationSize.height > 100 && confirmationSize.height < 250
        && confirmationSize.spaceBelowActions >= 0 && confirmationSize.spaceBelowActions <= 2,
    `Completion confirmation fits its content: ${JSON.stringify(confirmationSize)}`);
    await escape();
    await until(`!document.querySelector('${completionDialog}').open`);
    const setCompletionMotion = async value => {
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value }]
        });
        await contents.executeJavaScript(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
    };
    await setCompletionMotion('reduce');
    await contents.executeJavaScript(`document.querySelector('button.graph-end').click()`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const dialog = document.querySelector('${completionDialog}');
        dialog.querySelector('#finish-workflow-only').click();
        return dialog.getAnimations().length === 0
            && Math.abs(dialog.getBoundingClientRect().height - Math.min(540, innerHeight - 24)) <= 1;
    })()`), 'Reduced motion shows the expanded transcript immediately');
    await until(`document.querySelector('${completionDialog} .completion-error:not([hidden])')?.textContent`);
    assert.match(await contents.executeJavaScript(`document.querySelector('${completionDialog} .completion-error').textContent`),
        /restart Workbench/i, 'A server missing the completion endpoint explains that a restart is required');
    assert.ok(await contents.executeJavaScript(`(() => {
        const dialog = document.querySelector('${completionDialog}');
        return dialog.querySelector('.chat-status').dataset.state === 'stopped'
            && dialog.querySelector('.dialog-close').checkVisibility()
            && document.activeElement.textContent === 'Close';
    })()`), 'A failed summary shows an error and restores dismissal');
    await contents.executeJavaScript(`document.querySelector('${completionDialog} .dialog-close').click()`);
    await until(`!document.querySelector('${completionDialog}').open`);
    await setCompletionMotion('no-preference');
    await contents.executeJavaScript(`document.querySelector('button.graph-end').click()`);
    await until(`document.activeElement.id === 'finish-and-deliver'`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const dialog = document.querySelector('${completionDialog}');
        const compact = dialog.getBoundingClientRect().height;
        dialog.querySelector('#finish-and-deliver').click();
        const expansion = dialog.getAnimations().find(animation =>
            animation.effect.getKeyframes().some(frame => 'blockSize' in frame));
        if (!expansion) return false;
        expansion.currentTime = 0;
        const start = dialog.getBoundingClientRect().height;
        expansion.currentTime = expansion.effect.getComputedTiming().duration / 2;
        const middle = dialog.getBoundingClientRect().height;
        expansion.finish();
        const expanded = dialog.getBoundingClientRect().height;
        return Math.abs(start - compact) <= 1 && start + 1 < middle && middle + 1 < expanded;
    })()`), 'The popup expands smoothly from the compact confirmation height');
    await until(`document.querySelector('${completionDialog} .chat-log').textContent.includes('Checking the verified changes.')`);
    await contents.executeJavaScript(`(() => {
        const log = document.querySelector('${completionDialog} .chat-log');
        const { get } = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
        window.completionBatchReads = 0;
        Object.defineProperty(log, 'scrollHeight', { configurable: true, get() {
            window.completionBatchReads++;
            return get.call(this);
        } });
    })()`);
    for (let index = 0; index < 12; index++) {
        const toolCallId = `completion-burst-${index}`;
        publish(event('tool.execution_start', { toolCallId, toolName: 'view', title: 'Completion burst' }));
        publish(event('tool.execution_complete', { toolCallId, success: true, result: 'Completion burst result' }));
    }
    publish(event('assistant.message', { messageId: 'completion-boundary', content: 'Completion burst boundary' }));
    await until(`document.querySelector('${completionDialog} .chat-log').textContent.includes('Completion burst boundary')`);
    const completionBurst = await contents.executeJavaScript(`(() => {
        const log = document.querySelector('${completionDialog} .chat-log');
        delete log.scrollHeight;
        return { reads: window.completionBatchReads,
            results: [...log.querySelectorAll('.chat-tool-result')].filter(row => row.textContent === 'Completion burst result').length };
    })()`);
    assert.equal(completionBurst.results, 12, 'Completion tools precede the following reply');
    assert.ok(completionBurst.reads < 12, `Completion tools batch scroll measurements: ${completionBurst.reads}`);
    await contents.executeJavaScript(`(() => {
        const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
        const frames = new Map();
        let id = 0;
        window.requestAnimationFrame = callback => { frames.set(--id, callback); return id; };
        window.cancelAnimationFrame = id => id < 0 ? frames.delete(id) : cancel.call(window, id);
        window.runCompletionFrame = () => {
            const callbacks = [...frames.values()];
            frames.clear();
            for (const callback of callbacks) callback(performance.now());
        };
        window.restoreCompletionFrames = () => {
            window.requestAnimationFrame = request;
            window.cancelAnimationFrame = cancel;
            delete window.runCompletionFrame;
            delete window.restoreCompletionFrames;
        };
    })()`);
    const completionReply = `document.querySelector('${completionDialog} .chat-log [data-text^="Completion stream"]')`;
    const completionReasoning = `document.querySelector('${completionDialog} .chat-log [data-text^="Completion reasoning"]')`;
    try {
        publish(event('assistant.message_delta', { messageId: 'completion-stream', delta: 'Completion stream **first**' }));
        publish(event('assistant.reasoning_delta', { reasoningId: 'completion-reasoning', delta: 'Completion reasoning\n\n**body**' }));
        await until(`${completionReply} && ${completionReasoning}`);
        assert.equal(await contents.executeJavaScript(`${completionReply}.querySelector('strong')`), null,
            'Completion reply chunks wait for a frame');
        await contents.executeJavaScript('window.runCompletionFrame()');
        assert.equal(await contents.executeJavaScript(`${completionReply}.querySelector('strong')?.textContent`), 'first');
        assert.equal(await contents.executeJavaScript(`${completionReasoning}.lastElementChild.childElementCount`), 0,
            'Completion reasoning defers its collapsed body');
        await contents.executeJavaScript(`${completionReasoning}.open = true`);
        await until(`${completionReasoning}.lastElementChild.querySelector('strong')?.textContent === 'body'`);
        publish(event('assistant.message_delta', { messageId: 'completion-stream', delta: ' stale' }));
        await until(`${completionReply}.dataset.text.endsWith('stale')`);
        publish(event('assistant.message', { messageId: 'completion-stream', content: 'Completion stream **final**' }));
        await until(`${completionReply}.querySelector('strong')?.textContent === 'final'`);
        await contents.executeJavaScript('window.runCompletionFrame()');
        assert.equal(await contents.executeJavaScript(`${completionReply}.querySelector('strong')?.textContent`), 'final');
    } finally {
        await contents.executeJavaScript('window.restoreCompletionFrames()');
    }
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const request = document.querySelector('${completionDialog} .chat-request-bubble > details');
        if (!request) return null;
        const summary = request.querySelector('summary');
        const prompt = request.querySelector('pre');
        const collapsed = !request.open && !prompt.checkVisibility();
        summary.click();
        return [summary.textContent, collapsed, request.open, prompt.textContent];
    })()`), ['Workflow summary request', true, true, completionPrompt],
    'The summary request uses a collapsed request bubble that reveals the full prompt');
    assert.ok(await contents.executeJavaScript(`!document.querySelector('${completionDialog} .chat-log').textContent.includes('A plain message.')`),
        'The completion popup shows the summary turn, not the previous conversation');
    await escape();
    await clickAt(5, 5);
    assert.ok(await contents.executeJavaScript(`document.querySelector('${completionDialog}').open
        && !document.querySelector('.workflow-completion-summary')`));
    assert.ok(await contents.executeJavaScript(`(() => {
        const dialog = document.querySelector('${completionDialog}');
        return !dialog.querySelector('.dialog-close').checkVisibility()
            && !dialog.querySelector('.dialog-actions').checkVisibility()
            && dialog.querySelector('.completion-progress .chat-log').checkVisibility()
            && Math.abs(dialog.getBoundingClientRect().height - Math.min(540, innerHeight - 24)) <= 1;
    })()`), 'The progress view keeps the chat visible and removes both dismissal controls');
    await contents.executeJavaScript(`(() => {
        const dialog = document.querySelector('${completionDialog}');
        const status = dialog.querySelector('.completion-status');
        let savedAt;
        const observer = new MutationObserver(() => {
            if (status.textContent.startsWith('Merged locally') && savedAt === undefined) savedAt = performance.now();
            if (!dialog.open) {
                dialog.dataset.completionDelay = String(performance.now() - savedAt);
                observer.disconnect();
            }
        });
        observer.observe(status, { childList: true });
        observer.observe(dialog, { attributes: true, attributeFilter: ['open'] });
    })()`);
    completionGate.resolve();
    const completionResult = await until(`(() => {
        const error = document.querySelector('${completionDialog} .completion-error:not([hidden])');
        if (error?.textContent) return { error: error.textContent };
        if (document.querySelector('.work-summary + .workflow-completion-summary[hidden] + .graph-viewport')) {
            return { movedToCompleted: Boolean(document.querySelector('#completed-work [data-work-id="false-2"]')) };
        }
    })()`);
    assert.deepEqual(completionResult, { movedToCompleted: true }, 'Completion moves the queue row and loads its summary without an error');
    completionDocumentGate.resolve('# Open fixture 3\n\n## Delivered\n\nThe change is ready.\n\n- **Verified** the change.');
    await until(`document.querySelector('.work-summary + .workflow-completion-summary:not([hidden]) + .graph-viewport')`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const panel = document.querySelector('.workflow-completion-summary');
        return [panel.querySelector('li strong')?.textContent, getComputedStyle(panel).animationName,
            document.querySelector('${completionDialog}').open];
    })()`), ['Verified', 'surface-reveal', true]);
    assert.ok(await contents.executeJavaScript(`(() => {
        const body = document.querySelector('.workflow-completion-summary .markdown-body');
        const heading = body.querySelector('h2');
        const counts = getComputedStyle(document.querySelector('.summary-counts span'));
        const paragraph = getComputedStyle(body.querySelector('p'));
        return !body.querySelector('h1').checkVisibility()
            && heading.checkVisibility() && parseFloat(getComputedStyle(heading).fontSize) <= parseFloat(counts.fontSize) + 1
            && paragraph.fontSize === counts.fontSize && paragraph.lineHeight === counts.lineHeight;
    })()`), 'The dashboard hides the duplicate title and sizes the summary to match the workflow facts');
    assert.ok(await contents.executeJavaScript(`(() => {
        const body = document.querySelector('.workflow-completion-summary .markdown-body');
        const markdown = getComputedStyle(body);
        const workSummary = getComputedStyle(document.querySelector('.work-summary'));
        const workFacts = getComputedStyle(document.querySelector('.summary-counts'));
        const bullets = getComputedStyle(body.querySelector('ul'));
        return markdown.backgroundColor === workSummary.backgroundColor
            && markdown.padding === workSummary.padding
            && bullets.marginBlockStart === workFacts.marginBlockStart;
    })()`), 'The completion summary matches the work summary surface and compact spacing');
    const closeDelay = await until(`Number(document.querySelector('${completionDialog}').dataset.completionDelay)`);
    assert.ok(closeDelay >= 990, `The popup stayed open for ${closeDelay} ms after the agent finished`);
    const summaryPanel = '.workflow-completion-summary';
    const checkChevron = async open => {
        const chevrons = await contents.executeJavaScript(`(async () => {
            const toggle = document.querySelector('${summaryPanel} > summary');
            await Promise.all(toggle.getAnimations({ subtree: true }).map(animation => animation.finished));
            const reference = document.createElement('details');
            reference.className = 'chat-subagents';
            reference.style.cssText = 'position: fixed; visibility: hidden';
            reference.open = ${open};
            reference.append(document.createElement('summary'));
            document.body.append(reference);
            const motion = summary => {
                const style = getComputedStyle(summary, '::before');
                return [style.transform, style.transitionDuration, style.transitionTimingFunction];
            };
            const expected = motion(reference.firstElementChild);
            reference.remove();
            return { actual: motion(toggle), expected };
        })()`);
        assert.deepEqual(chevrons.actual, chevrons.expected,
            `The ${open ? 'expanded' : 'collapsed'} summary chevron matches the trailing subagent chevron`);
    };
    const expandedHeight = await until(`(() => {
        const panel = document.querySelector('${summaryPanel}');
        if (!panel?.open || panel.hidden) return 0;
        const toggle = panel.querySelector('summary');
        const title = document.querySelector('.active-title');
        if (Math.abs(toggle.getBoundingClientRect().left - title.getBoundingClientRect().left) > 1) return 0;
        const height = panel.getBoundingClientRect().height;
        toggle.click();
        return panel.open ? 0 : height;
    })()`);
    assert.ok(expandedHeight, 'The summary starts expanded and its label aligns with the active title');
    await until(`(() => {
        const panel = document.querySelector('${summaryPanel}');
        return !panel.open && panel.getBoundingClientRect().height <= panel.querySelector('summary').offsetHeight + 1;
    })()`);
    await checkChevron(false);
    await contents.executeJavaScript(`document.querySelector('${summaryPanel} > summary').click()`);
    await until(`document.querySelector('${summaryPanel}').getBoundingClientRect().height >= ${expandedHeight - 1}`);
    await checkChevron(true);
    await until(`document.querySelector('#project-branch:not([hidden]) #project-branch-name')?.textContent === 'main'`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const branch = document.querySelector('#project-branch').getBoundingClientRect();
        const picker = document.querySelector('#project-button').getBoundingClientRect();
        return branch.right < picker.left && branch.top < picker.bottom && branch.bottom > picker.top;
    })()`), 'The branch label sits to the left of the project picker');
    await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
    await until(`document.querySelector('#settings-menu:popover-open #settings-workflow-delivery:not([hidden]) select')?.value === 'merge'`);
    const deliveryLayout = await contents.executeJavaScript(`(() => {
        const row = document.querySelector('#settings-workflow-delivery');
        const label = row.firstElementChild.getBoundingClientRect();
        const select = row.lastElementChild.getBoundingClientRect();
        return { gap: select.left - label.right,
            centerOffset: (label.top + label.bottom - select.top - select.bottom) / 2,
            overflow: select.right - row.getBoundingClientRect().right };
    })()`);
    assert.ok(deliveryLayout.gap > 0 && Math.abs(deliveryLayout.centerOffset) <= 0.5 && deliveryLayout.overflow <= 0.5,
        `Workflow delivery label and select fit on one row: ${JSON.stringify(deliveryLayout)}`);
    await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#active .workflow-delivery')`),
        'Completed workflows no longer render dashboard delivery controls');
    assert.equal(workflowCommitCalls, 1);
    assert.equal(workflowDeliveryCalls, 1);
    await contents.executeJavaScript(`document.querySelector('#refresh-status').textContent = ''; document.querySelector('#refresh').click()`);
    await until(`document.querySelector('#refresh-status').textContent === 'Dashboard refreshed.'`);
    await until(`document.querySelector('#project-branch:not([hidden]) #project-branch-name')?.textContent === 'main'`);
    fixtureBranch = null;
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('#project-branch:not([hidden]) #project-branch-name')?.textContent === 'Detached HEAD or Git unavailable'`);
    const reopenCompletion = async () => {
        const completed = queue.find(item => item.id === 'false-2');
        Object.assign(completed, { currentStepId: 'review', status: 'choosing', completionSummary: undefined });
        fixtureBranch = 'workflow/fixture';
        await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
        await until(`document.querySelector('button.graph-end:not([disabled])')`);
        await contents.executeJavaScript(`document.querySelector('button.graph-end').click()`);
        await until(`document.activeElement.id === 'finish-and-deliver'`);
    };
    fixtureDeliveryMode = 'pr';
    await reopenCompletion();
    assert.ok(await contents.executeJavaScript(`document.querySelector('#finish-and-deliver').textContent.includes('Finish, push, and open PR')
        && document.querySelector('#complete-workflow-description').textContent.includes('workflow/fixture to origin')`),
    'PR completion identifies the push and its destination before confirmation');
    await contents.executeJavaScript(`document.querySelector('#finish-workflow-only').click()`);
    await until(`!document.querySelector('${completionDialog}').open`);
    assert.equal(workflowCommitCalls, 2, 'Finish only also commits completion records');
    assert.equal(workflowDeliveryCalls, 1, 'Finish only does not deliver');
    assert.equal(prDeliveryCalls, 0, 'Finish only never pushes, even with PR delivery configured');
    assert.equal(fixtureBranch, 'workflow/fixture');

    await reopenCompletion();
    await contents.executeJavaScript(`document.querySelector('#finish-and-deliver').click()`);
    await until(`document.querySelector('${completionDialog} .completion-error:not([hidden])')?.textContent.includes('Could not push')`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#finish-and-deliver:not([hidden])').textContent.includes('Retry delivery')
        && document.querySelector('#completed-work [data-work-id="false-2"]')`), 'A failed push leaves the workflow completed and offers retry');
    assert.ok(!openedWebLinks.includes(fixtureCompareUrl), 'A failed push does not open GitHub');
    await contents.executeJavaScript(`document.querySelector('${completionDialog} .dialog-close').click()`);
    await until(`!document.querySelector('${completionDialog}').open`);
    await contents.executeJavaScript(`[...document.querySelectorAll('#active-content button')]
        .find(button => button.textContent === 'Resume branch delivery').click()`);
    await until(`document.querySelector('#finish-and-deliver:not([disabled])')?.textContent.includes('Push and open PR')
        && document.querySelector('#finish-workflow-only').hidden`);
    await contents.executeJavaScript(`document.querySelector('#finish-and-deliver').click()`);
    await until(`!document.querySelector('${completionDialog}').open`);
    assert.equal(prDeliveryCalls, 2);
    assert.equal(workflowCommitCalls, 3);
    assert.equal(completionSummaryCalls, 3);
    assert.deepEqual(openedWebLinks.filter(url => url === fixtureCompareUrl), [fixtureCompareUrl], 'Successful retry opens GitHub once');

    const finishUrl = new URL('api/finish-workflow', live.url).href;
    const stateUrl = new URL('api/state', live.url).href;
    const clickFinish = `document.querySelector('#finish-and-deliver').click()`;
    const clickWithBodyInterrupted = `(() => {
        const fetchRequest = window.fetch;
        window.fetch = async (input, options) => {
            if (new URL(input, location.href).href !== ${JSON.stringify(finishUrl)}) return fetchRequest(input, options);
            window.fetch = fetchRequest;
            const controller = new AbortController();
            const response = await fetchRequest(input, { ...options, signal: controller.signal });
            controller.abort();
            return response;
        };
        ${clickFinish};
    })()`;
    for (const [index, interruption] of ['before headers', 'during body read', 'during snapshot generation'].entries()) {
        await reopenCompletion();
        const interruptBody = interruption === 'during body read';
        failCompletionSnapshot = interruption === 'during snapshot generation';
        if (!failCompletionSnapshot) {
            contents.session.webRequest.onHeadersReceived({ urls: [finishUrl, stateUrl] },
                ({ url }, respond) => respond({ cancel: url === stateUrl || !interruptBody }));
        }
        try {
            await contents.executeJavaScript(interruptBody || failCompletionSnapshot ? clickWithBodyInterrupted : clickFinish);
            await until(`document.querySelector('${completionDialog} .completion-error:not([hidden])')
                && document.querySelector('#error:not([hidden])')?.textContent.includes('Refresh also failed:')`);
            await contents.executeJavaScript(`document.querySelector('${completionDialog} .dialog-close').click()`);
            await until(`!document.querySelector('${completionDialog}').open`);
        } finally {
            contents.session.webRequest.onHeadersReceived(null);
            failCompletionSnapshot = false;
        }
        await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
        await until(`document.querySelector('#completed-work [data-work-id="false-2"]')`);
        const resumeDelivery = `[...document.querySelectorAll('#active-content button')]
            .find(button => button.textContent === 'Resume branch delivery')`;
        assert.ok(await contents.executeJavaScript(`Boolean(${resumeDelivery})`),
            `A later refresh recovers branch delivery after interruption ${interruption} and a failed immediate refresh`);
        await contents.executeJavaScript(`(${resumeDelivery}).click()`);
        await until(`document.querySelector('#finish-and-deliver:not([disabled])')?.textContent.includes('Push and open PR')`);
        await contents.executeJavaScript(clickFinish);
        await until(`!document.querySelector('${completionDialog}').open`);
        assert.equal(completionSummaryCalls, 4 + index, 'Resuming after a lost response does not write another summary');
        assert.equal(workflowCommitCalls, 4 + index, 'Resuming commits the recovered completion once');
        assert.equal(prDeliveryCalls, 3 + index);
    }

    for (const [rejection, interruptBody] of [
        [rejectedCompletionSummary, false], [unavailableCompletionSession, false], [unavailableCompletionSession, true], [null, false]
    ]) {
        await reopenCompletion();
        completionRejection = rejection;
        failCompletionStream = !rejection;
        const message = interruptBody ? 'Could not read the server response (503)' : rejection?.message ?? 'Could not connect to the summary stream';
        try {
            await contents.executeJavaScript(interruptBody ? clickWithBodyInterrupted : clickFinish);
            await until(`document.querySelector('${completionDialog} .completion-error:not([hidden])')
                ?.textContent.includes(${JSON.stringify(message)})`);
            if (rejection === rejectedCompletionSummary) {
                assert.equal(await contents.executeJavaScript(`document.querySelector('${completionDialog} .completion-error').textContent`), message,
                    'A rejected request only reports its error even when the immediate refresh finds completion elsewhere');
            }
            await contents.executeJavaScript(`document.querySelector('${completionDialog} .dialog-close').click()`);
            await until(`!document.querySelector('${completionDialog}').open`);
        } finally {
            completionRejection = undefined;
            failCompletionStream = false;
        }
        Object.assign(queue.find(item => item.id === 'false-2'), { currentStepId: null, status: 'ready', completionSummary: completionSource });
        await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
        await until(`document.querySelector('#completed-work [data-work-id="false-2"]')`);
        assert.ok(await contents.executeJavaScript(`[...document.querySelectorAll('#active-content button')]
            .every(button => button.textContent !== 'Resume branch delivery')`),
        `${message}: no delivery recovery for a workflow later completed elsewhere`);
    }
}

async function createFreestyle(contents) {
    const execute = script => contents.executeJavaScript(script);
    await execute(`document.querySelector('#new-work-button').click()`);
    await until(`document.querySelector('#workflow option[value="freestyle"]')?.textContent === 'Freestyle'`);
    await execute(`(() => {
        const picker = document.querySelector('#workflow');
        picker.value = 'freestyle';
        picker.dispatchEvent(new Event('change'));
    })()`);
    assert.ok(await execute(`['#context', 'label[for="context"]'].every(selector => !document.querySelector(selector).getClientRects().length)`));
    await execute(`document.querySelector('#title').value = 'Freestyle fixture';
        document.querySelector('#create-submit').click();`);
    await until(`(() => {
        const chat = document.querySelector('#chat-dialog');
        const queue = document.querySelector('#open-work');
        const input = chat.querySelector('#chat-input');
        return !document.querySelector('#new-work-dialog').open && chat.open && !chat.matches(':modal')
            && queue.checkVisibility()
            && queue.querySelector('.item-select[aria-pressed="true"]')?.textContent === 'Freestyle fixture'
            && !input.disabled && !input.readOnly && input.value === '';
    })()`);
    assert.ok(await execute(`!document.querySelector('#active .workflow-graph')
        && !document.querySelector('#chat-log').textContent.trim()
        && document.querySelector('#chat-start').hidden
        && document.querySelector('#chat-finish-reveal').inert`));
}

const startFresh = `document.querySelector('#chat-freestyle-restart')`;
const skillOption = `document.querySelector('#chat-skill-options [role="option"]')`;

function freestyleControls(contents) {
    async function execute(script) {
        return contents.executeJavaScript(script).catch(error => {
            throw new Error(`Freestyle renderer script failed: ${script}`, { cause: error });
        });
    }
    const typePrompt = prompt => execute(`(() => {
        const input = document.querySelector('#chat-input');
        input.value = ${JSON.stringify(prompt)};
        input.setSelectionRange(input.value.length, input.value.length);
        input.dispatchEvent(new Event('input'));
    })()`);
    const submit = () => execute(`document.querySelector('#chat-composer').requestSubmit()`);
    return { execute, typePrompt, submit, async send(prompt) { await typePrompt(prompt); await submit(); } };
}

async function checkFreestyleLayout(contents) {
    const { execute, send } = freestyleControls(contents);
    const { escape } = inputControls(contents);
    await createFreestyle(contents);
    assert.ok(await execute(`${startFresh}.checkVisibility() && ${startFresh}.disabled`),
        'Start fresh is visible but disabled before the first send');
    assert.ok(await execute(`(() => {
        const chat = document.querySelector('#chat-dialog');
        return document.querySelector('#open-work').getBoundingClientRect().right <= chat.getBoundingClientRect().left;
    })()`), 'Wide inline chat sits beside the queue');
    const selectFreestyle = () => execute(`document.querySelector('[data-work-id="${queue.at(-1).id}"] .item-select').click()`);
    await execute(`document.querySelector('#chat-input').focus()`);
    await escape();
    await until(`!document.querySelector('#chat-dialog').open`);
    await execute(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('#refresh-status').textContent === 'Dashboard refreshed.'`);
    assert.ok(await execute(`!document.querySelector('#chat-dialog').open
        && document.querySelector('#active-content button').textContent === 'Open chat'`));
    await selectFreestyle();
    const inlineChat = `document.querySelector('#chat-dialog[open][data-presentation="inline"]')`;
    await until(`${inlineChat}?.checkVisibility()`);
    await execute(`document.querySelector('#refresh-status').textContent = '';
        document.querySelector('#refresh').click()`);
    await until(`document.querySelector('#refresh-status').textContent === 'Dashboard refreshed.'`);
    assert.ok(await execute(`${inlineChat}?.checkVisibility()`), 'Refresh keeps the inline chat open');
    freestyle.failRecovery = true;
    await send('Keep the same surface on reconnect.');
    await until(`document.querySelector('#chat-reopen-error button')?.textContent === 'Retry connection'`);
    freestyle.failRecovery = false;
    await execute(`document.querySelector('#chat-reopen-error button').click()`);
    await until(`${inlineChat}?.checkVisibility()
        && document.querySelector('#chat-log').textContent.includes('Keep the same surface on reconnect.')
        && document.querySelector('#chat-reopen-error').hidden`);
    const wideWorkspace = await contents.insertCSS('.workspace { inline-size: 1450px; }');
    try {
        await until(`(() => {
            const active = document.querySelector('#active');
            const width = active.clientWidth - 2 * parseFloat(getComputedStyle(active).paddingInlineStart);
            const chat = active.querySelector('#chat-dialog');
            return width > 980 && Math.abs(chat.getBoundingClientRect().width - width) < 1;
        })()`);
    } finally {
        await contents.removeInsertedCSS(wideWorkspace);
    }
    const wide = window.getContentSize();
    try {
        window.setContentSize(410, 620);
        await until(`(() => {
            const chat = document.querySelector('#chat-dialog');
            const header = chat.querySelector('.chat-header');
            const action = ${startFresh}.getBoundingClientRect();
            return matchMedia('(max-width: 430px)').matches
                && document.querySelector('#open-work').getBoundingClientRect().bottom <= chat.getBoundingClientRect().top
                && action.right <= header.getBoundingClientRect().right
                && header.scrollWidth === header.clientWidth;
        })()`);
    } finally {
        window.setContentSize(...wide);
    }
}

async function checkFreestyleReopen(contents) {
    const { execute, send, typePrompt } = freestyleControls(contents);
    await createFreestyle(contents);
    const workId = queue.at(-1).id;
    const selectGuided = () => execute(`document.querySelector('[data-work-id="fixture"] .item-select').click()`);
    const selectFreestyle = () => execute(`document.querySelector('[data-work-id="${workId}"] .item-select').click()`);
    assert.equal(queue.at(-1).sessionId, undefined);
    await window.loadURL(live.url);
    await until(`document.querySelector('[data-work-id="${workId}"] .item-select')`);
    await selectFreestyle();
    await until(`document.querySelector('#chat-dialog').open && !document.querySelector('#chat-input').disabled
        && !document.querySelector('#chat-input').readOnly`);
    assert.ok(await execute(`!document.querySelector('#chat-log').textContent.trim()
        && document.querySelector('#chat-input').value === ''`));
    assert.equal(freestyleTurns().length, 0);
    assert.equal(queue.at(-1).sessionId, undefined);
    await typePrompt('Unsent through refresh');
    queue.at(-1).updatedAt = new Date().toISOString();
    await execute(`(() => {
        const chat = document.querySelector('#chat-dialog');
        window.freestyleFrame = chat;
        chat.querySelector('#chat-input').focus();
        document.querySelector('#refresh-status').textContent = '';
        document.querySelector('#refresh').click();
    })()`);
    await until(`document.querySelector('#refresh-status').textContent === 'Dashboard refreshed.'`);
    assert.ok(await execute(`window.freestyleFrame === document.querySelector('#chat-dialog')
        && document.activeElement === document.querySelector('#chat-input')
        && document.querySelector('#chat-input').value === 'Unsent through refresh'`),
    'Refresh preserves the selected composer, draft, and focus');
    const creating = freestyle.creating = {
        reserved: Promise.withResolvers(), selection: Promise.withResolvers(), release: Promise.withResolvers(),
        catalog: Promise.withResolvers()
    };
    try {
        await send('What is in this repo?');
        const deadline = delay(10000, 'timeout', { ref: false });
        assert.notEqual(await Promise.race([creating.reserved.promise, deadline]), 'timeout', 'First send reserved an ID');
        const settingsFrozen = await execute(`['#chat-mode', '#chat-model', '#chat-permissions']
            .every(selector => document.querySelector(selector).disabled)`);
        assert.equal(settingsFrozen, true, 'Settings stay fixed while the first send opens the session');
        // Reload sees the reserved ID in dashboard state before SDK creation finishes.
        await window.loadURL(live.url);
        await until(`document.querySelector('[data-work-id="${workId}"] .item-select')`);
        await selectFreestyle();
        assert.equal(await Promise.race([creating.selection.promise, deadline]), 'lookup',
            'Reopen waits for the locked link before attaching');
        await until(`Array.from(document.querySelectorAll('#chat-feedback button')).some(button => button.textContent === 'Retry') &&
            document.querySelector('#chat-status').textContent !== 'Unavailable'`);
        creating.catalog.resolve();
        await until(`document.querySelector('#chat-error').textContent.includes('Copilot is not signed in')`);
        const retryVisible = await execute(`Array.from(document.querySelectorAll('#chat-feedback button'))
            .some(button => button.textContent === 'Retry' && button.checkVisibility())`);
        assert.equal(retryVisible, true, 'A late catalog error must leave Retry visible');
    } finally {
        freestyle.creating = undefined;
        creating.release.resolve();
        creating.catalog.resolve();
    }
    await execute(`document.querySelector('#chat-feedback button').click()`);
    await until(`document.querySelector('#chat-log').textContent.includes('What is in this repo?')
        && !document.querySelector('#chat-stop').hidden`);
    await execute(`document.querySelector('#chat-stop').click()`);
    await until(`document.querySelector('#chat-stop').hidden && !document.querySelector('#chat-input').disabled`);
    await send('List the docs.');
    await until(`document.querySelector('#chat-log').textContent.includes('List the docs.')
        && !document.querySelector('#chat-input').value`);
    assert.deepEqual(freestyleTurns().map(turn => turn.data.content), ['What is in this repo?', 'List the docs.']);
    await selectGuided();
    await until(`!document.querySelector('#chat-dialog').open && document.querySelector('.workflow-graph .step.current')`);
    await selectFreestyle();
    const restored = `document.querySelector('#chat-dialog').open
        && document.querySelector('#open-work').checkVisibility()
        && !document.querySelector('#active .workflow-graph')
        && document.querySelector('#chat-finish-reveal').inert
        && document.querySelector('#chat-log').textContent.includes('What is in this repo?')
        && document.querySelector('#chat-log').textContent.includes('List the docs.')`;
    await until(restored);
    const wideSize = window.getContentSize();
    window.setContentSize(560, 620);
    const narrowQueue = `(() => {
        const row = document.querySelector('[data-work-id="fixture"] .item-select');
        row.scrollIntoView({ block: 'center' });
        const rect = row.getBoundingClientRect();
        const chat = document.querySelector('#chat-dialog').getBoundingClientRect();
        return matchMedia('(max-width: 700px)').matches && rect.bottom <= chat.top
            && row.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    })()`;
    await until(narrowQueue);
    await selectGuided();
    await until(`!document.querySelector('#chat-dialog').open && document.querySelector('.workflow-graph .step.current')`);
    await selectFreestyle();
    await until(restored);
    await until(narrowQueue);
    window.setContentSize(...wideSize);
    await window.loadURL(live.url);
    await until(`document.querySelector('[data-work-id="${workId}"] .item-select')`);
    await selectFreestyle();
    await until(restored);
    await execute(`document.querySelector('#chat-stop').click()`);
    await until(`document.querySelector('#chat-stop').hidden && !document.querySelector('#chat-input').disabled`);
    await send('Continue the same conversation.');
    await until(`document.querySelector('#chat-log').textContent.includes('Continue the same conversation.')
        && !document.querySelector('#chat-input').value`);
    await selectGuided();
    await until(`!document.querySelector('#chat-dialog').open`);
    await execute(`(() => {
        const fetch = window.fetch;
        window.fetch = (...args) => {
            if (!args[0].startsWith('/api/freestyle/conversation?')) return fetch(...args);
            window.fetch = fetch;
            return Promise.reject(new TypeError('Temporary connection failure.'));
        };
    })()`);
    await selectFreestyle();
    const reopenRetry = `document.querySelector('#chat-reopen-error button')`;
    await until(`['Retry needed', 'Unavailable'].includes(document.querySelector('#chat-status').textContent)`);
    assert.ok(await execute(`${reopenRetry}?.textContent === 'Retry' && ${reopenRetry}.checkVisibility()`),
        'A transient saved-link lookup failure offers Retry in place');
    assert.ok(await execute(`document.querySelector('#chat-send').disabled`));
    await execute(`${reopenRetry}.click()`);
    await until(restored);
    const freestyleSession = queue.at(-1).sessionId;
    await selectGuided();
    await execute(`(() => {
        const fetch = window.fetch;
        window.fetch = (...args) => {
            if (!args[0].startsWith('/api/freestyle/conversation?')) return fetch(...args);
            window.fetch = fetch;
            return new Promise(resolve => {
                window.finishFreestyleLookup = () => resolve(Response.json({ sessionId: ${JSON.stringify(freestyleSession)} }));
            });
        };
    })()`);
    await selectFreestyle();
    await until(`typeof window.finishFreestyleLookup === 'function'`);
    await selectGuided();
    await execute(`window.finishFreestyleLookup();
        new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));`);
    assert.ok(await execute(`!document.querySelector('#chat-dialog').open
        && document.querySelector('.workflow-graph .step.current')`), 'Late lookup must not reopen an unselected item');
    freestyle.missing = true;
    for (let attempt = 0; attempt < 2; attempt++) {
        await selectGuided();
        await until(`!document.querySelector('#chat-dialog').open && document.querySelector('.workflow-graph .step.current')`);
        await selectFreestyle();
        await until(`!document.querySelector('#chat-error').hidden
            && document.querySelector('#chat-error').textContent.includes('Saved session is missing.')
            && document.querySelector('#chat-status').textContent === 'Unavailable'
            && document.querySelector('#chat-input').readOnly
            && document.querySelector('#chat-send').disabled`);
    }
    assert.equal(freestyleTurns().length, 3);
    assert.equal(queue.at(-1).sessionId, freestyleSession);
}

async function checkFreestyleRecovery(contents) {
    const { execute, typePrompt, submit, send } = freestyleControls(contents);
    await createFreestyle(contents);
    await execute(`(() => {
        const fetch = window.fetch;
        window.fetch = async (...args) => {
            const response = await fetch(...args);
            if (args[0] !== '/api/freestyle/send') return response;
            if (!response.ok) return response;
            window.fetch = fetch;
            throw new TypeError('First send response lost');
        };
    })()`);
    await send('Recover this first turn.');
    await until(`document.querySelector('#chat-log .user:not(.chat-outgoing)')?.textContent.includes('Recover this first turn.')
        && !document.querySelector('#chat-log .chat-outgoing')
        && !document.querySelector('#chat-input').value
        && !document.querySelector('#chat-stop').hidden`);
    assert.deepEqual(freestyleTurns().map(turn => turn.data.content), ['Recover this first turn.']);
    queue.pop();

    await createFreestyle(contents);
    freestyle.rejectPermission = true;
    await execute(`(() => {
        const files = document.querySelector('#chat-files');
        const transfer = new DataTransfer();
        transfer.items.add(new File(['draft attachment'], 'notes.txt', { type: 'text/plain' }));
        files.files = transfer.files;
        files.dispatchEvent(new Event('change'));
    })()`);
    await until(`document.querySelector('#chat-attachments').textContent.includes('notes.txt')`);
    await typePrompt('/fixture-skill');
    await until(`${skillOption}?.textContent.includes('/fixture-skill')`);
    await execute(`${skillOption}.click()`);
    const skillDraft = await execute(`document.querySelector('#chat-input').value`);
    await submit();
    await until(`document.querySelector('#chat-error').textContent.includes('Copilot did not apply the selected permission mode.')
        || document.querySelector('#chat-log .chat-outgoing button')?.textContent === 'Dismiss unconfirmed turn'`);
    assert.ok(await execute(`!document.querySelector('#chat-log .chat-outgoing')`), 'A definite permission rejection leaves no unconfirmed turn');
    await until(`!document.querySelector('#chat-send').disabled && !document.querySelector('#chat-stop').hidden`);
    assert.ok(await execute(`document.querySelector('#chat-input').value === ${JSON.stringify(skillDraft)}
        && document.querySelector('#chat-attachments').textContent.includes('notes.txt')`));
    assert.deepEqual(freestyleTurns(), []);
    const permissionSession = queue.at(-1).sessionId;
    await submit();
    await until(`document.querySelector('#chat-log .user:not(.chat-outgoing)')?.textContent.includes('/fixture-skill')`);
    assert.equal(freestyle.skill, 'fixture-skill', 'An unchanged retry after permission refusal invokes the selected skill');
    assert.equal(freestyleTurns().length, 1);
    assert.equal(queue.at(-1).sessionId, permissionSession);
    queue.pop();

    await createFreestyle(contents);
    freestyle.rejectFirst = true;
    await send('This turn was not recorded.');
    await until(`document.querySelector('#chat-log .chat-outgoing button')?.textContent === 'Dismiss unconfirmed turn'
        && document.querySelector('#chat-send').disabled`);
    assert.deepEqual(freestyleTurns(), []);
    await execute(`document.querySelector('#chat-log .chat-outgoing button').click()`);
    await until(`!document.querySelector('#chat-log .chat-outgoing')
        && document.querySelector('#chat-input').value === 'This turn was not recorded.'
        && !document.querySelector('#chat-send').disabled`);
    await send('This turn was not recorded.');
    await until(`!document.querySelector('#chat-log .chat-outgoing')
        && document.querySelector('#chat-log .user')?.textContent.includes('This turn was not recorded.')`);
    assert.deepEqual(freestyleTurns().map(turn => turn.data.content), ['This turn was not recorded.']);
    queue.pop();

    await createFreestyle(contents);
    freestyle.rejectFirst = freestyle.failRecovery = true;
    await send('Keep this draft even if attach fails.');
    await until(`document.querySelector('#chat-log').textContent.includes('Provisional Freestyle history')
        && document.querySelector('#chat-error').textContent.includes('Freestyle attach failed')`);
    const dismissTurn = `Array.from(document.querySelectorAll('#chat-dialog button'))
        .find(button => button.textContent === 'Dismiss unconfirmed turn')`;
    assert.ok(await execute(`Boolean(${dismissTurn}?.checkVisibility())`), 'Dismissal survives failed attach');
    await execute(`${dismissTurn}.click()`);
    await until(`!document.querySelector('#chat-log .chat-outgoing')
        && document.querySelector('#chat-input').value === 'Keep this draft even if attach fails.'
        && document.querySelector('#chat-send').disabled`);
    const detached = latestFreestyleSession();
    assert.deepEqual(detached.turns, []);
    const reconnect = `document.querySelector('#chat-reopen-error:not([hidden]) button')`;
    await execute(`${reconnect}.click()`);
    await until(`${reconnect}?.textContent === 'Retry connection' && !${startFresh}.disabled`);
    assert.ok(queue.at(-1).sessionId, 'Retry leaves the saved conversation linked');
    await execute(`window.confirm = () => false; ${startFresh}.click()`);
    assert.ok(queue.at(-1).sessionId, 'Cancelling does not clear the session link');
    await execute(`window.confirm = () => true; ${startFresh}.click(); delete window.confirm`);
    await until(`document.querySelector('#chat-reopen-error').hidden
        && document.querySelector('#chat-input').value === 'Keep this draft even if attach fails.'
        && !document.querySelector('#chat-send').disabled
        && !document.querySelector('#chat-log').textContent.includes('Provisional Freestyle history')`);
    assert.equal(queue.at(-1).sessionId, undefined);
    assert.deepEqual(detached.turns, [], 'Restart does not send the preserved draft');
    freestyle.failRecovery = false;
    queue.pop();
}

async function checkFreestyleSettings(contents) {
    const { execute, typePrompt, submit, send } = freestyleControls(contents);
    await createFreestyle(contents);
    freestyle.skillDiscovery = Promise.withResolvers();
    try {
        await send('/fixture-skill');
        await until(`document.querySelector('#chat-error').textContent.includes('Wait for slash suggestions')
            && document.querySelector('#chat-input').value === '/fixture-skill'`);
        assert.deepEqual(freestyleTurns(), []);
    } finally {
        freestyle.skillDiscovery.resolve();
        freestyle.skillDiscovery = undefined;
    }
    await until(`${skillOption}?.textContent.includes('/fixture-skill')`);
    assert.deepEqual(freestyleTurns(), []);
    await execute(`${skillOption}.click(); document.querySelector('#chat-composer').requestSubmit();`);
    await until(`document.querySelector('#chat-log .user:not(.chat-outgoing)')?.textContent.includes('/fixture-skill')`);
    assert.equal(freestyle.skill, 'fixture-skill', 'The selected first-turn skill is sent for expansion');
    queue.pop();

    await createFreestyle(contents);
    freestyle.rejectSkill = true;
    await execute(`(() => {
        const picker = document.querySelector('#chat-permissions');
        picker.value = 'manual';
        picker.dispatchEvent(new Event('change'));
    })()`);
    await typePrompt('/fixture-skill');
    await until(`${skillOption}?.textContent.includes('/fixture-skill')`);
    await submit();
    await until(`document.querySelector('#chat-error').textContent.includes('The selected skill is unavailable.')`);
    await until(`document.querySelector('#chat-permissions').value === 'allow-all'
        && document.querySelector('#chat-input').value === '/fixture-skill'
        && !document.querySelector('#chat-stop').hidden`);
    assert.deepEqual(freestyleTurns(), []);
    await until(`!document.querySelector('#chat-send').disabled`);
    await submit();
    await until(`document.querySelector('#chat-log .user:not(.chat-outgoing)')?.textContent.includes('/fixture-skill')`);
    assert.equal(freestyle.skill, 'fixture-skill', 'Retry preserves the skill invocation without editing the draft');
    await execute(`(() => {
        const fetch = window.fetch;
        window.fetch = (...args) => {
            if (args[0] !== '/api/agent/settings') return fetch(...args);
            window.fetch = fetch;
            return new Promise(resolve => {
                window.finishFreestyleSettings = () => resolve(Response.json({
                    settings: { mode: 'interactive', model: 'large', permissionMode: 'assisted' }
                }));
            });
        };
        const picker = document.querySelector('#chat-permissions');
        picker.value = 'assisted';
        picker.dispatchEvent(new Event('change'));
    })()`);
    await until(`typeof window.finishFreestyleSettings === 'function'`);
    await createFreestyle(contents);
    await execute(`(() => {
        const picker = document.querySelector('#chat-permissions');
        picker.value = 'manual';
        picker.dispatchEvent(new Event('change'));
        window.finishFreestyleSettings();
        return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    })()`);
    const displayedPermission = await execute(`document.querySelector('#chat-permissions').value`);
    assert.equal(displayedPermission, 'manual', 'Late settings must not overwrite the selected chat');

    await send('Start a chat with manual permissions.');
    await until(`document.querySelector('#chat-log').textContent.includes('Start a chat with manual permissions.')
        && !document.querySelector('#chat-input').value`);
    const previousConversationId = queue.at(-1).sessionId;
    latestFreestyleSession().feed(event('session.permissions_changed', { permissionMode: 'manual' }));
    await until(`document.querySelector('#chat-permissions').value === 'manual'`);
    const previousModel = await execute(`(() => {
        const model = document.querySelector('#chat-model');
        const previous = model.value;
        const alternate = Array.from(model.options).find(option => option.value !== previous).value;
        const fetch = window.fetch;
        window.fetch = (...args) => {
            if (args[0] !== '/api/agent/settings') return fetch(...args);
            const changes = JSON.parse(args[1].body);
            if (Object.hasOwn(changes, 'model')) {
                return new Promise(resolve => {
                    window.rejectFreestyleModel = () => resolve(Response.json({ error: 'Model update rejected.' }, { status: 409 }));
                });
            }
            if (changes.permissionMode === 'manual') {
                window.freestyleRestoredManual = true;
                window.fetch = fetch;
            }
            return Promise.resolve(Response.json({
                settings: { mode: 'interactive', model: previous || null, permissionMode: changes.permissionMode }
            }));
        };
        model.value = alternate;
        model.dispatchEvent(new Event('change'));
        return previous;
    })()`);
    await until(`typeof window.rejectFreestyleModel === 'function'`);
    const permissionPicker = `document.querySelector('#chat-permissions')`;
    const choosePermission = mode => execute(`${permissionPicker}.value = '${mode}'; ${permissionPicker}.dispatchEvent(new Event('change'));`);
    await choosePermission('allow-all');
    await until(`${permissionPicker}.value === 'allow-all'`);
    await execute(`window.rejectFreestyleModel()`);
    await until(`document.querySelector('#chat-error').textContent.includes('Model update rejected.')`);
    assert.equal(await execute(`document.querySelector('#chat-model').value`), previousModel, 'The failed model choice rolls back');
    assert.equal(await execute(`${permissionPicker}.value`), 'allow-all', 'Model rollback must preserve confirmed permissions');
    await choosePermission('manual');
    await until(`window.freestyleRestoredManual && ${permissionPicker}.value === 'manual'`);

    await execute(`(() => {
        const fetch = window.fetch;
        window.fetch = (...args) => {
            if (args[0] !== '/api/agent/settings') return fetch(...args);
            window.fetch = fetch;
            return new Promise(resolve => {
                window.rejectFreestyleSettings = () => resolve(Response.json({ error: 'Permission update rejected.' }, { status: 409 }));
            });
        };
        const picker = document.querySelector('#chat-permissions');
        picker.value = 'allow-all';
        picker.dispatchEvent(new Event('change'));
    })()`);
    await until(`typeof window.rejectFreestyleSettings === 'function'`);
    await createFreestyle(contents);
    await execute(`window.rejectFreestyleSettings()`);
    await send('Start a different Freestyle conversation.');
    await until(`document.querySelector('#chat-log').textContent.includes('Start a different Freestyle conversation.')
        && !document.querySelector('#chat-input').value`);
    assert.notEqual(queue.at(-1).sessionId, previousConversationId);
    assert.deepEqual(freestyleTurns().map(turn => turn.data.content), ['Start a different Freestyle conversation.']);
    assert.deepEqual(freestyleSessions.get(previousConversationId).turns.map(turn => turn.data.content),
        ['Start a chat with manual permissions.']);
    assert.equal(freestyle.firstPermission, 'manual', 'A rejected permission change must not reach another first send');
    const activeItem = queue.at(-1);
    const conversation = latestFreestyleSession();
    const turnsBeforeRestart = conversation.turns.length;
    assert.ok(await execute(`${startFresh}.disabled`), 'An active turn cannot be restarted');
    conversation.feed(event('session.idle', {}));
    await until(`${startFresh}.checkVisibility() && !${startFresh}.disabled`);
    await typePrompt('Keep this draft from a healthy chat.');
    await execute(`(() => {
        const fetch = window.fetch;
        window.fetch = (...args) => {
            if (args[0] !== '/api/freestyle/restart') return fetch(...args);
            window.fetch = fetch;
            return Promise.resolve(Response.json({ error: 'Could not start fresh.' }, { status: 409 }));
        };
        window.confirm = () => true;
        ${startFresh}.click();
        delete window.confirm;
    })()`);
    await until(`document.querySelector('#chat-error').textContent.includes('Could not start fresh.')
        && document.querySelector('#chat-status').textContent === 'Idle' && !${startFresh}.disabled`);
    await execute(`window.confirm = () => true; ${startFresh}.click(); delete window.confirm`);
    await until(`${startFresh}.disabled && !document.querySelector('#chat-send').disabled
        && document.querySelector('#chat-input').value === 'Keep this draft from a healthy chat.'
        && !document.querySelector('#chat-log').textContent.trim()`);
    assert.equal(queue.at(-1), activeItem);
    assert.equal(activeItem.sessionId, undefined);
    assert.equal(conversation.turns.length, turnsBeforeRestart);

}

async function checkFreestyle(contents) {
    const baseline = queue.length;
    for (const scenario of [checkFreestyleLayout, checkFreestyleReopen, checkFreestyleRecovery, checkFreestyleSettings]) {
        try {
            await scenario(contents);
        } catch (error) {
            throw new Error(`${scenario.name} failed: ${error.message}`, { cause: error });
        } finally {
            queue.splice(baseline);
            rememberedWorkflows.clear();
            freestyleSessions.clear();
            freestyle = {};
        }
        await window.loadURL(live.url);
        await until(`document.querySelector('.workflow-graph .step.current')`);
    }
}

async function assertWorkflowLabelsClear(contents, wayfinder = true) {
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const graph = document.querySelector('.workflow-graph');
        const labels = [...graph.querySelectorAll('.graph-edge text')].map(node => {
            const rect = node.getBoundingClientRect();
            return { text: node.textContent, x: node.getAttribute('x'), y: node.getAttribute('y'),
                left: rect.left - 3, right: rect.right + 3, top: rect.top - 3, bottom: rect.bottom + 3 };
        });
        const cards = [...graph.querySelectorAll(':scope > .graph-node')].map(node => {
            const rect = node.getBoundingClientRect();
            return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        });
        const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        const collisions = [];
        for (const [index, label] of labels.entries()) {
            cards.forEach((card, cardIndex) => { if (overlaps(label, card)) collisions.push(label.text + ' / card ' + cardIndex); });
            labels.slice(index + 1).forEach((other, offset) => {
                if (overlaps(label, other)) collisions.push(label.text + ' (' + label.x + ',' + label.y + ') / ' + other.text + ' ('
                    + other.x + ',' + other.y + ')'
                    + ' [' + [label.left, label.top, label.right, label.bottom].join(',') + '] [' +
                    [other.left, other.top, other.right, other.bottom].join(',') + ']');
            });
            for (const path of graph.querySelectorAll('.graph-edge > path:not(.graph-transition-flow)')) {
                const matrix = path.getScreenCTM();
                const length = path.getTotalLength();
                for (let distance = 0; distance <= length; distance += 1) {
                    const point = path.getPointAtLength(distance).matrixTransform(matrix);
                    if (point.x > label.left && point.x < label.right && point.y > label.top && point.y < label.bottom) {
                        collisions.push(label.text + ' / arrow ' + path.parentElement.dataset.from + ' -> ' + path.parentElement.dataset.to);
                        break;
                    }
                }
            }
        }
        for (const [from, to] of ${JSON.stringify(wayfinder ? [['one', 'parallel'], ['parallel', 'one'], ['parallel', 'parallel']] : [])}) {
            const edge = graph.querySelector('.graph-edge[data-from="' + from + '"][data-to="' + to + '"]');
            const text = edge.querySelector('text');
            const path = edge.querySelector('path');
            const bounds = text.getBBox();
            let nearest = Infinity;
            for (let distance = 0; distance <= path.getTotalLength(); distance += 1) {
                const point = path.getPointAtLength(distance);
                nearest = Math.min(nearest, Math.hypot(
                    Math.max(bounds.x - point.x, 0, point.x - bounds.x - bounds.width),
                    Math.max(bounds.y - point.y, 0, point.y - bounds.y - bounds.height)));
            }
            if (nearest > 36) collisions.push(text.textContent + ' is ' + nearest.toFixed(1) + 'px from its arrow');
        }
        return collisions;
    })()`), [], 'Workflow arrow labels remain legible and close to their arrows');
}

async function checkWayfinderParallel(contents) {
    await assertWorkflowLabelsClear(contents);
    await contents.executeJavaScript(`document.querySelector('#active-content > .graph-viewport .step.current').click()`);
    await until(`document.querySelector('#chat-dialog').open && !document.querySelector('#chat-start').hidden`);
    assert.match(await contents.executeJavaScript(`document.querySelector('#chat-eyebrow').textContent`), /FIND A WAY \(EXPERIMENTAL\)/);
    await until(`!document.querySelector('#chat-send').disabled`);
    assert.equal(await contents.executeJavaScript(`Boolean(document.querySelector('#chat-wayfinder-human-inputs'))`), false);
    await contents.executeJavaScript(`document.querySelector('#chat-send').click()`);
    await until(`document.querySelector('#chat-start').hidden`);
    assert.equal(stepStarts[0].humanInputs, undefined);
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelectorAll('.ticket-session-button:not([hidden])').length === 2`);
    const transcriptEdges = await contents.executeJavaScript(`(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const intent = document.querySelector('#chat-intent');
        const subagents = document.querySelector('#chat-subagents');
        const dialog = document.querySelector('#chat-dialog');
        const finish = document.querySelector('#chat-finish-reveal');
        const pending = document.querySelector('#chat-pending-reveal');
        const wasHidden = intent.hidden;
        const subagentsWereHidden = subagents.hidden;
        const finishWasOpen = finish.getAttribute('data-open');
        const pendingWasOpen = pending.getAttribute('data-open');
        dialog.style.height = '800px';
        intent.hidden = false;
        const intentBackground = getComputedStyle(intent).backgroundColor;
        const graph = rect('#chat-tickets .ticket-graph-frame');
        const radius = selector => parseFloat(getComputedStyle(document.querySelector(selector)).borderTopLeftRadius);
        const top = graph.bottom - rect('#chat-log').top;
        const activity = rect('#chat-log').bottom - rect('#chat-activity').bottom;
        intent.hidden = subagents.hidden = true;
        finish.style.transition = 'none';
        finish.dataset.open = 'true';
        const bottom = rect('#chat-log').bottom - rect('#chat-finish').top;
        const coversGraphCorner = top >= radius('#chat-tickets .ticket-graph-frame') - 0.5;
        const coversFinishCorner = bottom >= radius('#chat-finish') - 0.5;
        finish.dataset.open = 'false';
        pending.style.transition = 'none';
        pending.dataset.open = 'true';
        const request = rect('#chat-log').bottom - rect('.chat-pending-frame').top;
        const coversRequestCorner = request >= radius('.chat-pending-frame') - 0.5;
        if (finishWasOpen === null) finish.removeAttribute('data-open');
        else finish.setAttribute('data-open', finishWasOpen);
        if (pendingWasOpen === null) pending.removeAttribute('data-open');
        else pending.setAttribute('data-open', pendingWasOpen);
        finish.style.removeProperty('transition');
        pending.style.removeProperty('transition');
        intent.hidden = wasHidden;
        subagents.hidden = subagentsWereHidden;
        dialog.style.removeProperty('height');
        return { top, activity, bottom, request, coversGraphCorner, coversFinishCorner, coversRequestCorner, intentBackground };
    })()`);
    assert.ok(transcriptEdges.coversGraphCorner, `The transcript reaches behind the graph corner: ${transcriptEdges.top}px`);
    assert.ok(transcriptEdges.activity > 0, 'The transcript extends behind the visible activity row');
    assert.equal(transcriptEdges.intentBackground, 'rgba(0, 0, 0, 0)', 'Analyzing does not cover the transcript with a background');
    assert.ok(transcriptEdges.coversFinishCorner, `The transcript reaches behind the finish panel corner: ${transcriptEdges.bottom}px`);
    assert.ok(transcriptEdges.coversRequestCorner, `The transcript reaches behind the pending requests panel corner: ${transcriptEdges.request}px`);
    const coveredTail = await contents.executeJavaScript(`(async () => {
        const log = document.querySelector('#chat-log');
        const composer = document.querySelector('#chat-composer');
        const overflow = document.createElement('div');
        overflow.style.flex = '0 0 1000px';
        const last = document.createElement('div');
        last.style.flex = 'none';
        last.textContent = 'Last visible message';
        const card = document.createElement('div');
        card.style.height = '160px';
        const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const scroll = log.scrollTop;
        log.append(overflow, last);
        const samples = [];
        for (const [name, panel] of [['pending', '#chat-pending-requests'], ['finish', '#chat-finish']]) {
            const reveal = document.querySelector('#chat-' + name + '-reveal');
            const wasOpen = reveal.getAttribute('data-open');
            reveal.style.transition = 'none';
            reveal.dataset.open = 'false';
            document.querySelector(panel).append(card);
            await frame();
            log.scrollTop = log.scrollHeight;
            reveal.style.transition = 'grid-template-rows 1s linear';
            await frame();
            for (const open of [true, false]) {
                reveal.dataset.open = String(open);
                reveal.getBoundingClientRect();
                const animation = reveal.getAnimations().find(item => item.transitionProperty === 'grid-template-rows');
                if (!animation) throw new Error(name + ' panel transition did not start');
                animation.pause();
                animation.currentTime = animation.effect.getTiming().duration / 2;
                await frame();
                for (const phase of ['midpoint', 'end']) {
                    if (phase === 'end') {
                        animation.finish();
                        await frame();
                    }
                    const footer = reveal.offsetHeight ? reveal : composer;
                    const visibleEnd = Math.min(footer.getBoundingClientRect().top, log.parentElement.getBoundingClientRect().bottom);
                    const rect = last.getBoundingClientRect();
                    samples.push({ name, open, phase, covered: rect.bottom - visibleEnd,
                        clippedAbove: log.getBoundingClientRect().top - rect.top });
                }
            }
            card.remove();
            if (wasOpen === null) reveal.removeAttribute('data-open');
            else reveal.setAttribute('data-open', wasOpen);
            reveal.style.removeProperty('transition');
        }
        overflow.remove();
        last.remove();
        log.scrollTop = scroll;
        return samples;
    })()`);
    assert.ok(coveredTail.every(({ covered, clippedAbove }) => covered <= 1 && clippedAbove <= 1),
        `Attached panels leave the last message visible during both transitions: ${JSON.stringify(coveredTail)}`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const panel = document.querySelector('#chat-tickets');
        const handle = panel.querySelector('.ticket-graph-resize');
        const frame = handle.parentElement;
        const viewport = panel.querySelector('.ticket-graph-viewport');
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
        const fits = viewport.clientHeight === viewport.firstElementChild.offsetHeight
            && frame.getBoundingClientRect().bottom - handle.getBoundingClientRect().bottom <= 1;
        const dialog = panel.closest('dialog');
        dialog.style.height = '120px';
        panel.style.setProperty('--tickets-resized-height', '100cqb');
        const capped = viewport.scrollHeight > viewport.clientHeight
            && Math.abs(panel.offsetHeight - dialog.clientHeight * .9) <= 1;
        dialog.style.removeProperty('height');
        panel.style.removeProperty('--tickets-resized-height');
        return fits && capped;
    })()`), 'The graph stops at its content height or 90% of the chat, whichever is smaller');
    assert.ok(await contents.executeJavaScript(`document.querySelector('.ticket-graph-node').textContent.includes('Decision agent: running')`));
    assert.match(await contents.executeJavaScript(`document.querySelectorAll('.ticket-session-button')[1].getAttribute('aria-label')`), /Choose preference/);
    assert.ok(await contents.executeJavaScript(`(() => {
        const node = document.querySelector('.ticket-graph-node:has(.ticket-session-button:not([hidden]))');
        const location = node.querySelector('small:last-of-type').getBoundingClientRect();
        const button = node.querySelector('.ticket-session-button').getBoundingClientRect();
        return location.right <= button.left;
    })()`), 'The agent status and chat button do not overlap');
    const zoom = contents.getZoomFactor();
    contents.setZoomFactor(2);
    await delay(100);
    assert.ok(await contents.executeJavaScript(`(() => {
        const node = document.querySelector('.ticket-graph-node:has(.ticket-session-button:not([hidden]))');
        const card = node.getBoundingClientRect();
        const status = node.querySelector('.ticket-state').getBoundingClientRect();
        const button = node.querySelector('.ticket-session-button').getBoundingClientRect();
        return status.bottom <= card.bottom && button.right <= card.right && button.bottom <= card.bottom;
    })()`), 'Decision status and chat remain inside their card at 200% zoom');
    contents.setZoomFactor(zoom);
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    work.project.tickets[0].status = 'resolved';
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('.ticket-graph-node').dataset.state === 'done'`);
    work.project.tickets[0].status = 'claimed';
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('.ticket-graph-node').dataset.state === 'active'`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('.ticket-graph-node').getAnimations().length <= 1`),
        'Rapid decision state changes do not accumulate card animations');
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'forced-colors', value: 'active' }]
    });
    assert.ok(await contents.executeJavaScript(`(() => {
        const status = document.querySelector('.ticket-graph-node .ticket-state[data-ticket-state="active"]');
        return matchMedia('(forced-colors: active)').matches && status.textContent.includes('Doing')
            && getComputedStyle(status.querySelector('svg')).animationName === 'none';
    })()`), 'Active decision status remains labelled and static with reduced motion and forced colors');
}

async function checkWayfinderSingle(contents) {
    const saved = structuredClone(work);
    Object.assign(work, {
        currentStepId: 'chart', status: 'ready', history: [], trackerFolder: null, project: null
    });
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('.workflow-graph .step.current[data-step-id="chart"]')`);
    await assertWorkflowLabelsClear(contents);
    for (const key of Object.keys(work)) delete work[key];
    Object.assign(work, saved);
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('.workflow-graph .step.current[data-step-id="one"]')`);
    await assertWorkflowLabelsClear(contents);
    await contents.executeJavaScript(`document.querySelector('#active-content > .graph-viewport .step.current').click()`);
    await until(`document.querySelector('#chat-dialog').open && !document.querySelector('#chat-start').hidden`);
    await until(`!document.querySelector('#chat-send').disabled`);
    assert.ok(await contents.executeJavaScript(`Array.from(document.querySelectorAll('.ticket-graph-node > small:last-of-type')).every(node => node.hidden && getComputedStyle(node).display === 'none')`),
        'Wayfinder tickets do not show empty worktree metadata');
    await contents.executeJavaScript(`window.wayfinderCard = document.querySelector('.ticket-graph-node')`);
    work.project.tickets[0].status = 'claimed';
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('.ticket-graph-node').dataset.state === 'active'`);
    assert.ok(await contents.executeJavaScript(`window.wayfinderCard === document.querySelector('.ticket-graph-node')`),
        'Status updates retain graph geometry');
    work.project.tickets[0].status = 'open';
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('.ticket-graph-node').dataset.state === 'ready'`);
    await contents.executeJavaScript(`document.querySelector('#chat-wayfinder-recovery').open = true;
        document.querySelector('#chat-wayfinder-inspect-recovery').click()`);
    await until(`!document.querySelector('#chat-wayfinder-clear-journal').hidden`);
    assert.match(await contents.executeJavaScript(`document.querySelector('#chat-wayfinder-recovery-result').textContent`), /original contents/);
    await contents.executeJavaScript(`window.confirm = () => true; document.querySelector('#chat-wayfinder-clear-journal').click()`);
    await until(`document.querySelector('#chat-wayfinder-recovery-result').textContent.includes('journal cleared')`);
    assert.equal(await contents.executeJavaScript(`Boolean(document.querySelector('#chat-wayfinder-human-inputs'))`), false);
    await contents.executeJavaScript(`(() => {
        const choice = document.querySelector('#chat-wayfinder-ticket-choice');
        choice.value = '.scratch/fixture/issues/02-human.md';
        choice.dispatchEvent(new Event('change'));
    })()`);
    await contents.executeJavaScript(`document.querySelector('#chat-send').click()`);
    await until(`document.querySelector('#chat-start').hidden`);
    assert.equal(stepStarts[0].ticketSource, '.scratch/fixture/issues/02-human.md');
    assert.equal(stepStarts[0].humanInputs, undefined);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await until(`!document.querySelector('#chat-dialog').open`);
    await contents.executeJavaScript(`document.querySelector('#active-content > .graph-viewport .step.current').click()`);
    await until(`document.querySelector('#chat-dialog').open && document.querySelector('#chat-start').hidden`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#chat-wayfinder-recovery').hidden`));
    await contents.executeJavaScript(`document.querySelector('#chat-wayfinder-recovery').open = true;
        document.querySelector('#chat-wayfinder-inspect-recovery').click()`);
    await until(`document.querySelector('#chat-wayfinder-recovery-result').textContent.includes('.scratch/fixture/map.md (before)')`);
}

async function checkWayfinderRouting(contents) {
    const routes = [
        ['one', 'one', 'Workbench has already selected and claimed one decision'],
        ['one', 'parallel', 'Workbench dispatches a separate session for each'],
        ['parallel', 'one', 'Workbench has already selected and claimed one decision'],
        ['parallel', 'parallel', 'Workbench dispatches a separate session for each']
    ];
    for (const [from, to, promptText] of routes) {
        Object.assign(work, {
            currentStepId: from,
            status: 'choosing',
            pendingOutcome: { confirmedAt: new Date(0).toISOString(), notes: `Confirmed ${from} decision run.` },
            history: [{ stepId: 'chart', nextStepId: from, confirmedAt: new Date(0).toISOString() }]
        });
        await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
        const candidate = `.workflow-graph .step.candidate[data-step-id="${to}"]`;
        await until(`document.querySelector(${JSON.stringify(candidate)})`);
        await assertWorkflowLabelsClear(contents);
        assert.ok(await contents.executeJavaScript(`!document.querySelector(${JSON.stringify(candidate)}).disabled`),
            `${from} exposes ${to} directly after a confirmed run`);
        await contents.executeJavaScript(`document.querySelector(${JSON.stringify(candidate)}).click()`);
        await until(`document.querySelector('#chat-dialog').open && !document.querySelector('#chat-start').hidden`);
        assert.ok(await contents.executeJavaScript(`document.querySelector('#chat-prompt').textContent.includes(${JSON.stringify(promptText)})`),
            `${from} -> ${to} opens the selected decision path without charting`);
        await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
        await until(`!document.querySelector('#chat-dialog').open`);
    }
}

app.whenReady().then(async () => {
    const check = { setup: checkSetup, dashboard: checkDashboard, roadmap: checkRoadmapPicker,
        freestyle: checkFreestyle, chat: checkChat, appearance: checkAppearance, links: checkLinkOpening, completion: checkCompletion,
        'wayfinder-parallel': checkWayfinderParallel, 'wayfinder-single': checkWayfinderSingle, 'wayfinder-routing': checkWayfinderRouting,
        'skill-recommendations': checkSkillRecommendations,
        'update-notifications': contents => checkUpdateNotifications(contents, { until, releaseNotifications, window, live, openedReleases }),
        'computer-use-download': contents => checkComputerUseDownload(contents, { until, acquisition }),
        'computer-use-release': contents => checkComputerUseRelease(contents, { until, acquisition }) }[journey];
    if (!check) throw new Error(`Unknown renderer journey: ${journey}`);
    if (journey === 'computer-use-download') {
        app.on('window-all-closed', () => {});
        const { privateKey, publicKey } = generateKeyPairSync('ed25519');
        for (const [desktopWindow, target] of [[true, 'win32-x64'], [false, 'darwin-arm64']]) {
            const directory = path.resolve('.scratch', `renderer-computer-use-${randomUUID()}`);
            const tuple = { target, sdkVersion: 'fixture-sdk', runtimeVersion: 'fixture-runtime', pluginVersion: 'fixture-plugin' };
            const bytes = Buffer.from(JSON.stringify({ kind: 'workbench-computer-use-fixture', ...tuple }));
            acquisition.retrievals = 0;
            acquisition.policy = undefined;
            computerUseFixture = { fixture: createComputerUseFixture({
                ...tuple, directory, pin: { ...tuple, publisherKey: publicKey,
                    sha256: createHash('sha256').update(bytes).digest('hex'), signature: sign(null, bytes, privateKey) },
                retrieve: async ({ signal }) => {
                    if (++acquisition.retrievals === 1) await delay(15_000, undefined, { signal });
                    if (acquisition.retrievals === 2) throw new Error('Fixture asset is missing.');
                    return bytes;
                }
            }) };
            try {
                await check(await openDashboard(desktopWindow));
            } finally {
                window?.destroy();
                await live?.close();
                window = live = undefined;
                await rm(directory, { recursive: true, force: true });
            }
        }
    } else if (journey === 'computer-use-release') {
        app.on('window-all-closed', () => {});
        for (const desktopWindow of [true, false]) {
            const directory = path.resolve('.scratch', `renderer-computer-use-release-${randomUUID()}`);
            acquisition.retrievals = 0;
            let enabled = false;
            computerUseReleaseFixture = { profileClient: async (_directory, use) => use({
                managedSettings: { resolve: async () => ({ account: 'fixture', resolved: { source: 'none', failClosed: false } }) },
                plugins: {
                    list: async () => ({ plugins: [{ name: 'computer-use', version: '0.1.102', source: 'builtin', enabled }] }),
                    enable: async () => { enabled = true; },
                    disable: async () => { enabled = false; }
                }
            }), release: {
                directory, target: 'win32-x64', sdkVersion: '1.0.34', runtimeVersion: '1.0.112',
                fixturePin: { sha256: createHash('sha256').update(releaseZip).digest('hex'), size: releaseZip.length },
                fetch: async url => {
                    assert.equal(url, releaseUrl);
                    acquisition.retrievals++;
                    return new Response(releaseZip);
                },
                signature: async () => validSigner
            } };
            try {
                await check(await openDashboard(desktopWindow));
            } finally {
                window?.destroy();
                await live?.close();
                window = live = undefined;
                await rm(directory, { recursive: true, force: true });
            }
        }
    } else if (['roadmap', 'update-notifications', 'freestyle', 'links', 'wayfinder-single', 'wayfinder-parallel'].includes(journey)) {
        app.on('window-all-closed', () => {});
        const surfaces = journey === 'roadmap' ? [true, false] : [false, true];
        const initialWork = structuredClone(work);
        for (const desktopWindow of surfaces) {
            if (journey === 'wayfinder-single' || journey === 'wayfinder-parallel') {
                for (const key of Object.keys(work)) delete work[key];
                Object.assign(work, structuredClone(initialWork));
                stepStarts.length = 0;
            }
            const contents = await openDashboard(desktopWindow);
            await until(`document.querySelector('.workflow-graph .step.current')`);
            await check(contents, desktopWindow);
            window.destroy();
            await live.close();
            window = live = undefined;
            openedReleases.length = 0;
            openedWebLinks.length = 0;
            if (journey === 'links') attached = false;
        }
    } else {
        const contents = await openDashboard();
        if (journey !== 'setup') await until(`document.querySelector('.workflow-graph .step.current')`);
        await check(contents);
        if (journey === 'dashboard') {
            app.on('window-all-closed', () => {});
            window.destroy();
            await live.close();
            window = live = undefined;
            const sideTab = await openDashboard(false);
            await until(`document.querySelector('.workflow-graph .step.current')`);
            await checkWorkflowPicker(sideTab);
        }
    }
    console.log(`Renderer journey passed: ${journey}`);
}).catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(async () => {
    firstHistoryPage.resolve();
    olderHistoryPage.resolve();
    chatSnapshot.resolve();
    chatCatalog.resolve();
    window?.destroy();
    await live?.close();
    app.exit(process.exitCode ?? 0);
});
