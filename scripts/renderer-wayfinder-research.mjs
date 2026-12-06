import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow } from 'electron';
import { createWorkbench } from '../src/store.mjs';
import { createAgentHub } from '../src/agent-hub.mjs';
import { serveWorkbench } from '../src/server.mjs';

async function run(desktopWindow) {
    const root = path.resolve('.scratch', `renderer-wayfinder-research-${randomUUID()}`);
    const folder = path.join(root, '.scratch', 'route');
    const sessions = new Map();
    let board, hub, server, window, subscription;
    const skills = ['wayfinder', 'research'].map(name => ({
        name, commandName: `mattpocock-skills:${name}`, enabled: true, userInvocable: true
    }));
    const client = {
        start: async () => {}, stop: async () => {},
        getAuthStatus: async () => ({ isAuthenticated: true }),
        listModels: async () => [{ id: 'auto', name: 'Auto', capabilities: { supports: {} } }],
        rpc: { models: { list: async () => ({ models: await client.listModels() }) },
            agents: { discover: async () => ({ agents: [] }) } },
        createSession: async config => {
            const session = {
                sessionId: config.sessionId, config,
                send: async () => randomUUID(), abort: async () => {}, disconnect: async () => {},
                getEvents: async () => [],
                emit: (type, data) => config.onEvent({ id: randomUUID(), type,
                    timestamp: new Date().toISOString(), data }),
                rpc: {
                    skills: { list: async () => ({ skills }) },
                    commands: { invoke: async args => ({ kind: 'agent-prompt', prompt: args.input,
                        displayPrompt: `/${args.name}` }) },
                    metadata: { isProcessing: async () => ({ processing: false }),
                        getContextAttribution: async () => ({ contextAttribution: null }) },
                    usage: { getMetrics: async () => ({ aiCreditsStatus: 'unavailable', totalNanoAiu: 0 }) },
                    agent: { getCurrent: async () => ({ agent: null }) },
                    mode: { get: async () => 'interactive' },
                    permissions: { pendingRequests: async () => ({ items: [] }),
                        setMode: async () => ({ success: true }) }
                }
            };
            sessions.set(config.sessionId, session);
            return session;
        }
    };
    try {
        await mkdir(path.join(folder, 'issues'), { recursive: true });
        await writeFile(path.join(folder, 'map.md'),
            '# Evidence route\nWorkflow: wayfinder\nStatus: in progress\n\n## Decisions so far\n\n## Fog\n');
        for (const [name, blocker] of [['01-source', 'None'], ['02-blocked', '01'], ['03-failed', 'None']]) {
            await writeFile(path.join(folder, 'issues', `${name}.md`),
                `# ${name}\nType: research\nStatus: open\nBlocked by: ${blocker}\n\n## Question\nWhat evidence is available?\n`);
        }
        hub = createAgentHub({ repo: root, createClient: async () => client,
            chartWayfinderResearch: (id, args) => board.chartWayfinderResearch(id, args),
            submitWayfinderResearchResult: (id, args) => board.submitWayfinderResearchResult(id, args),
            interruptWayfinderResearch: (id, reason) => board.interruptWayfinderResearch(id, reason) });
        board = createWorkbench(path.join(root, 'state.json'), input => hub.start(input), { projectRoot: root });
        await board.initialize();
        let state = await board.createWork({ revision: (await board.getState()).revision,
            workflow: 'wayfinder', title: 'Evidence route', context: 'Chart factual evidence.' });
        const workId = state.createdId;
        state = await board.startStep({ revision: state.revision, workId, stepId: 'chart' });
        const parentId = state.items.find(work => work.id === workId).sessionId;
        const events = [];
        subscription = await hub.subscribe(parentId, event => events.push(event));
        server = await serveWorkbench(board, error => { throw error; }, hub, undefined,
            { desktopWindow, checkSetup: async () => ({ ready: true, authenticated: true, missingSkills: [] }) });
        window = new BrowserWindow({ show: false, width: 1200, height: 900,
            webPreferences: { backgroundThrottling: false } });
        const contents = window.webContents;
        const until = async expression => {
            for (let attempt = 0; attempt < 150; attempt++) {
                const result = await contents.executeJavaScript(`Boolean(${expression})`);
                if (result) return;
                await delay(50);
            }
            throw new Error(`Renderer condition failed: ${expression}`);
        };
        await window.loadURL(server.url);
        await until(`document.querySelector('[data-work-id="${workId}"] .item-select')`);
        await contents.executeJavaScript(`document.querySelector('[data-work-id="${workId}"] .item-select').click()`);
        await until(`document.querySelector('.workflow-graph button[data-step-id="chart"]:not(:disabled)')`);
        await contents.executeJavaScript(`document.querySelector('.workflow-graph button[data-step-id="chart"]').click()`);
        await until(`document.querySelector('#chat-dialog').open`);
        const trigger = sessions.get(parentId).config.tools.find(tool => tool.name === 'workbench_wayfinder_chart');
        await trigger.handler({ trackerFolder: '.scratch/route' }, { sessionId: parentId });
        state = await board.getState();
        const researches = state.items.find(work => work.id === workId).wayfinderResearch;
        assert.equal(researches.length, 2);
        await until(`document.querySelector('#chat-subagents')?.textContent.includes('Research .scratch/route/issues/01-source.md')`);
        const first = sessions.get(researches[0].sessionId);
        first.emit('assistant.message', { messageId: 'evidence', content: 'Verified research evidence from a primary source.' });
        await contents.executeJavaScript(`document.querySelector('#chat-subagents').open = true`);
        await until(`document.querySelector('.chat-subagent-name')?.checkVisibility()`);
        await contents.executeJavaScript(`document.querySelector('.chat-subagent-name').click()`);
        await until(`document.querySelector('#subagent-preview:popover-open')?.textContent.includes('Verified research evidence')`);
        const input = first.config.onUserInputRequest({ question: 'Which source may research access?',
            choices: ['Public source'], allowFreeform: false }, { sessionId: first.sessionId });
        await until(`document.querySelector('#chat-pending-requests .question')?.textContent.includes('Which source may research access?')`);
        assert.equal(events.filter(event => event.type === 'workbench.input').length, 1);
        assert.equal(await contents.executeJavaScript(
            `document.querySelectorAll('#chat-pending-requests .chat-card.question').length`), 1);
        await contents.executeJavaScript(`Array.from(document.querySelectorAll('#chat-pending-requests button'))
            .find(button => button.textContent === 'Public source').click()`);
        const answer = await Promise.race([input, delay(3000).then(() => { throw new Error('Research input was not resolved.'); })]);
        assert.deepEqual(answer, { answer: 'Public source', wasFreeform: false });
        await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
        await until(`!document.querySelector('#chat-dialog').open`);
        await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
        await until(`document.querySelector('[data-artifact-step="chart"] [data-source=".scratch/route/issues/01-source.md"] [data-ticket-state="active"]')`);
        await until(`document.querySelector('[data-artifact-step="chart"] [data-source=".scratch/route/issues/02-blocked.md"] [data-ticket-state="blocked"]')`);
        await hub.abort(researches[1].sessionId);
        await mkdir(path.join(folder, 'findings'));
        await writeFile(path.join(folder, 'findings', '01-source.md'), '# Verified evidence\nSource: primary fixture\n');
        const resultTool = first.config.tools.find(tool => tool.name === 'workbench_wayfinder_research_result');
        await resultTool.handler({ status: 'completed', findings: 'Verified evidence.',
            artifactPath: '.scratch/route/findings/01-source.md' }, { sessionId: first.sessionId });
        first.emit('session.idle', {});
        await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
        await until(`document.querySelector('[data-artifact-step="chart"] [data-source=".scratch/route/issues/01-source.md"] [data-ticket-state="done"]')`);
        await until(`document.querySelector('[data-artifact-step="chart"] [data-source=".scratch/route/issues/03-failed.md"] [data-ticket-state="failed"]')`);
        await contents.executeJavaScript(`document.querySelector('.workflow-graph button[data-step-id="chart"]').click()`);
        await until(`document.querySelector('#chat-dialog').open
            && document.querySelector('#chat-log')?.textContent.includes('Research was stopped by the user')`);
        assert.match(await readFile(path.join(folder, 'map.md'), 'utf8'), /findings\/01-source.md/);
        assert.equal((await board.getState()).items.find(work => work.id === workId).status, 'awaiting-confirmation');
    } finally {
        window?.destroy();
        subscription?.close?.();
        await server?.close();
        await hub?.stop();
        await rm(root, { recursive: true, force: true });
    }
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
    for (const desktop of [true, false]) await run(desktop);
    console.log('Renderer journey passed: wayfinder-research (desktop and side tab)');
}).catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => app.exit(process.exitCode ?? 0));
