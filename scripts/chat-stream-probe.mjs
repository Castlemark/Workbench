import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const p95 = values => values.toSorted((a, b) => a - b)[Math.ceil(values.length * .95) - 1];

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
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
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
    for (let i = 0; i < 60; i++) {
        emit('assistant.message_delta', { messageId: 'probe', delta: blocks.slice(Math.floor(i * size / 60), Math.floor((i + 1) * size / 60)).join('') });
        await delay(20);
    }
    const content = `${blocks.join('')}\nFinalized reply.`;
    emit('assistant.message', { messageId: 'probe', content });
    await until(`Array.from(document.querySelectorAll('#chat-log .assistant')).some(node => node.dataset.text === ${JSON.stringify(content)}
        && node.querySelectorAll('h3').length === ${size}
        && [...node.querySelectorAll('h3')].every((heading, index) => heading.textContent === 'Probe section ' + index)
        && node.lastElementChild.textContent === 'Finalized reply.')`);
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
        p95RenderGap: p95(gaps(renders)), maxRenderGap: Math.max(...gaps(renders)), animations };
    console.log('Chat streaming:', JSON.stringify(result));
    if (process.env.WORKBENCH_CHAT_STREAM_BUDGET) {
        assert.ok(result.p95Frame < Number(process.env.WORKBENCH_CHAT_STREAM_BUDGET), 'Long streaming reply starves the main thread');
    }

    const row = `Array.from(document.querySelectorAll('#chat-log .assistant')).find(node => node.dataset.text?.startsWith('\\n### Probe section'))`;
    const log = `document.querySelector('#chat-log')`;
    const last = blocks.join('');
    await until(`${log}.scrollHeight - ${log}.scrollTop - ${log}.clientHeight <= 1`);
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
        return actual.innerHTML === expected.innerHTML && ${log}.scrollTop === 0;
    })()`), 'A final fence and late link definition produce exact Markdown without moving the reader');
}
