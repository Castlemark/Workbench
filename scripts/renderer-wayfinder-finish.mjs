import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { app, BrowserWindow } from 'electron';
import { destroyRendererWindow, reportRendererFailure } from './renderer-diagnostics.mjs';
import { createWorkbench } from '../src/store.mjs';
import { WorkbenchError } from '../src/errors.mjs';
import { createAgentHub } from '../src/agent-hub.mjs';
import { serveWorkbench } from '../src/server.mjs';
import { createWayfinderSessions } from './fixtures/wayfinder-session.mjs';

async function run(desktopWindow, mode) {
    const root = path.resolve('.scratch', `renderer-wayfinder-finish-${randomUUID()}`);
    const folder = path.join(root, '.scratch', 'route');
    const { client, sessions } = createWayfinderSessions(['wayfinder']);
    let board, hub, server, window;
    let proposals = 0;
    try {
        await mkdir(path.join(folder, 'issues'), { recursive: true });
        const git = (...args) => promisify(execFile)('git', args, { cwd: root });
        await git('init', '-q', '-b', 'main');
        await git('config', 'user.name', 'Test');
        await git('config', 'user.email', 'test@example.com');
        await git('commit', '-q', '--allow-empty', '-m', 'Initial');
        await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Destination\nDecide.\n\n## Notes\n\n## Decisions so far\n\n## Fog\n<!-- none -->\n\n## Out of scope\nDelivery.\n');
        await writeFile(path.join(folder, 'issues', '001-first.md'), '# First\nType: task\nStatus: open\nBlocked by: None\n');
        if (mode === 'parallel') await writeFile(path.join(folder, 'issues', '02-second.md'), '# Second\nType: task\nStatus: open\nBlocked by: None\n');
        await mkdir(path.join(folder, 'findings'));
        await writeFile(path.join(folder, 'findings', 'evidence source.md'), '# Verified local research\nEvidence from the fixture.\n');
        await writeFile(path.join(folder, 'issues', '007-evidence.md'), '# Evidence\nType: research\nStatus: resolved\nBlocked by: None\n\n## Answer\n[Evidence](../findings/evidence%20source.md)\n');
        if (mode === 'parallel') {
            await git('add', '--', '.scratch');
            await git('commit', '-qm', 'Add tracker');
        }
        hub = createAgentHub({ repo: root, createClient: async () => client,
            submitWayfinderResult: (id, args) => board.submitWayfinderResult(id, args) });
        board = createWorkbench(path.join(root, 'state.json'), input => hub.start(input), {
            projectRoot: root, release: id => hub.release(id),
            watchWayfinderSession: (id, listener) => hub.subscribe(id, listener),
            manageWorkflowBranches: mode === 'parallel', loadDeliveryMode: async () => 'merge',
            proposeRoadmap: async () => {
                if (mode === 'one' && proposals++ === 0) throw new WorkbenchError('INVALID_INPUT', 'Proposal unavailable');
                return '## Proposed migration\nAgent context.';
            }
        });
        await board.initialize();
        let state = await board.createWork({ revision: (await board.getState()).revision,
            workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
        const workId = state.createdId;
        const input = stepId => ({ revision: state.revision, workId, stepId });
        state = await board.startStep({ ...input('chart'), ...(mode === 'parallel' ? { workflowBranch: 'wayfinder-route' } : {}) });
        state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/route' });
        state = await board.choosePath({ ...input('chart'), nextStepId: mode });
        state = await board.startStep(input(mode));
        const work = state.items.find(item => item.id === workId);
        const claims = mode === 'one' ? [work.wayfinderClaim] : work.wayfinderParallelClaims;
        for (const claim of claims) {
            const session = sessions.get(claim.sessionId);
            const tool = session.config.tools.find(item => item.name === 'workbench_wayfinder_result');
            await tool.handler({ ticketSource: claim.source, answer: 'Confirmed decision.' }, { sessionId: claim.sessionId });
            if (mode === 'parallel') session.emit('session.idle', {});
        }
        if (mode === 'parallel') {
            for (let attempt = 0; attempt < 100; attempt++) {
                state = await board.getState();
                if (state.items.find(item => item.id === workId).wayfinderParallelClaims.every(claim => claim.status === 'completed')) break;
                await delay(20);
            }
        }
        state = await board.getState();
        state = await board.completeStep({ ...input(mode), confirmed: true, notes: 'Reviewed.', ...(mode === 'one' ? { humanInput: 'Confirmed.' } : {}) });
        assert.equal(state.items.find(item => item.id === workId).currentStepId, mode);
        server = await serveWorkbench(board, error => { throw error; }, hub, undefined,
            { desktopWindow, checkSetup: async () => ({ ready: true, authenticated: true, missingSkills: [] }) });
        window = new BrowserWindow({ show: false, width: 1200, height: 900, webPreferences: { backgroundThrottling: false } });
        const contents = window.webContents;
        const until = async expression => {
            for (let attempt = 0; attempt < 150; attempt++) {
                if (await contents.executeJavaScript(`Boolean(${expression})`)) return;
                await delay(50);
            }
            throw new Error(`Renderer condition failed: ${expression}`);
        };
        await window.loadURL(server.url);
        await until(`document.querySelector('[data-work-id="${workId}"] .item-select')`);
        assert.equal(await contents.executeJavaScript(`document.querySelector('[data-work-id="${workId}"] .experimental-badge').textContent`), 'Experimental');
        assert.match(await contents.executeJavaScript(`document.querySelector('[data-work-id="${workId}"] .item-select').getAttribute('aria-label')`), /Experimental/);
        assert.equal(await contents.executeJavaScript(`document.querySelector('#workflow option[value="wayfinder"]').textContent`), 'Find a way (Experimental)');
        await contents.executeJavaScript(`document.querySelector('#workflow-button').click()`);
        await until(`document.querySelector('#workflow-menu').matches(':popover-open')`);
        assert.equal(await contents.executeJavaScript(`Array.from(document.querySelectorAll('.workflow-card')).find(card => card.querySelector('h3').textContent === 'Find a way').querySelector('.experimental-badge').textContent`), 'Experimental');
        assert.ok(await contents.executeJavaScript(`(() => {
            const card = Array.from(document.querySelectorAll('.workflow-card')).find(item => item.querySelector('h3').textContent === 'Find a way');
            const title = card.querySelector('h3').getBoundingClientRect();
            const badge = card.querySelector('.experimental-badge').getBoundingClientRect();
            return badge.left >= title.right && badge.top < title.bottom && badge.bottom > title.top
                && Boolean(card.querySelector('.experimental-badge svg[aria-hidden="true"]'));
        })()`), 'The warning badge is beside the workflow title');
        assert.equal(await contents.executeJavaScript(`Array.from(document.querySelectorAll('.workflow-card')).find(card => card.querySelector('h3').textContent === 'Create a feature').querySelector('.experimental-badge')`), null);
        await contents.executeJavaScript(`document.querySelector('#workflow-menu').hidePopover()`);
        window.setSize(400, 900);
        await delay(100);
        assert.ok(await contents.executeJavaScript(`(() => {
            const row = document.querySelector('[data-work-id="${workId}"]');
            const badge = row.querySelector('.experimental-badge').getBoundingClientRect();
            const bounds = row.getBoundingClientRect();
            return badge.width > 0 && badge.left >= bounds.left && badge.right <= bounds.right;
        })()`), 'The experimental badge fits inside the narrow work queue');
        window.setSize(1200, 900);
        await contents.executeJavaScript(`document.querySelector('[data-work-id="${workId}"] .item-select').click()`);
        await until(`document.querySelector('button.graph-end.candidate')`);
        assert.match(await contents.executeJavaScript(`document.querySelector('#active-content .workflow-heading').textContent`), /FIND A WAY.*Experimental/);
        for (const step of ['one', 'parallel']) {
            assert.equal(await contents.executeJavaScript(`document.querySelector('button.step[data-step-id="${step}"]').disabled`), true);
        }
        assert.match(await contents.executeJavaScript(`document.querySelector('#active-content').textContent`),
            /Decision paths are unavailable: no decisions are ready and unblocked/);
        await contents.executeJavaScript(`document.querySelector('button.graph-end.candidate').click()`);
        await until(`document.querySelector('#complete-workflow-dialog').open`);
        assert.equal(await contents.executeJavaScript(`document.querySelector('#finish-roadmap-toggle').checked`), false);
        if (mode === 'parallel') await until(`!document.querySelector('#finish-and-deliver').hidden`);
        await contents.executeJavaScript(`document.querySelector('#finish-roadmap-toggle').click(); document.querySelector('#finish-workflow-only').click()`);
        await until(`!document.querySelector('#finish-roadmap-review').hidden || !document.querySelector('.completion-error').hidden`);
        if (mode === 'one') {
            assert.match(await contents.executeJavaScript(`document.querySelector('.completion-error').textContent`), /Proposal unavailable/);
            await contents.executeJavaScript(`document.querySelector('#finish-workflow-only').click()`);
            await until(`!document.querySelector('#finish-roadmap-review').hidden`);
        }
        assert.equal(await contents.executeJavaScript(`document.querySelector('.completion-error').hidden`), true);
        await contents.executeJavaScript(`document.querySelector('#complete-workflow-dialog .dialog-close').click()`);
        await until(`!document.querySelector('#complete-workflow-dialog').open`);
        await assert.rejects(readFile(path.join(root, 'ROADMAP.md'), 'utf8'), { code: 'ENOENT' });
        await contents.executeJavaScript(`document.querySelector('button.graph-end.candidate').click()`);
        await until(`document.querySelector('#complete-workflow-dialog').open`);
        assert.equal(await contents.executeJavaScript(`document.querySelector('#finish-roadmap-toggle').checked`), false);
        if (mode === 'parallel') await until(`!document.querySelector('#finish-and-deliver').hidden`);
        await contents.executeJavaScript(`document.querySelector('#finish-roadmap-toggle').click(); document.querySelector('${mode === 'parallel' ? '#finish-and-deliver' : '#finish-workflow-only'}').click()`);
        await until(`!document.querySelector('#finish-roadmap-review').hidden || !document.querySelector('.completion-error').hidden`);
        assert.equal(await contents.executeJavaScript(`document.querySelector('.completion-error').hidden`), true);
        if (mode === 'parallel') {
            await contents.executeJavaScript(`document.querySelector('#finish-roadmap-entries').value = 'Invalid entry'; document.querySelector('#finish-workflow-only').click()`);
            await until(`!document.querySelector('.completion-error').hidden`);
            assert.match(await contents.executeJavaScript(`document.querySelector('.completion-error').textContent`), /level-two headings/);
            assert.equal(await contents.executeJavaScript(`document.querySelector('#finish-roadmap-review').hidden`), false);
        }
        await contents.executeJavaScript(`document.querySelector('#finish-roadmap-entries').value = '## Reviewed migration\\nReviewed context.'`);
        await contents.executeJavaScript(`document.querySelector('#finish-workflow-only').click()`);
        await until(`!document.querySelector('#complete-workflow-dialog').open || !document.querySelector('.completion-error').hidden`);
        assert.equal(await contents.executeJavaScript(`document.querySelector('.completion-error').hidden`), true);
        assert.match((await git('show', 'HEAD:ROADMAP.md')).stdout, /## Reviewed migration\nReviewed context/);
        if (mode === 'parallel') assert.equal((await git('branch', '--show-current')).stdout.trim(), 'main');
        state = await board.getState();
        const finished = state.items.find(item => item.id === workId);
        assert.equal(finished.currentStepId, null);
        await until(`document.querySelector('#completed-work [data-work-id="${workId}"] .experimental-badge:not([hidden])')`);
        assert.equal(finished.completionSummary, '.scratch/route/issues/workflow-handoff.md');
        assert.match(await readFile(path.join(folder, 'issues', 'workflow-handoff.md'), 'utf8'), /001-first\.md/);
        await until(`document.querySelector('.workflow-completion-summary')?.textContent.includes('Confirmed decision') || document.querySelector('.workflow-completion-summary')?.textContent.includes('First')`);
        const links = await contents.executeJavaScript(`Array.from(document.querySelectorAll('.workflow-completion-summary a'), a => a.getAttribute('href'))`);
        assert.ok(links.some(link => link.includes('001-first.md')));
        assert.ok(links.some(link => new URLSearchParams(link.split('#')[1]).get('source')?.endsWith('/findings/evidence source.md')), JSON.stringify(links));
        await contents.executeJavaScript(`Array.from(document.querySelectorAll('.workflow-completion-summary a')).find(a => new URLSearchParams(a.getAttribute('href').split('#')[1]).get('source')?.endsWith('/findings/evidence source.md')).click()`);
        await until(`document.querySelector('#ticket-contents')?.textContent.includes('Verified local research')`);
    } finally {
        destroyRendererWindow(window);
        await server?.close();
        await hub?.stop();
        await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}

async function runChartFallback(desktopWindow) {
    const root = path.resolve('.scratch', `renderer-wayfinder-chart-${randomUUID()}`);
    const folder = path.join(root, '.scratch', 'route');
    const { client, sessions } = createWayfinderSessions(['wayfinder']);
    let board, hub, server, window;
    try {
        await mkdir(path.join(folder, 'issues'), { recursive: true });
        await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Destination\nDecide.\n\n## Notes\n\n## Decisions so far\n\n## Out of scope\nDelivery.\n');
        await writeFile(path.join(folder, 'issues', '01-decision.md'), '# Decision\nType: grilling\nStatus: open\nBlocked by: None\n');
        hub = createAgentHub({ repo: root, createClient: async () => client });
        board = createWorkbench(path.join(root, 'state.json'), input => hub.start(input), { projectRoot: root });
        await board.initialize();
        let state = await board.createWork({ revision: (await board.getState()).revision,
            workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
        const workId = state.createdId;
        state = await board.startStep({ revision: state.revision, workId, stepId: 'chart' });
        const sessionId = state.items.find(item => item.id === workId).sessionId;
        state = await board.completeStep({ revision: state.revision, workId, stepId: 'chart', confirmed: true });
        server = await serveWorkbench(board, error => { throw error; }, hub, undefined,
            { desktopWindow, checkSetup: async () => ({ ready: true, authenticated: true, missingSkills: [] }) });
        window = new BrowserWindow({ show: false, width: 1200, height: 900, webPreferences: { backgroundThrottling: false } });
        const contents = window.webContents;
        const until = async expression => {
            for (let attempt = 0; attempt < 150; attempt++) {
                if (await contents.executeJavaScript(`Boolean(${expression})`)) return;
                await delay(50);
            }
            throw new Error(`Renderer condition failed: ${expression}`);
        };
        await window.loadURL(server.url);
        await until(`document.querySelector('[data-work-id="${workId}"] .item-select')`);
        await contents.executeJavaScript(`document.querySelector('[data-work-id="${workId}"] .item-select').click()`);
        await until(`document.querySelector('#active-content .open-chat')`);
        await contents.executeJavaScript(`document.querySelector('#active-content .open-chat').click()`);
        await until(`document.querySelector('#chat-dialog').open`);
        await until(`!document.querySelector('#chat-restore').hidden`);
        await contents.executeJavaScript(`document.querySelector('#chat-restore').click()`);
        await until(`document.querySelector('#chat-restore').hidden`);
        sessions.get(sessionId).emit('session.idle', {});
        await until(`document.querySelector('#chat-dialog').open && !document.querySelector('#chat-finish-tracker').hidden
            && !document.querySelector('#chat-finish-complete').disabled`);
        await contents.executeJavaScript(`(() => {
            const select = document.querySelector('#chat-finish-tracker-folder');
            select.value = '.scratch/route';
            select.dispatchEvent(new Event('change'));
            document.querySelector('#chat-finish-complete').click();
        })()`);
        await until(`document.querySelector('#chat-status').textContent === 'Closed'
            || !document.querySelector('#chat-error').hidden`);
        const chatError = await contents.executeJavaScript(`document.querySelector('#chat-error').textContent`);
        assert.equal(chatError, '');
        await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
        await until(`!document.querySelector('#chat-dialog').open`);
        state = await board.getState();
        assert.equal(state.items.find(item => item.id === workId).trackerFolder, '.scratch/route');
        await until(`document.querySelector('#active-content').textContent.includes('Missing section: Fog.')`);
        await until(`document.querySelector('#active-content .node-tickets .ticket-state')`);
        assert.equal(await contents.executeJavaScript(`document.querySelector('#active-content .node-tickets .ticket-state').textContent`), 'To do');
        await contents.executeJavaScript(`document.querySelector('#active-content .open-chat').click()`);
        await until(`document.querySelector('#chat-dialog').open && document.querySelector('#chat-tickets .ticket-state')`);
        assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-tickets .ticket-state').textContent`), 'To do');
        await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
        await until(`!document.querySelector('#chat-dialog').open`);
        assert.equal(await contents.executeJavaScript(`Boolean(document.querySelector('button.graph-end.candidate'))`), false);
        state = await board.createWork({ revision: state.revision, workflow: 'wayfinder',
            title: 'Clear route', context: 'Already decided.' });
        const clearId = state.createdId;
        state = await board.startStep({ revision: state.revision, workId: clearId, stepId: 'chart' });
        state = await board.completeStep({ revision: state.revision, workId: clearId, stepId: 'chart', confirmed: true });
        await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
        await until(`document.querySelector('[data-work-id="${clearId}"] .item-select')`);
        await contents.executeJavaScript(`document.querySelector('[data-work-id="${clearId}"] .item-select').click()`);
        await until(`document.querySelector('button.graph-end.candidate')`);
        await contents.executeJavaScript(`document.querySelector('button.graph-end.candidate').click()`);
        await until(`document.querySelector('#complete-workflow-dialog').open`);
        assert.match(await contents.executeJavaScript(`document.querySelector('#complete-workflow-description').textContent`),
            /no map or decision tickets are needed/);
        assert.equal(await contents.executeJavaScript(`document.querySelector('#finish-workflow-only').textContent`),
            'Finish without a map');
    } finally {
        destroyRendererWindow(window);
        await server?.close();
        await hub?.stop();
        await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
    for (const desktop of [true, false]) for (const mode of ['one', 'parallel']) await run(desktop, mode);
    for (const desktop of [true, false]) await runChartFallback(desktop);
    console.log('Renderer journey passed: Wayfinder finish (single and parallel, desktop and side tab)');
}).catch(reportRendererFailure).finally(() => app.exit(process.exitCode ?? 0));
