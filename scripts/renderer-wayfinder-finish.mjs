import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow } from 'electron';
import { createWorkbench } from '../src/store.mjs';
import { createAgentHub } from '../src/agent-hub.mjs';
import { serveWorkbench } from '../src/server.mjs';
import { createWayfinderSessions } from './fixtures/wayfinder-session.mjs';

async function run(desktopWindow, mode) {
    const root = path.resolve('.scratch', `renderer-wayfinder-finish-${randomUUID()}`);
    const folder = path.join(root, '.scratch', 'route');
    const { client, sessions } = createWayfinderSessions(['wayfinder']);
    let board, hub, server, window;
    try {
        await mkdir(path.join(folder, 'issues'), { recursive: true });
        await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Destination\nDecide.\n\n## Notes\n\n## Decisions so far\n\n## Fog\n<!-- none -->\n\n## Out of scope\nDelivery.\n');
        await writeFile(path.join(folder, 'issues', '001-first.md'), '# First\nType: task\nStatus: open\nBlocked by: None\n');
        if (mode === 'parallel') await writeFile(path.join(folder, 'issues', '02-second.md'), '# Second\nType: task\nStatus: open\nBlocked by: None\n');
        await mkdir(path.join(folder, 'findings'));
        await writeFile(path.join(folder, 'findings', 'evidence source.md'), '# Verified local research\nEvidence from the fixture.\n');
        await writeFile(path.join(folder, 'issues', '007-evidence.md'), '# Evidence\nType: research\nStatus: resolved\nBlocked by: None\n\n## Answer\n[Evidence](../findings/evidence%20source.md)\n');
        hub = createAgentHub({ repo: root, createClient: async () => client,
            submitWayfinderResult: (id, args) => board.submitWayfinderResult(id, args) });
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
        await contents.executeJavaScript(`document.querySelector('[data-work-id="${workId}"] .item-select').click()`);
        await until(`document.querySelector('button.graph-end.candidate')`);
        await contents.executeJavaScript(`document.querySelector('button.graph-end.candidate').click()`);
        await until(`document.querySelector('#complete-workflow-dialog').open`);
        await contents.executeJavaScript(`document.querySelector('#finish-workflow-only').click()`);
        await until(`!document.querySelector('#complete-workflow-dialog').open`);
        state = await board.getState();
        const finished = state.items.find(item => item.id === workId);
        assert.equal(finished.currentStepId, null);
        assert.equal(finished.completionSummary, '.scratch/route/issues/workflow-handoff.md');
        assert.match(await readFile(path.join(folder, 'issues', 'workflow-handoff.md'), 'utf8'), /001-first\.md/);
        await until(`document.querySelector('.workflow-completion-summary')?.textContent.includes('Confirmed decision') || document.querySelector('.workflow-completion-summary')?.textContent.includes('First')`);
        const links = await contents.executeJavaScript(`Array.from(document.querySelectorAll('.workflow-completion-summary a'), a => a.getAttribute('href'))`);
        assert.ok(links.some(link => link.includes('001-first.md')));
        assert.ok(links.some(link => new URLSearchParams(link.split('#')[1]).get('source')?.endsWith('/findings/evidence source.md')), JSON.stringify(links));
        await contents.executeJavaScript(`Array.from(document.querySelectorAll('.workflow-completion-summary a')).find(a => new URLSearchParams(a.getAttribute('href').split('#')[1]).get('source')?.endsWith('/findings/evidence source.md')).click()`);
        await until(`document.querySelector('#ticket-contents')?.textContent.includes('Verified local research')`);
    } finally {
        window?.destroy();
        await server?.close();
        await hub?.stop();
        await rm(root, { recursive: true, force: true });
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
        window?.destroy();
        await server?.close();
        await hub?.stop();
        await rm(root, { recursive: true, force: true });
    }
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
    for (const desktop of [true, false]) for (const mode of ['one', 'parallel']) await run(desktop, mode);
    for (const desktop of [true, false]) await runChartFallback(desktop);
    console.log('Renderer journey passed: Wayfinder finish (single and parallel, desktop and side tab)');
}).catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => app.exit(process.exitCode ?? 0));
