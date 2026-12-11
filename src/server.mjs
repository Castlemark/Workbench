import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { WorkbenchError, requireValue } from './errors.mjs';
import { openBrowser } from './open-browser.mjs';
import { createNemotronDictation, maxDictationBytes } from './nemotron-dictation.mjs';
import { createComputerUseRelease } from './computer-use-release.mjs';
import { createComputerUseProfile } from './computer-use-profile.mjs';
import { createPrerequisiteDownload } from './prerequisite-download.mjs';
import { appearances, contrasts, resolveAppearance } from './appearance.mjs';
import { generateManifest } from 'material-icon-theme';
import manifest from '../package.json' with { type: 'json' };

const iconTheme = generateManifest();
const assets = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/ticket.html': ['index.html', 'text/html; charset=utf-8'],
    '/ticket.mjs': ['ticket.mjs', 'text/javascript; charset=utf-8'],
    '/navigation.mjs': ['navigation.mjs', 'text/javascript; charset=utf-8'],
    '/link-target.mjs': ['link-target.mjs', 'text/javascript; charset=utf-8'],
    '/link-outcome.mjs': ['link-outcome.mjs', 'text/javascript; charset=utf-8'],
    '/document-content.mjs': ['document-content.mjs', 'text/javascript; charset=utf-8'],
    '/markdown.mjs': ['markdown.mjs', 'text/javascript; charset=utf-8'],
    '/preview.mjs': ['preview.mjs', 'text/javascript; charset=utf-8'],
    '/overlay-position.mjs': ['overlay-position.mjs', 'text/javascript; charset=utf-8'],
    '/vendor/markdown-it.mjs': ['vendor/markdown-it.mjs', 'text/javascript; charset=utf-8'],
    '/client.mjs': ['client.mjs', 'text/javascript; charset=utf-8'],
    '/git-panel.mjs': ['git-panel.mjs', 'text/javascript; charset=utf-8'],
    '/git-branch-actions.mjs': ['git-branch-actions.mjs', 'text/javascript; charset=utf-8'],
    '/git-panel-layout.mjs': ['git-panel-layout.mjs', 'text/javascript; charset=utf-8'],
    '/git-panel-refresh.mjs': ['git-panel-refresh.mjs', 'text/javascript; charset=utf-8'],
    '/git-panel-submission.mjs': ['git-panel-submission.mjs', 'text/javascript; charset=utf-8'],
    '/git-changes.mjs': ['git-changes.mjs', 'text/javascript; charset=utf-8'],
    '/git-status.mjs': ['git-status.mjs', 'text/javascript; charset=utf-8'],
    '/git-open-file.mjs': ['git-open-file.mjs', 'text/javascript; charset=utf-8'],
    '/git-file-preview.mjs': ['git-file-preview.mjs', 'text/javascript; charset=utf-8'],
    '/git-files.mjs': ['git-files.mjs', 'text/javascript; charset=utf-8'],
    '/git-file-icons.mjs': ['git-file-icons.mjs', 'text/javascript; charset=utf-8'],
    '/git-history.mjs': ['git-history.mjs', 'text/javascript; charset=utf-8'],
    '/git-history-graph.mjs': ['git-history-graph.mjs', 'text/javascript; charset=utf-8'],
    '/git-history-display.mjs': ['git-history-display.mjs', 'text/javascript; charset=utf-8'],
    '/git-panel.css': ['git-panel.css', 'text/css; charset=utf-8'],
    '/renderer-request.mjs': ['renderer-request.mjs', 'text/javascript; charset=utf-8'],
    '/settings.mjs': ['settings.mjs', 'text/javascript; charset=utf-8'],
    '/download-card.mjs': ['download-card.mjs', 'text/javascript; charset=utf-8'],
    '/setup-panel.mjs': ['setup-panel.mjs', 'text/javascript; charset=utf-8'],
    '/dashboard-refresh.mjs': ['dashboard-refresh.mjs', 'text/javascript; charset=utf-8'],
    '/workflow-completion.mjs': ['workflow-completion.mjs', 'text/javascript; charset=utf-8'],
    '/wayfinder-recovery.mjs': ['wayfinder-recovery.mjs', 'text/javascript; charset=utf-8'],
    '/chat.mjs': ['chat.mjs', 'text/javascript; charset=utf-8'],
    '/chat-session.mjs': ['chat-session.mjs', 'text/javascript; charset=utf-8'],
    '/chat-requests.mjs': ['chat-requests.mjs', 'text/javascript; charset=utf-8'],
    '/chat-attachments.mjs': ['chat-attachments.mjs', 'text/javascript; charset=utf-8'],
    '/motion.mjs': ['motion.mjs', 'text/javascript; charset=utf-8'],
    '/chat-transcript.mjs': ['chat-transcript.mjs', 'text/javascript; charset=utf-8'],
    '/session-status.mjs': ['session-status.mjs', 'text/javascript; charset=utf-8'],
    '/step-state.mjs': ['step-state.mjs', 'text/javascript; charset=utf-8'],
    '/dictation.mjs': ['dictation.mjs', 'text/javascript; charset=utf-8'],
    '/dictation-processor.mjs': ['dictation-processor.mjs', 'text/javascript; charset=utf-8'],
    '/project-picker.mjs': ['project-picker.mjs', 'text/javascript; charset=utf-8'],
    '/desktop-scrollbar.mjs': ['desktop-scrollbar.mjs', 'text/javascript; charset=utf-8'],
    '/side-tab.mjs': ['side-tab.mjs', 'text/javascript; charset=utf-8'],
    '/tooltip.mjs': ['tooltip.mjs', 'text/javascript; charset=utf-8'],
    '/insights.mjs': ['insights.mjs', 'text/javascript; charset=utf-8'],
    '/context.mjs': ['context.mjs', 'text/javascript; charset=utf-8'],
    '/graph.mjs': ['graph.mjs', 'text/javascript; charset=utf-8'],
    '/graph-routing.mjs': ['graph-routing.mjs', 'text/javascript; charset=utf-8'],
    '/workflows.mjs': ['workflows.mjs', 'text/javascript; charset=utf-8'],
    '/style.css': ['style.css', 'text/css; charset=utf-8'],
    '/base.css': ['base.css', 'text/css; charset=utf-8'],
    '/workspace.css': ['workspace.css', 'text/css; charset=utf-8'],
    '/previews.css': ['previews.css', 'text/css; charset=utf-8'],
    '/dashboard.css': ['dashboard.css', 'text/css; charset=utf-8'],
    '/activity.css': ['activity.css', 'text/css; charset=utf-8'],
    '/chat.css': ['chat.css', 'text/css; charset=utf-8'],
    '/favicon.png': ['../assets/workbench-icon.png', 'image/png']
};
for (const { iconPath } of Object.values(iconTheme.iconDefinitions)) {
    const match = /^\.\.\/icons\/([a-zA-Z0-9._-]+\.svg)$/.exec(iconPath.replace(/^\.\//, ''));
    if (!match) throw new Error(`Unsupported Material Icon Theme asset path: ${iconPath}`);
    assets[`/material-icons/${match[1]}`] = [`../node_modules/material-icon-theme/icons/${match[1]}`, 'image/svg+xml'];
}

const jsonRoute = (handle, limit = 65536) => ({ handle, limit });
const attachmentRoute = handle => jsonRoute(handle, 25 * 1024 * 1024);
const streamWritable = response => !response.destroyed && !response.writableEnded;

async function readBody(chunks, limit, message) {
    const body = [];
    let size = 0;
    for await (const chunk of chunks) {
        size += chunk.length;
        requireValue(size <= limit, message);
        body.push(chunk);
    }
    return Buffer.concat(body, size);
}

function authorized(supplied, token) {
    const value = Buffer.from(String(supplied || ''));
    return value.length === token.length && timingSafeEqual(value, Buffer.from(token));
}

export async function serveWorkbench(initialBoard, reportError, initialHub, projects, {
    checkSetup, signIn, signInStatus, cancelSignIn, installSkills, onLastTabClosed, port = 0, desktopWindow = false,
    dictation = createNemotronDictation(), desktopZoom, languageAdapters, motionPreference, appearancePreference, updates, computerUse, openExternal, openPath, chooseArchive
} = {}) {
    let active = { board: initialBoard, hub: initialHub, token: randomBytes(32).toString('hex') };
    const streams = new Set();
    let connectedTabs = 0;
    let tabCloseTimer;
    let closing = false;

    async function streamEvents(response, subscribe, { heartbeat = false, onError } = {}) {
        let unsubscribe;
        const headers = { 'Content-Type': 'text/event-stream' };
        if (heartbeat) headers.Connection = 'keep-alive';
        response.writeHead(200, headers);
        const publish = event => {
            if (streamWritable(response)) response.write(`data: ${JSON.stringify(event)}\n\n`);
        };
        const timer = heartbeat ? setInterval(() => {
            if (streamWritable(response)) response.write(': keep-alive\n\n');
        }, 15000) : undefined;
        const cleanup = () => {
            streams.delete(response);
            clearInterval(timer);
            const remove = unsubscribe;
            unsubscribe = undefined;
            remove?.();
        };
        streams.add(response);
        response.once('close', cleanup);
        try {
            unsubscribe = await subscribe(publish);
        } catch (error) {
            try {
                if (!onError) throw error;
                publish(onError(error));
            } finally {
                if (streamWritable(response)) response.end();
            }
        } finally {
            if (!streamWritable(response)) cleanup();
        }
    }

    const acquisition = computerUse?.release ? createComputerUseRelease(computerUse.release) : computerUse?.fixture;
    const readInstallation = () => acquisition?.state() ?? { state: 'unavailable',
        message: 'No authorized desktop computer use download source is configured.' };
    const createProfileClient = computerUse?.createProfileClient;
    const withProfileClient = computerUse?.profileClient ?? (createProfileClient && (async (directory, use) => {
        const client = createProfileClient(directory);
        try {
            await client.start();
            return await use(client.rpc);
        } finally {
            await client.stop();
        }
    }));
    const profile = acquisition?.withVerifiedPlugin && withProfileClient
        ? createComputerUseProfile(acquisition, withProfileClient, createProfileClient) : undefined;
    let acquisitionRequest;
    let acquisitionMessage;
    async function acquisitionState() {
        if (acquisitionRequest) return { state: 'pending', offer: acquisitionRequest.offer };
        const state = profile ? await profile.state() : await readInstallation();
        const experiment = computerUse?.fixture && await active.hub?.computerUseState?.();
        return acquisitionRequest ? { state: 'pending', offer: acquisitionRequest.offer }
            : { ...state, ...(acquisitionMessage && state.state === 'available' ? { message: acquisitionMessage } : {}),
                ...(experiment && { experiment }) };
    }
    const homeAssets = {
        '/': ['home.html', 'text/html; charset=utf-8'],
        '/home.mjs': ['home.mjs', 'text/javascript; charset=utf-8'],
        '/project-picker.mjs': assets['/project-picker.mjs'],
        '/renderer-request.mjs': assets['/renderer-request.mjs'],
        '/settings.mjs': assets['/settings.mjs'],
        '/download-card.mjs': assets['/download-card.mjs'],
        '/setup-panel.mjs': assets['/setup-panel.mjs'],
        '/desktop-scrollbar.mjs': assets['/desktop-scrollbar.mjs'],
        '/motion.mjs': assets['/motion.mjs'],
        '/side-tab.mjs': assets['/side-tab.mjs'],
        '/tooltip.mjs': assets['/tooltip.mjs'],
        '/overlay-position.mjs': assets['/overlay-position.mjs'],
        ...Object.fromEntries(Object.entries(assets).filter(([url]) => url.endsWith('.css'))),
        '/favicon.png': assets['/favicon.png']
    };
    const projectRoutes = projects ? {
        '/api/projects/add': jsonRoute(() => projects.add()),
        '/api/projects/open': jsonRoute(input => projects.open(input)),
        '/api/projects/remove': jsonRoute(input => projects.remove(input))
    } : {};
    const setupRoutes = {
        ...(signIn ? { '/api/setup/sign-in': jsonRoute(() => signIn()) } : {}),
        ...(installSkills ? { '/api/setup/install-skills': jsonRoute(() => installSkills()) } : {})
    };
    const homeRoutes = {
        ...projectRoutes,
        ...(cancelSignIn ? {
            '/api/setup/cancel-sign-in': jsonRoute(async () => {
                await cancelSignIn();
                return checkSetup();
            })
        } : {})
    };
    const adapterKeys = ['javascriptTypescript', 'dotnet'];
    const adapterSettings = async () => {
        const settings = await languageAdapters?.load();
        return Object.fromEntries(adapterKeys.map(key => [key, settings?.[key] === true]));
    };
    const settingsRoutes = {
        ...(openExternal ? { '/api/open-external': jsonRoute(async input => {
            await openBrowser(input?.url, openExternal);
            return {};
        }) } : {}),
        '/api/settings/computer-use/opt-in': jsonRoute(async input => {
            const context = active;
            if (profile) {
                requireValue(!closing && !acquisitionRequest, 'The desktop computer use plugin is unavailable.', 'FORBIDDEN');
                requireValue(typeof input?.enabled === 'boolean', 'Choose whether desktop computer use should be enabled.');
                try {
                    await profile.set(input.enabled);
                } finally {
                    if (!input.enabled) await context.hub?.closeDesktopSessions?.();
                }
                return acquisitionState();
            }
            requireValue(!closing && computerUse?.fixture && context.hub?.setComputerUseEnabled,
                'The desktop computer use experiment is unavailable.', 'FORBIDDEN');
            await context.hub.setComputerUseEnabled(input?.enabled);
            requireValue(context === active && !closing, 'The project has changed. Reload Workbench.', 'FORBIDDEN');
            return acquisitionState();
        }),
        '/api/settings/computer-use/start': jsonRoute(async () => {
            const context = active;
            const state = await readInstallation();
            requireValue(context === active, 'The project has changed. Reload Workbench.', 'FORBIDDEN');
            requireValue(!closing && !acquisitionRequest && state.state === 'available',
                state.message ?? 'A download request is already in progress.');
            const offer = { requestId: randomUUID(), ...acquisition.offer };
            const download = createPrerequisiteDownload({}, acquisition.install, { onProgress: phase => { offer.phase = phase; } });
            const pending = { offer, download };
            const consentExpiry = setTimeout(download.cancel, 120_000);
            consentExpiry.unref();
            pending.answer = decision => {
                download.answer(decision);
                clearTimeout(consentExpiry);
            };
            acquisitionMessage = undefined;
            acquisitionRequest = pending;
            void download.completion.catch(error => {
                if (acquisitionRequest === pending) {
                    acquisitionMessage = download.outcome === 'failed' ? `Download failed. ${error.message}` : error.message;
                }
            }).finally(() => {
                clearTimeout(consentExpiry);
                if (acquisitionRequest === pending) acquisitionRequest = undefined;
            });
            return { offer };
        }),
        '/api/settings/computer-use/respond': jsonRoute(input => {
            requireValue(acquisitionRequest && input?.requestId === acquisitionRequest.offer.requestId,
                'That request is no longer pending.', 'NOT_FOUND');
            acquisitionRequest.answer(input.decision);
            return { ok: true };
        }),
        ...(updates ? {
            '/api/settings/updates/check': jsonRoute(async () => { await updates.check(); return updates.state(); }),
            '/api/settings/updates/open-release': jsonRoute(async () => { await updates.openRelease(); return updates.state(); }),
            '/api/settings/updates/dismiss': jsonRoute(() => { updates.dismiss(); return updates.state(); })
        } : {}),
        ...(motionPreference ? { '/api/settings/motion': jsonRoute(async input => {
            requireValue(['system', 'reduce'].includes(input?.mode), 'Choose Follow system or Reduce motion.');
            await motionPreference.set(input.mode);
            return { mode: input.mode };
        }) } : {}),
        ...(appearancePreference ? { '/api/settings/appearance': jsonRoute(async input => {
            requireValue(appearances.includes(input?.appearance) && contrasts.includes(input?.contrast), 'Choose an appearance and contrast setting.');
            const value = resolveAppearance(input);
            await appearancePreference.set(value);
            return value;
        }) } : {}),
        ...(desktopZoom ? { '/api/settings/zoom': jsonRoute(input => {
            requireValue(['in', 'out', 'reset'].includes(input?.action), 'Choose Zoom in, Zoom out, or Reset.');
            return { zoom: desktopZoom(input.action) };
        }) } : {}),
        ...(languageAdapters ? { '/api/settings/language-adapters': jsonRoute(async input => {
            requireValue(adapterKeys.includes(input?.adapter) && typeof input.enabled === 'boolean', 'Choose a language adapter and enabled state.');
            await languageAdapters.set(input.adapter, input.enabled);
            return { languageAdapters: await adapterSettings() };
        }) } : {})
    };
    let origin;
    const server = http.createServer(async (request, response) => {
        const context = active;
        const { board, hub, token, workflowSelection, gitPanelVisibility } = context;
        const pageAssets = board ? assets : homeAssets;
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('X-Content-Type-Options', 'nosniff');
        response.setHeader('Referrer-Policy', 'no-referrer');
        response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'");
        let completingWorkflow = request.method === 'POST' && request.url === '/api/finish-workflow';
        if (completingWorkflow) response.setHeader('X-Workbench-Acceptance', 'rejected');
        function json(status, data) {
            response.writeHead(status, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify(data));
        }
        function assertActive() {
            requireValue(context === active, 'The project has changed. Reload Workbench.', 'FORBIDDEN');
        }
        async function runDictation(action) {
            assertActive();
            if (!streamWritable(response)) return;
            const controller = new AbortController();
            streams.add(response);
            response.once('close', () => {
                streams.delete(response);
                controller.abort();
            });
            try {
                const result = await action(controller.signal);
                if (streamWritable(response)) json(200, result);
            } catch (error) {
                if (!controller.signal.aborted) {
                    if (error instanceof WorkbenchError) throw error;
                    await reportError(error);
                    if (streamWritable(response)) json(503, { error: error.message });
                }
            }
        }
        try {
            if (request.headers.host !== new URL(origin).host) {
                throw new WorkbenchError('FORBIDDEN', 'Invalid request host.');
            }
            if (board && request.method === 'GET' && request.url === '/material-icons.json') {
                json(200, iconTheme);
                return;
            }
            if (request.method === 'GET' && Object.hasOwn(pageAssets, request.url)) {
                const [file, type] = pageAssets[request.url];
                const asset = new URL(file, import.meta.url);
                let contents;
                if (request.url === '/' || request.url === '/ticket.html') {
                    contents = await readFile(asset, 'utf8');
                    const [headerTemplate, setupPanel] = await Promise.all(['header.html', 'setup-panel.html']
                        .map(file => readFile(new URL(file, import.meta.url), 'utf8')));
                    const setupMarker = '<!-- WORKBENCH_SETUP -->';
                    const header = headerTemplate.replace(setupMarker, () => board ? setupPanel.trimEnd() : '');
                    contents = contents.replace(setupMarker, () => setupPanel.trimEnd());
                    contents = contents.replace('<!-- WORKBENCH_HEADER -->', () => desktopWindow
                        ? header.trimEnd().replace('<header>', '<header class="desktop-titlebar">')
                        : header.trimEnd());
                    contents = contents.replace('__REQUEST_TOKEN__', token);
                    contents = contents.replace('__DICTATION_AVAILABLE__', dictation ? 'true' : 'false');
                    const [motion, savedAppearance] = await Promise.all([motionPreference?.load(), appearancePreference?.load()]);
                    contents = contents.replace('__MOTION_PREFERENCE__', !motionPreference ? 'unavailable' : motion === 'reduce' ? 'reduce' : 'system');
                    const { appearance, contrast } = resolveAppearance(savedAppearance);
                    contents = contents.replace('__APPEARANCE__', appearancePreference ? appearance : 'unavailable')
                        .replace('__CONTRAST__', contrast);
                    if (onLastTabClosed) {
                        contents = contents.replace('</head>', '    <script type="module" src="/side-tab.mjs"></script>\n</head>');
                    }
                } else {
                    contents = await readFile(asset);
                }
                response.writeHead(200, { 'Content-Type': type });
                response.end(contents);
                return;
            }
            const url = new URL(request.url, origin);
            // EventSource cannot send headers, so only event streams accept the token as a query parameter.
            const streaming = request.method === 'GET' && url.pathname === '/api/agent/events';
            const trackingTab = onLastTabClosed && request.method === 'GET' && url.pathname === '/api/side-tab/events';
            const updateEvents = request.method === 'GET' && url.pathname === '/api/settings/updates/events';
            const supplied = streaming || trackingTab || updateEvents ? url.searchParams.get('token') : request.headers['x-workbench-token'];
            if (!authorized(supplied, token) || (request.headers.origin && request.headers.origin !== origin)) {
                throw new WorkbenchError('FORBIDDEN', 'Invalid request origin or token.');
            }
            if (updateEvents) {
                if (!updates) {
                    response.writeHead(204).end();
                    return;
                }
                await streamEvents(response, publish => {
                    publish(updates.state());
                    return updates.subscribe(publish);
                });
                return;
            }
            if (trackingTab) {
                clearTimeout(tabCloseTimer);
                connectedTabs += 1;
                response.once('close', () => {
                    connectedTabs -= 1;
                    if (!closing && connectedTabs === 0) {
                        // A refresh or project switch briefly disconnects the old page.
                        tabCloseTimer = setTimeout(onLastTabClosed, 5000);
                    }
                });
                response.writeHead(200, { 'Content-Type': 'text/event-stream' });
                response.write(': connected\n\n');
                return;
            }
            if (board && dictation && request.method === 'GET' && url.pathname === '/api/dictation/status') {
                await runDictation(() => dictation.status());
                return;
            }
            if (board && dictation && request.method === 'POST' && url.pathname === '/api/dictation/install') {
                await runDictation(signal => dictation.install(signal));
                return;
            }
            if (board && dictation && request.method === 'POST' && url.pathname === '/api/dictation') {
                if (request.headers['content-type'] !== 'application/octet-stream') {
                    throw new WorkbenchError('INVALID_INPUT', 'Expected raw microphone audio.');
                }
                const bytes = await readBody(request.iterator({ destroyOnReturn: false }), maxDictationBytes, 'Dictation is limited to 30 seconds.');
                if (!bytes.length || bytes.length % 2 !== 0) {
                    throw new WorkbenchError('INVALID_INPUT', 'Invalid microphone audio.');
                }
                await runDictation(async signal => ({ text: await dictation.transcribe(bytes, signal) }));
                return;
            }
            async function ownedSession(sessionId) {
                if (typeof sessionId !== 'string' || !(board.skillSetup?.ownsSession(sessionId) || await board.ownsSession(sessionId))) {
                    throw new WorkbenchError('NOT_FOUND', 'Session not found for an open work item.');
                }
                assertActive();
                return sessionId;
            }
            const sessionRoute = handle => jsonRoute(async ({ sessionId, ...input }) =>
                handle(await ownedSession(sessionId), input));
            if (board && streaming) {
                const sessionId = await ownedSession(url.searchParams.get('sessionId'));
                await streamEvents(response, publish => hub.subscribe(sessionId, publish, {
                    earlyHistory: url.searchParams.get('history') === 'early', paged: url.searchParams.get('page') === 'latest',
                    workflowChat: !board.skillSetup?.ownsSession(sessionId)
                }), { heartbeat: true, onError: error => ({ type: 'workbench.error', data: { message: error.message } }) });
                return;
            }
            if (board && request.method === 'GET' && url.pathname === '/api/project-files/attachment') {
                const { bytes, mimeType } = await board.getProjectAttachment(url.searchParams.get('path'), {
                    source: url.searchParams.get('source') === '1'
                });
                assertActive();
                response.writeHead(200, { 'Content-Type': mimeType, 'Content-Disposition': 'attachment' });
                response.end(bytes);
                return;
            }
            if (board && request.method === 'GET' && url.pathname === '/api/agent/media') {
                const sessionId = await ownedSession(url.searchParams.get('sessionId'));
                const { bytes, mimeType } = await hub.readChatMedia(sessionId, url.searchParams.get('id'));
                assertActive();
                response.writeHead(200, { 'Content-Type': mimeType, 'Content-Disposition': 'attachment' });
                response.end(bytes);
                return;
            }
            const background = request.method === 'GET' && request.headers['x-workbench-refresh'] === 'background';
            async function dashboardState(useDisplayCache = false) {
                const state = await board.getState({ background: useDisplayCache });
                return {
                    ...state,
                    ...(board.skillSetup ? { skillSetup: await board.skillSetup.status() } : {}),
                    ...(workflowSelection ? { lastOpenWorkflow: await workflowSelection.load() } : {}),
                    ...(gitPanelVisibility ? { gitPanelOpen: await gitPanelVisibility.load() } : {}),
                    ...(gitPanelVisibility?.loadGraph && { gitHistoryDisplaySupported: true })
                };
            }
            async function readDashboard() {
                if (!background) return dashboardState();
                const known = request.headers['x-workbench-state-version'];
                requireValue(known === undefined || /^[a-f0-9]{64}$/.test(known), 'Provide a valid dashboard state version.');
                context.dashboardPoll ??= dashboardState(true).then(state => ({
                    ...state, refreshVersion: createHash('sha256').update(JSON.stringify(state)).digest('hex')
                })).finally(() => { context.dashboardPoll = undefined; });
                const next = await context.dashboardPoll;
                return known === next.refreshVersion ? { unchanged: true } : next;
            }
            function parameter(name, message) {
                requireValue([...url.searchParams.keys()].length === 1 && url.searchParams.has(name), message);
                return url.searchParams.get(name);
            }
            const readSession = () => ownedSession(url.searchParams.get('sessionId'));
            const readDocument = () => board.getDocument({ source: parameter('source', 'Provide exactly one document source.') });
            const exactReads = {
                '/api/settings': async () => ({ version: manifest.version, desktop: desktopWindow, dictation: Boolean(dictation),
                    zoom: desktopZoom?.(), languageAdapters: await adapterSettings(),
                    workflowDelivery: await board?.workflowDeliveryMode?.(), computerUse: await acquisitionState() }),
                '/api/settings/computer-use': acquisitionState,
                ...(projects ? { '/api/projects': projects.list } : {}),
                ...(checkSetup ? { '/api/setup': checkSetup } : {}),
                ...(signInStatus ? { '/api/setup/sign-in': signInStatus } : {}),
                ...(board ? { '/api/state': readDashboard, '/api/roadmap': async () => {
                    const [items, restriction] = await Promise.all([board.getRoadmapItems(), board.roadmapCreationRestriction()]);
                    return { items, restriction };
                } } : {})
            };
            const queryReads = board ? {
                '/api/repository/revision': () => {
                    requireValue(url.searchParams.getAll('oid').length === 1
                        && [...url.searchParams.keys()].every(key => ['oid', 'view'].includes(key)
                            && url.searchParams.getAll(key).length === 1), 'Unsupported revision parameters.');
                    return board.getRepositoryRevision(Object.fromEntries(url.searchParams));
                },
                '/api/repository/revision-content': () => {
                    requireValue([...url.searchParams.keys()].every(key => ['oid', 'path'].includes(key)
                        && url.searchParams.getAll(key).length === 1), 'Unsupported revision content parameters.');
                    return board.getRepositoryRevisionContent(Object.fromEntries(url.searchParams));
                },
                '/api/repository/comparison': () => {
                    requireValue([...url.searchParams.keys()].every(key => ['from', 'to', 'path'].includes(key)
                        && url.searchParams.getAll(key).length === 1), 'Unsupported comparison parameters.');
                    return board.getRepositoryComparison(Object.fromEntries(url.searchParams));
                },
                '/api/repository/content': () => board.getRepositoryContent({
                    path: parameter('path', 'Provide exactly one repository file path.')
                }),
                '/api/repository/diff': () => {
                    requireValue([...url.searchParams.keys()].every(key => ['path', 'side'].includes(key)
                        && url.searchParams.getAll(key).length === 1), 'Unsupported diff parameters.');
                    return board.getRepositoryDiff(Object.fromEntries(url.searchParams));
                },
                '/api/repository/files': () => {
                    requireValue(!url.search, 'Repository file listings do not accept parameters.');
                    return board.getRepositoryFiles();
                },
                ...(gitPanelVisibility?.loadGraph ? {
                    '/api/git-history-display': async () => {
                        const snapshot = await board.getRepositorySnapshot();
                        return snapshot.state === 'available' ? { display: await gitPanelVisibility.loadGraph(snapshot.commonDirectory) } : {};
                    }
                } : {}),
                '/api/repository/history': () => {
                    requireValue([...url.searchParams.keys()].every(key => ['offset', 'version', 'branch', 'pattern', 'remotes'].includes(key)
                        && url.searchParams.getAll(key).length === 1), 'Unsupported history parameters.');
                    return board.getRepositoryHistory(Object.fromEntries(url.searchParams));
                },
                '/api/repository': () => {
                    requireValue(!url.search, 'Repository snapshots do not accept parameters.');
                    return board.getRepositorySnapshot({ background });
                },
                '/api/freestyle/conversation': () => board.freestyleConversation(parameter('workId', 'Provide exactly one work item.')),
                '/api/agent/catalog': () => hub.catalog({ includePricing: url.searchParams.get('pricing') !== 'deferred' }),
                '/api/settings/workflow-delivery': async () => ({ mode: await board.workflowDeliveryMode?.() ?? 'pr' }),
                '/api/agent/history': async () => hub.olderHistory(await readSession(), url.searchParams.get('before')),
                '/api/agent/skills': async () => hub.listSkills(url.searchParams.has('sessionId') ? await readSession() : undefined),
                '/api/agent/commands': async () => hub.listCommands(await readSession()),
                '/api/agent/info': async () => hub.sessionInfo(await readSession()),
                '/api/agent/mcp': async () => hub.mcpInfo(await readSession()),
                '/api/agent/activity': async () => {
                    if (url.searchParams.has('sessionId')) {
                        const sessionId = await readSession();
                        const status = await hub.activityFor(sessionId);
                        return status ? { [sessionId]: status } : {};
                    }
                    const entries = Object.entries(hub.activity());
                    const owned = await Promise.all(entries.map(([sessionId]) => board.ownsSession(sessionId)));
                    return Object.fromEntries(entries.filter((_, index) => owned[index]));
                },
                '/api/project-files': () => board.listProjectFiles(),
                '/api/ticket': readDocument, '/api/document': readDocument,
                '/api/git': () => board.getGitActivity({ workId: parameter('workId', 'Provide exactly one work item.') })
            } : {};
            if (request.method === 'GET') {
                const read = Object.hasOwn(exactReads, request.url) ? exactReads[request.url]
                    : Object.hasOwn(queryReads, url.pathname) ? queryReads[url.pathname] : undefined;
                if (read) {
                    const result = await read();
                    assertActive();
                    json(200, result);
                    return;
                }
            }
            const workflowWrites = board ? {
                '/api/repository/open': jsonRoute(async input => {
                    requireValue(openPath, 'Opening files with the OS requires the Workbench desktop host.', 'UNAVAILABLE');
                    const file = await board.getRepositoryFileToOpen(input);
                    assertActive();
                    const error = await openPath(file);
                    requireValue(!error, `Cannot open file: ${error}`, 'OPEN_FAILED');
                    return {};
                }),
                '/api/repository/archive': jsonRoute(async input => {
                    requireValue(chooseArchive, 'Saving archives requires the Workbench desktop host.', 'UNAVAILABLE');
                    return board.saveRepositoryArchive(input, async suggested => {
                        assertActive();
                        const destination = await chooseArchive(suggested);
                        assertActive();
                        return destination;
                    }, assertActive);
                }),
                '/api/repository/prepare': jsonRoute(async input => {
                    const prepared = await board.prepareRepositoryAction(input);
                    assertActive();
                    return prepared;
                }),
                '/api/repository/execute': jsonRoute(async input => {
                    const operation = await board.executeRepositoryAction(input);
                    assertActive();
                    return operation;
                }),
                ...(workflowSelection ? {
                    '/api/workflow-selection': jsonRoute(async input => {
                        const workId = input?.workId;
                        requireValue(typeof workId === 'string' && workId.trim(), 'Choose a workflow to remember.');
                        await workflowSelection.save(workId);
                        return { workId };
                    })
                } : {}),
                ...(gitPanelVisibility?.saveGraph ? {
                    '/api/git-history-display': jsonRoute(async input => {
                        const { historyDisplay } = await import('./git-history-display.mjs');
                        const snapshot = await board.getRepositorySnapshot();
                        requireValue(snapshot.state === 'available', 'Graph preferences need an available repository.');
                        assertActive();
                        await gitPanelVisibility.saveGraph(snapshot.commonDirectory, historyDisplay(input));
                        return {};
                    })
                } : {}),
                ...(gitPanelVisibility ? {
                    '/api/git-panel-visibility': jsonRoute(async input => {
                        requireValue(typeof input?.open === 'boolean', 'Choose whether the Git panel is open.');
                        await gitPanelVisibility.save(input.open);
                        return { open: input.open };
                    })
                } : {}),
                '/api/create': jsonRoute(async input => {
                    await board.skillSetup?.requireReady();
                    assertActive();
                    return board.createWork(input);
                }),
                '/api/start': attachmentRoute(async input => {
                    await board.skillSetup?.requireReady();
                    assertActive();
                    if (input.workflowBranch) requireValue(!hub.busyCount(), 'Wait for active Copilot work before switching branches.', 'SESSION_BUSY');
                    return board.startStep(input);
                }),
                ...(board.skillSetup ? {
                    '/api/project-skill-setup/start': attachmentRoute(board.skillSetup.start),
                    '/api/project-skill-setup/finish': jsonRoute(async () => {
                        await board.skillSetup.finish();
                        return dashboardState();
                    })
                } : {}),
                '/api/close': jsonRoute(board.closeWork), '/api/context': jsonRoute(board.updateContext),
                '/api/wayfinder/recovery': jsonRoute(board.inspectWayfinderRecovery),
                '/api/wayfinder/recovery/clear': jsonRoute(board.clearRolledBackWayfinderJournal),
                '/api/wayfinder/recovery/claim': jsonRoute(board.recoverRejectedWayfinderClaim),
                '/api/outcome-notes': jsonRoute(board.updateOutcomeNotes),
                '/api/confirm': jsonRoute(board.confirmStep), '/api/retry': jsonRoute(board.allowRetry),
                '/api/complete': jsonRoute(board.completeStep), '/api/restore-chat': jsonRoute(board.restoreChat), '/api/choose': jsonRoute(board.choosePath),
                '/api/finish-workflow': jsonRoute(board.finishWorkflow),
                '/api/wayfinder/roadmap/propose': jsonRoute(board.proposeWayfinderRoadmap),
                '/api/wayfinder/roadmap/save': jsonRoute(board.saveWayfinderRoadmap, 512000),
                '/api/workflow-delivery': jsonRoute(async input => {
                    assertActive();
                    requireValue(!hub.busyCount(), 'Wait for active Copilot work before delivering a workflow.', 'SESSION_BUSY');
                    return board.workflowDelivery(input);
                }),
                '/api/settings/workflow-delivery': jsonRoute(board.setWorkflowDeliveryMode),
            } : {};
            const conversationWrites = board ? {
                '/api/freestyle/restart': jsonRoute(input => {
                    assertActive();
                    return board.restartFreestyle(input, (id, unlink) => hub.restartConversation(id, () => {
                        assertActive();
                        return unlink();
                    }, assertActive));
                }),
                '/api/freestyle/send': attachmentRoute(({ workId, settings, ...input }) =>
                    board.sendFreestyle(workId, (sessionId, reserveSession) => {
                        assertActive();
                        return hub.send(sessionId, input, {
                            workflowChat: true,
                            firstTurn: reserveSession && {
                                settings, assertProjectActive: assertActive,
                                persistSessionId: async id => {
                                    assertActive();
                                    const reservedId = await reserveSession(id);
                                    assertActive();
                                    return reservedId;
                                }
                            }
                        });
                    })),
                '/api/agent/send': attachmentRoute(async ({ sessionId, ...input }) => {
                    await ownedSession(sessionId);
                    return hub.send(sessionId, input, {
                        workflowChat: !board.skillSetup?.ownsSession(sessionId),
                        assertOwned: () => ownedSession(sessionId)
                    });
                }),
                '/api/agent/desktop-computer-use': sessionRoute((sessionId, { enabled }) => {
                    requireValue(!board.skillSetup?.ownsSession(sessionId), 'Desktop computer use is unavailable in project setup.', 'FORBIDDEN');
                    requireValue(typeof enabled === 'boolean', 'Choose whether desktop computer use should be enabled.');
                    return enabled ? hub.enableDesktopForChat(sessionId) : hub.disableDesktopForChat(sessionId);
                }),
                '/api/agent/settings': sessionRoute((sessionId, changes) => hub.configure(sessionId, changes, {
                    rememberPermissionMode: !board.skillSetup?.ownsSession(sessionId) && changes.permissionMode !== undefined
                })),
                '/api/agent/respond': sessionRoute((sessionId, answer) => hub.respond(sessionId, answer)),
                '/api/agent/compact': sessionRoute(sessionId => hub.compact(sessionId)),
                '/api/agent/abort': sessionRoute(sessionId => hub.abort(sessionId))
            } : {};
            const writes = board ? {
                ...settingsRoutes,
                ...setupRoutes,
                ...workflowWrites,
                ...conversationWrites,
                ...projectRoutes,
                ...(projects ? { '/api/projects/home': jsonRoute(async () => {
                    await projects.goHome();
                    return {};
                }) } : {})
            } : { ...homeRoutes, ...settingsRoutes, ...setupRoutes };
            if (request.method !== 'POST' || !Object.hasOwn(writes, request.url)) {
                json(404, { error: 'Endpoint not found.' });
                return;
            }
            if (request.headers['content-type'] !== 'application/json') {
                throw new WorkbenchError('INVALID_INPUT', 'Expected application/json.');
            }
            const { handle, limit } = writes[request.url];
            const body = await readBody(request, limit, 'Request too large.');
            let input;
            try {
                input = JSON.parse(body.toString('utf8'));
            } catch {
                throw new WorkbenchError('INVALID_INPUT', 'Invalid JSON body.');
            }
            if (request.url === '/api/choose' && input?.nextStepId === null) {
                completingWorkflow = true;
                response.setHeader('X-Workbench-Acceptance', 'rejected');
            }
            assertActive();
            const result = await handle(input);
            if (completingWorkflow) response.setHeader('X-Workbench-Acceptance', 'saved');
            json(200, result);
        } catch (error) {
            const status = ['FORBIDDEN', 'PERMISSION_MODE_REJECTED', 'BLOCKED_LINK'].includes(error.code) ? 403 : error.code === 'NOT_FOUND' ? 404
                : ['STALE_STATE', 'STALE_REPOSITORY', 'REPOSITORY_BUSY', 'STALE_ROADMAP', 'STORAGE_BUSY', 'STEP_BUSY', 'INVALID_STEP', 'SESSION_BUSY', 'SETUP_REQUIRED', 'PROJECT_BUSY',
                    'WAYFINDER_ROUTE_BLOCKED', 'WAYFINDER_COMMIT_FAILED', 'ROADMAP_COMMIT_FAILED', 'INVALID_TICKET', 'TRACKER_BUSY', 'TRACKER_CONFLICT'].includes(error.code) ? 409
                    : ['AGENT_UNAVAILABLE', 'SESSION_UNAVAILABLE'].includes(error.code) ? 503
                    : ['INVALID_INPUT', 'DELIVERY_VERIFICATION_REQUIRED', 'CLI_NOT_FOUND', 'SETUP_ACTION_FAILED'].includes(error.code) ? 400 : 500;
            // Rejected requests are answered to their caller; only report failures of the provider itself.
            if (status >= 500) {
                await reportError(error);
            }
            if (!response.headersSent) {
                if (completingWorkflow && error.acceptance === 'saved') response.setHeader('X-Workbench-Acceptance', 'saved');
                json(status, { code: error.code || 'INTERNAL_ERROR', error: error.message });
            }
        }
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
    });
    origin = `http://127.0.0.1:${server.address().port}`;
    server.on('error', error => { void reportError(error); });
    return {
        url: `${origin}/`,
        desktopProfile: profile,
        setProject(board, hub, workflowSelection, gitPanelVisibility) {
            acquisitionRequest?.download.cancel();
            active = { board, hub, workflowSelection, gitPanelVisibility, token: randomBytes(32).toString('hex') };
            for (const stream of streams) {
                stream.end();
            }
        },
        close: () => new Promise((resolve, reject) => {
            closing = true;
            acquisitionRequest?.download.cancel();
            clearTimeout(tabCloseTimer);
            server.close(error => error ? reject(error) : resolve());
            server.closeAllConnections();
        })
    };
}
