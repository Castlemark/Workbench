import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { app, shell } from 'electron';
import { openBrowser } from '../src/open-browser.mjs';

app.whenReady().then(async () => {
    const visited = Promise.withResolvers();
    const pathname = `/workbench-browser-${randomUUID()}`;
    const server = createServer((request, response) => {
        if (request.method !== 'GET' || request.url !== pathname) {
            response.writeHead(404).end();
            return;
        }
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
            .end('Workbench default-browser smoke check passed. You can close this tab.');
        visited.resolve();
    });
    let timeout;
    try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const opening = openBrowser(`http://127.0.0.1:${server.address().port}${pathname}`, url => shell.openExternal(url));
        await Promise.race([Promise.all([opening, visited.promise]), new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error('The system browser did not reach the smoke page.')), 12000);
        })]);
        console.log('The system browser reached the smoke page.');
    } finally {
        clearTimeout(timeout);
        server.close();
    }
}).catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => app.exit(process.exitCode ?? 0));
