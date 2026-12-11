import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { app, BrowserWindow } from 'electron';

app.commandLine.appendSwitch('enable-precise-memory-info');
const server = createServer(async (request, response) => {
    if (request.url === '/proof.mjs') {
        response.setHeader('Content-Type', 'text/javascript');
        response.end(await readFile(new URL('../src/git-history-graph.mjs', import.meta.url)));
    } else if (request.url === '/git-history-display.mjs') {
        response.setHeader('Content-Type', 'text/javascript');
        response.end(await readFile(new URL('../src/git-history-display.mjs', import.meta.url)));
    } else if (request.url === '/graph.css') {
        response.setHeader('Content-Type', 'text/css');
        response.end(await readFile(new URL('../src/git-panel.css', import.meta.url)));
    } else if (request.url === '/') {
        response.setHeader('Content-Type', 'text/html');
        response.end(`<!doctype html><meta charset="utf-8"><title>Git graph proof</title>
            <link rel="stylesheet" href="/graph.css"><div id="graph"></div><script type="module">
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
    assert.deepEqual(before, [['merge', '8', '12'], ['main', '8', '36']]);
    await evaluate(`graph.append([
        { id: 'topic', parents: ['base'], subject: 'Topic change' },
        { id: 'base', parents: [], subject: 'Root' }
    ])`);
    assert.deepEqual((await positions()).slice(0, 2), before, 'Appending parents must not move existing vertices');
    assert.deepEqual(await positions(), [
        ['merge', '8', '12'], ['main', '8', '36'], ['topic', '24', '60'], ['base', '8', '84']
    ]);
    assert.equal(await evaluate(`(() => {
        const lane = document.querySelector('circle[data-vertex="topic"]');
        const previousLane = document.querySelector('circle[data-vertex="merge"]');
        const label = document.querySelector('[data-commit="topic"] .git-history-subject');
        const laneX = Number(lane.getAttribute('cx'));
        return Math.abs(label.getBoundingClientRect().left - lane.ownerSVGElement.getBoundingClientRect().left
            - laneX - (laneX - Number(previousLane.getAttribute('cx')))) < 1;
    })()`), true, 'Commit text starts one branch lane beyond the graph');
    const appearance = await evaluate(`(() => {
        const edge = (from, to) => document.querySelector(\`path[data-from="\${from}"][data-to="\${to}"]\`);
        const vertex = id => document.querySelector(\`circle[data-vertex="\${id}"]\`);
        const bendAtQuarterRow = (from, to) => {
            const path = edge(from, to);
            const start = path.getPointAtLength(0);
            let low = 0, high = path.getTotalLength();
            const end = path.getPointAtLength(high);
            while (high - low > 0.01) {
                const mid = (low + high) / 2;
                if (path.getPointAtLength(mid).y < start.y + 6) low = mid;
                else high = mid;
            }
            return Math.abs(path.getPointAtLength(high).x - start.x) / Math.abs(end.x - start.x);
        };
        return {
            splitBend: bendAtQuarterRow('merge', 'topic'),
            joinBend: bendAtQuarterRow('topic', 'base'),
            main: getComputedStyle(vertex('main')).fill,
            topic: getComputedStyle(vertex('topic')).fill,
            splitColor: getComputedStyle(edge('merge', 'topic')).stroke,
            joinColor: getComputedStyle(edge('topic', 'base')).stroke
        };
    })()`);
    assert.ok(appearance.splitBend < 0.09, 'A branch split bends gradually away from its lane');
    assert.ok(appearance.joinBend < 0.09, 'A branch join bends gradually away from its lane');
    assert.notEqual(appearance.main, appearance.topic, 'Parallel lanes have distinct colors');
    assert.equal(appearance.splitColor, appearance.topic, 'Split carries the new lane color');
    assert.equal(appearance.joinColor, appearance.topic, 'Join carries the merging lane color');

    const manyColors = await evaluate(`(() => {
        const element = document.createElement('div');
        document.body.append(element);
        const many = mountGraph(element);
        const parents = Array.from({ length: 64 }, (_, i) => 'branch' + i);
        const colors = () => Array.from(element.querySelectorAll('path[data-from="many-merge"]'),
            edge => getComputedStyle(edge).stroke);
        many.append([
            { id: 'many-merge', parents, subject: 'Many branches' },
            ...parents.map(id => ({ id, parents: ['root'], subject: id }))
        ]);
        const before = colors();
        many.append([{ id: 'root', parents: [], subject: 'Root' }]);
        const after = colors();
        element.remove();
        return { before, after };
    })()`);
    assert.equal(new Set(manyColors.before).size, 64, 'Parallel lanes do not cycle a fixed palette');
    assert.deepEqual(manyColors.after, manyColors.before, 'Loaded parallel lanes keep their colors when the shared root loads');
    await evaluate(`document.querySelector('[data-commit="main"]').click()`);
    assert.equal(await evaluate(`document.querySelector('[aria-selected="true"]')?.dataset.commit`), 'main');
    assert.equal(await evaluate(`document.querySelector('[role="listbox"]')?.getAttribute('aria-label')`), 'Commit history');
    assert.equal(await evaluate(`document.activeElement.getAttribute('aria-label')`), 'Main change (main)');
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
        { key: 'ArrowDown', bubbles: true, cancelable: true }))`);
    assert.equal(await evaluate(`document.activeElement.dataset.commit`), 'topic');
    assert.equal(await evaluate(`document.activeElement.getAttribute('aria-selected')`), 'true');
    const focusSnapshot = () => evaluate(`({
        activeTag: document.activeElement?.tagName,
        activeCommit: document.activeElement?.dataset.commit,
        selectedCommit: document.querySelector('#graph [aria-selected="true"]')?.dataset.commit,
        topicMounted: Boolean(document.querySelector('#graph [data-commit="topic"]')),
        scrollTop: document.querySelector('#graph').scrollTop,
        hasFocus: document.hasFocus()
    })`);
    const inlineDetail = await evaluate(`(async () => {
        const previouslyFocused = document.activeElement;
        const element = document.createElement('div');
        element.style.height = '320px';
        document.body.append(element);
        const detail = document.createElement('div');
        detail.id = 'inline-detail-proof';
        detail.hidden = true;
        detail.style.height = '24px';
        const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const graph = mountGraph(element, { detail, onSelect: commit => graph.showDetail(commit.id) });
        graph.append([
            { id: 'a', parents: ['b'], subject: 'A' },
            { id: 'b', parents: ['c'], subject: 'B' },
            { id: 'c', parents: [], subject: 'C' }
        ]);
        await frame();
        const trigger = element.querySelector('[data-commit="b"]');
        const row = element.querySelector('[data-commit="c"]');
        const edge = element.querySelector('[data-from="b"][data-to="c"]');
        const vertex = element.querySelector('[data-vertex="c"]');
        const initialTop = row.offsetTop;
        trigger.click();
        const focused = document.activeElement === trigger;
        const expanded = trigger.getAttribute('aria-expanded');
        detail.style.height = '72px';
        await frame();
        const sameNodes = trigger === element.querySelector('[data-commit="b"]')
            && row === element.querySelector('[data-commit="c"]')
            && edge === element.querySelector('[data-from="b"][data-to="c"]')
            && vertex === element.querySelector('[data-vertex="c"]');
        const shifts = [
            row.offsetTop - initialTop,
            Number(vertex.getAttribute('cy')) - initialTop - 12,
            edge.getPointAtLength(edge.getTotalLength()).y - initialTop - 12
        ];
        let detailHeightReads = 0;
        const { get: readDetailHeight } = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
        Object.defineProperty(detail, 'offsetHeight', { get() {
            detailHeightReads++;
            return readDetailHeight.call(this);
        } });
        detail.inert = true;
        detail.style.borderBlock = '2px solid';
        detail.style.height = '32px';
        await frame();
        const collapsedShift = row.offsetTop - initialTop;
        const collapsing = trigger.getAttribute('aria-expanded') === 'false';
        graph.showDetail();
        const reset = row.offsetTop === initialTop && trigger.getAttribute('aria-expanded') === 'false';
        element.remove();
        previouslyFocused.focus({ preventScroll: true });
        return { focused, expanded, sameNodes, shifts, collapsedShift, collapsing, reset, detailHeightReads };
    })()`);
    assert.deepEqual(inlineDetail, {
        focused: true, expanded: 'true', sameNodes: true, shifts: [72, 72, 72],
        collapsedShift: 36, collapsing: true, reset: true, detailHeightReads: 0
    });
    const focusAfterDetail = await focusSnapshot();
    const batchedUpdate = await evaluate(`new Promise(resolve => {
        const element = document.createElement('div');
        document.body.append(element);
        const graph = mountGraph(element);
        graph.append([{ id: 'old', parents: [], subject: 'Old history' }]);
        const records = [];
        const observer = new MutationObserver(changes => records.push(...changes));
        observer.observe(element, { childList: true, subtree: true });
        graph.update({
            reset: true,
            metadata: { refs: [{ name: 'refs/heads/main', oid: 'selected' }],
                head: { oid: 'selected', branch: 'main' }, complete: false },
            append: [{ id: 'selected', parents: [], subject: 'Selected commit' },
                { id: 'older', parents: [], subject: 'Older commit' }],
            workingChanges: 1,
            select: 'older'
        });
        setTimeout(() => {
            const addedRows = records.flatMap(record => Array.from(record.addedNodes))
                .filter(node => node.matches?.('button[data-commit]')).length;
            const result = {
                addedRows,
                selected: element.querySelector('[aria-selected="true"]')?.dataset.commit,
                selectedLabel: element.querySelector('[data-commit="selected"]')?.getAttribute('aria-label'),
                working: element.querySelector('[data-working-changes]')?.getAttribute('aria-setsize')
            };
            observer.disconnect();
            element.remove();
            resolve(result);
        }, 0);
    })`);
    assert.equal(batchedUpdate.addedRows, 2, 'A combined reset/metadata/append/select update renders commit rows once');
    assert.equal(batchedUpdate.selected, 'older');
    assert.equal(batchedUpdate.selectedLabel, 'Selected commit (selected); heads/main, HEAD: main');
    assert.equal(batchedUpdate.working, '-1');
    const focusAfterBatch = await focusSnapshot();
    await evaluate(`graph.append([
        { id: 'octopus', parents: ['p', 'q', 's'], subject: 'Independent octopus' },
        { id: 'p', parents: ['ancestor'], subject: 'First side' }
    ])`);
    const octopusBefore = await positions();
    const focusBeforePage = await focusSnapshot();
    await evaluate(`graph.append([
        { id: 'q', parents: ['ancestor'], subject: 'Second side' },
        { id: 's', parents: ['ancestor'], subject: 'Third side' },
        { id: 'ancestor', parents: [], subject: 'Ancestor' }
    ])`);
    const octopusAfter = await positions();
    assert.deepEqual(octopusAfter.slice(0, 4), octopusBefore.slice(0, 4), 'The original history stays in place');
    const focusAfterPage = await focusSnapshot();
    assert.equal(focusAfterPage.activeCommit, 'topic', `Append preserves selection and focus [DEBUG-graph-focus] ${
        JSON.stringify({ focusAfterDetail, focusAfterBatch, focusBeforePage, focusAfterPage })}`);
    assert.deepEqual(octopusAfter.slice(4).map(([id, , y]) => [id, y]), [
        ['octopus', '108'], ['p', '132'], ['q', '156'], ['s', '180'], ['ancestor', '204']
    ]);
    const [octopusLane, firstLane, secondLane, thirdLane] = octopusAfter.slice(4).map(([, x]) => x);
    assert.equal(octopusLane, firstLane);
    assert.notEqual(octopusLane, octopusAfter[0][1], 'The disconnected history does not take the primary branch lane');
    assert.equal(new Set([firstLane, secondLane, thirdLane]).size, 3, 'All three octopus parents follow separate lanes');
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
    await evaluate(`new Promise(resolve => {
        largeElement.scrollTop = 320000;
        largeElement.dispatchEvent(new Event('scroll'));
        requestAnimationFrame(resolve);
    })`);
    assert.equal(await evaluate(`largeElement.querySelector('[data-commit="r2499"]')?.getAttribute('aria-posinset')`), '10000');
    assert.ok(await evaluate(`largeElement.querySelectorAll('[data-commit]').length <= 80`));
    console.log(JSON.stringify({ environment: { electron: process.versions.electron, chromium: process.versions.chrome,
        node: process.versions.node, platform: process.platform, arch: process.arch },
        native: { ...metrics, ...large, navigation } }));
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
