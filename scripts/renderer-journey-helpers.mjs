import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

export function rendererWaiter(contents, { attempts = 150, interval = 50 } = {}) {
    return async (expression, limit = attempts, snapshot) => {
        for (let attempt = 0; attempt < limit; attempt++) {
            const result = await contents.executeJavaScript(expression);
            if (result) return result;
            await delay(interval);
        }
        const message = `Renderer condition failed: ${expression}`;
        if (!snapshot) throw new Error(message);
        let values;
        try {
            values = await snapshot();
        } catch (cause) {
            throw new Error(`${message}\nRenderer wait values could not be collected.`, { cause });
        }
        if (!values || Array.isArray(values) || typeof values !== 'object'
            || !Object.entries(values).every(([key, value]) => /^[a-zA-Z][a-zA-Z0-9]*$/.test(key) && Number.isFinite(value))) {
            throw new Error(`${message}\nRenderer wait values must be a record of finite numbers.`);
        }
        throw new Error(`${message}\nRenderer wait values: ${JSON.stringify(values)}`);
    };
}
export const motionProfile = process.env.WORKBENCH_MOTION_PROFILE === '1';

export async function sampleMotion(label, workload = () => delay(9000)) {
    if (!motionProfile) return;
    const { app } = await import('electron');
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

export function inputControls(contents) {
    const pointer = (type, x, y, options = {}) => contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, ...options });
    const clickAt = async (x, y) => {
        await pointer('mousePressed', x, y, { button: 'left', clickCount: 1 });
        await pointer('mouseReleased', x, y, { button: 'left', clickCount: 1 });
    };
    const pressKey = async (key, windowsVirtualKeyCode, modifiers = 0) => {
        for (const type of ['keyDown', 'keyUp']) {
            await contents.debugger.sendCommand('Input.dispatchKeyEvent', {
                type, key, code: key, windowsVirtualKeyCode, modifiers
            });
        }
    };
    return { pointer, clickAt, pressKey, escape: () => pressKey('Escape', 27) };
}

export const resolveCssColor = `(scope, value) => {
    const probe = document.createElement('span');
    probe.style.color = value;
    scope.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
}`;

export const arrowEndLengths = `path => {
    const segments = [...path.getAttribute('d').matchAll(/[MLQ] ([^MLQ]+)/g)]
        .map(([, coordinates]) => coordinates.trim().split(/\\s+/).map(Number));
    const [start, firstBend] = segments;
    const lastBend = segments.at(-2);
    const end = segments.at(-1);
    const marker = document.getElementById(path.getAttribute('marker-end').slice(5, -1));
    const tip = marker.firstElementChild.getBBox();
    return [firstBend[0] - start[0], end[0] + tip.x + tip.width - Number(marker.getAttribute('refX')) - lastBend.at(-2)];
}`;

export async function assertWorkflowLabelsClear(contents, wayfinder = true) {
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
