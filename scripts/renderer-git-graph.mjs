import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { app, BrowserWindow } from 'electron';

app.commandLine.appendSwitch('enable-precise-memory-info');
const server = createServer(async (request, response) => {
    const modules = {
        '/proof.mjs': './fixtures/git-graph-proof.mjs',
        '/dagre.mjs': '../node_modules/@dagrejs/dagre/dist/dagre.esm.js',
        '/dagre-worker.mjs': './fixtures/git-graph-dagre-worker.mjs'
    };
    if (modules[request.url]) {
        response.setHeader('Content-Type', 'text/javascript');
        response.end(await readFile(new URL(modules[request.url], import.meta.url)));
    } else if (request.url === '/') {
        response.setHeader('Content-Type', 'text/html');
        response.end(`<!doctype html><meta charset="utf-8"><title>Git graph proof</title>
            <div id="graph"></div><script type="module">
            import { mountGraph } from '/proof.mjs';
            window.mountGraph = mountGraph;
            window.graph = mountGraph(document.querySelector('#graph'));
            window.ready = true;
            </script>`);
    } else {
        response.writeHead(404).end();
    }
});

async function run() {
let window;
try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    window = new BrowserWindow({ show: false, width: 1000, height: 800,
        webPreferences: { backgroundThrottling: false } });
    const contents = window.webContents;
    await window.loadURL(`http://127.0.0.1:${server.address().port}`);
    const evaluate = source => contents.executeJavaScript(source);
    await evaluate(`new Promise((resolve, reject) => {
        const deadline = Date.now() + 5000;
        const check = () => window.ready ? resolve() : Date.now() > deadline
            ? reject(new Error('Proof did not load')) : setTimeout(check, 10);
        check();
    })`);
    await evaluate(`graph.append([
        { id: 'merge', parents: ['main', 'topic'], subject: 'Merge topic' },
        { id: 'main', parents: ['base'], subject: 'Main change' }
    ])`);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[data-commit]'),
        row => row.dataset.commit)`), ['merge', 'main']);
    const positions = () => evaluate(`Array.from(document.querySelectorAll('circle'),
        node => [node.dataset.vertex, node.getAttribute('cx'), node.getAttribute('cy')])`);
    const before = await positions();
    assert.deepEqual(before, [['merge', '12', '16'], ['main', '12', '48']]);
    await evaluate(`graph.append([
        { id: 'topic', parents: ['base'], subject: 'Topic change' },
        { id: 'base', parents: [], subject: 'Root' }
    ])`);
    assert.deepEqual((await positions()).slice(0, 2), before, 'Appending parents must not move existing vertices');
    assert.deepEqual(await positions(), [
        ['merge', '12', '16'], ['main', '12', '48'], ['topic', '36', '80'], ['base', '12', '112']
    ]);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('path'),
        edge => [edge.dataset.from, edge.dataset.to, edge.getAttribute('d')])`), [
        ['merge', 'main', 'M12,16 L12,32 L12,48'],
        ['merge', 'topic', 'M12,16 L36,32 L36,80'],
        ['main', 'base', 'M12,48 L12,64 L12,112'],
        ['topic', 'base', 'M36,80 L12,96 L12,112']
    ]);
    await evaluate(`document.querySelector('[data-commit="main"]').click()`);
    assert.equal(await evaluate(`document.querySelector('[aria-selected="true"]')?.dataset.commit`), 'main');
    assert.equal(await evaluate(`document.querySelector('[role="listbox"]')?.getAttribute('aria-label')`), 'Commit history');
    assert.equal(await evaluate(`document.activeElement.getAttribute('aria-label')`), 'Main change (main)');
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
        { key: 'ArrowDown', bubbles: true, cancelable: true }))`);
    assert.equal(await evaluate(`document.activeElement.dataset.commit`), 'topic');
    assert.equal(await evaluate(`document.activeElement.getAttribute('aria-selected')`), 'true');
    await evaluate(`graph.append([
        { id: 'octopus', parents: ['p', 'q', 's'], subject: 'Independent octopus' },
        { id: 'p', parents: ['ancestor'], subject: 'First side' }
    ])`);
    const octopusBefore = await positions();
    await evaluate(`graph.append([
        { id: 'q', parents: ['ancestor'], subject: 'Second side' },
        { id: 's', parents: ['ancestor'], subject: 'Third side' },
        { id: 'ancestor', parents: [], subject: 'Ancestor' }
    ])`);
    assert.deepEqual((await positions()).slice(0, 6), octopusBefore);
    assert.equal(await evaluate(`document.activeElement.dataset.commit`), 'topic', 'Append preserves selection and focus');
    assert.deepEqual((await positions()).slice(4), [
        ['octopus', '12', '144'], ['p', '12', '176'],
        ['q', '36', '208'], ['s', '60', '240'], ['ancestor', '12', '272']
    ]);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('path[data-from="octopus"]'),
        edge => edge.dataset.to)`), ['p', 'q', 's']);
    console.log('Git graph proof: merge topology, pagination and keyboard selection passed');
    const metrics = await evaluate(`(() => {
        const fixture = Array.from({ length: 2500 }, (_, i) => [
            { id: 'm' + i, parents: ['a' + i, 'b' + i], subject: 'Merge ' + i },
            { id: 'a' + i, parents: ['r' + i], subject: 'Main ' + i },
            { id: 'b' + i, parents: ['r' + i], subject: 'Topic ' + i },
            { id: 'r' + i, parents: i === 2499 ? [] : ['m' + (i + 1)], subject: 'Base ' + i }
        ]).flat();
        window.fixture = fixture;
        const element = document.createElement('div');
        document.body.append(element);
        window.largeGraph = mountGraph(element);
        window.largeElement = element;
        const heapBefore = performance.memory.usedJSHeapSize;
        const start = performance.now();
        largeGraph.append(fixture.slice(0, 250));
        return { firstPageMs: performance.now() - start, heapBefore,
            mounted: element.querySelectorAll('[data-commit]').length };
    })()`);
    assert.ok(metrics.mounted <= 80, `Mount a bounded viewport, not every loaded row: ${metrics.mounted}`);
    assert.ok(metrics.firstPageMs < 200, `First append exceeds 200 ms: ${metrics.firstPageMs}`);
    const large = await evaluate(`(() => {
        const start = performance.now();
        let maxAppendMs = 0;
        for (let offset = 250; offset < fixture.length; offset += 250) {
            const pageStart = performance.now();
            largeGraph.append(fixture.slice(offset, offset + 250));
            maxAppendMs = Math.max(maxAppendMs, performance.now() - pageStart);
        }
        return { remainingMs: performance.now() - start, maxAppendMs,
            heapAfter: performance.memory.usedJSHeapSize,
            rows: largeElement.querySelector('[role="option"]').getAttribute('aria-setsize') };
    })()`);
    assert.equal(large.rows, '10000');
    assert.ok(metrics.firstPageMs + large.remainingMs < 1000, JSON.stringify({ metrics, large }));
    assert.ok(large.maxAppendMs < 200, JSON.stringify(large));
    assert.ok(large.heapAfter - metrics.heapBefore < 128 * 1024 * 1024, 'Renderer JS heap growth < 128 MiB');
    const navigation = await evaluate(`(() => {
        largeElement.querySelector('[data-commit="m0"]').click();
        const start = performance.now();
        for (let i = 0; i < 20; i++) document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
            { key: 'ArrowDown', bubbles: true, cancelable: true }));
        return { ms: performance.now() - start, selected: document.activeElement.dataset.commit,
            pos: document.activeElement.getAttribute('aria-posinset'),
            selectedState: document.activeElement.getAttribute('aria-selected'),
            label: document.activeElement.getAttribute('aria-label') };
    })()`);
    assert.equal(navigation.selected, 'm5');
    assert.equal(navigation.pos, '21');
    assert.equal(navigation.selectedState, 'true');
    assert.equal(navigation.label, 'Merge 5 (m5)');
    assert.ok(navigation.ms < 200, JSON.stringify(navigation));
    await evaluate(`largeElement.scrollTop = 320000; largeElement.dispatchEvent(new Event('scroll'))`);
    assert.equal(await evaluate(`largeElement.querySelector('[data-commit="r2499"]')?.getAttribute('aria-posinset')`), '10000');
    assert.ok(await evaluate(`largeElement.querySelectorAll('[data-commit]').length <= 80`));
    const dagre = await evaluate(`new Promise((resolve, reject) => {
        const worker = new Worker('/dagre-worker.mjs', { type: 'module' });
        let progress;
        const timer = setTimeout(() => {
            worker.terminate();
            resolve({ ...progress, fullHistory: 'exceeded 5000 ms worker budget' });
        }, 5000);
        worker.onmessage = ({ data }) => {
            progress = data;
            if (data.fullHistory) { clearTimeout(timer); worker.terminate(); resolve(data); }
        };
        worker.onerror = event => {
            clearTimeout(timer); worker.terminate(); reject(new Error(event.message));
        };
        worker.postMessage(fixture);
    })`);
    console.log(JSON.stringify({ environment: { electron: process.versions.electron, chromium: process.versions.chrome,
        node: process.versions.node, platform: process.platform, arch: process.arch },
        native: { ...metrics, ...large, navigation }, dagre }));
} finally {
    window?.destroy();
    server.close();
}
}

app.on('window-all-closed', () => {});
app.whenReady().then(run).catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => app.exit(process.exitCode ?? 0));
