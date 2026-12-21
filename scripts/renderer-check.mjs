import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import { destroyRendererWindow, reportRendererFailure } from './renderer-diagnostics.mjs';
import { createDesktopUpdateNotifications } from '../src/desktop-update-notifications.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { createAgentHub, validateSettings } from '../src/agent-hub.mjs';
import { WorkbenchError } from '../src/errors.mjs';
import { serveWorkbench } from '../src/server.mjs';
import { workflowCatalog, workflows } from '../src/workflows.mjs';
import { createComputerUseFixture } from './fixtures/computer-use-acquisition.mjs';
import { releaseUrl, releaseZip, validSigner } from './fixtures/computer-use-release.mjs';
import { assertWorkflowLabelsClear, inputControls, rendererWaiter, resolveCssColor } from './renderer-journey-helpers.mjs';
import { checkDashboard, checkDashboardFit, checkHeaderSettings, checkWorkflowPicker, checkWorkflowQueueLayout } from './renderer-dashboard-journey.mjs';
import { checkChat } from './renderer-chat-journey.mjs';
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
const projectFixture = { projectWorkflows: [] };
let roadmapItems = [];
let roadmapRestriction = null;
let roadmapItemsGate;
const dashboardFixture = { createWorkCalls: 0, rejectAdapterSave: false };
let rejectRoadmapCreation = false;
let rejectRoadmapDashboardRevision = false;
const getState = async () => ({ revision: 1, items: queue,
    workflows: ['freestyle', 'dashboard', 'setup'].includes(journey) ? workflowCatalog : workflows, projectWorkflows: projectFixture.projectWorkflows, references: {}, artifact: 'fixture',
    ...(projectFixture.fixtureBranch !== undefined ? { currentBranch: projectFixture.fixtureBranch } : {}) });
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
const adapters = {};
let performanceSkillAvailable = true;
let skillInstalls = 0;
const rememberedWorkflows = new Map();
const workflowSelection = project => ({
    load: async () => rememberedWorkflows.get(project) ?? null,
    save: async workId => { rememberedWorkflows.set(project, workId); }
});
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
        dashboardFixture.dashboardRefreshStarted?.resolve();
        await dashboardFixture.dashboardRefreshGate?.promise;
        return getState();
    },
    async getRoadmapItems() {
        if (roadmapItemsGate) await roadmapItemsGate.promise;
        return roadmapItems;
    },
    async roadmapCreationRestriction() {
        return roadmapRestriction;
    },
    listProjectFiles: async () => ['docs/notes.txt'],
    async createWork(input) {
        dashboardFixture.createWorkCalls++;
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
            projectFixture.fixtureBranch = workflowBranch;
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
        chatFixture.publish(event('user.message', { content: completionPrompt, request: { kind: 'summary', label: 'Workflow summary request' } }));
        chatFixture.publish(event('assistant.message', { messageId: 'completion-progress', content: 'Checking the verified changes.' }));
        await completionGate.promise;
        projectFixture.fixtureBranch = 'workflow/fixture';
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
        projectFixture.fixtureBranch = 'main';
        return { merged: true };
    },
    ownsSession: async id => queue.some(item => item.sessionId === id || item.wayfinderParallelClaims?.some(claim => claim.sessionId === id)),
    async getProjectAttachment(file, { image } = {}) {
        if (image) {
            if (file === 'missing.png') throw new WorkbenchError('NOT_FOUND', 'File not found.');
            assert.ok(['artifacts/runs/desktop.png', 'C:/mock/ordered.png'].includes(file));
            return { mimeType: 'image/png', bytes: fixturePng };
        }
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
    event('user.message', { content: 'The user clicked "Shape the idea" in Workbench, which invoked the "grilling" skill.',
        request: { kind: 'step', title: 'Shape the idea', skill: 'grilling' } })
].concat(['one', 'two'].flatMap(toolCallId => [
    event('tool.execution_start', { toolCallId, toolName: 'view', title: 'Read path', summary: `${toolCallId}.md` }),
    event('tool.execution_complete', { toolCallId, success: true, result: 'Read completed' })
]));
rows.push(
    event('tool.execution_start', { toolCallId: 'search', toolName: 'powershell', title: 'Search files', summary: 'needle' }),
    event('tool.execution_complete', { toolCallId: 'search', success: true, result: 'One match' })
);
const shellStart = toolCallId => event('tool.execution_start',
    { toolCallId, toolName: 'powershell', title: 'Shell fixture command', summary: 'Get-Location' });
const shellRead = (toolCallId, shellCommandCallId) => event('tool.execution_start',
    { toolCallId, shellCommandCallId, toolName: 'read_powershell', title: 'Reading shell fixture output', summary: 'Get-Location' });
const toolDone = (toolCallId, data = {}) => event('tool.execution_complete',
    { toolCallId, success: true, result: toolCallId, ...data });
if (journey === 'chat') rows.push(
    shellStart('shell-a'), toolDone('shell-a', { shellCommand: true }),
    shellRead('read-a1', 'shell-a'), shellRead('read-a2', 'shell-a'), shellRead('read-a3', 'shell-a'),
    toolDone('read-a3'), toolDone('read-a2'), toolDone('read-a1'),
    shellStart('shell-b'), toolDone('shell-b', { shellCommand: true }),
    shellRead('read-b1', 'shell-b'), toolDone('read-b1'),
    shellRead('read-a4', 'shell-a'), toolDone('read-a4'),
    shellRead('read-b2', 'shell-b'), toolDone('read-b2'),
    shellRead('read-b3', 'shell-b'), toolDone('read-b3', { success: false, error: 'read-b3 failed' })
);
if (journey === 'chat') {
    const lookup = (toolCallId, toolName, title) => event('tool.execution_start', { toolCallId, toolName, title, summary: toolCallId });
    rows.push(
        lookup('web-one', 'web_fetch', 'Fetching web content'), toolDone('web-one'),
        lookup('web-two', 'web_fetch', 'Fetching web content'), toolDone('web-two'),
        lookup('late-shell', 'powershell', 'Late permission command'), toolDone('late-shell', { shellCommand: true }),
        shellRead('late-shell-read', 'late-shell'), toolDone('late-shell-read'),
        event('permission.requested', { requestId: 'late-shell-access', toolCallId: 'late-shell-read',
            kind: 'shell', title: 'Read shell output permission' }),
        event('permission.completed', { requestId: 'late-shell-access', result: 'approve-once' }),
        lookup('lookup-search', 'rg', 'Searching files'), lookup('lookup-view', 'view', 'Viewing file'),
        toolDone('lookup-view'), toolDone('lookup-search'),
        lookup('lookup-glob', 'glob', 'Finding files'), toolDone('lookup-glob'),
        lookup('lookup-failed', 'view', 'Viewing file'), toolDone('lookup-failed', { success: false }),
        lookup('lookup-after', 'view', 'Viewing file'), toolDone('lookup-after')
    );
}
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
    event('tool.execution_complete', { toolCallId: 'shell', success: true, result: 'Tests passed',
        ...(journey === 'chat' && { shellCommand: true }) }),
    ...(journey === 'chat' ? [shellRead('read-permitted-shell', 'shell'), toolDone('read-permitted-shell')] : []),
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
const chatFixture = {
    attached: false, snapshotPending: [], sessionStatus: 'stopped', chatDesktopUse: false,
    pricingRequests: 0, checkHistoryPaging: false
};
let live;
let window;
let releaseNotifications;
const openedReleases = [];
let savedChatDesktopUse = null;
const desktopUseState = () => ({ enabled: chatFixture.chatDesktopUse, saved: savedChatDesktopUse });
const changeChatDesktopUse = enabled => {
    chatFixture.chatDesktopUse = savedChatDesktopUse = enabled;
    return { desktopUse: desktopUseState(), settings: { mode: 'interactive', model: 'large', permissionMode: 'assisted' } };
};
const chatImageFixture = Promise.withResolvers();
const sent = [];
const responses = [];
const resumeAck = Promise.withResolvers();
const chatCatalog = Promise.withResolvers();
const chatSnapshot = Promise.withResolvers();
const firstHistoryPage = Promise.withResolvers();
const olderHistoryPage = Promise.withResolvers();
const historyRequests = [];
const fixturePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDb0AAAAASUVORK5CYII=', 'base64');
const hub = {
    busyCount: () => 0,
    async readChatMedia(sessionId, id) {
        assert.equal(sessionId, work.sessionId);
        if (id === 'image-fixture') {
            await chatImageFixture.promise;
            return {
                mimeType: 'image/png',
                bytes: fixturePng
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
            chatFixture.pricingRequests++;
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
        const message = event('user.message', { content: input.prompt, clientTurnId: input.clientTurnId,
            ...(input.resume ? { request: { kind: 'resume' } } : {}) });
        const resumed = event('assistant.turn_start', { resumed: true });
        rows.push(message, resumed);
        chatFixture.sessionStatus = 'busy';
        chatFixture.publish(resumed);
        chatFixture.publish(message);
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
        chatFixture.publish = write;
        if (chatFixture.checkHistoryPaging) {
            assert.equal(paged, true);
            write(event('workbench.snapshot', { events: rows, pending: [], status: 'idle', before: 'older-fixture' }));
            return () => {};
        }
        if (!chatFixture.attached && journey === 'chat') {
            write(event('workbench.history', { events: [
                event('assistant.message', { messageId: 'provisional', content: 'Provisional fixture history' })
            ] }));
            await chatSnapshot.promise;
        }
        const replayCount = chatFixture.attached || journey === 'completion' ? rows.length : journey === 'chat' ? 1 : 0;
        write(event('workbench.snapshot', { events: rows.slice(0, replayCount), pending: chatFixture.snapshotPending, status: chatFixture.sessionStatus,
            ...(journey === 'chat' ? { desktopUse: desktopUseState(), settings: { mode: 'interactive', model: 'large' } } : {}) }));
        if (!chatFixture.attached && journey !== 'completion') {
            rows.slice(replayCount).forEach(write);
            write(event('permission.requested', {
                requestId: 'delegated', title: 'Update file', delegated: true, canOfferSessionApproval: true,
                detail: '--- a/docs/example.md\n+++ b/docs/example.md\n@@ -1 +1 @@\n-Status: ready\n+Status: done\n First context line\n Second context line\n Third context line'
            }));
        }
        chatFixture.attached = true;
        return () => {};
    }
};

async function until(expression, attempts = 100, snapshot) {
    return rendererWaiter(window.webContents, { attempts, interval: 30 })(expression, attempts, snapshot);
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
                if (dashboardFixture.adapterReloadGate && dashboardFixture.adapterReloadGate.skip-- === 0) {
                    const { started, release } = dashboardFixture.adapterReloadGate;
                    dashboardFixture.adapterReloadGate = undefined;
                    started.resolve();
                    await release.promise;
                }
                return { ...adapters };
            },
            set: async (key, enabled) => {
                if (dashboardFixture.adapterSaveGate) {
                    const gate = dashboardFixture.adapterSaveGate;
                    dashboardFixture.adapterSaveGate = undefined;
                    await gate.promise;
                }
                if (dashboardFixture.rejectAdapterSave) {
                    dashboardFixture.rejectAdapterSave = false;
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
    const chatContentSize = journey === 'chat' && !process.env.WORKBENCH_CHAT_STREAM_PROBE ? [728, 678] : null;
    window = new BrowserWindow({ show: false, width: journey === 'freestyle' ? 1000 : 750, height: 760,
        ...(chatContentSize && { width: chatContentSize[0], height: chatContentSize[1], useContentSize: true }),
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
    if (chatContentSize) {
        assert.deepEqual(window.getContentSize(), chatContentSize, 'Chat starts with the same content size locally and in CI');
    }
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
    if (journey === 'setup') await checkHeaderSettings(contents, false, false, { until, dashboardFixture });
    await contents.executeJavaScript(`document.querySelector('#welcome-projects button').click()`);
    return contents;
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
    await until(`document.querySelector('.workflow-graph .step.current')`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#new-work-button').disabled
        && !document.querySelector('#workflow-button').disabled && !document.querySelector('#chat-dialog').open`),
    'Finishing setup restores the normal dashboard and unlocks workflow creation');
    await checkWorkflowPicker(contents, { until, dashboardFixture });
}

async function checkRoadmapFold(contents) {
    assert.equal(await contents.executeJavaScript(`document.querySelector('#roadmap-browser').open`), false,
        'The roadmap section starts folded');
    await contents.executeJavaScript(`document.documentElement.dataset.motionPreference = 'reduce';
        document.querySelector('#roadmap-browser summary').click()`);
    await until(`getComputedStyle(document.querySelector('#roadmap-browser'), '::details-content').contentVisibility === 'visible'`);
    await contents.executeJavaScript(`document.querySelector('#roadmap-browser summary').click()`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#roadmap-browser').open`), false,
        'The roadmap section can fold');
    await until(`(() => {
        const roadmap = document.querySelector('#roadmap-browser');
        return roadmap.getBoundingClientRect().height <= roadmap.querySelector('summary').getBoundingClientRect().height + 1;
    })()`, 400);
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
    const creates = dashboardFixture.createWorkCalls;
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
    const reopened = Promise.withResolvers();
    roadmapItemsGate = reopened;
    try {
        await contents.executeJavaScript(`new Promise(resolve => {
            const dialog = document.querySelector('#new-work-dialog');
            dialog.addEventListener('close', () => resolve(), { once: true });
            document.querySelector('#new-work-close').click();
            document.querySelector('#new-work-button').click();
        })`);
    } finally {
        reopened.resolve();
        roadmapItemsGate = undefined;
    }
    await until(`document.querySelector('#new-work-dialog').matches(':modal')
        && document.querySelector('#roadmap-status').textContent.includes('detached')
        && document.querySelectorAll('#roadmap-items .roadmap-item').length === 2`);
    await checkRoadmapFold(contents);
    await checkRoadmapScrollFades(contents);
    const previewPanel = `document.querySelector('.roadmap-preview-panel')`;
    await until(`${previewPanel}.checkVisibility()`);
    const items = roadmapItems;
    roadmapItems = [];
    await contents.executeJavaScript(`document.querySelector('#roadmap-refresh').click()`);
    await until(`${previewPanel}.hidden && !${previewPanel}.checkVisibility()`);
    roadmapItems = items;
    await contents.executeJavaScript(`document.querySelector('#roadmap-refresh').click()`);
    await until(`${previewPanel}.checkVisibility()`);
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
    assert.equal(dashboardFixture.createWorkCalls, creates, 'Browsing and cancelling do not create a work item');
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
    assert.equal(dashboardFixture.createWorkCalls, creates);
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
    assert.equal(dashboardFixture.createWorkCalls, creates + 2, 'The guided-only selection is rejected before the create request');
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
    assert.equal(dashboardFixture.createWorkCalls, creates + 3);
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
    chatFixture.attached = true;
    chatFixture.sessionStatus = 'busy';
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
    await contents.executeJavaScript(`${replyLink('Unknown')}.click()`);
    await until(`document.querySelector('#link-error-dialog').matches(':modal')
        && document.querySelector('#link-error-title').textContent === 'Link format not supported'`);
    await until(`(() => {
        const dialog = document.querySelector('#link-error-dialog');
        const body = document.querySelector('#link-error-scroll');
        return body.scrollHeight > body.clientHeight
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
        && document.querySelector('#link-error-title').textContent === 'Link format not supported'
        && document.querySelector('#link-issue-preview').checkVisibility()
        && document.querySelector('#link-open-issue').checkVisibility()`);
    await escape();
    await until(`!document.querySelector('#link-error-dialog').open && document.activeElement.id === 'ticket-title'`);
    for (const dismiss of [
        () => contents.executeJavaScript(`document.querySelector('#link-error-close').click()`),
        () => clickAt(2, 2)
    ]) {
        await window.loadURL(new URL('/ticket.html#file=README.md&line=4&endLine=2', live.url).href);
        await until(`document.querySelector('#link-error-dialog').matches(':modal')`);
        await dismiss();
        await until(`!document.querySelector('#link-error-dialog').open && document.activeElement.id === 'ticket-title'`);
    }
    await contents.executeJavaScript(`document.querySelector('#document-back').click()`);
    await until(`location.pathname === '/' && !document.querySelector('#dashboard').hidden`);
    await window.loadURL(new URL('/ticket.html#file=..%2FREADME.md', live.url).href);
    await until(`document.querySelector('#ticket-title').textContent === 'Link blocked'
        && !document.querySelector('#document-error').hidden && !document.querySelector('#link-error-dialog').open`);
}

async function checkCompletion(contents) {
    const { clickAt, escape } = inputControls(contents);
    const transitionArrows = () => contents.executeJavaScript(`Array.from(
        document.querySelectorAll('#active .graph-edge:has(> .graph-transition-flow)'), edge =>
            [edge.dataset.from, edge.dataset.to, edge.classList.contains('taken')])`);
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
    assert.deepEqual(await transitionArrows(), [['spec', 'tickets', true]],
        'The confirmed arrow leads into an unstarted step even when that step branches');
    branchingStep.status = 'awaiting-confirmation';
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`!document.querySelector('#refresh').matches('[aria-busy="true"]')`);
    assert.deepEqual(await transitionArrows(), [], 'An ongoing step does not highlight a next path');
    await contents.executeJavaScript(`document.querySelector('[data-work-id="false-0"] .item-select').click()`);
    const readyBackground = await contents.executeJavaScript(`getComputedStyle(document.querySelector('.step.current')).backgroundColor`);
    assert.deepEqual(await transitionArrows(), [['tickets', 'implement-spec', true]],
        'The arrow into the unstarted step is highlighted even when it has only one outgoing path');
    await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
    const motionSwitch = `document.querySelector('#settings-menu:popover-open #settings-motion:not([hidden]) input[role="switch"]')`;
    await until(`${motionSwitch}?.checked === false`);
    const toggleMotion = () => contents.executeJavaScript(`${motionSwitch}.click()`);
    const motionAllowed = () => contents.executeJavaScript(`import('/motion.mjs').then(module => module.motionAllowed())`);
    await toggleMotion();
    await until(`document.documentElement.dataset.motionPreference === 'reduce' && !${motionSwitch}.disabled && ${motionSwitch}.checked`);
    assert.equal(await contents.executeJavaScript(`getComputedStyle(document.querySelector('.graph-transition-flow')).animationName`),
        'none', 'The app preference turns off CSS animation even if the system allows motion');
    assert.equal(await motionAllowed(), false, 'The same preference reduces JavaScript motion');
    assert.match(await (await fetch(live.url)).text(), /<html\b[^>]*data-motion-preference="reduce"/,
        'A new page gets the saved preference before rendering');
    await toggleMotion();
    await until(`document.documentElement.dataset.motionPreference === 'system' && !${motionSwitch}.disabled && !${motionSwitch}.checked`);
    await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
    await reducedMotion('reduce');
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
    assert.deepEqual(await transitionArrows(), [['review', '$complete', false], ['review', 'fix', true]]);
    await contents.executeJavaScript(`document.querySelector('button.graph-end').click()`);
    const completionDialog = '#complete-workflow-dialog';
    await until(`document.querySelector('${completionDialog}').open`);
    const zoom = contents.getZoomFactor();
    const setViewport = async (width, height) => {
        await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
            width, height, deviceScaleFactor: 0, mobile: false
        });
        await until(`Math.abs(innerWidth - ${width / zoom}) <= 1 && Math.abs(innerHeight - ${height / zoom}) <= 1`,
            undefined, () => contents.executeJavaScript(`({ width: innerWidth, height: innerHeight })`));
    };
    try {
        await setViewport(460, 350);
        await until(`(() => {
            const dialog = document.querySelector('${completionDialog}');
            const body = dialog.querySelector('.surface-scroll-body');
            const actions = dialog.querySelector('.dialog-actions');
            const filler = document.createElement('div');
            filler.style.cssText = 'flex: none; block-size: 800px';
            body.append(filler);
            const before = actions.getBoundingClientRect();
            body.scrollTop = body.scrollHeight;
            const after = actions.getBoundingClientRect();
            const passed = body.scrollTop > 0 && before.top === after.top && after.bottom <= innerHeight;
            filler.remove();
            return passed;
        })()`);
    } finally {
        await contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    }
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
    try {
        await setViewport(460, 656);
        const confirmationSize = await contents.executeJavaScript(`(() => {
            const dialog = document.querySelector('${completionDialog}');
            const body = dialog.querySelector('.surface-scroll-body');
            const actions = dialog.querySelector('.dialog-actions');
            const last = [...body.children].findLast(child => child.checkVisibility());
            const contentBottom = last.getBoundingClientRect().bottom + body.scrollTop
                + parseFloat(getComputedStyle(last).marginBlockEnd);
            const bounds = dialog.getBoundingClientRect();
            return {
                top: bounds.top,
                bottom: bounds.bottom,
                height: bounds.height,
                viewportHeight: innerHeight,
                bodyOverflow: body.scrollHeight - body.clientHeight,
                spaceBelowContent: body.getBoundingClientRect().bottom - contentBottom,
                spaceBelowActions: bounds.bottom - actions.getBoundingClientRect().bottom
            };
        })()`);
        assert.ok(confirmationSize.top >= 0 && confirmationSize.bottom <= confirmationSize.viewportHeight
            && confirmationSize.bodyOverflow <= 1
            && Math.abs(confirmationSize.spaceBelowContent) <= 2
            && confirmationSize.spaceBelowActions >= 0 && confirmationSize.spaceBelowActions <= 2,
        `Completion confirmation fits its content: ${JSON.stringify(confirmationSize)}`);
    } finally {
        await contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    }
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
    await contents.executeJavaScript(`document.querySelector('button.graph-end').click()`);
    await until(`document.activeElement.id === 'finish-and-deliver'`);
    await contents.executeJavaScript(`document.querySelector('#finish-and-deliver').click()`);
    await until(`document.querySelector('${completionDialog} .completion-progress').checkVisibility()`);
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
        chatFixture.publish(event('tool.execution_start', { toolCallId, toolName: 'view', title: 'Completion burst' }));
        chatFixture.publish(event('tool.execution_complete', { toolCallId, success: true, result: 'Completion burst result' }));
    }
    chatFixture.publish(event('assistant.message', { messageId: 'completion-boundary', content: 'Completion burst boundary' }));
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
        chatFixture.publish(event('assistant.message_delta', { messageId: 'completion-stream', delta: 'Completion stream **first**' }));
        chatFixture.publish(event('assistant.reasoning_delta', { reasoningId: 'completion-reasoning', delta: 'Completion reasoning\n\n**body**' }));
        await until(`${completionReply} && ${completionReasoning}`);
        assert.equal(await contents.executeJavaScript(`${completionReply}.querySelector('strong')`), null,
            'Completion reply chunks wait for a frame');
        await contents.executeJavaScript('window.runCompletionFrame()');
        assert.equal(await contents.executeJavaScript(`${completionReply}.querySelector('strong')?.textContent`), 'first');
        assert.equal(await contents.executeJavaScript(`${completionReasoning}.lastElementChild.childElementCount`), 0,
            'Completion reasoning defers its collapsed body');
        await contents.executeJavaScript(`${completionReasoning}.open = true`);
        await until(`${completionReasoning}.lastElementChild.querySelector('strong')?.textContent === 'body'`);
        chatFixture.publish(event('assistant.message_delta', { messageId: 'completion-stream', delta: ' stale' }));
        await until(`${completionReply}.dataset.text.endsWith('stale')`);
        chatFixture.publish(event('assistant.message', { messageId: 'completion-stream', content: 'Completion stream **final**' }));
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
        return [panel.querySelector('li strong')?.textContent,
            document.querySelector('${completionDialog}').open];
    })()`), ['Verified', true]);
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
                return style.transform;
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
    projectFixture.fixtureBranch = null;
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('#project-branch:not([hidden]) #project-branch-name')?.textContent === 'Detached HEAD or Git unavailable'`);
    const reopenCompletion = async () => {
        const completed = queue.find(item => item.id === 'false-2');
        Object.assign(completed, { currentStepId: 'review', status: 'choosing', completionSummary: undefined });
        projectFixture.fixtureBranch = 'workflow/fixture';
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
    assert.equal(projectFixture.fixtureBranch, 'workflow/fixture');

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
            assert.ok(await contents.executeJavaScript(`(() => {
                const banner = document.querySelector('#error');
                const message = document.querySelector('#error-message');
                const close = document.querySelector('#error-close');
                const atRight = close.getBoundingClientRect().left > message.getBoundingClientRect().left
                    && banner.getBoundingClientRect().right - close.getBoundingClientRect().right < 20;
                close.focus();
                close.click();
                return atRight && banner.hidden && !banner.checkVisibility()
                    && document.activeElement.id === 'refresh';
            })()`), 'The right-aligned close button dismisses the dashboard error and restores focus');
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
    const { execute, send, typePrompt, submit } = freestyleControls(contents);
    const { pressKey, escape } = inputControls(contents);
    const input = `document.querySelector('#chat-input')`;
    const mirror = `document.querySelector('#chat-skill-highlight')`;
    const start = () => execute(`${input}.setSelectionRange(0, 0)`);
    const end = () => execute(`${input}.setSelectionRange(${input}.value.length, ${input}.value.length)`);
    const up = (alt = false) => pressKey('ArrowUp', 38, alt ? 1 : 0);
    const down = (alt = false) => pressKey('ArrowDown', 40, alt ? 1 : 0);
    async function checkRecallLayout() {
        const draft = '/fixture-skill ' + 'wrapped text '.repeat(120) + '\nlast line';
        await typePrompt(draft);
        await until(`!${mirror}.hidden`);
        const height = await execute(`${input}.offsetHeight`);
        await up();
        assert.equal(await execute(`${input}.value`), draft, 'Up inside a wrapped draft moves the caret');
        await start();
        await up(true);
        assert.deepEqual(await execute(`[${input}.value, ${input}.selectionStart]`), ['List the docs.', 0]);
        await end();
        await down(true);
        assert.equal(await execute(`${input}.value`), draft);
        await until(`${input}.selectionStart === ${draft.length} && ${input}.scrollTop > 0
            && ${mirror}.scrollTop === ${input}.scrollTop && ${input}.offsetHeight === ${height}
            && document.activeElement === ${input} && !document.querySelector('#chat-skill-menu:popover-open')`);
        await typePrompt('');
    }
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
    await execute(`${input}.focus()`);
    await up();
    assert.equal(await execute(`${input}.value`), 'List the docs.');
    await down();
    assert.equal(await execute(`${input}.value`), 'List the docs.', 'Down inside text keeps native navigation');
    await execute(`${input}.setSelectionRange(0, 2)`);
    await up();
    assert.equal(await execute(`${input}.value`), 'List the docs.', 'Selection is not replaced');
    await execute(`${input}.setSelectionRange(0, 0); ${input}.dispatchEvent(new CompositionEvent('compositionstart'))`);
    await up();
    assert.equal(await execute(`${input}.value`), 'List the docs.', 'IME composition keeps its arrow keys');
    await execute(`${input}.dispatchEvent(new CompositionEvent('compositionend'))`);
    await typePrompt('List the docs and tests.');
    freestyle.rejectPermission = true;
    await submit();
    await until(`document.querySelector('#chat-error').textContent.includes('Copilot did not apply') && !${input}.disabled`);
    assert.equal(await execute(`${input}.value`), 'List the docs and tests.');
    await down();
    assert.equal(await execute(`${input}.value`), '', 'Failed submission preserves the original draft slot');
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
    await until(`!document.querySelector('#chat-input').disabled && !document.querySelector('#chat-input').readOnly`);
    await execute(`${input}.focus()`);
    await typePrompt('/fixture-skill');
    await until(`${skillOption}?.textContent.includes('/fixture-skill')`);
    await start();
    await up();
    assert.equal(await execute(`${input}.value`), '/fixture-skill', 'Autocomplete owns the arrows');
    await escape();
    await checkRecallLayout();
    assert.equal(freestyleTurns().length, 2);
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
    await execute(`${input}.focus()`);
    await checkRecallLayout();
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'forced-colors', value: 'active' }, { name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    await typePrompt('/fixture-skill with context');
    await start();
    await up();
    await end();
    await down();
    assert.ok(await execute(`${input}.value === '/fixture-skill with context' && !${mirror}.checkVisibility()
        && getComputedStyle(${input}).color !== 'rgba(0, 0, 0, 0)'`), 'Forced colors shows native text without a mirror');
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    await typePrompt('');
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
    await execute(`document.querySelector('#chat-input').focus(); document.querySelector('#chat-input').setSelectionRange(0, 0)`);
    await inputControls(contents).pressKey('ArrowUp', 38);
    assert.equal(await execute(`document.querySelector('#chat-input').value`), 'Start a different Freestyle conversation.');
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
        const intentParent = intent.parentNode;
        const intentNext = intent.nextSibling;
        const finishWasOpen = finish.getAttribute('data-open');
        const pendingWasOpen = pending.getAttribute('data-open');
        dialog.style.height = '800px';
        intent.hidden = false;
        const intentBackground = getComputedStyle(intent).backgroundColor;
        const delegatedSummary = subagents.querySelector('summary');
        subagents.hidden = false;
        document.querySelector('#chat-delegated-count').before(intent);
        const delegatedBackground = getComputedStyle(delegatedSummary).backgroundColor;
        intentParent.insertBefore(intent, intentNext);
        subagents.hidden = subagentsWereHidden;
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
        return { top, activity, bottom, request, coversGraphCorner, coversFinishCorner, coversRequestCorner,
            intentBackground, delegatedBackground };
    })()`);
    assert.ok(transcriptEdges.coversGraphCorner, `The transcript reaches behind the graph corner: ${transcriptEdges.top}px`);
    assert.ok(transcriptEdges.activity > 0, 'The transcript extends behind the visible activity row');
    assert.equal(transcriptEdges.intentBackground, 'rgba(0, 0, 0, 0)', 'Analyzing does not cover the transcript with a background');
    assert.equal(transcriptEdges.delegatedBackground, 'rgba(0, 0, 0, 0)', 'Analyzing stays transparent inside the delegated tasks summary');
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
    work.project.tickets[0].status = 'resolved';
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('.ticket-graph-node').dataset.state === 'done'`);
    work.project.tickets[0].status = 'claimed';
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('.ticket-graph-node').dataset.state === 'active'`);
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
    const check = { setup: checkSetup, roadmap: checkRoadmapPicker,
        dashboard: contents => checkDashboard(contents, { until, dashboardFixture, window, live, work, queue, board, hub, workflowSelection }),
        freestyle: checkFreestyle, appearance: checkAppearance, links: checkLinkOpening, completion: checkCompletion,
        chat: contents => checkChat(contents, { until, window, chatFixture, projectFixture, event, rows, sent, responses, resumeAck,
            chatImageFixture, chatCatalog, chatSnapshot, firstHistoryPage, olderHistoryPage, historyRequests, work, queue, stepStarts }),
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
                destroyRendererWindow(window);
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
                destroyRendererWindow(window);
                await live?.close();
                window = live = undefined;
                await rm(directory, { recursive: true, force: true });
            }
        }
    } else if (['roadmap', 'update-notifications', 'freestyle', 'links', 'wayfinder-single', 'wayfinder-parallel'].includes(journey)
        || (journey === 'chat' && process.env.WORKBENCH_CHAT_STREAM_PROBE === 'summary-layout')) {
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
            destroyRendererWindow(window);
            await live.close();
            window = live = undefined;
            openedReleases.length = 0;
            openedWebLinks.length = 0;
            if (journey === 'links') chatFixture.attached = false;
        }
    } else {
        const contents = await openDashboard(journey === 'dashboard'
            || (journey === 'chat' && process.env.WORKBENCH_CHAT_STREAM_PROBE === 'scroll'));
        if (journey !== 'setup') await until(`document.querySelector('.workflow-graph .step.current')`);
        await check(contents);
        if (journey === 'dashboard') {
            app.on('window-all-closed', () => {});
            destroyRendererWindow(window);
            await live.close();
            window = live = undefined;
            const sideTab = await openDashboard(false);
            await until(`document.querySelector('.workflow-graph .step.current')`);
            await checkWorkflowPicker(sideTab, { until, dashboardFixture });
            sideTab.setZoomFactor(1);
            window.setContentSize(560, 900);
            await until(`matchMedia('(max-width: 700px)').matches && innerHeight >= 800`);
            await checkWorkflowQueueLayout(sideTab);
        }
    }
    console.log(`Renderer journey passed: ${journey}`);
}).catch(reportRendererFailure).finally(async () => {
    firstHistoryPage.resolve();
    olderHistoryPage.resolve();
    chatSnapshot.resolve();
    chatCatalog.resolve();
    destroyRendererWindow(window);
    await live?.close();
    app.exit(process.exitCode ?? 0);
});
