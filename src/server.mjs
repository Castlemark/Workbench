import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { WorkbenchError } from './store.mjs';

const assets = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/ticket.html': ['index.html', 'text/html; charset=utf-8'],
    '/ticket.mjs': ['ticket.mjs', 'text/javascript; charset=utf-8'],
    '/navigation.mjs': ['navigation.mjs', 'text/javascript; charset=utf-8'],
    '/markdown.mjs': ['markdown.mjs', 'text/javascript; charset=utf-8'],
    '/preview.mjs': ['preview.mjs', 'text/javascript; charset=utf-8'],
    '/vendor/markdown-it.mjs': ['vendor/markdown-it.mjs', 'text/javascript; charset=utf-8'],
    '/client.mjs': ['client.mjs', 'text/javascript; charset=utf-8'],
    '/chat.mjs': ['chat.mjs', 'text/javascript; charset=utf-8'],
    '/project-picker.mjs': ['project-picker.mjs', 'text/javascript; charset=utf-8'],
    '/side-tab.mjs': ['side-tab.mjs', 'text/javascript; charset=utf-8'],
    '/tooltip.mjs': ['tooltip.mjs', 'text/javascript; charset=utf-8'],
    '/insights.mjs': ['insights.mjs', 'text/javascript; charset=utf-8'],
    '/context.mjs': ['context.mjs', 'text/javascript; charset=utf-8'],
    '/graph.mjs': ['graph.mjs', 'text/javascript; charset=utf-8'],
    '/workflows.mjs': ['workflows.mjs', 'text/javascript; charset=utf-8'],
    '/style.css': ['style.css', 'text/css; charset=utf-8']
};

const largeBodies = new Set(['/api/start', '/api/agent/send']);

function authorized(supplied, token) {
    const value = Buffer.from(String(supplied || ''));
    return value.length === token.length && timingSafeEqual(value, Buffer.from(token));
}

export async function serveWorkbench(initialBoard, reportError, initialHub, projects, {
    checkSetup, signIn, signInStatus, cancelSignIn, installSkills, editorSetup, onLastTabClosed, port = 0
} = {}) {
    let active = { board: initialBoard, hub: initialHub, token: randomBytes(32).toString('hex') };
    const streams = new Set();
    let connectedTabs = 0;
    let tabCloseTimer;
    let closing = false;
    const homeAssets = {
        '/': ['home.html', 'text/html; charset=utf-8'],
        '/home.mjs': ['home.mjs', 'text/javascript; charset=utf-8'],
        '/project-picker.mjs': assets['/project-picker.mjs'],
        '/side-tab.mjs': assets['/side-tab.mjs'],
        '/tooltip.mjs': assets['/tooltip.mjs'],
        '/style.css': assets['/style.css']
    };
    const projectRoutes = projects ? {
        '/api/projects/add': () => projects.add(),
        '/api/projects/open': input => projects.open(input),
        '/api/projects/remove': input => projects.remove(input)
    } : {};
    const homeRoutes = {
        ...projectRoutes,
        ...(signIn ? { '/api/setup/sign-in': () => signIn() } : {}),
        ...(cancelSignIn ? {
            '/api/setup/cancel-sign-in': async () => {
                await cancelSignIn();
                return checkSetup();
            }
        } : {}),
        ...(installSkills ? { '/api/setup/install-skills': () => installSkills() } : {}),
        ...(editorSetup ? {
            '/api/editor/pair': editorSetup.pair,
            '/api/editor/disconnect': editorSetup.disconnect
        } : {})
    };
    let origin;
    const server = http.createServer(async (request, response) => {
        const context = active;
        const { board, hub, editorBridge, token } = context;
        const pageAssets = board ? assets : homeAssets;
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('X-Content-Type-Options', 'nosniff');
        response.setHeader('Referrer-Policy', 'no-referrer');
        response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'");
        function json(status, data) {
            response.writeHead(status, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify(data));
        }
        try {
            if (request.headers.host !== new URL(origin).host) {
                throw new WorkbenchError('FORBIDDEN', 'Invalid request host.');
            }
            if (request.method === 'GET' && Object.hasOwn(pageAssets, request.url)) {
                const [file, type] = pageAssets[request.url];
                let contents = await readFile(new URL(file, import.meta.url), 'utf8');
                if (request.url === '/' || request.url === '/ticket.html') {
                    const header = await readFile(new URL('header.html', import.meta.url), 'utf8');
                    contents = contents.replace('<!-- WORKBENCH_HEADER -->', () => header.trimEnd());
                    contents = contents.replace('__REQUEST_TOKEN__', token);
                    if (onLastTabClosed) {
                        contents = contents.replace('</head>', '    <script type="module" src="/side-tab.mjs"></script>\n</head>');
                    }
                }
                response.writeHead(200, { 'Content-Type': type });
                response.end(contents);
                return;
            }
            const url = new URL(request.url, origin);
            // EventSource cannot send headers, so only event streams accept the token as a query parameter.
            const streaming = request.method === 'GET' && url.pathname === '/api/agent/events';
            const trackingTab = onLastTabClosed && request.method === 'GET' && url.pathname === '/api/side-tab/events';
            const supplied = streaming || trackingTab ? url.searchParams.get('token') : request.headers['x-workbench-token'];
            if (!authorized(supplied, token) || (request.headers.origin && request.headers.origin !== origin)) {
                throw new WorkbenchError('FORBIDDEN', 'Invalid request origin or token.');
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
            if (request.method === 'GET' && request.url === '/api/projects' && projects) {
                json(200, await projects.list());
                return;
            }
            if (!board && request.method === 'GET' && request.url === '/api/setup' && checkSetup) {
                json(200, await checkSetup());
                return;
            }
            if (!board && request.method === 'GET' && request.url === '/api/setup/sign-in' && signInStatus) {
                json(200, signInStatus());
                return;
            }
            if (!board && request.method === 'GET' && request.url === '/api/editor/status' && editorSetup) {
                json(200, await editorSetup.status());
                return;
            }
            if (!board && !Object.hasOwn(homeRoutes, request.url)) {
                json(404, { error: 'Endpoint not found.' });
                return;
            }
            async function ownedSession(sessionId) {
                if (typeof sessionId !== 'string' || !await board.ownsSession(sessionId)) {
                    throw new WorkbenchError('NOT_FOUND', 'Session not found for an open work item.');
                }
                return sessionId;
            }
            if (streaming) {
                const sessionId = await ownedSession(url.searchParams.get('sessionId'));
                if (context !== active) {
                    throw new WorkbenchError('FORBIDDEN', 'The project has changed. Reload Workbench.');
                }
                let unsubscribe = () => {};
                response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
                const write = event => response.write(`data: ${JSON.stringify(event)}\n\n`);
                const heartbeat = setInterval(() => response.write(': keep-alive\n\n'), 15000);
                streams.add(response);
                response.on('close', () => {
                    streams.delete(response);
                    clearInterval(heartbeat);
                    unsubscribe();
                });
                try {
                    unsubscribe = await hub.subscribe(sessionId, write);
                    if (response.destroyed) {
                        unsubscribe();
                    }
                } catch (error) {
                    write({ type: 'workbench.error', data: { message: error.message } });
                    response.end();
                }
                return;
            }
            if (request.method === 'GET' && url.pathname === '/api/agent/catalog') {
                json(200, await hub.catalog());
                return;
            }
            if (request.method === 'GET' && url.pathname === '/api/agent/info') {
                json(200, await hub.sessionInfo(await ownedSession(url.searchParams.get('sessionId'))));
                return;
            }
            if (request.method === 'GET' && url.pathname === '/api/agent/mcp') {
                json(200, await hub.mcpInfo(await ownedSession(url.searchParams.get('sessionId'))));
                return;
            }
            if (request.method === 'GET' && url.pathname === '/api/editor/status' && editorBridge) {
                json(200, await editorBridge.status());
                return;
            }
            if (request.method === 'GET' && url.pathname === '/api/agent/activity') {
                const entries = Object.entries(hub.activity());
                const owned = await Promise.all(entries.map(([sessionId]) => board.ownsSession(sessionId)));
                json(200, Object.fromEntries(entries.filter((_, index) => owned[index])));
                return;
            }
            if (request.method === 'GET' && request.url === '/api/state') {
                json(200, await board.getState());
                return;
            }
            if (request.method === 'GET' && ['/api/ticket', '/api/document'].includes(url.pathname)) {
                if ([...url.searchParams.keys()].length !== 1 || !url.searchParams.has('source')) {
                    throw new WorkbenchError('INVALID_INPUT', 'Provide exactly one document source.');
                }
                json(200, await board.getDocument({ source: url.searchParams.get('source') }));
                return;
            }
            if (request.method === 'GET' && url.pathname === '/api/git') {
                if ([...url.searchParams.keys()].length !== 1 || !url.searchParams.has('workId')) {
                    throw new WorkbenchError('INVALID_INPUT', 'Provide exactly one work item.');
                }
                json(200, await board.getGitActivity({ workId: url.searchParams.get('workId') }));
                return;
            }
            const routes = board ? {
                '/api/create': board.createWork, '/api/start': board.startStep,
                '/api/close': board.closeWork, '/api/context': board.updateContext,
                '/api/confirm': board.confirmStep, '/api/retry': board.allowRetry,
                '/api/complete': board.completeStep, '/api/choose': board.choosePath,
                '/api/agent/send': async ({ sessionId, ...input }) => hub.send(await ownedSession(sessionId), input),
                '/api/agent/settings': async ({ sessionId, ...changes }) => hub.configure(await ownedSession(sessionId), changes),
                '/api/agent/respond': async ({ sessionId, ...answer }) => hub.respond(await ownedSession(sessionId), answer),
                '/api/agent/compact': async ({ sessionId }) => hub.compact(await ownedSession(sessionId)),
                '/api/agent/abort': async ({ sessionId }) => hub.abort(await ownedSession(sessionId)),
                ...(editorBridge ? {
                    '/api/editor/pair': editorBridge.pair,
                    '/api/editor/disconnect': editorBridge.disconnect,
                    '/api/editor/diff': editorBridge.openDiff
                } : {}),
                ...projectRoutes,
                ...(projects ? { '/api/projects/home': async () => {
                    await projects.goHome();
                    return {};
                } } : {})
            } : homeRoutes;
            if (request.method !== 'POST' || !Object.hasOwn(routes, request.url)) {
                json(404, { error: 'Endpoint not found.' });
                return;
            }
            if (request.headers['content-type'] !== 'application/json') {
                throw new WorkbenchError('INVALID_INPUT', 'Expected application/json.');
            }
            const chunks = [];
            let size = 0;
            for await (const chunk of request) {
                size += chunk.length;
                if (size > (largeBodies.has(request.url) ? 26214400 : 65536)) {
                    throw new WorkbenchError('INVALID_INPUT', 'Request too large.');
                }
                chunks.push(chunk);
            }
            let input;
            try {
                input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            } catch {
                throw new WorkbenchError('INVALID_INPUT', 'Invalid JSON body.');
            }
            if (context !== active) {
                throw new WorkbenchError('FORBIDDEN', 'The project has changed. Reload Workbench.');
            }
            json(200, await routes[request.url](input));
        } catch (error) {
            const status = error.code === 'FORBIDDEN' ? 403 : error.code === 'NOT_FOUND' ? 404
                : ['STALE_STATE', 'STORAGE_BUSY', 'STEP_BUSY', 'INVALID_STEP', 'SESSION_BUSY', 'SETUP_REQUIRED', 'PROJECT_BUSY'].includes(error.code) ? 409
                    : ['AGENT_UNAVAILABLE', 'SESSION_UNAVAILABLE'].includes(error.code) ? 503
                    : ['INVALID_INPUT', 'CLI_NOT_FOUND', 'SETUP_ACTION_FAILED'].includes(error.code) ? 400 : 500;
            // Rejected requests are answered to their caller; only report failures of the provider itself.
            if (status >= 500) {
                await reportError(error);
            }
            if (!response.headersSent) {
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
        setProject(board, hub, editorBridge) {
            active.editorBridge?.disconnect();
            editorSetup?.disconnect();
            active = { board, hub, editorBridge, token: randomBytes(32).toString('hex') };
            for (const stream of streams) {
                stream.end();
            }
        },
        close: () => new Promise((resolve, reject) => {
            closing = true;
            active.editorBridge?.disconnect();
            editorSetup?.disconnect();
            clearTimeout(tabCloseTimer);
            server.close(error => error ? reject(error) : resolve());
            server.closeAllConnections();
        })
    };
}
