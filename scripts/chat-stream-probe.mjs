import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const p95 = values => values.toSorted((a, b) => a - b)[Math.ceil(values.length * .95) - 1];
const isFullLayout = event => event.name === 'Layout' && event.ph === 'X' && event.args.beginData?.partialLayout === false;

async function traceChat(contents, action, record) {
    const cdp = (method, params) => contents.debugger.sendCommand(method, params);
    const complete = Promise.withResolvers();
    const collect = (_event, method, params) => {
        if (method === 'Tracing.dataCollected') {
            for (const event of params.value) record(event);
        }
        if (method === 'Tracing.tracingComplete') complete.resolve();
    };
    contents.debugger.on('message', collect);
    try {
        await cdp('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline.stack' });
        try {
            await action();
        } finally {
            await cdp('Tracing.end');
            await complete.promise;
        }
    } finally {
        contents.debugger.removeListener('message', collect);
    }
}

async function measureStyleScope(contents, action, matches) {
    let max = 0;
    await traceChat(contents, action, event => {
        if (event.name === 'UpdateLayoutTree' && event.ph === 'X' && matches(event.args.beginData?.stackTrace ?? [])) {
            max = Math.max(max, event.args.elementCount);
        }
    });
    return max;
}

export async function profileChatTransitions(contents, { emit, until }) {
    const js = code => contents.executeJavaScript(code);
    const cdp = (method, params) => contents.debugger.sendCommand(method, params);
    const log = `document.querySelector('#chat-log')`;
    const pending = `document.querySelector('#chat-pending-reveal')`;
    const metrics = async () => Object.fromEntries((await cdp('Performance.getMetrics')).metrics
        .map(({ name, value }) => [name, value]));
    const start = Date.now();
    const toolTimestamp = (index, minute) => new Date(start + (minute * 60 + index) * 1000).toISOString();
    const emitTool = (index, label, minute = 0) => {
        const toolCallId = `${label}-${index}`;
        emit('tool.execution_start', { toolCallId, toolName: minute ? 'edit' : 'view', title: label, summary: `Fixture ${index}.md` });
        emit('tool.execution_complete', { toolCallId, success: true, result: label,
            ...(minute && { modifiedFiles: [`Fixture ${index}.md`] }) }, toolTimestamp(index, minute));
    };
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    for (let index = 0; index < 3; index++) {
        const content = `Transition fixture ${index}\n\n${'- **Example** with \`code\` and [link](#section)\n'.repeat(480)}`;
        emit('assistant.message', { messageId: `transition-history-${index}`, content });
    }
    for (let index = 0; index < 100; index++) emitTool(index, 'Historical summary');
    await until(`${log}.querySelectorAll('.chat-tool.succeeded').length >= 100`);
    await cdp('Performance.enable');
    async function measure(label, action, complete, resolvedAnswer) {
        await js(`new Promise(resolve => {
            const gaps = [];
            const probe = window.transitionProbe = { gaps, timestamps: 0, panelAnimationReads: 0, earlyCloseReads: 0 };
            probe.observer = new MutationObserver(records => { probe.timestamps += records.length; });
            probe.observer.observe(${log}, { subtree: true, attributeFilter: ['datetime'] });
            const panel = ${pending};
            const getAnimations = panel.getAnimations;
            const answer = ${JSON.stringify(resolvedAnswer ?? '')};
            panel.getAnimations = function (...args) {
                probe.panelAnimationReads++;
                if (answer && panel.inert && !${log}.querySelector('.chat-request-outcome[title="' + answer + '"]')) {
                    probe.earlyCloseReads++;
                }
                return getAnimations.apply(this, args);
            };
            let previous;
            const sample = now => {
                if (previous !== undefined) gaps.push(now - previous);
                else resolve();
                previous = now;
                probe.frame = requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
        })`);
        const before = await metrics();
        action();
        await until(complete);
        await delay(400);
        const after = await metrics();
        const result = await js(`(() => {
            const { frame, gaps, observer, timestamps, panelAnimationReads, earlyCloseReads } = window.transitionProbe;
            cancelAnimationFrame(frame);
            observer.disconnect();
            delete ${pending}.getAnimations;
            delete window.transitionProbe;
            return { maxFrameMs: Math.round(Math.max(...gaps)), timestamps, panelAnimationReads, earlyCloseReads };
        })()`);
        const layouts = after.LayoutCount - before.LayoutCount;
        console.log('Chat transition:', JSON.stringify({ label, ...result, nodes: after.Nodes,
            layouts, styles: after.RecalcStyleCount - before.RecalcStyleCount,
            layoutMs: Math.round((after.LayoutDuration - before.LayoutDuration) * 1000),
            styleMs: Math.round((after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000) }));
        return result;
    }
    for (const [index, value] of ['no-preference', 'reduce', 'no-preference'].entries()) {
        await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
        await delay(300);
        await js(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
            ${log}.scrollTop = ${log}.scrollHeight;
            resolve();
        })))`);
        await delay(300);
        const label = `Live summary ${index}`;
        const question = `Fixture question ${index}`;
        const answer = `Answer ${index}`;
        const requestId = `transition-question-${index}`;
        const minute = 2 + index;
        const measureSummary = () => measure(`${value} summary`, () => {
            for (let row = 0; row < 12; row++) emitTool(row, label, minute);
        }, `${log}.querySelectorAll('.chat-tool.succeeded > .chat-tool-body > .chat-file-changes').length === ${(index + 1) * 12}`);
        let summary;
        if (index === 0) {
            const historyElements = await js(`${log}.querySelectorAll('*').length`);
            const restyled = await measureStyleScope(contents, async () => {
                summary = await measureSummary();
            }, stack => stack.some(frame => frame.url?.endsWith('/chat-transcript.mjs')));
            console.log('Tool summary style scope:', JSON.stringify({ historyElements, restyled }));
            assert.ok(restyled > 0 && restyled < historyElements / 2, 'A tool burst must not restyle most of the transcript');
        } else {
            summary = await measureSummary();
        }
        assert.ok(summary.timestamps > 0 && summary.timestamps <= 3, 'Summary bursts coalesce timestamp updates');
        assert.equal(await js(`${log}.lastElementChild.querySelector('time')?.dateTime`), toolTimestamp(11, minute));
        const open = await measure(`${value} question open`, () => emit('workbench.input', {
            requestId, question, choices: [answer, 'Other option'], allowFreeform: true
        }), `!${pending}.inert && ${pending}.textContent.includes(${JSON.stringify(question)})`);
        await js(`${pending}.querySelector('textarea').focus({ preventScroll: true })`);
        const close = await measure(`${value} question close`, () => emit('workbench.resolved', {
            requestId, kind: 'input', answer
        }), `${pending}.inert && ${log}.querySelector('.chat-request-outcome[title="${answer}"]')`, answer);
        assert.equal(close.earlyCloseReads, 0, 'Closing animation is inspected only after the resolved row is in the transcript');
        await until(`!${pending}.querySelector('.chat-card') && !${pending}.hasAttribute('data-sliding')`);
        assert.ok(await js(`Math.abs(${log}.scrollHeight - ${log}.clientHeight - ${log}.scrollTop) <= 1`),
            'Resolving a focused question keeps the pinned transcript at the bottom');
        if (value === 'reduce') {
            assert.equal(open.panelAnimationReads + close.panelAnimationReads, 0,
                'Reduced motion does not force style to inspect pending request animations');
        }
    }

    async function checkDelegatedTasks() {
        const delegated = `document.querySelector('#chat-subagents')`;
        for (let index = 0; index < 3; index++) {
            const toolCallId = `transition-delegate-${index}`;
            emit('tool.execution_start', { toolCallId, toolName: 'task', summary: `Fixture delegate ${index}` });
            emit('subagent.started', { toolCallId, name: 'runtime-profile', displayName: 'Runtime profile' });
            emit('tool.execution_complete', { toolCallId, success: true });
        }
        await until(`!${delegated}.hidden && ${delegated}.querySelectorAll('.chat-subagent').length === 3`);
        const historyElements = await js(`${log}.querySelectorAll('*').length`);
        for (const motion of ['no-preference', 'reduce']) {
            await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: motion }] });
            await js(`${delegated}.firstElementChild.focus({ preventScroll: true }); ${log}.scrollTop = ${log}.scrollHeight`);
            for (const opening of [true, false]) {
                await js(`(() => {
                    const activity = document.querySelector('#chat-activity');
                    const heights = new Set([activity.offsetHeight]);
                    const observer = new ResizeObserver(([entry]) => heights.add(Math.round(entry.borderBoxSize[0].blockSize)));
                    observer.observe(activity, { box: 'border-box' });
                    window.delegatedResizeProbe = { observer, heights };
                })()`);
                const label = `${motion} delegated tasks ${opening ? 'open' : 'close'}`;
                let fullLayouts = 0;
                let broadRestyles = 0;
                await traceChat(contents, () => measure(label, () => {
                    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
                    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
                }, `${delegated}.open === ${opening}`), event => {
                    if (isFullLayout(event)) fullLayouts++;
                    if (event.ph === 'X' && event.name === 'UpdateLayoutTree'
                        && event.args.elementCount >= historyElements / 2) broadRestyles++;
                });
                const heights = await js(`(() => {
                    const { observer, heights } = window.delegatedResizeProbe;
                    observer.disconnect();
                    delete window.delegatedResizeProbe;
                    return [...heights];
                })()`);
                console.log('Delegated tasks rendering:', JSON.stringify({ label, fullLayouts, broadRestyles, heights }));
                assert.equal(heights.length, 2, 'The activity overlay resizes once, not on every frame of the reveal');
                assert.ok(broadRestyles <= 2, 'Toggling delegated tasks must not repeatedly restyle the transcript');
                assert.ok(await js(`document.activeElement === ${delegated}.firstElementChild
                    && Math.abs(${log}.scrollHeight - ${log}.clientHeight - ${log}.scrollTop) <= 1`),
                'Toggling delegated tasks keeps keyboard focus and the pinned transcript at the bottom');
            }
        }
    }

    const tool = `${log}.querySelector('.chat-summary-stack > details.chat-group')`;
    for (const motion of ['no-preference', 'reduce']) {
        await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: motion }] });
        const top = await js(`(() => {
            const tool = ${tool};
            const summary = tool.querySelector(':scope > summary');
            summary.scrollIntoView({ block: 'center' });
            summary.focus({ preventScroll: true });
            const probe = window.summaryTransitionProbe = {
                runs: [],
                reveals: [],
                record: event => probe.runs.push([event.pseudoElement, event.propertyName]),
                recordReveal: event => {
                    if (event.target.parentElement === tool && event.target !== summary && !event.pseudoElement) {
                        probe.reveals.push(event.animationName);
                    }
                }
            };
            tool.addEventListener('transitionrun', probe.record);
            tool.addEventListener('animationstart', probe.recordReveal);
            return summary.getBoundingClientRect().top;
        })()`);
        for (const opening of [true, false]) {
            let fullLayouts = 0;
            const label = `${motion} tool disclosure ${opening ? 'open' : 'close'}`;
            await traceChat(contents, () => measure(label, () => {
                contents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
                contents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
            }, `${tool}.open === ${opening}`), event => {
                if (isFullLayout(event)) fullLayouts++;
            });
            console.log('Tool disclosure rendering:', JSON.stringify({ label, fullLayouts }));
            assert.ok(await js(`(() => {
                const summary = ${tool}.firstElementChild;
                return document.activeElement === summary && Math.abs(summary.getBoundingClientRect().top - ${top}) <= 1;
            })()`), 'Toggling with the keyboard keeps focus and the summary position');
            assert.ok(fullLayouts <= 4,
                `A disclosure toggle should not repeatedly lay out the transcript: ${fullLayouts} full passes`);
        }
        const { runs, reveals } = await js(`(() => {
            const { runs, reveals, record, recordReveal } = window.summaryTransitionProbe;
            ${tool}.removeEventListener('transitionrun', record);
            ${tool}.removeEventListener('animationstart', recordReveal);
            delete window.summaryTransitionProbe;
            return { runs, reveals };
        })()`);
        assert.equal(runs.some(([pseudo, property]) => pseudo === '::before' && property === 'transform'),
            motion === 'no-preference', 'The disclosure chevron follows the motion preference');
        assert.deepEqual(reveals, motion === 'no-preference' ? ['surface-reveal'] : [],
            'Only opening a disclosure in full motion animates its contents');
    }

    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    emit('assistant.message', { messageId: 'live-group-boundary', content: 'Live grouping fixture boundary' });
    emit('tool.execution_start', { toolCallId: 'live-shell', toolName: 'powershell', title: 'Live shell fixture' });
    emit('tool.execution_complete', { toolCallId: 'live-shell', shellCommand: true, success: true, result: 'Shell ready' });
    const shell = `${log}.lastElementChild.querySelector('details')`;
    await until(`${shell}?.textContent.includes('Shell ready')`);
    await js(`${shell}.open = true`);
    await delay(400);
    let liveLayouts = 0;
    await js(`(() => {
        const probe = window.shellRevealProbe = { count: 0, record: event => {
            if (event.animationName === 'surface-reveal') probe.count++;
        } };
        ${shell}.addEventListener('animationstart', probe.record);
    })()`);
    await traceChat(contents, () => measure('open shell and mixed lookup burst', () => {
        emit('tool.execution_start', { toolCallId: 'live-read', toolName: 'read_powershell',
            title: 'Read shell output', shellCommandCallId: 'live-shell' });
        emit('tool.execution_complete', { toolCallId: 'live-read', success: true, result: 'Live shell output' });
        for (let index = 0; index < 60; index++) {
            const toolCallId = `mixed-lookup-${index}`;
            emit('tool.execution_start', { toolCallId, toolName: index % 2 ? 'rg' : 'view',
                title: index % 2 ? 'Searching files' : 'Viewing file', summary: `Fixture ${index}` });
            emit('tool.execution_complete', { toolCallId, success: true, result: 'Lookup result' });
        }
    }, `${log}.lastElementChild.querySelector('.chat-mixed-lookups .chat-group-items')?.childElementCount === 60`), event => {
        if (isFullLayout(event)) liveLayouts++;
    });
    const reveals = await js(`(() => {
        const { count, record } = window.shellRevealProbe;
        ${shell}.removeEventListener('animationstart', record);
        delete window.shellRevealProbe;
        return count;
    })()`);
    console.log('Live summary grouping:', JSON.stringify({ liveLayouts, reveals }));
    assert.ok(await js(`${shell}.open && ${shell}.querySelector('.chat-shell-reads')?.textContent.includes('Live shell output')`),
        'The open command still exposes its newly grouped output');
    assert.equal(reveals, 0, 'Adding output to an open disclosure does not replay its reveal');
    assert.ok(liveLayouts <= 8, `Live grouping exceeded the layout budget: ${liveLayouts} full passes`);
    await checkDelegatedTasks();
}

export function prepareChatScroll(contents) {
    return contents.executeJavaScript(`(() => {
        const listen = EventTarget.prototype.addEventListener;
        const write = Element.prototype.setAttribute;
        let restorePager;
        const probe = window.chatScrollProbe = { mode: 'control', scrolls: 0, writes: 0, pagerCalls: 0 };
        Element.prototype.setAttribute = function (name, value) {
            if (this.id === 'chat-log' && name === 'data-scrolling') {
                probe.scrolls++;
                if (probe.mode === 'no-scrollbar' || (probe.mode === 'skip-unchanged' && this.hasAttribute(name))) return;
                probe.writes++;
            }
            return write.call(this, name, value);
        };
        EventTarget.prototype.addEventListener = function (type, handler, options) {
            if (this.id === 'chat-log' && type === 'scroll' && handler.name === 'schedule') {
                EventTarget.prototype.addEventListener = listen;
                const profilePager = event => {
                    if (probe.mode !== 'no-pager') {
                        probe.pagerCalls++;
                        handler(event);
                    }
                };
                restorePager = () => {
                    this.removeEventListener(type, profilePager, options);
                    listen.call(this, type, handler, options);
                };
                return listen.call(this, type, profilePager, options);
            }
            return listen.call(this, type, handler, options);
        };
        probe.restore = () => {
            Element.prototype.setAttribute = write;
            EventTarget.prototype.addEventListener = listen;
            restorePager?.();
            delete window.chatScrollProbe;
        };
    })()`);
}

export async function profileChatScroll(contents, { emit, until }) {
    const js = code => contents.executeJavaScript(code);
    const cdp = (name, params) => contents.debugger.sendCommand(name, params);
    const metrics = async () => Object.fromEntries((await cdp('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]));
    const log = `document.querySelector('#chat-log')`;
    try {
        await until(`${log}.textContent.includes('Prefetched message 100')`);
        for (let index = 0; index < 3; index++) {
            const content = `Scroll fixture ${index}\n\n${'- **Example** with \`code\` and [link](#section)\n'.repeat(480)}`;
            emit('assistant.message', { messageId: `scroll-history-${index}`, content });
        }
        const toolCount = 180;
        const startTool = (toolCallId, title) => emit('tool.execution_start', { toolCallId, toolName: 'view', title });
        const completeTool = toolCallId => emit('tool.execution_complete', { toolCallId, success: true, result: 'Read complete' });
        for (let index = 0; index < toolCount; index++) {
            const id = `scroll-tool-${index}`;
            startTool(id, `Scroll tool ${index}`);
            completeTool(id);
        }
        emit('session.idle', {});
        await until(`${log}.textContent.includes('Scroll fixture 2')
            && ${log}.querySelectorAll('.chat-tool.succeeded > summary > .chat-tool-title')
                .length >= ${toolCount}
            && document.querySelector('#chat-finish-reveal').dataset.open === 'true'`);
        await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        await cdp('Performance.enable');
        const { x, y, viewport, elements } = await js(`(() => {
            const bounds = ${log}.getBoundingClientRect();
            return { x: Math.floor(bounds.x + bounds.width / 2), y: Math.floor(bounds.y + bounds.height / 2),
                viewport: [innerWidth, innerHeight, devicePixelRatio], elements: document.querySelectorAll('*').length };
        })()`);
        console.log('Chat scroll fixture:', JSON.stringify({ viewport, elements }));
        const start = await js(`Math.floor(${log}.scrollHeight - ${log}.clientHeight - 100)`);
        await js(`(() => {
            const probe = window.chatScrollProbe;
            probe.motionChanges = 0;
            probe.motionObserver = new MutationObserver(records => {
                probe.motionChanges += records.filter(({ target }) => target.parentElement?.matches('.chat-tool.succeeded')).length;
            });
            probe.motionObserver.observe(${log}, { subtree: true, attributeFilter: ['data-motion-offscreen'] });
        })()`);
        const motionChanges = [];
        for (const mode of ['control', 'no-scrollbar', 'no-pager', 'skip-unchanged', 'control']) {
            await js(`${log}.scrollTop = ${start}`);
            await delay(1100);
            await js(`void Object.assign(window.chatScrollProbe,
                { mode: ${JSON.stringify(mode)}, scrolls: 0, writes: 0, pagerCalls: 0, motionChanges: 0 })`);
            const before = await metrics();
            await cdp('Input.synthesizeScrollGesture', {
                x, y, yDistance: 480, speed: 1800, gestureSourceType: 'mouse', repeatCount: 2, repeatDelayMs: 200
            });
            await delay(250);
            const after = await metrics();
            const sample = await js(`(() => {
                const { scrolls, writes, pagerCalls, motionChanges } = window.chatScrollProbe;
                return { scrolls, writes, pagerCalls, motionChanges, distance: ${start} - ${log}.scrollTop };
            })()`);
            assert.ok(sample.scrolls > 10 && sample.distance >= 1400, 'The same native gesture scrolls the long transcript');
            assert.equal(sample.pagerCalls, mode === 'no-pager' ? 0 : sample.scrolls);
            assert.equal(sample.writes, mode === 'no-scrollbar' ? 0 : mode === 'skip-unchanged' ? 1 : sample.scrolls);
            console.log('Chat scroll:', JSON.stringify({ mode, ...sample, nodes: after.Nodes,
                layouts: after.LayoutCount - before.LayoutCount, stylePasses: after.RecalcStyleCount - before.RecalcStyleCount,
                layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000,
                styleMs: (after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000 }));
            motionChanges.push(sample.motionChanges);
        }
        assert.deepEqual(motionChanges, [0, 0, 0, 0, 0], 'Scrolling completed tool rows must not toggle motion visibility');
        const checkShimmer = async (summary, complete) => {
            const title = `${summary}.querySelector('.chat-tool-title')`;
            const playState = `getComputedStyle(${title}).animationPlayState`;
            const atBottom = `${log}.scrollTop = ${log}.scrollHeight`;
            await until(`${summary}`);
            await js(atBottom);
            await until(`${playState} === 'running'`);
            assert.equal(await js(`getComputedStyle(${title}).animationName`), 'chat-shimmer');
            await js(`${log}.scrollTop = ${start - 2000}`);
            await until(`${playState} === 'paused'`);
            await js(atBottom);
            await until(`${playState} === 'running'`);
            await js(`${log}.scrollTop = ${start - 2000}`);
            await until(`${playState} === 'paused'`);
            complete();
            await until(`${summary}.parentElement.classList.contains('succeeded')
                && !${summary}.hasAttribute('data-motion-offscreen')`);
        };
        startTool('scroll-running', 'Running scroll tool');
        const tool = `[...${log}.querySelectorAll('.chat-tool > summary')].find(row => row.textContent.includes('Running scroll tool'))`;
        await checkShimmer(tool, () => completeTool('scroll-running'));
        const toolCallId = 'scroll-delegate';
        emit('tool.execution_start', { toolCallId, toolName: 'task', title: 'task', summary: 'Scroll delegate fixture' });
        emit('subagent.started', { toolCallId, name: 'runtime-profile' });
        completeTool(toolCallId);
        const launch = `[...${log}.querySelectorAll('[data-launch-state] > summary')]
            .find(row => row.textContent.includes('Scroll delegate fixture'))`;
        await checkShimmer(launch, () => emit('subagent.completed', { toolCallId }));
    } finally {
        await js('window.chatScrollProbe.motionObserver?.disconnect(); window.chatScrollProbe.restore()');
    }
}

export async function profileIdleChat(contents, { emit, until }) {
    const js = code => contents.executeJavaScript(code);
    for (let index = 0; index < 3; index++) {
        const content = `Idle history fixture ${index}\n\n${'- **Example** with `code` and [link](#section)\n'.repeat(480)}`;
        emit('assistant.message', { messageId: `idle-history-${index}`, content });
    }
    emit('session.idle', {});
    await until(`document.querySelector('#chat-log').textContent.includes('Idle history fixture 2')
        && document.querySelector('#chat-finish-reveal').dataset.open === 'true'`);
    await contents.debugger.sendCommand('Performance.enable');
    const metrics = async () => Object.fromEntries((await contents.debugger.sendCommand('Performance.getMetrics')).metrics
        .map(({ name, value }) => [name, value]));
    for (const [label, value] of [['control', 'no-preference'], ['reduced', 'reduce'], ['restored', 'no-preference']]) {
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value }]
        });
        await delay(500);
        const icon = `document.querySelector('#chat-dialog .chat-header > .pickaxe[data-motion="idle"]')`;
        const running = await js(`${icon}.getAnimations({ subtree: true }).filter(a => a.playState === 'running')
            .map(a => a.animationName).sort()`);
        const before = await metrics();
        await delay(3000);
        const after = await metrics();
        const layouts = after.LayoutCount - before.LayoutCount;
        console.log('Idle chat:', JSON.stringify({ label, running, nodes: after.Nodes,
            layouts, stylePasses: after.RecalcStyleCount - before.RecalcStyleCount,
            layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000 }));
        assert.deepEqual(running, value === 'reduce' ? [] : ['pickaxe-breathe', 'pickaxe-z', 'pickaxe-z', 'pickaxe-z']);
        assert.ok(layouts < 20, `Idle pickaxe should not trigger layout every frame (${layouts} layouts)`);
        assert.ok(await js(`(() => {
            const icon = ${icon};
            const tool = icon.querySelector('.pickaxe-idle-tool');
            const sleep = icon.querySelector('.pickaxe-sleep');
            return tool.offsetParent === icon && sleep.offsetParent === icon
                && (!matchMedia('(prefers-reduced-motion: reduce)').matches
                    || [...sleep.children].every(z => +getComputedStyle(z).opacity > 0));
        })()`), 'Idle artwork stays anchored to the pickaxe and remains visible with reduced motion');
    }
}

export async function checkPermissionFitting(contents, { emit, until, resize }) {
    const js = code => contents.executeJavaScript(code);
    const reveal = `document.querySelector('#chat-pending-reveal')`;
    const card = `document.querySelector('#chat-pending-requests > .permission')`;
    const settled = () => until(`!${reveal}.hasAttribute('data-sliding')`);
    const request = (requestId, title) => emit('permission.requested', { requestId, title, kind: 'shell',
        detail: `Write-Output "${'unbroken'.repeat(22)}"\n${'Write-Output "example text"\n'.repeat(5)}`,
        intention: 'Check the output of the fixture command.',
        assisted: { recommendation: 'excluded' }, canOfferSessionApproval: true });
    const complete = requestId => emit('permission.completed', { requestId, result: 'approve-once' });
    const assertActions = async () => assert.deepEqual(await js(`(() => {
        const panel = document.querySelector('#chat-pending-requests');
        const actions = [...panel.querySelectorAll('.dialog-actions button')];
        const bounds = panel.getBoundingClientRect();
        return actions.map(button => {
            const rect = button.getBoundingClientRect();
            return rect.width > 0 && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1
                && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1
                && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        });
    })()`), [true, true, true], 'All permission actions are reachable');
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    await js(`(() => {
        const observer = new MutationObserver(records => window.permissionRefits += records.length);
        window.permissionRefits = 0;
        observer.observe(document.querySelector('#chat-pending-requests'),
            { subtree: true, attributeFilter: ['data-stacked'] });
    })()`);
    request('first', 'First permission');
    await until(`${reveal}.hasAttribute('data-sliding')`);
    await settled();
    const refits = await js('window.permissionRefits');
    console.log('Permission fitting:', JSON.stringify({ stackedAttributeChanges: refits }));
    assert.ok(refits <= 12, 'Slide-only height changes must not repeatedly recalculate stacked actions');
    await assertActions();
    complete('first');
    await until(`${reveal}.inert`);
    await settled();
    request('second', 'Second permission');
    await until(`${reveal}.hasAttribute('data-sliding')`);
    resize(600, 480);
    request('third', 'Replacement permission');
    complete('second');
    await until(`${card}?.querySelector('h3').textContent === 'Replacement permission'`);
    await settled();
    resize(560, 480);
    await until(`innerWidth === 448`);
    await assertActions();
    complete('third');
    await until(`${reveal}.inert`);
    await settled();
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    request('reduced', 'Reduced-motion permission');
    await until(`${card}?.querySelector('h3').textContent === 'Reduced-motion permission'`);
    assert.equal(await js(`${reveal}.hasAttribute('data-sliding')`), false);
    await assertActions();
}

export async function profileChatStream(contents, { emit, until }) {
    const js = code => contents.executeJavaScript(code);
    const cdp = (method, params) => contents.debugger.sendCommand(method, params);
    const metrics = async () => Object.fromEntries((await cdp('Performance.getMetrics')).metrics
        .map(({ name, value }) => [name, value]));
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    const historyRows = 18;
    for (let index = 0; index < historyRows; index++) {
        emit('assistant.message', { messageId: `stream-history-${index}`,
            content: `Earlier reply ${index}\n\n${'- **Example** with \`code\` and [link](#section)\n'.repeat(480)}` });
    }
    const log = `document.querySelector('#chat-log')`;
    await until(`${log}.querySelectorAll('.assistant li').length >= ${480 * historyRows}`, 300);
    await cdp('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    const pinned = `Math.abs(${log}.scrollHeight - ${log}.scrollTop - ${log}.clientHeight) <= 1`;
    await js(`${log}.scrollTop = ${log}.scrollHeight`);
    await until(pinned);
    await cdp('Performance.enable');
    await js(`(() => {
        const probe = window.chatStreamProbe = { ticks: [], renders: [], animations: 0 };
        const reply = node => node.matches?.('.chat-message.assistant') && node.dataset.text?.startsWith('\\n### Probe section');
        const original = Element.prototype.animate;
        probe.restore = () => { Element.prototype.animate = original; };
        Element.prototype.animate = function (frames, options) {
            if (reply(this) && frames[0]?.blockSize) {
                probe.animations++;
            }
            return original.call(this, frames, options);
        };
        probe.observer = new MutationObserver(records => {
            if (records.some(({ target }) => reply(target))) {
                probe.renders.push(performance.now());
            }
        });
        probe.observer.observe(document.querySelector('#chat-log'), { childList: true, subtree: true });
        function tick(time) { probe.ticks.push(time); probe.frame = requestAnimationFrame(tick); }
        probe.frame = requestAnimationFrame(tick);
    })()`);
    const size = 500;
    const blocks = Array.from({ length: size }, (_, i) =>
        `\n### Probe section ${i}\n\n- A **sample** line ${i ? '[ref](#reference)' : '[ref][workbench-probe]'}\n- More output with \`code\`\n\n\`\`\`text\nline one\nline two\n\`\`\`\n`);
    const historyElements = await js(`${log}.querySelectorAll('*').length`);
    const scopedReply = `${log}.querySelector('.assistant[data-text^="> Style scope fixture"]')`;
    emit('assistant.message_delta', { messageId: 'style-scope', delta: '> Style scope fixture' });
    await until(`${scopedReply}?.querySelector('blockquote p')?.textContent === 'Style scope fixture' && ${pinned}`);
    assert.equal(await js(`getComputedStyle(${scopedReply}.querySelector('blockquote p')).marginBlockEnd`), '0px');
    const restyled = await measureStyleScope(contents, async () => {
        emit('assistant.message_delta', { messageId: 'style-scope', delta: '\n\n- **New** block' });
        await until(`${scopedReply}?.querySelector('strong')?.textContent === 'New'`);
    }, stack => stack[0]?.functionName === 'scrollToBottom');
    assert.ok(restyled > 0, 'The Markdown append records a style recalculation during bottom pinning');
    console.log('Chat streaming style scope:', JSON.stringify({ historyElements, restyled }));
    assert.ok(restyled < historyElements / 2,
        'Appending one Markdown block must not restyle most of the transcript');
    assert.ok(await js(`(() => {
        const reply = ${scopedReply};
        const quote = getComputedStyle(reply.querySelector('blockquote p'));
        return quote.marginBlockStart === '0px' && parseFloat(quote.marginBlockEnd) > 0
            && getComputedStyle(reply.querySelector('ul')).marginBlockEnd === '0px';
    })()`), 'Nested leading and trailing margins stay trimmed only at the reply edges');
    await js(`${log}.scrollTop = ${log}.scrollHeight`);
    const before = await metrics();
    for (let i = 0; i < 60; i++) {
        emit('assistant.message_delta', { messageId: 'probe', delta: blocks.slice(Math.floor(i * size / 60), Math.floor((i + 1) * size / 60)).join('') });
        await delay(20);
    }
    const row = `Array.from(${log}.querySelectorAll('.assistant')).find(node => node.dataset.text?.startsWith('\\n### Probe section'))`;
    await until(`${row}?.querySelectorAll('h3').length === ${size} && ${pinned}`);
    const after = await metrics();
    const { ticks, renders, animations } = await js(`(() => {
        const probe = window.chatStreamProbe;
        cancelAnimationFrame(probe.frame);
        probe.observer.disconnect();
        probe.restore();
        delete window.chatStreamProbe;
        return { ticks: probe.ticks, renders: probe.renders, animations: probe.animations };
    })()`);
    const gaps = times => times.slice(1).map((time, index) => time - times[index]);
    const frameGaps = gaps(ticks);
    assert.ok(renders.length >= 10 && frameGaps.length > 10);
    const result = { p95Frame: p95(frameGaps), maxFrame: Math.max(...frameGaps),
        over33: frameGaps.filter(gap => gap >= 33).length, renders: renders.length,
        p95RenderGap: p95(gaps(renders)), maxRenderGap: Math.max(...gaps(renders)), animations, nodes: after.Nodes,
        layouts: after.LayoutCount - before.LayoutCount,
        layoutMs: Math.round((after.LayoutDuration - before.LayoutDuration) * 1000),
        styleMs: Math.round((after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000) };
    console.log('Chat streaming:', JSON.stringify(result));
    assert.equal(animations, 0, 'Streaming chunks do not repeatedly animate reply height');
    if (process.env.WORKBENCH_CHAT_STREAM_BUDGET) {
        assert.ok(result.p95Frame < Number(process.env.WORKBENCH_CHAT_STREAM_BUDGET), 'Long streaming reply starves the main thread');
    }

    const last = blocks.join('');
    const content = `${last}\nFinalized reply.`;
    emit('assistant.message', { messageId: 'probe', content });
    await until(`${row}.dataset.text === ${JSON.stringify(content)}
        && ${row}.querySelectorAll('h3').length === ${size}
        && [...${row}.querySelectorAll('h3')].every((heading, index) => heading.textContent === 'Probe section ' + index)
        && ${row}.lastElementChild.textContent === 'Finalized reply.' && ${pinned}`);
    await js(`window.chatStreamFirstHeading = ${row}.querySelector('h3'); ${log}.scrollTop = 0;`);
    const draft = `${last}\nA [late reference][workbench-probe].\n\n\`\`\`text\nunfinished`;
    const draftStart = draft.slice(last.length);
    emit('assistant.message', { messageId: 'probe', content: last });
    emit('assistant.message_delta', { messageId: 'probe', delta: draftStart });
    await until(`${row}.querySelector('pre:last-child')?.textContent.includes('unfinished')`);
    assert.ok(await js(`${row}.querySelector('h3') === window.chatStreamFirstHeading && ${log}.scrollTop === 0`),
        'A long streaming append reuses the visible prefix without pulling a reader to the bottom');
    const final = `${draft}\n\`\`\`\n\n[workbench-probe]: https://example.invalid/late-reference\n`;
    emit('assistant.message', { messageId: 'probe', content: final });
    await until(`${row}.querySelector('ul a[href="https://example.invalid/late-reference"]')`);
    assert.ok(await js(`(async () => {
        const { renderMarkdown } = await import('/markdown.mjs');
        const expected = document.createElement('template');
        expected.innerHTML = renderMarkdown(${JSON.stringify(final)}, undefined, { hideHandoff: true, sourceLinks: true });
        const actual = ${row}.cloneNode(true);
        actual.querySelector('.chat-timestamp')?.remove();
        for (const node of actual.querySelectorAll('[data-chat-first-block], [data-chat-last-block]')) {
            node.removeAttribute('data-chat-first-block');
            node.removeAttribute('data-chat-last-block');
        }
        return actual.innerHTML === expected.innerHTML && ${log}.scrollTop === 0;
    })()`), 'A final fence and late link definition produce exact Markdown without moving the reader');

    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await js(`(() => {
        const log = ${log};
        const get = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight').get;
        log.scrollTop = log.scrollHeight;
        window.finalReplyScrollReads = 0;
        Object.defineProperty(log, 'scrollHeight', { configurable: true, get() {
            window.finalReplyScrollReads++;
            return get.call(this);
        } });
    })()`);
    emit('assistant.message', { messageId: 'final-with-reasoning', content: 'Final reply with reasoning',
        reasoningText: 'Final reasoning fixture' });
    await until(`${log}.querySelector('.assistant[data-text="Final reply with reasoning"] > p')
        && ${log}.querySelector('.chat-reasoning[data-text="Final reasoning fixture"] .chat-tool-summary')`);
    const reads = await js(`(() => {
        delete ${log}.scrollHeight;
        return window.finalReplyScrollReads;
    })()`);
    console.log('Final reply scroll-height reads:', reads);
    assert.ok(reads <= 2, 'A final reply with reasoning samples scroll intent and pins only once');
    assert.ok(await js(pinned), 'The final reply with reasoning keeps a pinned transcript at the bottom');

    // Separate tools with replies so they remain visible instead of folding into one group.
    async function measureAppend(messageId) {
        emit('assistant.message_delta', { messageId, delta: messageId });
        const reply = `${log}.querySelector('.assistant[data-text^="${messageId}"]')`;
        await until(`${reply}?.querySelector('p') && ${pinned}`);
        return measureStyleScope(contents, async () => {
            emit('assistant.message_delta', { messageId, delta: '\n\n- **Streaming**' });
            await until(`${reply}?.querySelector('strong')`);
        }, stack => stack[0]?.functionName === 'scrollToBottom');
    }
    const beforeTools = await measureAppend('before-tools');
    const toolRows = 600;
    for (let index = 0; index < toolRows; index++) {
        const toolCallId = `stream-tool-${index}`;
        emit('tool.execution_start', { toolCallId, toolName: 'view', title: 'Read', summary: `File ${index}` });
        emit('tool.execution_complete', { toolCallId, success: true, result: 'Done' });
        emit('assistant.message', { messageId: `after-${toolCallId}`, content: 'Read complete.' });
    }
    await until(`${log}.querySelectorAll('.chat-tool.succeeded').length >= ${toolRows}`);
    const afterTools = await measureAppend('after-tools');
    console.log('Streaming after tools:', JSON.stringify({ toolRows, beforeTools, afterTools }));
    assert.ok(beforeTools > 0 && afterTools > 0 && afterTools - beforeTools < toolRows,
        'Appending one Markdown block must not restyle an icon or title per historical tool');
}
