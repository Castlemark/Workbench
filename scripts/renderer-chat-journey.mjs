import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { arrowEndLengths, inputControls, motionProfile, sampleMotion } from './renderer-journey-helpers.mjs';

export async function checkChat(contents, fixture) {
    const { until, window, chatFixture, chatCatalog, firstHistoryPage, historyRequests, chatSnapshot } = fixture;
    const mode = process.env.WORKBENCH_CHAT_STREAM_PROBE;
    if (['1', 'permission', 'idle', 'scroll', 'transitions', 'summary-layout'].includes(mode)) {
        chatFixture.attached = true;
        chatFixture.sessionStatus = 'busy';
        chatCatalog.resolve();
        window.setContentSize(...(['1', 'scroll', 'transitions'].includes(mode) ? [1707, 928] : [560, 620]));
        window.showInactive();
        const { profileChatStream, checkPermissionFitting, profileIdleChat, prepareChatScroll, profileChatScroll,
            profileChatTransitions } =
            await import('./chat-stream-probe.mjs');
        if (mode === 'scroll') {
            contents.setZoomFactor(1);
            chatFixture.checkHistoryPaging = true;
            firstHistoryPage.resolve();
            await prepareChatScroll(contents);
        }
        await contents.executeJavaScript(`Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Open chat').click()`);
        await until(`document.querySelector('#chat-log .assistant') && !document.querySelector('#chat-send').disabled`);
        await until(`getComputedStyle(document.querySelector('#chat-dialog')).transform === 'none'`);
        const emit = (type, data, timestamp = new Date().toISOString()) => chatFixture.publish({ type, data, timestamp });
        if (mode === 'summary-layout') return checkSummaryLayout(contents, { emit, until, window });
        if (mode === 'permission') return checkPermissionFitting(contents, { emit, until, resize: (...size) => window.setContentSize(...size) });
        if (mode === 'idle') return profileIdleChat(contents, { emit, until });
        if (mode === 'transitions') return profileChatTransitions(contents, { emit, until });
        if (mode === 'scroll') {
            await profileChatScroll(contents, { emit, until });
            assert.deepEqual(historyRequests, ['older-fixture'], 'The gesture stays clear of the older-page threshold');
            return;
        }
        return profileChatStream(contents, { emit, until });
    }
    await checkLargeAttachments(contents);
    const { pointer, clickAt, escape } = inputControls(contents);
    const open = async () => {
        await until(`Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Open chat')?.outerHTML`);
        await contents.executeJavaScript(`Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Open chat').click()`);
        if (!chatFixture.attached) {
            await until(`document.querySelector('#chat-log').textContent.includes('Provisional fixture history')`);
            assert.ok(await contents.executeJavaScript(`document.querySelector('#chat-input').readOnly
                && document.querySelector('#chat-send').disabled && document.querySelector('#chat-attach').disabled
                && [...document.querySelectorAll('#chat-dialog .chat-picker-group select')].every(select => select.disabled)`), 'Provisional history keeps the composer and pickers disabled until the session attaches');
            assert.equal(await contents.executeJavaScript(
                `document.querySelector('#chat-desktop-computer-use-control').getClientRects().length`), 0,
            'The desktop switch takes no space while the chat state is unknown');
            chatSnapshot.resolve();
        }
        await until(`document.querySelector('#chat-log .chat-group-count')?.textContent === '\\u00d72'
            && document.querySelector('#chat-log .chat-message.assistant')?.textContent.includes('Finished checking the files.')`);
    };
    const transcript = () => contents.executeJavaScript(`Array.from(document.querySelector('#chat-log').children, row => row.textContent)`);
    await open();
    assert.ok(await contents.executeJavaScript(`(() => {
        const tickets = document.querySelector('#chat-tickets');
        return !tickets.hidden && !tickets.open;
    })()`), 'Ticket graph starts folded outside implementation');
    const replySpacing = await contents.executeJavaScript(`(() => {
        const reply = document.querySelector('#chat-log > .chat-message.assistant');
        const [heading, paragraph, quote] = [...reply.children]
            .filter(child => !child.matches('.chat-timestamp')).map(child => child.getBoundingClientRect());
        const { top, bottom } = reply.getBoundingClientRect();
        return { outer: [heading.top - top, bottom - quote.bottom].map(gap => Math.round(gap) + 0),
            inner: [paragraph.top - heading.bottom, quote.top - paragraph.bottom] };
    })()`);
    assert.deepEqual(replySpacing.outer, [0, 0], 'Only the transcript row gap separates agent Markdown from neighboring rows');
    assert.ok(replySpacing.inner.every(gap => gap > 0), 'Agent Markdown keeps spacing between blocks');
    assert.ok(!(await transcript()).some(text => text.includes('Provisional fixture history')));
    assert.ok(await contents.executeJavaScript(`performance.getEntriesByName('workbench.chat.authoritative.dom').length > 0`));
    chatCatalog.resolve();
    await until(`document.querySelector('#chat-model').value === 'large' && !document.querySelector('#chat-model').disabled`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-dialog').dataset.mode`), 'interactive');
    await until(`getComputedStyle(document.querySelector('#chat-dialog')).transform === 'none'`);
    const chatPopupGaps = () => contents.executeJavaScript(`(() => {
        const { top, bottom } = document.querySelector('#chat-dialog').getBoundingClientRect();
        return [top, document.documentElement.clientHeight - bottom].map(Math.round);
    })()`);
    assert.deepEqual(await chatPopupGaps(), [16, 16], 'The chat popup leaves 16px above and below');
    await until(`document.querySelector('#chat-pending-requests .permission h3')?.textContent === 'Update file'`);
    return checkChatTranscript(contents, { open, transcript, chatPopupGaps, pointer, clickAt, escape }, fixture);
}

async function checkLargeAttachments(contents) {
    const result = await contents.executeJavaScript(`(async () => {
        const { createComposerAttachments } = await import('/chat-attachments.mjs');
        const list = document.createElement('ul');
        const scope = {};
        let error;
        const attachments = createComposerAttachments(list, {
            getScope: () => scope, canEdit: () => true, showError: message => { error = message; }
        });
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 2400;
        const context = canvas.getContext('2d', { alpha: false });
        const pixels = context.createImageData(canvas.width, canvas.height);
        let random = 12345;
        for (let i = 0; i < pixels.data.length; i += 4) {
            random ^= random << 13;
            random ^= random >>> 17;
            random ^= random << 5;
            pixels.data.set([random & 255, random >>> 8 & 255, random >>> 16 & 255, 255], i);
        }
        context.putImageData(pixels, 0, 0);
        const blob = await new Promise(resolve => canvas.toBlob(resolve));
        const file = new File([blob], 'large.png', { type: blob.type });
        const reader = new FileReader();
        const original = await new Promise((resolve, reject) => {
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
        });
        const accepted = await attachments.add([file]);
        const unchanged = list.querySelector('img')?.src === original;
        attachments.clear();
        const budget = 8 * 1024 * 1024;
        await attachments.add([new File([new Uint8Array(10 * 1024 * 1024)], 'notes.txt')]);
        const fitted = await attachments.add([file]);
        const copy = attachments.snapshot().at(-1);
        const label = list.textContent;
        const changed = list.querySelector('img')?.src !== original;
        const decoded = list.querySelector('img');
        if (decoded) await decoded.decode();
        return { originalSize: file.size, accepted, unchanged, fitted, withinBudget: copy?.size <= budget,
            changed, label, error, width: decoded?.naturalWidth };
    })()`);
    assert.ok(result.originalSize > 10 * 1024 * 1024 && result.originalSize <= 18 * 1024 * 1024);
    assert.equal(result.accepted, 1, 'Large image fits the empty composer');
    assert.ok(result.unchanged, 'An image that fits is not re-encoded');
    assert.equal(result.fitted, 1, 'The same image also fits when space is limited');
    assert.ok(result.withinBudget && result.changed && result.width > 0);
    assert.match(result.label, /Resized/);
    assert.equal(result.error, null);
}

async function checkLocalFileReferences(contents, until, { video, note }) {
    const execute = script => contents.executeJavaScript(script);
    assert.equal(await execute(`window.workbenchFileReferences.register(new File(['data'], 'no-path.txt'))`), null);
    await until(`!document.querySelector('#chat-attach').disabled`);
    await execute(`void (document.querySelector('#chat-files').click = () => {})`);
    async function selectFile(selector, filename) {
        const { root } = await contents.debugger.sendCommand('DOM.getDocument');
        const { nodeId } = await contents.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector });
        await contents.debugger.sendCommand('DOM.setFileInputFiles', { nodeId, files: [filename] });
    }
    async function choose(option, filename) {
        await execute(`document.querySelector('#chat-attach').click()`);
        await until(`document.querySelector('#chat-attach-menu').matches(':popover-open')`);
        await execute(`document.querySelector(${JSON.stringify(option)}).click()`);
        await selectFile('#chat-files', filename);
    }
    const chips = `document.querySelector('#chat-attachments')`;
    const remove = () => execute(`${chips}.querySelector('button').click()`);
    await choose('#chat-reference-files', video);
    await until(`${chips}.textContent.includes('large-reference.webm') && ${chips}.textContent.includes('File reference')`);
    await remove();
    await choose('#chat-copy-files', video);
    await until(`document.querySelector('#chat-error').textContent.includes('10 MB per non-image file') && ${chips}.hidden`);
    await choose('#chat-copy-files', note);
    await until(`${chips}.textContent.includes('copy-note.txt') && !${chips}.textContent.includes('File reference')`);
    await remove();

    await execute(`(() => {
        const source = document.createElement('input');
        source.id = 'drag-file-fixture';
        source.type = 'file';
        source.hidden = true;
        document.body.append(source);
    })()`);
    await selectFile('#drag-file-fixture', video);
    await execute(`(() => {
        const source = document.querySelector('#drag-file-fixture');
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(source.files[0]);
        document.querySelector('#chat-dialog').dispatchEvent(new DragEvent('drop', { dataTransfer, cancelable: true }));
        source.remove();
    })()`);
    await until(`${chips}.textContent.includes('large-reference.webm') && ${chips}.textContent.includes('File reference')`);
    await remove();
    await execute(`delete document.querySelector('#chat-files').click`);
}

async function checkSummaryLayout(contents, { emit, until, window }) {
    window.setContentSize(420, 700);
    emit('assistant.message', { messageId: 'narrow-summary', content: 'Narrow summary fixture' });
    for (const toolName of ['rg', 'view', 'ls']) {
        emit('tool.execution_start', { toolCallId: `narrow-${toolName}`, toolName, title: toolName, summary: 'long-preview-'.repeat(20) });
        emit('tool.execution_complete', { toolCallId: `narrow-${toolName}`, success: true, result: toolName });
    }
    const summary = `document.querySelector('#chat-log .chat-summary-stack:last-of-type .chat-mixed-lookups > summary')`;
    await until(`${summary}?.querySelectorAll('.chat-lookup-segment').length === 3`);
    const result = await contents.executeJavaScript(`(() => {
        const summary = ${summary};
        const title = summary.querySelector('.chat-tool-title');
        const preview = summary.querySelector('.chat-tool-summary');
        const titleBox = title.getBoundingClientRect();
        const summaryBox = summary.getBoundingClientRect();
        const fits = (inside, outside) => inside.left >= outside.left - 1 && inside.right <= outside.right + 1
            && inside.top >= outside.top - 1 && inside.bottom <= outside.bottom + 1;
        const runs = [...title.querySelectorAll('.chat-lookup-segment')].map(segment => {
            const badge = segment.querySelector('.chat-group-count');
            return [badge.textContent, fits(badge.getBoundingClientRect(), segment.getBoundingClientRect()),
                fits(segment.getBoundingClientRect(), titleBox)];
        });
        return { viewport: innerWidth, runs, previewClipped: preview.scrollWidth > preview.clientWidth,
            titleFits: fits(titleBox, summaryBox) };
    })()`);
    console.log('Narrow mixed summary:', JSON.stringify(result));
    assert.ok(result.viewport <= 420 && result.previewClipped && result.titleFits);
    assert.deepEqual(result.runs, Array.from({ length: 3 }, () => ['\u00d71', true, true]),
        'All counts fit with their labels before the preview is truncated');
}

async function checkChatTranscript(contents, { open, transcript, chatPopupGaps, pointer, clickAt, escape }, fixture) {
    const { until, window, chatFixture, projectFixture, event, rows, sent, responses, resumeAck, chatImageFixture,
        firstHistoryPage, olderHistoryPage, historyRequests, work, queue, stepStarts } = fixture;
    const shellSummary = () => contents.executeJavaScript(`(() => {
        const rows = [...document.querySelectorAll('#chat-log .chat-summary-stack > .chat-tool')];
        return rows.flatMap(row => row.matches('.chat-group') ? [...row.lastElementChild.children] : [row])
            .filter(row => ['Shell fixture command', 'Reading shell fixture output']
                .includes(row.querySelector(':scope > summary .chat-tool-title')?.textContent)).map(row => [
            row.querySelector(':scope > .chat-tool-body > .chat-tool-result').textContent,
            [...(row.querySelector(':scope > .chat-tool-body > .chat-shell-reads')?.children ?? [])]
                .map(read => read.querySelector('.chat-tool-result').textContent)
        ]);
    })()`);
    const shellRows = [['shell-a', ['read-a1', 'read-a2', 'read-a3']], ['shell-b', ['read-b1']],
        ['read-a4', []], ['read-b2', []], ['read-b3 failed', []]];
    assert.deepEqual(await shellSummary(), shellRows, 'Direct shell links take precedence over same-type summary groups');
    const groupedTitles = ['Shell fixture commands', 'Reading shell fixture output', 'Fetching web content'];
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const titles = ${JSON.stringify(groupedTitles)};
        return [...document.querySelectorAll('#chat-log .chat-group > summary')]
            .filter(summary => titles.includes(summary.querySelector('.chat-tool-title').textContent))
            .map(summary => [summary.querySelector('.chat-tool-title').textContent,
                summary.querySelector('.chat-group-count:not([hidden])')?.textContent]);
    })()`), groupedTitles.map(title => [title, '\u00d72']),
    'Adjacent matching actions use the same grouping rule across tool types');
    const lookupSummary = () => contents.executeJavaScript(`(() => {
        const group = document.querySelector('#chat-log .chat-mixed-lookups');
        if (!group) return null;
        const heading = row => row.querySelector(':scope > summary .chat-tool-title').textContent;
        const items = [...group.lastElementChild.children].map(row => [heading(row), row.children[1].textContent]);
        const badges = [...group.querySelectorAll(':scope > summary .chat-group-count:not([hidden])')].map(badge => badge.textContent);
        return [heading(group), badges, items, group.nextElementSibling?.matches('.failed'),
            group.nextElementSibling?.nextElementSibling?.children[1].textContent];
    })()`);
    const lookupRows = ['Search \u00d72 + View \u00d71', ['\u00d72', '\u00d71'], [
        ['Searching files', 'lookup-search'], ['Viewing file', 'lookup-view'], ['Finding files', 'lookup-glob']
    ], true, 'lookup-after'];
    assert.deepEqual(await lookupSummary(), lookupRows, 'Mixed lookups retain transcript order and do not fold failures');
    assert.ok(await contents.executeJavaScript(`(() => {
        const rows = [...document.querySelectorAll('#chat-log .chat-tool')];
        const read = rows.find(row => row.querySelector(':scope > .chat-tool-body > .chat-tool-result')?.textContent === 'late-shell-read');
        const command = rows.find(row => row.querySelector(':scope > .chat-tool-body > .chat-tool-result')?.textContent === 'late-shell');
        return !!read?.closest('.chat-pair-group') && command && !command.querySelector('.chat-shell-reads');
    })()`), 'Late permission resolution takes precedence and removes an empty shell read list');
    assert.equal(await contents.executeJavaScript(
        `document.querySelector('#chat-log .chat-pair-group .chat-shell-reads .chat-tool-result')?.textContent`),
    'read-permitted-shell', 'A shell read can group without removing the command’s permission pairing');
    await contents.executeJavaScript(`document.querySelector('#chat-log').scrollTop = document.querySelector('#chat-log').scrollHeight`);
    assert.ok(await contents.executeJavaScript(`['#chat-log', '#chat-pending-requests']
        .every(selector => getComputedStyle(document.querySelector(selector)).maskImage === 'none')`),
    'Transcript and pending requests keep their content unmasked');
    const requestScrollLayout = await contents.executeJavaScript(`(async () => {
        const panel = document.querySelector('#chat-pending-requests');
        const frame = panel.parentElement;
        const limit = panel.style.maxBlockSize;
        const position = panel.scrollTop;
        try {
            panel.style.maxBlockSize = '60px';
            panel.scrollTop = 24;
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const bodyStyle = getComputedStyle(panel);
            const frameStyle = getComputedStyle(frame);
            return {
                scrolling: panel.scrollTop > 0,
                insideBorder: parseFloat(frameStyle.borderTopWidth) > 0
                    && panel.getBoundingClientRect().top >= frame.getBoundingClientRect().top + parseFloat(frameStyle.borderTopWidth) - 0.5,
                solidFrame: frameStyle.maskImage === 'none' && frameStyle.backgroundColor !== 'rgba(0, 0, 0, 0)',
                transparentBody: bodyStyle.backgroundColor === 'rgba(0, 0, 0, 0)'
            };
        } finally {
            panel.style.maxBlockSize = limit;
            panel.scrollTop = position;
        }
    })()`);
    assert.deepEqual(requestScrollLayout, { scrolling: true, insideBorder: true, solidFrame: true, transparentBody: true },
        'The request content scrolls inside its solid panel frame');
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const dialog = document.querySelector('#chat-dialog');
        const log = dialog.querySelector('.chat-log');
        const button = dialog.querySelector('.permission button.primary');
        const summary = log.querySelector('.chat-tool-summary:not([hidden])');
        const quote = log.querySelector('.chat-message.assistant blockquote');
        return {
            chrome: getComputedStyle(dialog).backgroundColor,
            transcript: getComputedStyle(log).backgroundColor,
            summary: getComputedStyle(summary).color,
            quote: getComputedStyle(quote).borderLeftColor,
            link: getComputedStyle(quote.querySelector('a')).color,
            code: getComputedStyle(quote.querySelector('code')).backgroundColor,
            permission: [getComputedStyle(button).backgroundColor, getComputedStyle(button).color]
        };
    })()`), {
        chrome: 'rgb(27, 27, 39)',
        transcript: 'rgb(27, 27, 39)',
        summary: 'rgb(172, 170, 190)',
        quote: 'rgb(116, 112, 131)',
        link: 'rgb(157, 200, 255)',
        code: 'rgb(36, 36, 49)',
        permission: ['rgb(245, 164, 206)', 'rgb(37, 23, 35)']
    }, 'Chat chrome, summaries, Markdown details, and request actions retain their original colors');
    assert.ok(await contents.executeJavaScript(`(() => {
        const row = document.querySelector('#chat-pending-requests .permission .permission-row');
        const preview = row.querySelector('pre').getBoundingClientRect();
        const controls = [...row.querySelectorAll('button')].map(button => button.getBoundingClientRect());
        return controls.length === 3 && row.querySelector('button.primary').textContent === 'Allow for this session'
            && controls.every((button, index) =>
            button.left >= preview.right && button.width < preview.width
            && Math.abs(button.height - controls[0].height) < 0.5
            && (index === 0 || button.top >= controls[index - 1].bottom));
    })()`), 'Permission buttons stack at equal heights and highlight session approval when offered');
    await contents.executeJavaScript(`document.querySelector('#chat-pending-requests .permission button.primary').click()`);
    await until(`document.querySelector('#chat-pending-reveal').inert && !document.querySelector('#chat-pending-requests').firstElementChild`);
    assert.deepEqual(responses.at(-1), { requestId: 'delegated', kind: 'permission', decision: 'session' });
    const streamed = await transcript();
    assert.match(streamed.join(' '), /Read paths/);
    assert.match(streamed.join(' '), /Finished checking the files/);
    const requestOrder = await contents.executeJavaScript(`Array.from(
        [...document.querySelectorAll('#chat-log .chat-summary-stack')].at(-1).querySelectorAll(':scope > details > summary'),
        summary => [Array.from(summary.querySelectorAll('.chat-tool-title'), title => title.textContent).join(' + '),
            summary.querySelector('.chat-tool-summary:not([hidden])')?.textContent ?? null])`);
    assert.deepEqual(requestOrder, [
        ['Run shell command + Running command', 'npm test'],
        ['Edit files + Applying patch', null],
        ['Reading file', 'first.md'], ['Read requested file + Searching files', 'needle'],
        ['Running command', 'npm test'], ['Run shell command', 'npm test'],
        ['Read path + Reading file', 'alpha.md \u00b7 beta.md \u00b7 gamma.md'], ['Reading file', 'separator.md'],
        ['Read path + Reading file', 'delta.md']
    ]);
    const checkDependentActions = () => contents.executeJavaScript(`(() => {
        const titles = [...document.querySelectorAll('#chat-log .chat-pair-group > summary')];
        const groups = titles.map(summary => {
            const group = summary.parentElement;
            const closed = !group.open;
            summary.click();
            const items = [...group.lastElementChild.children];
            const rows = items.map(row => [
                row.firstElementChild.querySelector('.chat-tool-title').textContent,
                row.firstElementChild.querySelector('.chat-tool-summary')?.textContent ?? null
            ]);
            const heading = [...summary.children].filter(element => !element.matches('.chat-group-count, .chat-tool-summary'))
                .map(element => element.dataset.icon ?? element.textContent.trim());
            const [requestTint, actionTint, groupTint] = [items[0], items[1], group]
                .map(element => getComputedStyle(element).getPropertyValue('--tool-tint'));
            const tint = groupTint === requestTint ? 'request' : groupTint === actionTint ? 'action' : 'other';
            const count = summary.querySelector('.chat-group-count:not([hidden])')?.textContent ?? null;
            return { closed, count, heading, tint, rows };
        });
        const rows = [...document.querySelectorAll('#chat-log .chat-dependent-action')];
        const branches = rows.map(row => {
            const request = row.previousElementSibling;
            const summary = row.firstElementChild;
            const title = element => element.querySelector('.chat-tool-title').getBoundingClientRect().left;
            const branch = getComputedStyle(summary, '::after');
            const parentSummary = request.firstElementChild;
            const chevron = getComputedStyle(parentSummary, '::before');
            const chevronCenter = parseFloat(getComputedStyle(parentSummary).paddingInlineStart)
                + parseFloat(chevron.marginInlineStart) + parseFloat(chevron.width) / 2;
            const branchCenter = parseFloat(branch.insetInlineStart) + parseFloat(branch.borderInlineStartWidth) / 2;
            const branchMidline = parseFloat(branch.insetBlockStart) + parseFloat(branch.blockSize)
                + parseFloat(branch.borderBlockEndWidth) / 2;
            const centered = Math.abs(branchMidline - summary.getBoundingClientRect().height / 2) < 0.4;
            summary.click();
            const opensIndependently = row.open && !request.open;
            summary.click();
            return [summary.querySelector('.chat-tool-title').textContent,
                request.matches('details.chat-request') && Math.abs(title(summary) - title(parentSummary) - 21) < 1,
                centered && Math.abs(branchCenter - chevronCenter) < 1 && branch.borderInlineStartStyle === 'solid'
                    && branch.borderBlockEndStyle === 'solid' && branch.borderInlineStartWidth === chevron.borderRightWidth
                    && branch.borderBlockEndWidth === chevron.borderBottomWidth,
                opensIndependently];
        });
        titles.forEach(summary => summary.click());
        return { groups, branches };
    })()`);
    const dependentActions = {
        groups: [
            { closed: true, count: null, heading: ['shell', 'Read shell output permission', '+', 'shell', 'Reading shell fixture output'],
                tint: 'action', rows: [['Read shell output permission', null], ['Reading shell fixture output', 'Get-Location']] },
            { closed: true, count: null, heading: ['shell', 'Run shell command', '+', 'shell', 'Running command'],
                tint: 'action', rows: [['Run shell command', 'npm test'], ['Running command', 'npm test']] },
            { closed: true, count: '\u00d72', heading: ['fileEdit', 'Edit files', '+', 'edit', 'Applying patch'],
                tint: 'action', rows: [
                    ['Edit files', 'a.md \u00b7 b.md'], ['Applying patch', null],
                    ['Edit files', 'c.md \u00b7 d.md'], ['Applying patch', null]
                ] },
            { closed: true, count: null, heading: ['fileTree', 'Read requested file', '+', 'search', 'Searching files'],
                tint: 'action', rows: [['Read requested file', 'requested.md'], ['Searching files', 'needle']] },
            { closed: true, count: '\u00d73', heading: ['fileTree', 'Read path', '+', 'read', 'Reading file'],
                tint: 'request', rows: ['alpha.md', 'beta.md', 'gamma.md']
                    .flatMap(file => [['Read path', file], ['Reading file', file]]) },
            { closed: true, count: null, heading: ['fileTree', 'Read path', '+', 'read', 'Reading file'],
                tint: 'request', rows: [['Read path', 'delta.md'], ['Reading file', 'delta.md']] }
        ],
        branches: [
            ['Reading shell fixture output', true, true, true],
            ['Running command', true, true, true],
            ['Applying patch', true, true, true],
            ['Applying patch', true, true, true],
            ['Searching files', true, true, true],
            ...Array.from({ length: 4 }, () => ['Reading file', true, true, true])
        ]
    };
    assert.deepEqual(await checkDependentActions(), dependentActions);
    assert.ok(await contents.executeJavaScript(`(() => {
        const selectors = ['.chat-group-items', '.chat-pair-items', '.chat-tool-result',
            '.chat-request > .chat-summary-detail', '.chat-request-details > pre'];
        return selectors.every(selector => Array.from(document.querySelectorAll('#chat-log ' + selector)).some(body => {
            const disclosure = body.parentElement;
            const wasOpen = disclosure.open;
            disclosure.open = true;
            const { marginBlockStart, marginBlockEnd } = getComputedStyle(body);
            disclosure.open = wasOpen;
            return marginBlockStart === marginBlockEnd && parseFloat(marginBlockEnd) > 0;
        }));
    })()`), 'Expanded transcript summaries have matching top and bottom spacing');
    const [readEdge, searchEdge] = await contents.executeJavaScript(`Array.from(
        document.querySelectorAll('#chat-log .chat-summary-stack > details'), row => getComputedStyle(row).borderInlineStartColor
    )`);
    assert.ok(readEdge && searchEdge);
    assert.notEqual(readEdge, searchEdge);
    assert.ok(await contents.executeJavaScript(`(() => {
        const log = document.querySelector('#chat-log');
        const limit = log.querySelector('.chat-summary-stack').getBoundingClientRect().width;
        const users = [...log.querySelectorAll('.chat-message.user')];
        return users.some(bubble => bubble.querySelector('p')?.textContent === 'Session stopped')
            && users.every(bubble => bubble.getBoundingClientRect().width < limit);
    })()`), 'Plain messages, stop markers, and folded skill requests size to their content');
    await checkBubbleTails(contents);
    await contents.executeJavaScript(`document.querySelector('#chat-log .chat-group > summary').click()`);
    await until(`(() => {
        const group = document.querySelector('#chat-log .chat-group');
        return group.open && parseFloat(getComputedStyle(group).borderInlineStartWidth) > 0
            && group.querySelector('.chat-group-items').getBoundingClientRect().height > 0;
    })()`);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await open();
    assert.deepEqual(await transcript(), streamed);
    assert.deepEqual(await shellSummary(), shellRows, 'Reopening preserves shell output grouping');
    assert.deepEqual(await lookupSummary(), lookupRows, 'Reopening preserves mixed lookup summaries');
    console.log('Fixture chat timings (ms):', await contents.executeJavaScript(`({
        firstMessageBeforeCatalog: Math.round(performance.getEntriesByName('workbench.chat.authoritative.dom')[0].duration),
        reopenedTranscript: Math.round(performance.getEntriesByName('workbench.chat.authoritative.dom').at(-1).duration),
        replay: Math.round(performance.getEntriesByName('workbench.chat.snapshot.replay').at(-1).duration),
        replayEvents: performance.getEntriesByName('workbench.chat.snapshot.replay').at(-1).detail.count
    })`));
    assert.deepEqual(await checkDependentActions(), dependentActions);
    for (const next of [
        event('tool.execution_start', { toolCallId: 'live-shell', toolName: 'powershell', title: 'Shell fixture command' }),
        event('tool.execution_complete', { toolCallId: 'live-shell', success: true, shellCommand: true, result: 'live-shell' }),
        event('tool.execution_start', { toolCallId: 'live-read', toolName: 'read_powershell',
            title: 'Reading shell fixture output', shellCommandCallId: 'live-shell' }),
        event('tool.execution_complete', { toolCallId: 'live-read', success: true, result: 'live-read' })
    ]) chatFixture.publish(next);
    await until(`[...document.querySelectorAll('#chat-log .chat-shell-reads .chat-tool-result')]
        .some(result => result.textContent === 'live-read')`);
    assert.deepEqual(await shellSummary(), [...shellRows, ['live-shell', ['live-read']]],
        'Live tool batches group output with its originating command');
    const [chatX, chatY, logY, outsideY] = await contents.executeJavaScript(`(() => {
        const dashboard = document.querySelector('#dashboard');
        dashboard.style.paddingBottom = '200vh';
        dashboard.scrollTop = 0;
        const { left, width, top } = document.querySelector('#chat-dialog').getBoundingClientRect();
        const log = document.querySelector('#chat-log');
        log.scrollTop = 0;
        return [Math.floor(left + width / 2), Math.ceil(top + 12), Math.ceil(log.getBoundingClientRect().top + 20), Math.floor(top / 2)];
    })()`);
    await pointer('mouseWheel', chatX, logY, { deltaX: 0, deltaY: 400 });
    await until(`document.querySelector('#chat-log').scrollTop > 0`);
    await contents.executeJavaScript(`document.querySelector('#chat-log').scrollTop = document.querySelector('#chat-log').scrollHeight`);
    await pointer('mouseWheel', chatX, logY, { deltaX: 0, deltaY: 400 });
    await pointer('mouseWheel', chatX, chatY, { deltaX: 0, deltaY: 400 });
    await delay(200);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#dashboard').scrollTop`), 0, 'Wheel input inside chat never scrolls the dashboard');
    await clickAt(chatX, outsideY);
    await until(`!document.querySelector('#chat-dialog').open`);
    const dashboardY = await contents.executeJavaScript(`Math.ceil(Math.max(0, document.querySelector('#dashboard').getBoundingClientRect().top) + 40)`);
    await pointer('mouseWheel', chatX, dashboardY, { deltaX: 0, deltaY: 400 });
    await until(`document.querySelector('#dashboard').scrollTop > 0`);
    await contents.executeJavaScript(`(() => { const dashboard = document.querySelector('#dashboard'); dashboard.style.removeProperty('padding-bottom'); dashboard.scrollTop = 0; })()`);
    await open();
    await escape();
    await until(`!document.querySelector('#chat-dialog').open`);
    await open();
    assert.ok(await contents.executeJavaScript(`(() => {
        const attach = document.querySelector('#chat-attach');
        const wasDisabled = attach.disabled;
        attach.disabled = false;
        const enabledOpacity = Number(getComputedStyle(attach).opacity);
        attach.disabled = true;
        const disabledOpacity = Number(getComputedStyle(attach).opacity);
        attach.disabled = wasDisabled;
        return disabledOpacity < enabledOpacity;
    })()`), 'The disabled attachment button is visibly dimmed');
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'forced-colors', value: 'active' }]
    });
    await until(`matchMedia('(forced-colors: active)').matches`);
    assert.equal(await contents.executeJavaScript(`getComputedStyle(document.querySelector('#chat-log')).maskImage`), 'none');
    assert.ok(await contents.executeJavaScript(`parseFloat(getComputedStyle(document.querySelector('#chat-log .chat-group')).borderInlineStartWidth) > 0`));
    assert.deepEqual(await contents.executeJavaScript(`[
        getComputedStyle(document.querySelector('.chat-header .pickaxe-tool')).animationName,
        getComputedStyle(document.querySelector('.chat-header .pickaxe-stop')).opacity
    ]`), ['none', '1']);
    await until(`!document.querySelector('#chat-continue-controls').hidden && !document.querySelector('#chat-continue').disabled`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const row = document.querySelector('#chat-continue-controls');
        row.style.width = '310px';
        const [hint, button] = row.children;
        const bounds = row.getBoundingClientRect();
        const text = hint.getBoundingClientRect();
        const action = button.getBoundingClientRect();
        row.style.removeProperty('width');
        return text.right <= action.left && action.right <= bounds.right + 1
            && text.top >= action.top && text.bottom <= action.bottom
            && text.height <= parseFloat(getComputedStyle(hint).lineHeight) + 1;
    })()`), 'The hint and button fit on one line at 310px');
    assert.deepEqual(await contents.executeJavaScript(`['input', 'dictate', 'send'].map(name =>
        document.querySelector('#chat-' + name).disabled)`), [true, true, true]);
    await contents.executeJavaScript(`(() => {
        document.querySelector('#chat-input').value = 'Keep this draft';
        document.querySelector('#chat-composer').requestSubmit();
        const resume = document.querySelector('#chat-continue');
        resume.click();
        resume.click();
    })()`);
    await until(`document.querySelector('#chat-status').textContent === 'Working'`);
    assert.deepEqual(await contents.executeJavaScript(`['input', 'dictate', 'send'].map(name =>
        document.querySelector('#chat-' + name).disabled)`), [true, true, true]);
    assert.equal(sent.length, 1);
    const { clientTurnId, ...request } = sent[0];
    assert.ok(clientTurnId);
    assert.deepEqual(request, {
        id: work.sessionId,
        prompt: 'Continue where you left off. If applicable, restart cancelled subagents so they may continue their work',
        attachments: [],
        resume: true
    });
    const checkResumeDisclosure = async () => {
        await until(`document.querySelector('#chat-log [data-resume="request"] details')`);
        assert.deepEqual(await contents.executeJavaScript(`(() => {
            const bubbles = [...document.querySelectorAll('#chat-log [data-resume]')];
            const details = bubbles[0].querySelector('details');
            const preview = details.querySelector('pre');
            const hidden = !details.open && getComputedStyle(details, '::details-content').contentVisibility === 'hidden';
            const limit = document.querySelector('#chat-log .chat-summary-stack').getBoundingClientRect().width;
            const foldedWidth = bubbles[0].getBoundingClientRect().width;
            details.querySelector('summary').click();
            const expandedWidth = bubbles[0].getBoundingClientRect().width;
            return [bubbles.length, details.querySelector('summary').textContent, hidden, details.open, preview.textContent,
                foldedWidth < limit && expandedWidth <= limit + 1];
        })()`), [1, 'Session resumed', true, true, request.prompt, true]);
    };
    await checkResumeDisclosure();
    resumeAck.resolve();
    await until(`!document.querySelector('#chat-input').disabled`);
    await until(`performance.getEntriesByName('workbench.chat.delivery.frame').length > 0`);
    const deliveryTiming = await contents.executeJavaScript(`(() => {
        const entries = performance.getEntriesByType('measure').filter(entry => entry.name.startsWith('workbench.chat.delivery.'));
        const traceId = entries.find(entry => entry.detail.kind === 'resume').detail.traceId;
        return entries.filter(entry => entry.detail.traceId === traceId).map(entry => ({
            stage: entry.detail.stage, duration: entry.duration, detail: entry.detail
        }));
    })()`);
    const deliveryStages = deliveryTiming.map(entry => entry.stage);
    assert.deepEqual([...deliveryStages].sort(), ['accepted', 'frame', 'received', 'rendered', 'submitted']);
    assert.ok(deliveryStages.indexOf('received') < deliveryStages.indexOf('rendered')
        && deliveryStages.indexOf('rendered') < deliveryStages.indexOf('accepted'),
        'Transcript receipt and DOM rendering are measured even before the send response arrives');
    assert.ok(deliveryTiming.every(entry => entry.duration >= 0
        && !('prompt' in entry.detail) && !('token' in entry.detail)), 'Delivery timing entries carry no prompt or token detail');
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-input').value`), 'Keep this draft');
    const { pressKey } = inputControls(contents);
    const selectReply = (backward = false, startSelector = 'h3') => contents.executeJavaScript(`(() => {
        const reply = document.querySelector('#chat-log > .assistant');
        const start = reply.querySelector(${JSON.stringify(startSelector)}).firstChild;
        const paragraph = reply.querySelector('p').firstChild;
        document.querySelector('#chat-log').focus({ preventScroll: true });
        if (${backward}) getSelection().setBaseAndExtent(paragraph, 9, start, 2);
        else getSelection().setBaseAndExtent(start, 0, paragraph, 9);
        return getSelection().toString();
    })()`);
    const selectionOpen = `document.querySelector('#chat-selection-menu').matches(':popover-open')`;
    const [left, right, midY] = await contents.executeJavaScript(`(async () => {
        const paragraph = document.querySelector('#chat-log > .assistant p');
        paragraph.scrollIntoView({ block: 'center', behavior: 'instant' });
        await new Promise(requestAnimationFrame);
        const word = document.createRange();
        word.setStart(paragraph.firstChild, 0);
        word.setEnd(paragraph.firstChild, 8);
        const rect = word.getBoundingClientRect();
        return [rect.left, rect.right, rect.top + rect.height / 2];
    })()`);
    const midX = (left + right) / 2;
    const nextFrame = () => contents.executeJavaScript('new Promise(requestAnimationFrame)');
    await clickAt(midX, midY);
    await pointer('mousePressed', midX, midY, { button: 'left', clickCount: 2 });
    await nextFrame();
    await pointer('mouseReleased', midX, midY, { button: 'left', clickCount: 2 });
    const checkAutomaticMenu = async gesture => {
        await nextFrame();
        await nextFrame();
        assert.deepEqual(await contents.executeJavaScript(`[getSelection().toString().trim(), ${selectionOpen}]`),
            ['Finished', true], `${gesture} opens the selection menu without a right-click`);
        await escape();
    };
    await checkAutomaticMenu('Double-click');
    await clickAt(right + 8, midY);
    await pointer('mousePressed', left + 1, midY, { button: 'left', clickCount: 1 });
    await pointer('mouseMoved', right, midY, { button: 'left', buttons: 1 });
    await nextFrame();
    await pointer('mouseReleased', right, midY, { button: 'left', clickCount: 1 });
    await checkAutomaticMenu('Drag');
    const anchoredAt = (selector, offset) => `(() => {
        const caret = document.createRange();
        caret.setStart(document.querySelector('#chat-log > .assistant ${selector}').firstChild, ${offset});
        caret.collapse(true);
        return Math.abs(document.querySelector('#chat-selection-menu').offsetLeft - caret.getBoundingClientRect().left) < 1;
    })()`;
    assert.equal(await selectReply(), 'Results\nFinished ');
    await until(selectionOpen);
    await until(anchoredAt('p', 8));
    await selectReply(true);
    await until(anchoredAt('h3', 2));
    await pressKey('F10', 121, 8);
    await pressKey('ArrowDown', 40);
    assert.equal(await contents.executeJavaScript('document.activeElement.textContent'), 'Copy');
    await escape();
    assert.ok(await contents.executeJavaScript(`!${selectionOpen} && document.activeElement.id === 'chat-log'
        && document.querySelector('#chat-dialog').open`), 'Closing the selection menu returns focus to the open transcript');
    await contents.executeJavaScript(`document.querySelector('#chat-input').setSelectionRange(0, 4)`);
    await selectReply();
    await contents.executeJavaScript(`document.querySelector('#chat-log > .assistant p')
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: innerWidth, clientY: innerHeight }))`);
    await until(anchoredAt('p', 8));
    assert.ok(await contents.executeJavaScript(`(() => {
        const menu = document.querySelector('#chat-selection-menu');
        return menu.offsetLeft + menu.offsetWidth <= innerWidth && menu.offsetTop + menu.offsetHeight <= innerHeight
            && document.activeElement.textContent === 'Quote';
    })()`), 'The selection menu stays in the window and focuses Quote');
    await until(`getComputedStyle(document.querySelector('#chat-selection-menu')).transform === 'none'`);
    const quotePoint = await contents.executeJavaScript(`(() => {
        const rect = document.activeElement.getBoundingClientRect();
        return [rect.left + rect.width / 2, rect.top + rect.height / 2];
    })()`);
    await clickAt(...quotePoint);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const field = document.querySelector('#chat-input');
        return [field.value, field === document.activeElement, field.selectionStart === field.value.length, ${selectionOpen}];
    })()`), ['Keep this draft\n> Results\n> Finished\n\n', true, true, false]);
    await contents.executeJavaScript(`document.querySelector('#chat-input').readOnly = true`);
    assert.equal(await selectReply(false, '.chat-timestamp-relative'), 'Results\nFinished ',
        'A selection spanning the timestamp excludes both timestamp labels');
    await until(selectionOpen);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const [quote, copy] = document.querySelectorAll('#chat-selection-menu button');
        let copied;
        Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async value => { copied = value; } });
        try {
            copy.click();
            return [quote.disabled, copied, ${selectionOpen}];
        } finally {
            delete navigator.clipboard.writeText;
            document.querySelector('#chat-input').readOnly = false;
            getSelection().removeAllRanges();
        }
    })()`), [true, 'Results\nFinished', false]);
    const composerTop = await contents.executeJavaScript(`document.querySelector('#chat-input').getBoundingClientRect().top`);
    const autocompleteLayout = [];
    for (const [draft, option] of [['/fixture', '/fixture-skill'], ['<notes', 'docs/notes.txt']]) {
        await contents.executeJavaScript(`document.querySelector('#chat-input').value = ''`);
        await contents.executeJavaScript(`document.querySelector('#chat-input').focus()`);
        await contents.insertText(draft);
        await until(`document.querySelector('#chat-skill-options [aria-selected="true"] strong')?.textContent === ${JSON.stringify(option)}`);
        autocompleteLayout.push(await contents.executeJavaScript(`(() => {
            const panel = document.querySelector('#chat-skill-menu');
            const menu = panel.getBoundingClientRect();
            const input = document.querySelector('#chat-input').getBoundingClientRect();
            const wedge = getComputedStyle(panel, '::after');
            const style = getComputedStyle(panel);
            return { aboveDraft: menu.bottom <= input.top, visible: menu.top >= 0 && menu.height > 0,
                draftStayedPut: Math.abs(input.top - ${composerTop}) < 1,
                wedgePointsToDraft: wedge.clipPath !== 'none' && parseFloat(wedge.bottom) < 0
                    && wedge.backgroundColor === style.backgroundColor && style.overflow === 'visible' };
        })()`));
        if (draft.startsWith('/')) {
            contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
            contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
        } else {
            const { x, y } = await contents.executeJavaScript(`(() => {
                const { left, top, width, height } = document.querySelector('#chat-title').getBoundingClientRect();
                return { x: left + width / 2, y: top + height / 2 };
            })()`);
            await clickAt(x, y);
        }
        await until(`!document.querySelector('#chat-skill-menu').checkVisibility() && document.querySelector('#chat-dialog').open`);
    }
    assert.deepEqual(autocompleteLayout, Array.from({ length: 2 }, () => ({
        aboveDraft: true, visible: true, draftStayedPut: true, wedgePointsToDraft: true
    })), 'Slash and project-file suggestions point to the draft without moving it');
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    await contents.executeJavaScript(`const input = document.querySelector('#chat-input'); input.value = ''; input.focus();`);
    await contents.insertText('/example');
    await until(`document.querySelector('#chat-skill-options li:last-child strong')?.textContent === '/example-11'`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const list = document.querySelector('.chat-skill-menu-body');
        const panel = list.parentElement;
        const viewport = list.getBoundingClientRect();
        const frame = panel.getBoundingClientRect();
        const row = list.querySelector('[aria-selected="true"]').getBoundingClientRect();
        const border = getComputedStyle(panel);
        return [row.left - frame.left - parseFloat(border.borderLeftWidth),
            frame.right - row.right - parseFloat(border.borderRightWidth),
            viewport.top - frame.top - parseFloat(border.borderTopWidth),
            frame.bottom - viewport.bottom - parseFloat(border.borderBottomWidth)].map(Math.round);
    })()`), [12, 12, 12, 12], 'The scrollbar gutter and other three autocomplete insets match');
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Up' });
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Up' });
    await until(`document.querySelector('#chat-skill-options li:last-child').getAttribute('aria-selected') === 'true'`);
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await until(`!document.querySelector('#chat-skill-menu').checkVisibility()`);
    const highDraft = await contents.insertCSS(`.chat-input-wrap { top: ${4 - composerTop}px; }`);
    try {
        await contents.executeJavaScript(`document.querySelector('#chat-input').value = ''`);
        await contents.insertText('/fixture');
        await until(`(() => {
            const panel = document.querySelector('#chat-skill-menu:popover-open');
            if (!panel) return false;
            const input = document.querySelector('#chat-input').getBoundingClientRect();
            const wedge = getComputedStyle(panel, '::after');
            return panel.getBoundingClientRect().top >= input.bottom
                && parseFloat(wedge.top) < 0 && wedge.transform === 'none';
        })()`);
        contents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
        contents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
        await until(`!document.querySelector('#chat-skill-menu').checkVisibility()`);
    } finally {
        await contents.removeInsertedCSS(highDraft);
    }
    assert.equal(await contents.executeJavaScript(`document.activeElement.id`), 'chat-input');
    assert.equal(await contents.executeJavaScript(`getComputedStyle(document.querySelector('#chat-effort').closest('label')).display`), 'none');
    await contents.executeJavaScript(`document.querySelector('#chat-model').focus()`);
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    contents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await until(`document.querySelector('.chat-picker-menu:popover-open')?.textContent.includes('Reasoning effort')`);
    assert.equal(chatFixture.pricingRequests, 0, 'Opening chat and model options does not request pricing');
    await contents.executeJavaScript(`document.querySelector('.chat-picker-menu:popover-open .picker-pricing > summary').click()`);
    await until(`document.querySelector('.chat-picker-menu:popover-open .picker-pricing dl')?.textContent.includes('0.1')`);
    assert.equal(chatFixture.pricingRequests, 1);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await open();
    await checkResumeDisclosure();
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    await contents.executeJavaScript(`document.querySelector('#chat-log [data-resume="request"] details').open = false`);
    await until(`!document.querySelector('#chat-log [data-resume="request"]').getAnimations({ subtree: true })
        .some(animation => animation instanceof CSSTransition)`);
    await contents.executeJavaScript(`document.querySelector('#chat-log .chat-request-details pre').textContent +=
        ' Read the project context and clarify the constraints before writing the specification.'.repeat(4)`);
    const horizontal = await contents.executeJavaScript(`Array.from(
        document.querySelectorAll('#chat-log .chat-request-bubble'), bubble => {
        bubble.style.transition = 'none';
        const summary = bubble.querySelector('summary');
        const collapsed = bubble.getBoundingClientRect();
        summary.click();
        const expanded = bubble.getBoundingClientRect();
        summary.click();
        const foldedAgain = bubble.getBoundingClientRect();
        bubble.style.removeProperty('transition');
        return { widths: [collapsed, expanded, foldedAgain].map(rect => rect.width),
            fixedRight: [expanded, foldedAgain].every(rect => Math.abs(rect.right - collapsed.right) < 1) };
    })`);
    assert.equal(horizontal.length, 2);
    for (const result of horizontal) {
        const [collapsed, expanded, foldedAgain] = result.widths;
        assert.ok(expanded > collapsed && Math.abs(foldedAgain - collapsed) < 1 && result.fixedRight,
            JSON.stringify(result));
    }
    const emit = (type, data, timestamp = new Date().toISOString(), agentId) => {
        const next = { type, data, timestamp, ...(agentId ? { agentId } : {}) };
        rows.push(next);
        chatFixture.publish(next);
    };
    const motionMessage = '#chat-log > .chat-message.assistant[data-text="Transcript motion fixture"]';
    emit('assistant.message', { messageId: 'motion-message', content: 'Transcript motion fixture' });
    const motionTool = (id, title) => emit('tool.execution_start', { toolCallId: id, toolName: 'view', title });
    await until(`document.querySelector(${JSON.stringify(motionMessage)})`);
    const motionStack = `${motionMessage} + .chat-summary-stack`;
    motionTool('motion-first', 'Read first fixture');
    await until(`document.querySelector(${JSON.stringify(motionStack)})?.textContent.includes('Read first fixture')`);
    const logScroll = `document.querySelector('#chat-log').scrollTop`;
    await contents.executeJavaScript(`${logScroll} = 0`);
    motionTool('motion-second', 'Read second fixture');
    await until(`document.querySelector(${JSON.stringify(motionStack)})?.textContent.includes('Read second fixture')`);
    assert.equal(await contents.executeJavaScript(logScroll), 0, 'Joining a bubble does not scroll a reader back to the bottom');
    await contents.executeJavaScript(`${logScroll} = document.querySelector('#chat-log').scrollHeight`);
    const pinnedMessage = '#chat-log > .chat-message.assistant[data-text="Pinned transcript fixture"]';
    emit('assistant.message', { messageId: 'pinned-message', content: 'Pinned transcript fixture' });
    await until(`document.querySelector(${JSON.stringify(pinnedMessage)})`);
    await until(`(() => {
        const log = document.querySelector('#chat-log');
        return log.scrollHeight - log.clientHeight - log.scrollTop < 2;
    })()`, undefined, () => contents.executeJavaScript(`(() => {
        const log = document.querySelector('#chat-log');
        return { scrollHeight: log.scrollHeight, clientHeight: log.clientHeight, scrollTop: log.scrollTop };
    })()`));
    const latestCompletion = new Date(Date.now() - 70_000).toISOString();
    const earlierCompletion = new Date(Date.now() - 180_000).toISOString();
    const stackTime = `document.querySelector(${JSON.stringify(motionStack + ' > time')})`;
    assert.equal(await contents.executeJavaScript(`${stackTime} === null`), true, 'Running-only summaries have no completion timestamp');
    emit('tool.execution_complete', { toolCallId: 'motion-second', success: true }, earlierCompletion);
    await until(`${stackTime}?.dateTime === ${JSON.stringify(earlierCompletion)}`);
    emit('tool.execution_complete', { toolCallId: 'motion-first', success: true }, latestCompletion);
    await until(`${stackTime}?.dateTime === ${JSON.stringify(latestCompletion)}`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const time = ${stackTime};
        const originalNow = Date.now;
        try {
            Date.now = () => Date.parse(time.dateTime) + 3600000;
            document.dispatchEvent(new Event('visibilitychange'));
            return time.firstElementChild.textContent === 'an hour ago';
        } finally {
            Date.now = originalNow;
            document.dispatchEvent(new Event('visibilitychange'));
        }
    })()`), 'Relative time refreshes without changing the saved timestamp');
    const timestampLayout = await contents.executeJavaScript(`(() => {
        const time = ${stackTime};
        const bottomGap = () => time.getBoundingClientRect().top - time.parentElement.getBoundingClientRect().bottom;
        const narrow = bottomGap();
        const log = document.querySelector('#chat-log');
        log.style.width = '820px';
        const wide = bottomGap();
        log.style.removeProperty('width');
        time.focus({ preventScroll: true });
        const [relative, exact] = time.children;
        const fade = exact.getAnimations().find(animation => animation.transitionProperty === 'opacity');
        if (fade) fade.finish();
        const result = { narrow, wide, relative: relative.textContent, exact: exact.textContent,
            visible: Number(getComputedStyle(exact).opacity) };
        time.blur();
        return result;
    })()`);
    assert.ok(timestampLayout.narrow >= -0.5 && timestampLayout.wide >= -0.5
        && timestampLayout.visible === 1,
        JSON.stringify(timestampLayout));
    assert.equal(timestampLayout.relative, 'a minute ago');
    assert.match(timestampLayout.exact, /^\d{2}:\d{2}:\d{2} - \d{2}\/\d{2}\/\d{4}$/);
    await pointer('mouseMoved', 1, 1);
    await until(`getComputedStyle(${stackTime}).opacity === '0'`);
    const hoverTimestamp = async expression => {
        const [x, y] = await contents.executeJavaScript(`(() => {
            const node = ${expression};
            node.scrollIntoView({ block: 'center' });
            const { left, top, width, height } = node.getBoundingClientRect();
            return [left + width / 2, top + height / 2];
        })()`);
        await pointer('mouseMoved', x, y);
    };
    await hoverTimestamp(`${stackTime}.parentElement`);
    await until(`getComputedStyle(${stackTime}).opacity === '1'`);
    assert.equal(await contents.executeJavaScript(`getComputedStyle(${stackTime}.firstElementChild).opacity`), '1');
    await hoverTimestamp(stackTime);
    await until(`getComputedStyle(${stackTime}.lastElementChild).opacity === '1'`);
    await pointer('mouseMoved', 1, 1);
    await until(`getComputedStyle(${stackTime}).opacity === '0'`);
    const userTimestamp = new Date(Date.now() - 86400_000).toISOString();
    emit('user.message', { content: 'Timestamped user fixture' }, userTimestamp);
    await until(`Array.from(document.querySelectorAll('#chat-log > .chat-message.user')).some(bubble =>
        bubble.querySelector('p')?.textContent === 'Timestamped user fixture'
        && bubble.querySelector('time')?.dateTime === ${JSON.stringify(userTimestamp)})`);
    const assistantTimestamp = new Date(Date.now() - 31 * 86400_000).toISOString();
    emit('assistant.message', { messageId: 'timestamp-message', content: 'Timestamped assistant fixture' }, assistantTimestamp);
    await until(`document.querySelector('[data-text="Timestamped assistant fixture"] > time')?.dateTime === ${JSON.stringify(assistantTimestamp)}`);
    assert.deepEqual(await contents.executeJavaScript(`Array.from(document.querySelectorAll('#chat-log > .chat-message > time'))
        .filter(time => [${JSON.stringify(userTimestamp)}, ${JSON.stringify(assistantTimestamp)}].includes(time.dateTime))
        .map(time => time.querySelector('.chat-timestamp-relative').textContent)`), ['a day ago', 'a month ago']);

    const delegate = (id, assignment = id, result, agentId) => {
        if (assignment) emit('tool.execution_start', { toolCallId: id, toolName: 'task', title: 'task', summary: assignment });
        emit('subagent.started', { toolCallId: id, name: 'runtime-profile', displayName: 'Runtime profile' }, undefined, agentId);
        if (assignment) emit('tool.execution_complete', { toolCallId: id, success: true, result });
    };
    const activeDelegates = (count, names) => until(`(() => {
        const list = document.querySelector('#chat-subagents');
        const labels = [...list.querySelectorAll('.chat-subagent-name')].map(button => button.textContent);
        return list.hidden === ${count === 0} && JSON.stringify(labels) === ${JSON.stringify(JSON.stringify(names))}
            && (${count} === 0 || document.querySelector('#chat-delegated-count').textContent ===
                ${JSON.stringify(`${count} delegated ${count === 1 ? 'task' : 'tasks'} running`)});
    })()`);
    const openDelegatePreview = async (label, state) => {
        await until(`(() => {
            const summary = [...document.querySelectorAll('#chat-log [data-launch-state="${state}"] > summary')]
                .find(item => item.querySelector('.chat-tool-summary')?.textContent === ${JSON.stringify(label)});
            if (!summary) return false;
            const group = summary.closest('.chat-group-items')?.parentElement;
            if (group) group.open = true;
            if (!summary.checkVisibility()) return false;
            summary.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
            return true;
        })()`);
        await until(`document.querySelector('#subagent-preview:popover-open .subagent-preview-body')?.textContent.includes('Partial result to retain')`);
    };
    delegate('Finished assignment', null, undefined, 'resumed-agent');
    delegate('Cancelled assignment');
    delegate('Failed assignment');
    delegate('Interrupted assignment');
    emit('assistant.message', { parentToolCallId: 'Interrupted assignment', messageId: 'partial', content: 'Partial result to retain' });
    await activeDelegates(4, ['Subagent', 'Cancelled assignment', 'Failed assignment', 'Interrupted assignment']);
    emit('subagent.completed', { toolCallId: 'Finished assignment' });
    emit('subagent.completed', { toolCallId: 'Cancelled assignment', cancelled: true });
    emit('subagent.failed', { toolCallId: 'Failed assignment', error: 'Fixture failure' });
    await activeDelegates(1, ['Interrupted assignment']);
    emit('tool.execution_start', { toolCallId: 'resume-message', toolName: 'write_agent',
        title: 'Writing to subagent', targetAgentId: 'resumed-agent', summary: 'Please continue.' });
    emit('tool.execution_complete', { toolCallId: 'resume-message', success: true });
    emit('user.message', { content: 'Please continue.' }, undefined, 'resumed-agent');
    emit('tool.execution_start', { toolCallId: 'resumed-tool', toolName: 'view', title: 'Reading file' },
        undefined, 'resumed-agent');
    await activeDelegates(2, ['Interrupted assignment', 'Subagent']);
    emit('system.notification', { kind: 'agent_idle', agentId: 'resumed-agent' });
    await activeDelegates(1, ['Interrupted assignment']);
    assert.deepEqual(await contents.executeJavaScript(`Array.from(
        document.querySelectorAll('#chat-log [data-launch-state]'), row =>
            [row.firstElementChild.querySelector('.chat-tool-summary').textContent, row.dataset.launchState])`), [
        ['Subagent', 'done'], ['Cancelled assignment', 'cancelled'],
        ['Failed assignment', 'failed'], ['Interrupted assignment', 'running']
    ]);
    await contents.executeJavaScript(`document.querySelector('#chat-subagents').open = true`);
    await until(`document.querySelector('.chat-subagent-name').checkVisibility()`);
    const activityGap = `(() => {
        const activity = document.querySelector('#chat-activity');
        const composer = document.querySelector('#chat-composer').getBoundingClientRect();
        return composer.top - activity.getBoundingClientRect().bottom + parseFloat(getComputedStyle(activity).paddingBottom);
    })()`;
    const delegatedActivityGap = await contents.executeJavaScript(activityGap);
    const runningTitles = `[
        document.querySelector('#chat-log [data-launch-state="running"] > summary > .chat-tool-title'),
        document.querySelector('.chat-subagent-name')
    ]`;
    assert.ok(delegatedActivityGap > 7.95, `Expanded delegated tasks leave room above the composer: ${delegatedActivityGap}px`);
    for (const feature of [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'forced-colors', value: 'active' }]) {
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [feature] });
        assert.deepEqual(await contents.executeJavaScript(`${runningTitles}.map(title =>
            [getComputedStyle(title).backgroundImage, getComputedStyle(title).animationName])`), [['none', 'none'], ['none', 'none']]);
        if (feature.name === 'prefers-reduced-motion') {
            assert.deepEqual(await contents.executeJavaScript(`(() => {
                const indicator = getComputedStyle(document.querySelector('.chat-subagent-indicator'));
                return [indicator.animationName, parseFloat(indicator.borderTopWidth) > 0];
            })()`), ['none', true], 'The running subagent keeps a static indicator with reduced motion');
        }
    }
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    const checkOffscreenShimmer = async selector => {
        const title = `document.querySelector(${JSON.stringify(selector)})`;
        await contents.executeJavaScript(`${title}.scrollIntoView({ block: 'center' })`);
        await until(`${title}.getAnimations().some(animation => animation.animationName === 'chat-shimmer' && animation.playState === 'running')`);
        await contents.executeJavaScript(`(() => {
            const title = ${title};
            const log = title.closest('.chat-log');
            window.shimmerProbe = {
                animation: title.getAnimations().find(animation => animation.animationName === 'chat-shimmer'),
                filler: document.createElement('div')
            };
            window.shimmerProbe.filler.style.cssText = 'height: 200vh; flex: none';
            log.append(window.shimmerProbe.filler);
            log.scrollTop = log.scrollHeight;
        })()`);
        await until(`window.shimmerProbe.animation.playState === 'paused' && !window.shimmerProbe.animation.pending`);
        const phase = await contents.executeJavaScript('window.shimmerProbe.animation.currentTime');
        if (motionProfile && selector.startsWith('#chat-log')) {
            await sampleMotion('chat offscreen shimmer paused');
            const css = await contents.insertCSS(`.chat-tool > summary[data-motion-offscreen] > .chat-tool-title {
                animation-play-state: running !important;
            }`);
            await until(`window.shimmerProbe.animation.playState === 'running'`);
            await sampleMotion('chat offscreen shimmer forced running');
            await contents.removeInsertedCSS(css);
        } else {
            await delay(80);
            assert.equal(await contents.executeJavaScript('window.shimmerProbe.animation.currentTime'), phase);
        }
        await contents.executeJavaScript(`(() => {
            window.shimmerProbe.filler.remove();
            ${title}.scrollIntoView({ block: 'center' });
        })()`);
        await until(`${title}.getAnimations().includes(window.shimmerProbe.animation)
            && window.shimmerProbe.animation.playState === 'running'`);
        assert.ok(await contents.executeJavaScript(`window.shimmerProbe.animation.currentTime >= ${phase}`),
            'An offscreen shimmer resumes without restarting');
    };
    await checkOffscreenShimmer('#chat-log [data-launch-state="running"] > summary > .chat-tool-title');
    await pointer('mouseMoved', 1, 1);
    const subagentBounds = `(() => {
        const panel = document.querySelector('#subagent-preview');
        const transcript = panel.querySelector('.chat-log');
        const { top, bottom, height } = panel.getBoundingClientRect();
        return { top, bottom, height, wedge: panel.dataset.wedge, overflowing: transcript.scrollHeight > transcript.clientHeight,
            viewport: document.documentElement.clientHeight };
    })()`;
    for (const above of [false, true]) {
        await contents.executeJavaScript(`(() => {
            const trigger = document.querySelector('.chat-subagent-name');
            const viewport = document.documentElement.clientHeight;
            const { x, width, height } = trigger.getBoundingClientRect();
            trigger.getBoundingClientRect = () => new DOMRect(x, ${above} ? viewport - 40 : viewport * 0.48, width, height);
            trigger.click();
        })()`);
        await until(`document.querySelector('#subagent-preview:popover-open')`);
        const short = await contents.executeJavaScript(subagentBounds);
        assert.equal(short.wedge, above ? 'bottom' : 'top');
        assert.equal(short.overflowing, false, 'A short subagent transcript does not need to scroll');
        await contents.executeJavaScript(`(() => {
            const filler = document.createElement('div');
            filler.id = 'subagent-size-fixture';
            filler.className = 'chat-message assistant markdown-body';
            for (let index = 0; index < 60; index += 1) {
                const paragraph = document.createElement('p');
                paragraph.textContent = 'A paragraph from a long subagent response.';
                filler.append(paragraph);
            }
            document.querySelector('#subagent-preview .chat-log').append(filler);
            document.querySelector('#chat-log').dispatchEvent(new Event('scroll'));
        })()`);
        const long = await contents.executeJavaScript(subagentBounds);
        assert.ok(await contents.executeJavaScript(`(() => {
            const message = document.querySelector('#subagent-size-fixture');
            return message.clientHeight > message.parentElement.clientHeight && message.scrollHeight === message.clientHeight;
        })()`), 'A long assistant message stays full height instead of scrolling on its own');
        assert.equal(long.wedge, short.wedge, 'Growing does not flip the preview');
        assert.ok(long.overflowing && long.height > short.height, JSON.stringify({ short, long }));
        assert.ok(above
            ? Math.abs(long.bottom - short.bottom) < 1 && Math.abs(long.top - 8) < 1
            : Math.abs(long.top - short.top) < 1 && Math.abs(long.viewport - long.bottom - 8) < 1,
        'The preview grows to the viewport margin without moving its anchored edge');
        await contents.executeJavaScript(`document.querySelector('#subagent-preview .chat-log').scrollTop = 100`);
        await until(`document.querySelector('#subagent-preview .chat-log[data-scrolling]')?.scrollTop > 0`);
        await until(`!document.querySelector('#subagent-preview .chat-log').hasAttribute('data-scrolling')`);
        await contents.executeJavaScript(`(() => {
            document.querySelector('#subagent-size-fixture').remove();
            delete document.querySelector('.chat-subagent-name').getBoundingClientRect;
        })()`);
        await escape();
        await until(`!document.querySelector('#subagent-preview:popover-open')`);
    }
    await contents.executeJavaScript(`document.querySelector('.chat-subagent-name').click()`);
    await until(`document.querySelector('#subagent-preview:popover-open')`);
    await contents.executeJavaScript(`(() => {
        const row = document.querySelector('#chat-log [data-launch-state="running"]').cloneNode(true);
        row.dataset.motionFixture = '';
        document.querySelector('#subagent-preview .chat-log').prepend(row);
    })()`);
    await checkOffscreenShimmer('#subagent-preview [data-motion-fixture] > summary > .chat-tool-title');
    await contents.executeJavaScript(`document.querySelector('#subagent-preview [data-motion-fixture]').remove()`);
    chatFixture.sessionStatus = 'stopped';
    emit('abort', {});
    await activeDelegates(0, []);
    await until(`!document.querySelector('#subagent-preview:popover-open')`);
    await openDelegatePreview('Interrupted assignment', 'cancelled');
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const preview = document.querySelector('#subagent-preview');
        const message = preview.querySelector('.chat-message.assistant');
        return [getComputedStyle(preview).backgroundColor, getComputedStyle(message).color];
    })()`), ['rgb(27, 27, 39)', 'rgb(238, 237, 245)'], 'Subagent previews keep the legacy transcript palette');
    const subagentCorners = await contents.executeJavaScript(`(async () => {
        const log = document.querySelector('#subagent-preview .chat-log');
        const cornersClear = () => {
            const { left, right, bottom } = log.getBoundingClientRect();
            return [left + 1, right - 1].every(x => !log.contains(document.elementFromPoint(x, bottom - 1)));
        };
        const short = cornersClear();
        const filler = document.createElement('div');
        filler.style.cssText = 'height: 200vh; flex: none';
        log.append(filler);
        log.scrollTop = log.scrollHeight;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const result = { short, scrollTop: log.scrollTop, corners: cornersClear(), height: log.clientHeight };
        filler.remove();
        return result;
    })()`);
    assert.ok(subagentCorners.short && subagentCorners.scrollTop > 0 && subagentCorners.corners,
        'Both bottom corners stay rounded with a short transcript and after scrolling to the bottom: ' + JSON.stringify(subagentCorners));
    await escape();
    await until(`!document.querySelector('#subagent-preview:popover-open') && document.querySelector('#chat-dialog').open`);
    await openDelegatePreview('Interrupted assignment', 'cancelled');
    await clickAt(chatX, chatY);
    await until(`!document.querySelector('#subagent-preview:popover-open') && document.querySelector('#chat-dialog').open`);
    await openDelegatePreview('Interrupted assignment', 'cancelled');
    chatFixture.sessionStatus = 'busy';
    emit('assistant.turn_start', {});
    await until(`document.querySelector('#chat-status').textContent === 'Working'`);
    await activeDelegates(0, []);
    const longDispatch = 'Dispatch output\n'.repeat(60).trimEnd();
    delegate('Interrupted assignment', undefined, longDispatch);
    await activeDelegates(1, ['Interrupted assignment']);
    await until(`document.querySelectorAll('#chat-log [data-launch-state="running"]').length === 1`);

    // The pending permission is not in replay history; it must come from the snapshot.
    const delegatedToolIds = { toolCallId: 'delegated-read', parentToolCallId: 'Interrupted assignment' };
    chatFixture.snapshotPending = [
        { kind: 'permission', requestId: 'completed-delegated', delegated: true, ...delegatedToolIds,
            title: 'Read delegated file', detail: 'docs/fixture.md' },
        { kind: 'permission', requestId: 'restored-delegated', delegated: true, toolCallId: 'delegated-edit',
            parentToolCallId: 'Interrupted assignment', title: 'Update delegated file', detail: 'docs/example.md' }
    ];
    const restoredPermission = `document.querySelector('#chat-pending-requests .permission')`;
    try {
        await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
        await open();
        await until(`${restoredPermission}?.querySelector('h3')?.textContent === 'Read delegated file'`);
    } finally {
        chatFixture.snapshotPending = [];
    }
    await activeDelegates(1, ['Interrupted assignment']);
    await openDelegatePreview('Interrupted assignment', 'running');
    const previewIntent = `document.querySelector('#subagent-preview:popover-open .chat-intent:not([hidden])')`;
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const intent = ${previewIntent};
        return {
            label: intent.lastElementChild.textContent,
            busyIconVisible: intent.querySelector('.pickaxe[data-motion="busy"] .pickaxe-tool')?.checkVisibility() ?? false
        };
    })()`), { label: 'Analyzing', busyIconVisible: true }, 'The subagent intent shows the busy pickaxe beside its label');
    const dispatchSummary = `Array.from(document.querySelectorAll('#subagent-preview .chat-tool > summary'))
        .find(summary => summary.querySelector('.chat-tool-title')?.textContent === 'Dispatch details'
            && summary.nextElementSibling?.textContent === ${JSON.stringify(longDispatch)})`;
    const assertDispatchLayout = async () => {
        await until(`Boolean(${dispatchSummary})`);
        await contents.executeJavaScript(`if (!(${dispatchSummary}).parentElement.open) (${dispatchSummary}).click()`);
        await until(`(() => {
            const output = (${dispatchSummary})?.parentElement.querySelector('.chat-summary-detail');
            return output?.checkVisibility() && output.clientHeight > 0 && output.clientHeight <= 260
                && output.scrollHeight > output.clientHeight && parseFloat(getComputedStyle(output).marginInlineStart) === 8;
        })()`);
    };
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const preview = document.querySelector('#subagent-preview:popover-open');
        return {
            mainCanAnswer: ${restoredPermission}.querySelector('button.primary').matches(':enabled'),
            previewControls: Array.from(preview.querySelectorAll('button, input, select, textarea'), control => control.textContent)
        };
    })()`), { mainCanAnswer: true, previewControls: [] }, 'Only main chat can answer the pending delegated permission');

    const delegatedTool = `Array.from(document.querySelectorAll('#subagent-preview:popover-open .chat-tool')).find(row =>
        row.querySelector('.chat-tool-summary')?.textContent === 'Read delegated fixture')`;
    const assertDelegatedResult = async () => {
        await until(`(${delegatedTool})?.querySelector('.chat-tool-result')?.textContent === 'Delegated fixture contents'`);
        await contents.executeJavaScript(`(${delegatedTool}).querySelector('summary').click()`);
        await until(`(${delegatedTool})?.querySelector('.chat-tool-result')?.checkVisibility()`);
        assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-log').textContent.includes('Read delegated fixture')`),
            false, 'The child tool belongs in the owning preview, not main chat');
    };
    emit('tool.execution_start', { ...delegatedToolIds, toolName: 'read', title: 'Read file', summary: 'Read delegated fixture' });
    await until(`(${delegatedTool})?.querySelector('.chat-tool-result')?.textContent === 'Running\\u2026'
        && document.querySelector('#chat-subagents .chat-subagent-activity')?.textContent.includes('Read delegated fixture')`);
    emit('permission.completed', { requestId: 'completed-delegated', toolCallId: delegatedToolIds.toolCallId, result: 'approve-once' });
    await until(`${restoredPermission}?.querySelector('h3')?.textContent === 'Update delegated file'`);
    assert.equal(await contents.executeJavaScript(`Array.from(document.querySelectorAll(
        '#chat-log .chat-request, #subagent-preview .chat-request')).some(row => row.textContent.includes('Read delegated file'))`),
    false, 'A delegated permission clears only its matching card without adding a transcript summary');
    emit('tool.execution_complete', { ...delegatedToolIds, success: true, result: 'Delegated fixture contents' });
    await assertDelegatedResult();
    await assertDispatchLayout();

    for (const pinned of [false, true]) {
        await contents.executeJavaScript(`(() => {
        const log = document.querySelector('#subagent-preview .chat-log');
        const main = document.querySelector('#chat-log');
        main.scrollTop = 0;
        log.scrollTop = ${pinned ? 'log.scrollHeight' : '0'};
        const { get } = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
        window.delegateBatchReads = 0;
        Object.defineProperty(log, 'scrollHeight', { configurable: true, get() {
            window.delegateBatchReads++;
            return get.call(this);
        } });
    })()`);
        for (let index = 0; index < 12; index++) {
            const toolCallId = `delegate-burst-${pinned}-${index}`;
            emit('tool.execution_start', { parentToolCallId: 'Interrupted assignment', toolCallId,
                toolName: 'view', title: 'Delegated burst' });
            emit('tool.execution_complete', { parentToolCallId: 'Interrupted assignment', toolCallId,
                success: true, result: `Delegated burst result ${pinned}` });
        }
        emit('assistant.message', { parentToolCallId: 'Interrupted assignment',
            messageId: `delegate-boundary-${pinned}`, content: `Delegated burst boundary ${pinned}` });
        await until(`document.querySelector('#subagent-preview .chat-log').textContent.includes('Delegated burst boundary ${pinned}')`);
        const delegateBurst = await contents.executeJavaScript(`(() => {
        const log = document.querySelector('#subagent-preview .chat-log');
        delete log.scrollHeight;
        return { reads: window.delegateBatchReads, mainScrollTop: document.querySelector('#chat-log').scrollTop,
            preserved: ${pinned ? 'log.scrollHeight - log.clientHeight - log.scrollTop <= 1' : 'log.scrollTop === 0'},
            results: [...log.querySelectorAll('.chat-tool-result')].filter(row => row.textContent === 'Delegated burst result ${pinned}').length };
    })()`);
        assert.equal(delegateBurst.results, 12, 'Delegated tools complete before the following reply');
        assert.ok(delegateBurst.preserved, 'A delegated tool burst preserves the preview reader’s scroll position');
        assert.equal(delegateBurst.mainScrollTop, 0, 'A delegated tool burst does not scroll the main transcript');
        assert.ok(delegateBurst.reads < 12, `A delegated burst batches scroll measurements: ${delegateBurst.reads}`);
    }

    await contents.executeJavaScript(`(() => {
        const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
        const frames = new Map();
        let id = 0;
        window.requestAnimationFrame = callback => { frames.set(--id, callback); return id; };
        window.cancelAnimationFrame = id => id < 0 ? frames.delete(id) : cancel.call(window, id);
        window.runDelegateFrame = () => {
            const callbacks = [...frames.values()];
            frames.clear();
            for (const callback of callbacks) callback(performance.now());
        };
        window.restoreDelegateFrames = () => {
            window.requestAnimationFrame = request;
            window.cancelAnimationFrame = cancel;
            delete window.runDelegateFrame;
            delete window.restoreDelegateFrames;
        };
    })()`);
    const child = `document.querySelector('#subagent-preview .chat-log')`;
    const childReply = `${child}.querySelector('[data-text^="Delegated stream"]')`;
    const childReasoning = `${child}.querySelector('[data-text^="Delegated reasoning"]')`;
    const delegated = { parentToolCallId: 'Interrupted assignment' };
    try {
        emit('assistant.message_delta', { ...delegated, messageId: 'delegate-stream', delta: 'Delegated stream **first**' });
        emit('assistant.reasoning_delta', { ...delegated, reasoningId: 'delegate-reasoning', delta: 'Delegated reasoning\n\n**body**' });
        await until(`${childReply} && ${childReasoning}`);
        assert.equal(await contents.executeJavaScript(`${childReply}.querySelector('strong')`), null,
            'Delegated reply chunks wait for a frame');
        assert.equal(await contents.executeJavaScript(`${childReasoning}.querySelector('.chat-tool-summary')`), null,
            'Delegated reasoning chunks wait for a frame');
        await contents.executeJavaScript('window.runDelegateFrame()');
        assert.equal(await contents.executeJavaScript(`${childReply}.querySelector('strong')?.textContent`), 'first');
        assert.equal(await contents.executeJavaScript(`${childReasoning}.lastElementChild.childElementCount`), 0,
            'Collapsed delegated reasoning defers its body');
        await contents.executeJavaScript(`${childReasoning}.open = true`);
        await until(`${childReasoning}.lastElementChild.querySelector('strong')?.textContent === 'body'`);
        await contents.executeJavaScript(`(() => {
            const log = ${child}, { get } = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
            window.delegateStreamReads = 0;
            Object.defineProperty(log, 'scrollHeight', { configurable: true, get() {
                window.delegateStreamReads++;
                return get.call(this);
            } });
        })()`);
        for (let index = 0; index < 12; index++) {
            emit('assistant.message_delta', { ...delegated, messageId: 'delegate-stream', delta: ' stale' });
        }
        await until(`${childReply}.dataset.text.endsWith(${JSON.stringify(' stale'.repeat(12))})`);
        assert.ok(await contents.executeJavaScript(`window.delegateStreamReads < 4`),
            'Delegated stream chunks do not repeatedly measure scroll geometry before rendering');
        await contents.executeJavaScript(`delete ${child}.scrollHeight`);
        emit('assistant.message', { ...delegated, messageId: 'delegate-stream', content: 'Delegated stream **final**' });
        await until(`${childReply}.querySelector('strong')?.textContent === 'final'`);
        await contents.executeJavaScript('window.runDelegateFrame()');
        assert.equal(await contents.executeJavaScript(`${childReply}.querySelector('strong')?.textContent`), 'final',
            'The delegated final reply supersedes queued chunks');

        emit('assistant.message_delta', { ...delegated, messageId: 'delegate-hidden', delta: 'Hidden delegate **retained**' });
        await until(`${child}.querySelector('[data-text^="Hidden delegate"]')`);
        await contents.executeJavaScript(`${childReasoning}.querySelector('summary').focus()`);
        await escape();
        await until(`!document.querySelector('#subagent-preview:popover-open') && document.querySelector('#chat-dialog').open`);
        await contents.executeJavaScript('window.runDelegateFrame()');
        await openDelegatePreview('Interrupted assignment', 'running');
        assert.equal(await contents.executeJavaScript(`${child}.querySelector('[data-text^="Hidden delegate"] strong')?.textContent`),
            'retained', 'A detached preview retains queued streamed content');
        await contents.executeJavaScript(`${childReasoning}.querySelector('summary').focus()`);
    } finally {
        await contents.executeJavaScript('window.restoreDelegateFrames()');
    }

    await escape();
    await until(`!document.querySelector('#subagent-preview:popover-open') && document.querySelector('#chat-dialog').open`);
    await contents.executeJavaScript(`${restoredPermission}.querySelector('button.primary').click()`);
    await until(`!${restoredPermission}`);
    assert.deepEqual(responses.at(-1), { requestId: 'restored-delegated', kind: 'permission', decision: 'once' });

    chatFixture.sessionStatus = 'idle';
    emit('session.idle', {});
    await activeDelegates(0, []);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await open();
    await activeDelegates(0, []);
    await openDelegatePreview('Interrupted assignment', 'cancelled');
    await assertDelegatedResult();
    await assertDispatchLayout();
    await escape();
    await until(`!document.querySelector('#subagent-preview:popover-open') && document.querySelector('#chat-dialog').open`);
    emit('user.message', { content: 'Continue again.' }, undefined, 'resumed-agent');
    await activeDelegates(1, ['Subagent']);
    emit('tool.execution_start', { toolCallId: 'stale-read', toolName: 'read_agent',
        title: 'Reading from subagent', targetAgentId: 'resumed-agent' });
    emit('tool.execution_complete', { toolCallId: 'stale-read', success: true,
        agentStatus: { agentId: 'resumed-agent', status: 'idle', requestedAt: '2020-01-01T00:00:00Z' } });
    await until(`document.querySelector('#chat-log').textContent.includes('Reading from subagent')`);
    await activeDelegates(1, ['Subagent']);
    emit('tool.execution_start', { toolCallId: 'read-resumed', toolName: 'read_agent',
        title: 'Reading from subagent', targetAgentId: 'resumed-agent' });
    emit('tool.execution_complete', { toolCallId: 'read-resumed', success: true,
        agentStatus: { agentId: 'resumed-agent', status: 'idle', requestedAt: new Date().toISOString() } });
    await activeDelegates(0, []);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await open();
    await activeDelegates(0, []);
    emit('user.message', { content: 'Continue again after idle.' }, undefined, 'resumed-agent');
    await activeDelegates(1, ['Subagent']);
    emit('session.idle', {});
    await activeDelegates(1, ['Subagent']);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await open();
    await activeDelegates(1, ['Subagent']);
    emit('system.notification', { kind: 'agent_idle', agentId: 'other-agent' });
    await activeDelegates(1, ['Subagent']);
    emit('system.notification', { kind: 'agent_completed', agentId: 'resumed-agent', status: 'failed' });
    await activeDelegates(0, []);
    assert.equal(await contents.executeJavaScript(`Array.from(document.querySelectorAll('#chat-log [data-launch-state]'))
        .find(row => row.querySelector('.chat-tool-summary')?.textContent === 'Subagent')?.dataset.launchState`), 'failed');
    emit('user.message', { content: 'Continue after failure.' }, undefined, 'resumed-agent');
    await activeDelegates(1, ['Subagent']);
    emit('session.resume', { interrupted: false });
    await activeDelegates(1, ['Subagent']);
    emit('session.resume', { interrupted: true });
    await activeDelegates(0, []);
    assert.equal(await contents.executeJavaScript(`Array.from(document.querySelectorAll('#chat-log [data-launch-state]'))
        .find(row => row.querySelector('.chat-tool-summary')?.textContent === 'Subagent')?.dataset.launchState`), 'cancelled');
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await open();
    await activeDelegates(0, []);
    delegate('Replacement assignment', 'Replacement assignment', undefined, 'replacement-agent');
    await activeDelegates(1, ['Replacement assignment']);
    emit('subagent.completed', { toolCallId: 'Replacement assignment' }, undefined, 'replacement-agent');
    await activeDelegates(0, []);

    const sdkOffer = { requestId: 'sdk-download', title: '.NET 10 SDK', reason: 'Roslyn needs an SDK.', source: 'Microsoft' };
    const sdkCard = '#chat-pending-requests .chat-card.download';
    const sdkButtons = `Array.from(document.querySelectorAll('${sdkCard} button'), button => button.textContent)`;
    emit('workbench.download', sdkOffer);
    await until(`document.querySelector('${sdkCard}')?.textContent.includes('Roslyn needs an SDK.')`);
    assert.deepEqual(await contents.executeJavaScript(sdkButtons), ['Decline', 'Download']);
    await contents.executeJavaScript(`document.querySelector('${sdkCard} button.primary').click()`);
    await until(`document.querySelector('${sdkCard} button.primary')?.disabled`);
    for (const [phase, label] of [['downloading', 'Downloading'], ['installing', 'Installing'], ['verifying', 'Verifying']]) {
        emit('workbench.download-progress', { ...sdkOffer, phase });
        await until(`document.querySelector('${sdkCard} [role=status]')?.textContent.startsWith('${label}')`);
        assert.deepEqual(await contents.executeJavaScript(sdkButtons), ['Cancel']);
        if (phase === 'downloading') {
            await contents.executeJavaScript(`document.querySelector('${sdkCard} button').focus()`);
        } else {
            assert.equal(await contents.executeJavaScript(`document.activeElement === document.querySelector('${sdkCard} button')`),
                true, 'Progress updates preserve keyboard focus on Cancel');
        }
    }
    assert.equal(responses.at(-1)?.decision, 'approve');
    await contents.executeJavaScript(`document.querySelector('${sdkCard} button').click()`);
    await until(`document.querySelector('${sdkCard} button')?.disabled`);
    for (let attempt = 0; attempt < 100 && responses.at(-1)?.decision !== 'cancel'; attempt++) await delay(10);
    assert.equal(responses.at(-1)?.decision, 'cancel');
    emit('workbench.resolved', { kind: 'download', requestId: sdkOffer.requestId, outcome: 'cancelled' });
    await until(`!document.querySelector('#chat-pending-reveal:not([inert])')
        && [...document.querySelectorAll('#chat-log .chat-request-outcome')].some(node => node.textContent === 'Download cancelled')`);
    for (const [outcome, label] of [['ready', 'Verified'], ['failed', 'Download failed'], ['declined', 'Download declined']]) {
        const requestId = `sdk-download-${outcome}`;
        emit('workbench.download', { ...sdkOffer, requestId });
        emit('workbench.resolved', { kind: 'download', requestId, outcome });
        await until(`[...document.querySelectorAll('#chat-log .chat-request-outcome')].some(node => node.textContent === '${label}')`);
    }
    const packageOffer = { requestId: 'nuget-restore', action: 'restore', title: 'Restore project dependencies',
        reason: 'Restore Example.csproj using its configured feeds?', source: 'Project configuration and NuGet feeds' };
    emit('workbench.download', packageOffer);
    await until(`document.querySelector('${sdkCard}')?.textContent.includes('RESTORE APPROVAL')`);
    assert.deepEqual(await contents.executeJavaScript(sdkButtons), ['Decline', 'Approve restore and network access']);
    await contents.executeJavaScript(`document.querySelector('${sdkCard} button.primary').click()`);
    await until(`document.querySelector('${sdkCard} button.primary')?.disabled`);
    for (let attempt = 0; attempt < 100 && responses.at(-1)?.requestId !== packageOffer.requestId; attempt++) await delay(10);
    assert.equal(responses.at(-1)?.requestId, packageOffer.requestId);
    assert.equal(responses.at(-1)?.decision, 'approve');
    for (const [phase, label] of [['restoring', 'Restoring'], ['verifying', 'Verifying']]) {
        emit('workbench.download-progress', { ...packageOffer, phase });
        await until(`document.querySelector('${sdkCard} [role=status]')?.textContent.startsWith('${label}')`);
    }
    emit('workbench.resolved', { kind: 'download', requestId: packageOffer.requestId, action: 'restore', outcome: 'ready' });
    await until(`!document.querySelector('${sdkCard}')
        && [...document.querySelectorAll('#chat-log .chat-request-outcome')].some(node => node.textContent === 'Restore verified')`);

    await contents.executeJavaScript(`document.querySelector('#chat-input').value = 'Keep this composer draft'`);
    emit('permission.requested', { requestId: 'pager-permission', kind: 'read', title: 'Read paged file', detail: 'example.md' });
    emit('assistant.message', { messageId: 'pager-marker', content: 'Pager transcript marker' });
    emit('workbench.input', { requestId: 'pager-question', question: 'Which option should we use?', choices: [], allowFreeform: true });
    const pendingPage = (type, position) => until(`(() => {
        const cards = [...document.querySelectorAll('#chat-pending-reveal:not([inert]) #chat-pending-requests > .chat-card')];
        const pagers = document.querySelectorAll('#chat-pending-requests .chat-request-pager');
        return cards.length === 1 && cards[0].classList.contains(${JSON.stringify(type)})
            && pagers.length === ${position ? 1 : 0}
            && (pagers[0]?.querySelector('[role="status"]').textContent ?? '') === ${JSON.stringify(position)};
    })()`);
    const turnPage = direction => contents.executeJavaScript(
        `document.querySelector('.chat-request-pager button[aria-label="${direction} request"]').click()`);
    const assertRequestCorner = type => contents.executeJavaScript(`(() => {
        const panel = document.querySelector('.chat-pending-frame');
        const log = document.querySelector('#chat-log');
        const radius = parseFloat(getComputedStyle(panel).borderTopLeftRadius);
        return { overlap: log.getBoundingClientRect().bottom - panel.getBoundingClientRect().top, radius };
    })()`).then(({ overlap, radius }) => assert.ok(overlap >= radius - 0.5,
        `The transcript reaches behind the ${type} panel corner: ${overlap}px of ${radius}px`));
    const requestSettled = () => until(`!document.querySelector('#chat-pending-reveal').hasAttribute('data-sliding')`);
    await pendingPage('permission', '1/2');
    const composerLocked = `['input', 'send', 'dictate', 'attach'].every(name => document.querySelector('#chat-' + name).disabled)`;
    assert.ok(await contents.executeJavaScript(composerLocked), 'A permission request locks the main composer');
    await requestSettled();
    await until(`document.querySelector('#chat-finish-reveal').offsetHeight === 0`);
    await assertRequestCorner('permission');
    assert.ok(await contents.executeJavaScript(`(() => {
        const pager = document.querySelector('.chat-request-pager');
        const nav = pager.getBoundingClientRect();
        const heading = pager.parentElement.getBoundingClientRect();
        const primary = document.querySelector('#chat-pending-requests button.primary');
        const [deny, allow] = primary.parentElement.children;
        return primary.textContent === 'Allow once' && pager.firstElementChild.disabled
            && Math.abs(deny.getBoundingClientRect().top - allow.getBoundingClientRect().top) < 0.5
            && Math.abs(heading.right - nav.right) < 1 && Math.abs(heading.top - nav.top) < 1
            && [...document.querySelectorAll('#chat-pending-requests button')].every(button =>
                Math.abs(button.getBoundingClientRect().height - primary.getBoundingClientRect().height) < 0.5);
    })()`), 'The pager stays in the top-right, short previews use a horizontal row, and Allow once is the fallback');
    await turnPage('Next');
    await pendingPage('question', '2/2');
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-pending-requests .question .primary').textContent`),
        'Answer', 'Without a recommendation, freeform Answer stays primary');
    assert.equal(await contents.executeJavaScript(`getComputedStyle(
        document.querySelector('#chat-pending-requests .chat-card.question textarea')
    ).backgroundColor`), 'rgb(16, 17, 25)', 'Question inputs keep the legacy transcript surface');
    await until(`!document.querySelector('#chat-finish-reveal').getAnimations().length`);
    const requestLayout = await contents.executeJavaScript(`(() => {
        const panel = document.querySelector('.chat-pending-frame');
        const log = document.querySelector('#chat-log');
        const composer = document.querySelector('#chat-composer');
        log.scrollTop = 0;
        const top = panel.getBoundingClientRect().top;
        log.scrollTop = log.scrollHeight;
        const bounds = panel.getBoundingClientRect();
        const box = composer.getBoundingClientRect();
        return { pinned: log.scrollTop > 0 && !log.contains(panel) && bounds.top === top,
            attached: Math.abs(box.top - bounds.bottom) < 0.5
                && Math.abs(box.left - bounds.left) < 0.5 && Math.abs(box.right - bounds.right) < 0.5 };
    })()`);
    assert.ok(requestLayout.pinned, 'The request stays pinned while the transcript scrolls');
    assert.ok(requestLayout.attached, 'The request panel touches the composer and matches its width');
    await assertRequestCorner('question');
    const fieldGrowth = () => contents.executeJavaScript(`(() => {
        const panel = document.querySelector('#chat-pending-requests');
        const reveal = document.querySelector('#chat-pending-reveal');
        const log = document.querySelector('#chat-log');
        const field = panel.querySelector('textarea');
        const height = () => field.getBoundingClientRect().height;
        const initial = height();
        const panelBefore = reveal.offsetHeight;
        const logBefore = log.clientHeight;
        const draft = field.value;
        field.value = 'Answer line\\n'.repeat(4);
        const growing = height();
        const panelAfter = reveal.offsetHeight;
        const logAfter = log.clientHeight;
        field.value = 'Answer line\\n'.repeat(100);
        const capped = height();
        field.scrollTop = field.scrollHeight;
        const scrollable = field.scrollTop > 0;
        field.value = draft;
        return { initial, growing, capped, panelBefore, panelAfter, logBefore, logAfter, restored: log.clientHeight, scrollable };
    })()`);
    const checkFieldGrowth = async ({ panelCanGrow }) => {
        const { initial, growing, capped, panelBefore, panelAfter, logBefore, logAfter, restored, scrollable } = await fieldGrowth();
        assert.ok(growing > initial && growing < capped, 'The field grows before reaching its cap');
        if (panelCanGrow) {
            assert.ok(panelAfter > panelBefore, 'The request panel grows with the field when it has room');
            assert.ok(Math.abs((logBefore - logAfter) - (panelAfter - panelBefore)) <= 1 && restored === logBefore,
                `The transcript gives the request panel room and takes it back when the field shrinks: ${JSON.stringify({
                    logBefore, logAfter, restored, panelBefore, panelAfter })}`);
        }
        assert.ok(Math.abs(capped - 3 * initial) < 1 && scrollable, 'The field scrolls at three times its starting height');
    };
    assert.ok(await contents.executeJavaScript(composerLocked), 'A question keeps the composer locked');
    await checkFieldGrowth({ panelCanGrow: true });
    await contents.executeJavaScript(`document.querySelector('.chat-card.question textarea').value = 'Keep this answer'`);
    emit('workbench.plan', { requestId: 'pager-plan', summary: 'Plan for the pager fixture.\n\nFirst phase.\n\nSecond phase.\n\n- Third phase.',
        plan: 'Details of the pager plan.', actions: [] });
    await pendingPage('question', '2/3');
    await turnPage('Next');
    await pendingPage('plan', '3/3');
    assert.ok(await contents.executeJavaScript(composerLocked), 'A plan keeps the composer locked');
    await checkFieldGrowth({ panelCanGrow: false });
    assert.ok(await contents.executeJavaScript(`document.querySelector('button[aria-label="Next request"]').disabled`));
    await turnPage('Previous');
    await pendingPage('question', '2/3');
    assert.equal(await contents.executeJavaScript(`document.querySelector('.chat-card.question textarea').value`), 'Keep this answer');
    emit('permission.completed', { requestId: 'pager-permission', result: 'approve-once' });
    await pendingPage('question', '1/2');
    await contents.executeJavaScript(`document.querySelector('.chat-card.question textarea').focus()`);
    await contents.debugger.sendCommand('Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8, text: '\r'
    });
    await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    assert.equal(await contents.executeJavaScript('document.activeElement.value'), 'Keep this answer\n');
    await contents.insertText('Second line');
    await pressKey('Enter', 13);
    await pendingPage('plan', '');
    assert.equal(responses.at(-1)?.requestId, 'pager-question');
    assert.equal(responses.at(-1)?.answer, 'Keep this answer\nSecond line');
    emit('workbench.resolved', { requestId: 'pager-plan', kind: 'plan', approved: true });
    await until(`document.querySelector('#chat-pending-reveal').inert`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const summary = document.querySelector('#chat-log .chat-card.plan.resolved > .markdown-body');
        return summary?.nextElementSibling?.matches('details.chat-plan')
            && parseFloat(getComputedStyle(summary).paddingBlockEnd) === 0
            && parseFloat(getComputedStyle(summary.lastElementChild).marginBlockEnd) === 0;
    })()`), 'A resolved plan summary meets its full-plan disclosure without extra spacing');
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#chat-input').disabled
        && document.querySelector('#chat-input').value === 'Keep this composer draft'`), 'Resolving the last request restores the untouched draft');
    await until(`(() => {
        const transcript = document.querySelector('#chat-log').textContent;
        const permission = transcript.indexOf('Read paged file');
        const marker = transcript.indexOf('Pager transcript marker');
        const answer = transcript.indexOf('Keep this answer');
        return !document.querySelector('#chat-pending-requests').firstElementChild && permission >= 0 && permission < marker && marker < answer;
    })()`);
    const permissionSize = window.getContentSize();
    window.setContentSize(560, 480);
    emit('permission.requested', { requestId: 'long-shell-permission', kind: 'shell', title: 'Run shell command',
        detail: `Write-Output "${'unbroken'.repeat(22)}"\n${'Write-Output "example text"\n'.repeat(5)}`,
        intention: 'Check the output of the fixture command.',
        assisted: { recommendation: 'excluded' }, canOfferSessionApproval: true });
    await pendingPage('permission', '');
    await requestSettled();
    const permissionBounds = await contents.executeJavaScript(`(() => {
        const panel = document.querySelector('#chat-pending-requests');
        const bounds = panel.getBoundingClientRect();
        const composer = document.querySelector('#chat-composer').getBoundingClientRect();
        const frame = panel.parentElement.getBoundingClientRect();
        const buttons = [...panel.querySelectorAll('.dialog-actions button')].map(button => {
            const rect = button.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
            return { label: button.textContent, visible: rect.width > 0 && rect.top >= bounds.top - 1
                && rect.bottom <= bounds.bottom + 1 && rect.left >= composer.left && rect.right <= composer.right
                && button.contains(hit) };
        });
        return { buttons, aligned: Math.abs(frame.left - composer.left) < 1 && Math.abs(frame.right - composer.right) < 1 };
    })()`);
    assert.deepEqual(permissionBounds, {
        buttons: ['Deny', 'Allow for this session', 'Allow once'].map(label => ({ label, visible: true })),
        aligned: true
    }, 'Long shell commands keep the frame aligned and every permission button fully visible');
    window.setContentSize(...permissionSize);
    emit('permission.completed', { requestId: 'long-shell-permission', result: 'approve-once' });
    await until(`document.querySelector('#chat-pending-reveal').inert`);
    const longScope = `solutions/${'VeryLongProjectName'.repeat(16)}.slnx`;
    const scopeChoice = requestId => emit('workbench.input', {
        requestId, question: 'Choose a .NET solution or project to analyze.',
        choices: ['app/App.slnx', longScope], allowFreeform: false, dotnetScope: true
    });
    const clickScopeButton = label => contents.executeJavaScript(`(() => {
        const card = document.querySelector('#chat-pending-requests .question');
        const button = [...card.querySelectorAll('button')].find(item => item.textContent === ${JSON.stringify(label)});
        button?.click();
        return Boolean(button);
    })()`);
    const pendingReveal = `document.querySelector('#chat-pending-reveal')`;
    const requestFits = `(() => {
        const panel = document.querySelector('#chat-pending-requests');
        return panel.scrollWidth <= panel.clientWidth + 1;
    })()`;
    await contents.executeJavaScript(`${pendingReveal}.style.maxInlineSize = '240px'`);
    scopeChoice('dotnet-scope-select');
    await pendingPage('question', '');
    assert.equal(await contents.executeJavaScript(`!!document.querySelector('#chat-pending-requests textarea')`), false);
    assert.ok(await contents.executeJavaScript(requestFits), 'An unbroken scope path wraps without horizontal scrolling');
    assert.ok(await clickScopeButton('app/App.slnx'));
    await until(`document.querySelector('#chat-pending-reveal').inert`);
    assert.deepEqual(responses.at(-1), { requestId: 'dotnet-scope-select', kind: 'input', answer: 'app/App.slnx' });
    scopeChoice('dotnet-scope-dismiss');
    await pendingPage('question', '');
    assert.ok(await clickScopeButton('Dismiss'), 'A scope choice can be dismissed from the attached card');
    await until(`document.querySelector('#chat-pending-reveal').inert &&
        [...document.querySelectorAll('#chat-log .chat-request-outcome')].some(item => item.textContent === 'Dismissed')`);
    assert.deepEqual(responses.at(-1), { requestId: 'dotnet-scope-dismiss', kind: 'input', dismissed: true });

    const buildOffer = { requestId: 'narrow-build', action: 'build', title: 'Run .NET build',
        reason: `Build ${longScope} without automatic restore?`, source: 'Project and imported MSBuild tasks' };
    emit('workbench.download', buildOffer);
    await pendingPage('download', '');
    assert.ok(await contents.executeJavaScript(requestFits), 'A build with a long target fits the shared narrow request panel');
    assert.deepEqual(await contents.executeJavaScript(sdkButtons), ['Decline', 'Approve build and network access']);
    chatFixture.snapshotPending = [{ ...buildOffer, kind: 'download', phase: 'building' }];
    try {
        await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
        await open();
        await until(`document.querySelector('${sdkCard} [role=status]')?.textContent.startsWith('Building')`);
        assert.deepEqual(await contents.executeJavaScript(sdkButtons), ['Cancel'],
            'The live snapshot restores progress over a build offer replayed from history');
    } finally {
        chatFixture.snapshotPending = [];
    }
    emit('workbench.resolved', { kind: 'download', requestId: buildOffer.requestId, action: 'build', outcome: 'declined' });
    await until(`${pendingReveal}.inert`);
    await contents.executeJavaScript(`${pendingReveal}.style.removeProperty('max-inline-size')`);

    emit('workbench.plan', { requestId: 'long-plan', summary: 'Plan detail.\n\n'.repeat(30), actions: [] });
    await pendingPage('plan', '');
    await requestSettled();
    const requestScroll = await contents.executeJavaScript(`(() => {
        const panel = document.querySelector('#chat-pending-requests');
        const dialog = panel.closest('dialog');
        const reveal = panel.closest('.chat-pending-reveal');
        panel.scrollTop = panel.scrollHeight;
        return {
            scrollTop: panel.scrollTop, panelHeight: panel.offsetHeight,
            dialogHeight: dialog.clientHeight, availableHeight: reveal.clientHeight
        };
    })()`);
    const requestHeightCap = Math.min(requestScroll.availableHeight, requestScroll.dialogHeight * 0.4, 320);
    assert.ok(requestScroll.scrollTop > 0
        && Math.abs(requestScroll.panelHeight - requestHeightCap) < 2,
    `Oversized requests scroll within the available space and height cap: ${JSON.stringify(requestScroll)}`);
    const longRequestSize = window.getContentSize();
    window.setContentSize(1100, 920);
    await until(`innerHeight > 700`);
    const requestGap = await contents.executeJavaScript(`document.querySelector('#chat-composer').getBoundingClientRect().top
        - document.querySelector('.chat-pending-frame').getBoundingClientRect().bottom`);
    assert.ok(Math.abs(requestGap) < 1, `A long request reserves no empty space above the composer: ${requestGap}px`);
    window.setContentSize(...longRequestSize);
    await until(`innerHeight < 700`);
    const dismissedRequests = `[...document.querySelectorAll('#chat-log .chat-request-outcome')].filter(node => node.textContent === 'Dismissed').length`;
    const beforeDismiss = await contents.executeJavaScript(dismissedRequests);
    emit('workbench.resolved', { requestId: 'long-plan', kind: 'plan', dismissed: true });
    await until(`!document.querySelector('#chat-pending-requests').firstElementChild && ${dismissedRequests} === ${beforeDismiss + 1}`);

    for (const [index, question, answer] of [[1, 'Which tracker?', 'Local Markdown'], [2, 'Use default labels?', 'Yes']]) {
        emit('workbench.input_history', { requestId: `setup-question-${index}`, question, answer, choices: [answer] });
    }

    chatFixture.sessionStatus = 'busy';
    emit('assistant.turn_start', {});
    emit('assistant.intent', { intent: 'Checking the setup' });
    await until(`document.querySelector('#chat-log > .chat-message.assistant.chat-progress:last-child')?.textContent === 'Checking the setup'`);
    emit('assistant.intent', { intent: 'Verifying the result' });
    emit('assistant.reasoning_delta', { reasoningId: 'progress-reasoning', delta: '**Readable** reasoning' });
    await until(`Array.from(document.querySelectorAll('#chat-log .chat-reasoning > summary .chat-tool-summary'))
        .some(node => node.textContent === 'Readable reasoning')`);
    emit('assistant.reasoning', { reasoningId: 'progress-reasoning', content: '**Readable** reasoning fixture.\n\nMore detail here.' });
    emit('permission.requested', { requestId: 'stack-anchor', kind: 'read', title: 'Delegated stack fixture', delegated: true });
    for (const [index, title] of ['Reading the setup', 'Verifying the setup'].entries()) {
        const toolCallId = `activity-tool-${index}`;
        emit('tool.execution_start', { toolCallId, toolName: 'view', title });
        emit('tool.execution_complete', { toolCallId, success: true, result: `Result ${index}` });
        if (index === 0) {
            await until(`Array.from(document.querySelectorAll('#chat-log > .chat-summary-stack')).some(stack =>
                stack.querySelector('.chat-reasoning')?.textContent.includes('Readable reasoning fixture.')
                && stack.textContent.includes('Reading the setup'))`);
            emit('permission.completed', { requestId: 'stack-anchor', result: 'approve-once' });
            emit('assistant.message_delta', { messageId: 'saved-commentary', delta: 'Checking the next file.' });
            emit('assistant.message', { messageId: 'saved-commentary', phase: 'commentary', content: 'Checking the next file.' });
        }
    }
    emit('assistant.message', { messageId: 'progress-reply', content: 'Here is the result.' });
    await until(`document.querySelector('#chat-log > .chat-progress:last-child')?.textContent === 'Verifying the result'
        && Array.from(document.querySelectorAll('#chat-log > .chat-message.assistant.markdown-body')).some(row => row.dataset.text === 'Checking the next file.')
        && document.querySelector('#chat-log > .chat-progress').previousElementSibling?.dataset.text === 'Here is the result.'`);
    chatFixture.sessionStatus = 'idle';
    emit('assistant.turn_end', {});
    const finishedProgress = `!document.querySelector('#chat-log .chat-progress')
        && Array.from(document.querySelectorAll('#chat-log > .chat-message.assistant')).some(row => row.dataset.text === 'Here is the result.')`;
    const verifyNarration = async () => {
        await until(finishedProgress);
        assert.deepEqual(await contents.executeJavaScript(`(() => {
            const group = Array.from(document.querySelectorAll('#chat-log .chat-group.chat-request'))
                .find(row => row.firstElementChild.querySelector('.chat-tool-title')?.textContent === 'Questions');
            return [...group.lastElementChild.children].map(row => {
                const summary = row.firstElementChild;
                return [summary.querySelector('.chat-tool-summary').textContent, summary.querySelector('.chat-request-outcome').textContent];
            });
        })()`), [['Which tracker?', 'Local Markdown'], ['Use default labels?', 'Yes']],
        'Consecutive questions share a group and keep their separate answers in order');
        assert.deepEqual(await contents.executeJavaScript(`(async () => {
            const preview = Array.from(document.querySelectorAll('#chat-log .chat-reasoning > summary .chat-tool-summary'))
                .find(node => node.textContent === 'Readable reasoning fixture.');
            const details = preview.closest('details');
            if (!details.open) {
                const toggled = new Promise(resolve => details.addEventListener('toggle', resolve, { once: true }));
                details.open = true;
                await toggled;
            }
            const result = [preview.title, details.lastElementChild.lastElementChild.textContent];
            details.open = false;
            return result;
        })()`), ['Readable reasoning fixture.', 'More detail here.'],
        'Thinking previews show only the first line without replacing the full details');
        assert.deepEqual(await contents.executeJavaScript(`(() => {
            const narration = Array.from(document.querySelectorAll('#chat-log > .chat-message.assistant.markdown-body'))
                .find(row => row.dataset.text === 'Checking the next file.');
            return [narration?.previousElementSibling?.textContent.includes('Reading the setup'),
                narration?.checkVisibility(), narration?.nextElementSibling?.textContent.includes('Verifying the setup')];
        })()`), [true, true, true]);
    };
    await verifyNarration();
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    await open();
    await verifyNarration();
    emit('user.message', { content: 'Attachment preview fixture', attachments: [{
        sessionId: work.sessionId, id: 'markdown-fixture', preview: 'markdown', name: 'notes.md'
    }] });
    emit('assistant.turn_start', {});
    emit('tool.execution_start', { toolCallId: 'capture-fixture', toolName: 'computer_use', title: 'Capture fixture' });
    emit('tool.execution_complete', { toolCallId: 'capture-fixture', success: true, media: [{
        sessionId: work.sessionId, id: 'image-fixture', preview: 'image', name: 'screenshot.png'
    }] });
    emit('assistant.turn_end', {});
    await until(`document.querySelector('.chat-media-item summary') && document.querySelector('[aria-label="Download screenshot.png"]')`);
    await contents.executeJavaScript(`(() => {
        document.querySelector('.chat-media-item summary').click();
        document.querySelector('[aria-label="Download screenshot.png"]').closest('details').open = true;
    })()`);
    const imageFrameSize = `document.querySelector('[aria-label="Download screenshot.png"]')
        .parentElement.querySelector('.chat-media-body').getBoundingClientRect().height`;
    let loadingFrame;
    try {
        loadingFrame = await contents.executeJavaScript(imageFrameSize);
        assert.ok(loadingFrame > 0, 'An open screenshot reserves space before its bytes arrive');
    } finally {
        chatImageFixture.resolve();
    }
    await until(`document.querySelector('.chat-media-item h1')?.textContent === 'Attached notes'
        && document.querySelector('img[alt="screenshot.png"]')?.naturalWidth === 1`);
    assert.equal(await contents.executeJavaScript(imageFrameSize), loadingFrame, 'A loaded screenshot keeps the reserved space');
    assert.equal(await contents.executeJavaScript(`document.querySelector('.chat-media-item img')`), null);
    emit('assistant.turn_start', {});
    emit('tool.execution_start', { toolCallId: 'diff-fixture', toolName: 'apply_patch', title: 'Update fixture' });
    const firstDiff = { added: 1, removed: 1, patches: [{ name: 'fixture.md', text: '@@ -1 +1 @@\n-before\n+after', added: 1, removed: 1 }] };
    emit('tool.execution_complete', {
        toolCallId: 'diff-fixture', success: true, modifiedFiles: ['fixture.md'],
        diffStats: firstDiff, turnDiff: firstDiff
    });
    await until(`document.querySelector('#chat-turn-diff button')?.getAttribute('aria-label') === '1 added, 1 removed'`);
    await until(`document.querySelector('#chat-log .chat-diff-button')`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-log .chat-modified-files').textContent`), 'fixture.md');
    await contents.executeJavaScript(`document.querySelector('#chat-log .chat-diff-button').click()`);
    await until(`document.querySelector('#diff-preview:popover-open .file-change')`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const change = document.querySelector('#diff-preview .file-change');
        return ['h4', '.diff-removed', '.diff-added'].map(selector => change.querySelector(selector).textContent);
    })()`), ['fixture.md', '-before', '+after']);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#diff-preview .file-change button') === null`), true,
        'Captured diffs are previewed in Workbench only');
    await escape();
    await until(`!document.querySelector('#diff-preview:popover-open') && document.querySelector('#chat-dialog').open`);
    await contents.executeJavaScript(`document.querySelector('#chat-turn-diff button').click()`);
    await until(`document.querySelector('#diff-preview:popover-open .diff-added')?.textContent === '+after'`);
    emit('assistant.turn_end', {});
    emit('assistant.turn_start', {});
    const patches = Array.from({ length: 13 }, (_, index) => ({
        name: `fixture-with-a-long-filename-${index}.md`, text: '@@ -1 +1 @@\n-before\n+after',
        added: index === 12 ? 8 : 10, removed: index === 12 ? 3 : 5
    }));
    emit('tool.execution_start', { toolCallId: 'multi-diff-fixture', toolName: 'apply_patch', title: 'Update fixtures' });
    emit('tool.execution_complete', {
        toolCallId: 'multi-diff-fixture', success: true, modifiedFiles: patches.map(patch => patch.name),
        diffStats: { added: 128, removed: 63, patches },
        turnDiff: { added: 2, removed: 0, patches: [{ name: 'net.md', text: '@@ -0,0 +1,2 @@\n+one\n+two', added: 2, removed: 0 }] }
    });
    await until(`document.querySelector('#chat-turn-diff button')?.getAttribute('aria-label') === '2 added, 0 removed'
        && document.querySelector('#diff-preview:popover-open .file-change h4')?.textContent === 'net.md'`);
    await until(`[...document.querySelectorAll('#chat-log .chat-modified-files')].some(item => item.textContent === '13 files changed')`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const [single, multiple] = [...document.querySelectorAll('#chat-log .chat-modified-files')].slice(-2)
            .map(item => item.closest('summary'));
        const totals = multiple.querySelectorAll('.chat-diff-button');
        const height = element => Math.round(element.getBoundingClientRect().height);
        const collapsedHeight = height(multiple);
        multiple.click();
        return [collapsedHeight, height(single), height(multiple),
            totals.length, totals[0].getAttribute('aria-label'),
            multiple.parentElement.querySelectorAll('.chat-file-changes .file-change').length];
    })()`), [28, 28, 28, 1, '128 added, 63 removed', 13]);
    emit('user.message', { content: 'Start a new request' });
    await until(`document.querySelector('#chat-turn-diff').hidden && !document.querySelector('#diff-preview:popover-open')`);
    emit('assistant.turn_start', {});
    emit('assistant.intent', { intent: 'About to stop' });
    await until(`document.querySelector('#chat-log > .chat-progress')?.textContent === 'About to stop'`);
    const intentActivityGap = await contents.executeJavaScript(activityGap);
    assert.ok(intentActivityGap > 7.95, `The intent line leaves room above the composer: ${intentActivityGap}px`);
    emit('abort', {});
    await until(`!document.querySelector('#chat-log .chat-progress')`);
    const closedChat = `document.querySelector('#chat-dialog[open][data-read-only="true"]')
        && document.querySelector('#chat-status').textContent === 'Closed'
        && document.querySelector('.chat-header .pickaxe').dataset.motion === 'released'
        && document.querySelector('#chat-info-button').hidden
        && document.querySelector('#chat-stop').hidden
        && document.querySelector('#chat-attach').disabled
        && document.querySelector('#chat-input').readOnly`;
    const closedIcon = `Array.from(document.querySelectorAll('.chat-header :is(.pickaxe-pause, .pickaxe-lock)'), icon =>
        [getComputedStyle(icon).animationName, Number(getComputedStyle(icon).opacity)])`;
    chatFixture.publish(event('workbench.released', {}));
    await until(closedChat);
    const readOnlyLayout = await contents.executeJavaScript(`(() => {
        const log = document.querySelector('#chat-log');
        const badge = document.querySelector('#chat-read-only');
        const badgeRect = badge.getBoundingClientRect();
        const composer = document.querySelector('#chat-composer').getBoundingClientRect();
        const visibleHeight = log.clientHeight;
        const clearance = parseFloat(getComputedStyle(log).paddingBlockEnd);
        const transcriptEdge = log.getBoundingClientRect().bottom;
        badge.hidden = true;
        const hiddenHeight = log.clientHeight;
        badge.hidden = false;
        return { visibleHeight, hiddenHeight, clearance, badgeHeight: badgeRect.height,
            transcriptGap: transcriptEdge - composer.top, badgeGap: badgeRect.bottom - composer.top,
            centerOffset: (badgeRect.left + badgeRect.right - composer.left - composer.right) / 2 };
    })()`);
    assert.equal(readOnlyLayout.visibleHeight, readOnlyLayout.hiddenHeight, 'Only the read-only badge is outside the scrollport layout');
    assert.ok(Math.abs(readOnlyLayout.transcriptGap) < 1 && Math.abs(readOnlyLayout.badgeGap) < 1
        && Math.abs(readOnlyLayout.centerOffset) < 1 && readOnlyLayout.clearance > readOnlyLayout.badgeHeight,
        `The badge keeps its position while the transcript scrolls behind it and can clear it: ${JSON.stringify(readOnlyLayout)}`);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    chatFixture.sessionStatus = 'stopped';
    await contents.executeJavaScript(`document.querySelector('[data-work-id="true-0"] .item-select').click()`);
    await until(`document.querySelector('.open-chat')?.textContent === 'View last chat'`);
    await contents.executeJavaScript(`document.querySelector('.open-chat').click()`);
    await until(`(${closedChat}) && document.querySelector('#chat-restore').hidden
        && document.querySelector('#chat-log').textContent.includes('Here is the result.')`);
    emit('assistant.turn_start', {});
    emit('assistant.intent', { intent: 'Background work fixture' });
    emit('permission.requested', { requestId: 'archive-test', kind: 'read', title: 'Archived request', detail: 'fixture.md' });
    await until(`document.querySelector('#chat-pending-requests').textContent.includes('Archived request')`);
    assert.ok(await contents.executeJavaScript(`(${closedChat}) && !document.querySelector('#chat-log .chat-progress')
        && !document.querySelector('#chat-pending-reveal').checkVisibility()`), 'Closed chat leaves no progress row or pending reveal');
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    assert.deepEqual(await contents.executeJavaScript(closedIcon), [['none', 0], ['none', 1]]);
    emit('subagent.selected', { agent: 'unavailable-reviewer' });
    emit('assistant.message', { messageId: 'old-profile', content: 'Previous profile selected.' });
    await until(`document.querySelector('#chat-log').textContent.includes('Previous profile selected.')`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('[data-text="Previous profile selected."]').getAnimations().length`), 0,
        'Live arrivals skip animation with reduced motion');
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const time = document.querySelector('[data-text="Previous profile selected."] > time');
        time.focus({ preventScroll: true });
        const exact = time.lastElementChild;
        const result = [getComputedStyle(exact).opacity, exact.getAnimations().length];
        time.blur();
        return result;
    })()`), ['1', 0], 'Reduced motion shows the exact time without fading');
    const agentPicker = `(() => {
        const select = document.querySelector('#chat-agent');
        const selected = select.selectedOptions[0];
        return { label: selected?.textContent, value: select.value, width: select.getBoundingClientRect().width,
            unavailable: [...select.options].filter(option => option.hidden && option.disabled).map(option => option.value) };
    })()`;
    const previousAgent = await contents.executeJavaScript(agentPicker);
    assert.equal(previousAgent.label, 'unavailable-reviewer (unavailable)');
    assert.equal(previousAgent.value, 'unavailable-reviewer');
    assert.deepEqual(previousAgent.unavailable, ['unavailable-reviewer'], 'The old profile is displayed but not offered as a choice');
    projectFixture.fixtureBranch = 'main';
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('#refresh-status').textContent === 'Dashboard refreshed.'`);
    await until(`document.querySelector('#project-branch:not([hidden]) #project-branch-name')?.textContent === 'main'`);
    await contents.executeJavaScript(`(() => {
        document.querySelector('#chat-close').click();
        document.querySelector('[data-work-id="false-0"] .item-select').click();
        document.querySelector('#active-content > .graph-viewport .step.current').click();
    })()`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#chat-dialog #workbench-tooltip:not([hidden])')`),
        `Opening chat must not show the previous-session tooltip (focused: ${await contents.executeJavaScript('document.activeElement.id')})`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const previous = document.querySelector('#chat-session-title');
        previous.focus();
        const visible = document.querySelector('#chat-dialog #workbench-tooltip:not([hidden])')?.textContent.includes('previous conversation');
        document.querySelector('#chat-close').focus();
        return visible && !document.querySelector('#chat-dialog #workbench-tooltip:not([hidden])');
    })()`), 'The previous-session tooltip still appears on deliberate focus and hides on blur');
    await until(`document.querySelector('#chat-dialog').open && !document.querySelector('#chat-send').disabled`);
    await checkLocalFileReferences(contents, until, await fixture.localAttachmentFixture());
    const firstTicket = `document.querySelector('#chat-tickets [data-ticket-source=".scratch/fixture/issues/1-ticket.md"]')`;
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const tickets = document.querySelector('#chat-tickets');
        const graph = tickets.querySelector('.workflow-graph');
        const edge = graph.querySelector('.graph-edge[data-from=".scratch/fixture/issues/1-ticket.md"][data-to=".scratch/fixture/issues/2-ticket.md"]');
        return [tickets.open, graph.querySelectorAll('.ticket-graph-node').length, Boolean(edge),
            ${firstTicket}.dataset.state];
    })()`), [true, 10, true, 'ready'], 'Implementation opens the dependency graph with every ticket');
    await contents.executeJavaScript(`(${firstTicket}).querySelector('a').focus({ preventScroll: true })`);
    await until(`document.querySelector('#document-preview:popover-open article')?.textContent.includes('Preview contents')`);
    assert.equal(await contents.executeJavaScript(`Boolean(document.querySelector('#subagent-preview:popover-open'))`), false);
    // The composer can be disabled for a step that takes no draft.
    assert.equal(await contents.executeJavaScript(`(() => {
        document.querySelector('#chat-close').focus({ preventScroll: true });
        return document.activeElement?.id;
    })()`), 'chat-close');
    await until(`!document.querySelector('#document-preview:popover-open')`);
    const arrowGeometry = await contents.executeJavaScript(`(async () => {
        const { createTicketGraph } = await import('/graph.mjs');
        const tickets = document.querySelector('#chat-tickets');
        const panel = tickets.cloneNode(false);
        panel.open = true;
        panel.append(tickets.querySelector('summary').cloneNode(true));
        tickets.after(panel);
        const previousMotion = document.documentElement.dataset.motionPreference;
        document.documentElement.dataset.motionPreference = 'reduce';
        try {
            const blockers = [[], [1], [1, 2], [2], [1], [2, 3, 4, 5]];
            const titles = ['01: Ticket', '#2 Ticket', 'Ticket', '40: Not ticket four', '5-day plan', 'Ticket'];
            const fixtureTickets = blockers.map((blockedBy, index) => ({
                source: String(index + 1), number: index + 1, title: titles[index], status: 'ready', blockedBy
            }));
            const paint = createTicketGraph(panel, () => {});
            paint(fixtureTickets);
            const graph = panel.querySelector('.workflow-graph');
            const cards = [...graph.querySelectorAll('.ticket-graph-node')];
            const occupied = new Map();
            const visibleCrossings = new Set();
            for (const edge of graph.querySelectorAll('.graph-edge')) {
                const path = edge.querySelector('path');
                for (let distance = 0; distance <= path.getTotalLength(); distance++) {
                    const point = path.getPointAtLength(distance);
                    const pixel = Math.round(point.x) + ',' + Math.round(point.y);
                    const previous = occupied.get(pixel);
                    const name = edge.dataset.from + '->' + edge.dataset.to;
                    if (previous && previous !== name) visibleCrossings.add(previous + ' and ' + name);
                    occupied.set(pixel, name);
                    for (const card of cards) {
                        if ([edge.dataset.from, edge.dataset.to].includes(card.dataset.ticketSource)) continue;
                        if (point.x > card.offsetLeft && point.x < card.offsetLeft + card.offsetWidth
                            && point.y > card.offsetTop && point.y < card.offsetTop + card.offsetHeight) {
                            return { crossing: edge.dataset.from + ' -> ' + edge.dataset.to + ' crosses ' + card.dataset.ticketSource };
                        }
                    }
                }
            }
            const straight = [['2', '3'], ['3', '6']].map(([from, to]) =>
                !graph.querySelector('.graph-edge[data-from="' + from + '"][data-to="' + to + '"] path').getAttribute('d').includes('Q'));
            const shortShafts = [...graph.querySelectorAll('.graph-edge > path')].flatMap(path => {
                const commands = [...path.getAttribute('d').matchAll(/([MLQ]) ([^MLQ]+)/g)]
                    .map(([, command, value]) => ({ command, point: value.trim().split(/\\s+/).map(Number).slice(-2) }));
                const before = commands.at(-2);
                const end = commands.at(-1).point;
                const shaft = Math.hypot(end[0] - before.point[0], end[1] - before.point[1]);
                return before.command === 'Q' && (!Number.isFinite(shaft) || shaft < 10)
                    ? [path.parentElement.dataset.from + ' -> ' + path.parentElement.dataset.to] : [];
            });
            const node = source => cards.find(card => card.dataset.ticketSource === source);
            const highlighted = () => [...graph.querySelectorAll('.ticket-edge-highlight')]
                .map(edge => edge.dataset.from + '->' + edge.dataset.to).sort();
            node('1').querySelector('a').focus();
            const focused = highlighted();
            node('3').dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
            const hovered = highlighted();
            const faded = getComputedStyle(graph.querySelector('.graph-edge[data-from="1"][data-to="2"]')).opacity;
            const reducedMotion = getComputedStyle(graph.querySelector('.graph-edge')).transitionDuration;
            node('3').dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
            const restored = highlighted();
            node('3').querySelector('a').focus();
            paint(fixtureTickets.map(ticket => ticket.source === '3' ? { ...ticket, status: 'in-progress' } : ticket));
            const updated = highlighted();
            node('3').querySelector('a').blur();
            const cleared = [graph.classList.contains('has-ticket-highlight'), highlighted()];
            node('3').dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'touch' }));
            const touch = graph.classList.contains('has-ticket-highlight');
            const labels = fixtureTickets.map(ticket => node(ticket.source).querySelector('a').textContent);
            return { labels, crossing: null, visibleCrossings: [...visibleCrossings], straight, shortShafts,
                focused, hovered, faded, reducedMotion, restored, updated, cleared, touch };
        } finally {
            if (previousMotion === undefined) delete document.documentElement.dataset.motionPreference;
            else document.documentElement.dataset.motionPreference = previousMotion;
            panel.remove();
        }
    })()`);
    assert.deepEqual(arrowGeometry.labels, ['#01 Ticket', '#02 Ticket', '#03 Ticket',
        '#04 40: Not ticket four', '#05 5-day plan', '#06 Ticket']);
    assert.equal(arrowGeometry.crossing, null, 'Rendered ticket connectors do not pass behind unrelated cards');
    assert.deepEqual(arrowGeometry.visibleCrossings, [], 'Rendered ticket connectors do not cross in the Wayfinder graph');
    assert.deepEqual(arrowGeometry.straight, [true, true], 'Aligned ticket connectors use straight lanes');
    assert.deepEqual(arrowGeometry.shortShafts, [], 'Ticket connectors leave room before their arrowheads');
    assert.deepEqual(arrowGeometry.focused, ['1->2', '1->3', '1->5'], 'Keyboard focus highlights a ticket’s connections');
    assert.deepEqual(arrowGeometry.hovered, ['1->3', '2->3', '3->6'], 'Pointer hover highlights only the hovered ticket’s connections');
    assert.equal(arrowGeometry.faded, '0.16', 'Unrelated connections are de-emphasized');
    assert.equal(arrowGeometry.reducedMotion, '0s', 'Reduced motion removes the highlight transition');
    assert.deepEqual(arrowGeometry.restored, arrowGeometry.focused, 'Leaving a ticket restores keyboard focus highlighting');
    assert.deepEqual(arrowGeometry.updated, arrowGeometry.hovered, 'Status refresh preserves the highlighted connections');
    assert.deepEqual(arrowGeometry.cleared, [false, []], 'Leaving and blurring clears the highlight');
    assert.equal(arrowGeometry.touch, false, 'Touch pointer entry does not leave a hover highlight behind');
    const ticketArrowEnds = await contents.executeJavaScript(`(() => {
        const path = document.querySelector('#chat-tickets .graph-edge[data-to=".scratch/fixture/issues/4-ticket.md"] > path');
        return (${arrowEndLengths})(path);
    })()`);
    assert.ok(ticketArrowEnds[0] > 0 && Math.abs(ticketArrowEnds[0] - ticketArrowEnds[1]) < 0.1,
        `Bent ticket arrow ends have equal visible lengths: ${ticketArrowEnds}`);
    assert.equal(await contents.executeJavaScript(`(() => {
        const first = ${firstTicket};
        const next = first.parentElement.querySelector('[data-ticket-source=".scratch/fixture/issues/3-ticket.md"]');
        return next.offsetTop - first.offsetTop - first.offsetHeight;
    })()`), 26, 'Adjacent tickets in a column have a 26px vertical gap');
    const graphSizes = await contents.executeJavaScript(`(() => {
        const dialog = document.querySelector('#chat-dialog');
        const tickets = document.querySelector('#chat-tickets');
        const viewport = tickets.querySelector('.ticket-graph-viewport');
        const send = document.querySelector('#chat-send');
        const measure = () => {
            const bottom = dialog.getBoundingClientRect().bottom;
            const canReachSend = send.getBoundingClientRect().bottom <= bottom ||
                getComputedStyle(dialog).overflowY === 'auto';
            send.scrollIntoView({ block: 'nearest', behavior: 'instant' });
            const result = {
                chat: dialog.clientHeight,
                section: tickets.offsetHeight,
                scrolls: viewport.scrollHeight > viewport.clientHeight,
                sendReachable: canReachSend && send.getBoundingClientRect().bottom <= bottom,
            };
            dialog.scrollTop = 0;
            return result;
        };
        const normal = measure();
        dialog.style.height = '480px';
        const compact = measure();
        dialog.style.removeProperty('height');
        return { normal, compact };
    })()`);
    assert.ok(graphSizes.compact.chat < graphSizes.normal.chat, 'The fixture measures two different chat heights');
    for (const { chat, section, sendReachable } of Object.values(graphSizes)) {
        assert.ok(Math.abs(section - chat / 3) <= 1, `The ${section}px Tickets section occupies one-third of the ${chat}px chat`);
        assert.ok(sendReachable, `The send button is reachable in the ${chat}px chat`);
    }
    assert.ok(graphSizes.compact.scrolls, 'The graph still scrolls when the tickets do not fit');
    const resizeHandle = `document.querySelector('#chat-tickets .ticket-graph-resize')`;
    const heightRatio = `document.querySelector('#chat-tickets').offsetHeight / document.querySelector('#chat-dialog').clientHeight`;
    const [gripX, gripY] = await contents.executeJavaScript(`(() => {
        const rect = (${resizeHandle}).getBoundingClientRect();
        return [Math.round(rect.left + rect.width / 2), Math.round(rect.top + rect.height / 2)];
    })()`);
    await pointer('mousePressed', gripX, gripY, { button: 'left', clickCount: 1 });
    await pointer('mouseMoved', gripX, gripY + 30, { button: 'left', buttons: 1 });
    await pointer('mouseReleased', gripX, gripY + 30, { button: 'left', clickCount: 1 });
    assert.ok(await contents.executeJavaScript(`${heightRatio} > 1 / 3`), 'Dragging the handle grows the graph');
    for (const [key, code, ratio] of [['End', 35, .9], ['Home', 36, .15]]) {
        await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code });
        await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
        assert.ok(await contents.executeJavaScript(key === 'End' ? `${heightRatio} <= ${ratio} + .003`
            : `Math.abs(${heightRatio} - ${ratio}) <= .003`),
        `${key} respects the ${ratio * 100}% height limit`);
    }
    await contents.executeJavaScript(`document.querySelector('#chat-tickets').style.removeProperty('--tickets-resized-height')`);
    const shortGraph = await contents.executeJavaScript(`(async () => {
        const { createTicketGraph } = await import('/graph.mjs');
        const tickets = document.querySelector('#chat-tickets');
        const dialog = tickets.closest('dialog');
        const originalMinHeight = dialog.style.minHeight;
        const panel = tickets.cloneNode(false);
        panel.removeAttribute('id');
        panel.style.inlineSize = '220px';
        panel.append(tickets.querySelector('summary').cloneNode(true));
        tickets.after(panel);
        try {
            dialog.style.minHeight = '680px';
            createTicketGraph(panel, () => {})(${JSON.stringify(work.project.tickets.slice(0, 1))});
            const viewport = panel.querySelector('.ticket-graph-viewport');
            const graph = viewport.firstElementChild;
            const node = graph.querySelector('.ticket-graph-node');
            const frame = getComputedStyle(viewport.parentElement);
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            return {
                viewport: viewport.clientHeight,
                content: graph.offsetHeight,
                scrolls: viewport.scrollHeight > viewport.clientHeight,
                belowCap: panel.offsetHeight < dialog.clientHeight / 3,
                insets: [node.offsetTop, graph.offsetHeight - node.offsetTop - node.offsetHeight],
                mask: getComputedStyle(viewport).maskImage,
                frame: [parseFloat(frame.borderRightWidth) > 0, frame.maskImage, frame.overflow]
            };
        } finally {
            panel.remove();
            dialog.style.minHeight = originalMinHeight;
        }
    })()`);
    assert.ok(shortGraph.content > 0 && shortGraph.viewport === shortGraph.content && !shortGraph.scrolls && shortGraph.belowCap,
        `A short ticket graph fits without blank space or vertical scrolling: ${JSON.stringify(shortGraph)}`);
    assert.equal(shortGraph.insets[1], shortGraph.insets[0], 'The ticket canvas has equal top and bottom padding');
    assert.equal(shortGraph.mask, 'none', 'The graph content remains unmasked');
    assert.deepEqual(shortGraph.frame, [true, 'none', 'clip'], 'The graph keeps its surrounding frame');
    const [previewVisible, previewDivider, headerDivider] = await contents.executeJavaScript(`(() => {
        const preview = document.querySelector('#chat-start');
        const header = document.querySelector('#chat-dialog .chat-header');
        return [preview.checkVisibility(), ...[preview, header].map(element => getComputedStyle(element).borderBlockEnd)];
    })()`);
    assert.ok(previewVisible && parseFloat(previewDivider) > 0 && previewDivider === headerDivider,
        'The skill request preview has a visible divider matching the chat header');
    const skillInput = `['input', 'dictate'].map(name => {
        const element = document.querySelector('#chat-' + name);
        return [element.checkVisibility(), element.disabled];
    })`;
    assert.deepEqual(await contents.executeJavaScript(skillInput), [[false, true], [false, true]],
        'Other step skills still start without text or voice input');
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const error = document.querySelector('#chat-error');
        return [error.hidden, error.textContent];
    })()`), [true, ''], 'An unavailable inherited agent profile does not show a composer error');
    await contents.executeJavaScript(`document.querySelector('#chat-send').click()`);
    const branchAnswer = async name => {
        await until(`Boolean(document.querySelector('.workflow-branch-question textarea'))`);
        await contents.executeJavaScript(`(() => {
            const card = document.querySelector('.workflow-branch-question');
            card.querySelector('textarea').value = ${JSON.stringify(name)};
            card.querySelector('form').requestSubmit();
        })()`);
    };
    assert.equal(stepStarts.length, 0, 'Workbench asks before sending the first skill');
    await branchAnswer('main');
    await until(`document.querySelector('.workflow-branch-question [role="alert"]')?.textContent.includes('already in use')`);
    assert.equal(stepStarts.length, 0, 'A rejected branch does not send the skill');
    assert.equal(await contents.executeJavaScript(`document.querySelector('.workflow-branch-question textarea').value`), 'main');
    await branchAnswer('workflow/first');
    const startOutcome = await until(`document.querySelector('#chat-log .chat-start-feedback .chat-error')?.textContent
        || (document.querySelector('#chat-start').hidden && 'started')`);
    assert.equal(startOutcome, 'started', 'A previous unavailable agent profile must not block starting the next step');
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-start').getClientRects().length`), 0,
        'The preview and its divider no longer take up space after starting');
    await until(`document.querySelector('#chat-log').getAttribute('aria-busy') === 'false'`);
    const tickets = queue.find(item => item.id === 'false-0').project.tickets;
    await contents.executeJavaScript(`(${firstTicket}).dataset.testIdentity = 'original'; document.querySelector('#chat-tickets').open = false`);
    tickets[0] = { ...tickets[0], status: 'claimed', worktree: 'fixture-ticket-worktree' };
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`(${firstTicket})?.dataset.state === 'active'`);
    assert.deepEqual(await contents.executeJavaScript(`[
        (${firstTicket}).dataset.testIdentity, (${firstTicket}).textContent.includes('Worktree: fixture-ticket-worktree'),
        document.querySelector('#chat-tickets').open
    ]`), ['original', true, false], 'Tracker refresh updates the same node without reopening the section');
    await contents.executeJavaScript(`document.querySelector('#chat-tickets').open = true`);
    const ticketIcon = `(${firstTicket}).querySelector('.ticket-state svg')`;
    assert.equal(await contents.executeJavaScript(`${ticketIcon}.getAnimations().length`), 0,
        'Reduced motion keeps the in-progress ticket icon static');
    emit('tool.execution_start', { toolCallId: 'ticket-agent', toolName: 'task', summary: 'Implement fixture ticket',
        ticketSource: tickets[0].source });
    emit('subagent.started', { toolCallId: 'ticket-agent', name: 'runtime-profile' });
    emit('assistant.message', { parentToolCallId: 'ticket-agent', messageId: 'ticket-agent-reply', content: 'Ticket agent result' });
    emit('subagent.completed', { toolCallId: 'ticket-agent' });
    await until(`document.querySelector('#chat-log [data-launch-state="done"]')?.textContent.includes('Implement fixture ticket') ||
        [...document.querySelectorAll('#chat-log [data-launch-state="done"]')].some(row => row.textContent.includes('Implement fixture ticket'))`);
    const ticketCenter = await contents.executeJavaScript(`(() => {
        const node = ${firstTicket};
        node.scrollIntoView({ block: 'center', inline: 'center' });
        const { left, top, width, height } = node.getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
    })()`);
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...ticketCenter });
    await until(`document.querySelector('#subagent-preview:popover-open')?.textContent.includes('Ticket agent result')`);
    tickets[0] = { ...tickets[0], status: 'resolved', worktree: undefined };
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`(${firstTicket})?.dataset.state === 'done'`);
    await contents.executeJavaScript(`document.querySelector('#chat-tickets').open = false`);
    await until(`!document.querySelector('#subagent-preview:popover-open')`);
    await contents.executeJavaScript(`(() => {
        document.querySelector('#chat-close').click();
        document.querySelector('[data-work-id="false-1"] .item-select').click();
        document.querySelector('#active-content > .graph-viewport .step.current').click();
    })()`);
    await until(`document.querySelector('#chat-dialog').open && !document.querySelector('#chat-send').disabled`);
    const defaultAgent = await contents.executeJavaScript(agentPicker);
    assert.equal(defaultAgent.label, 'Agent');
    assert.deepEqual(defaultAgent.unavailable, []);
    assert.ok(defaultAgent.width > 40 && previousAgent.width > defaultAgent.width,
        'The closed picker makes room for its default and unavailable labels');
    assert.deepEqual(await contents.executeJavaScript(skillInput), [[true, false], [true, false]],
        'Grill with docs enables the draft and microphone before starting');
    await contents.executeJavaScript(`(() => {
        const picker = document.querySelector('#chat-agent');
        picker.value = 'reviewer';
        picker.dispatchEvent(new Event('change'));
        document.querySelector('#chat-input').focus();
    })()`);
    assert.equal((await contents.executeJavaScript(agentPicker)).label, 'Reviewer');
    await contents.insertText('/stop and compare the two approaches');
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-skill-menu').matches(':popover-open')`), false);
    const skillRequest = { kind: 'step', workId: 'false-1', stepId: work.currentStepId };
    rows.push({ ...event('user.message', { content: 'Earlier attempt at the same step', request: skillRequest }),
        timestamp: '2020-01-01T00:00:00.000Z' });
    await contents.executeJavaScript(`document.querySelector('#chat-send').click()`);
    await branchAnswer('workflow/second');
    await until(`document.querySelector('#chat-start').hidden`);
    await until(`document.querySelector('#chat-log').getAttribute('aria-busy') === 'false'`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#chat-log .chat-start-feedback .chat-start-progress')?.checkVisibility()`),
        'The temporary skill request stays visible after the snapshot while its transcript entry is still pending');
    assert.deepEqual(stepStarts, [
        { session: 'continue', agent: null, note: undefined, workflowBranch: 'workflow/first' },
        { session: 'new', agent: 'reviewer', note: '/stop and compare the two approaches', workflowBranch: 'workflow/second' }
    ]);
    emit('user.message', { content: 'Another workflow request', request: { kind: 'step', workId: work.id, stepId: work.currentStepId } });
    await until(`document.querySelector('#chat-log').textContent.includes('Another workflow request')`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#chat-log .chat-start-feedback')?.checkVisibility()`),
        'An unrelated transcript request does not dismiss the pending skill request');
    const draft = note => `Decisions ready.\n\n\`\`\`workbench-handoff\n${note}\n\`\`\``;
    emit('assistant.message', { messageId: 'older-handoff', content: draft('A different work item.') });
    emit('user.message', { content: 'Shape the idea', request: skillRequest });
    await until(`!document.querySelector('#chat-log .chat-start-feedback')
        && document.querySelector('#chat-log').textContent.includes('Shape the idea')`);
    emit('assistant.turn_start', {});
    projectFixture.projectWorkflows = ['proposed', 'corrected', 'claimed'].map(name => ({
        folder: `.scratch/${name}`, source: `.scratch/${name}/spec.md`, tickets: []
    }));
    const trackerOwner = queue.find(item => item.id === 'true-1');
    const originalProject = trackerOwner.project;
    trackerOwner.project = projectFixture.projectWorkflows[2];
    const unlinkedTracker = queue.find(item => item.id === 'true-2');
    const originalUnlinkedProject = unlinkedTracker.project;
    unlinkedTracker.project = projectFixture.projectWorkflows[1];
    unlinkedTracker.unlinkedTracker = true;
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    const note = '- Keep **saved files only**.';
    emit('assistant.message', { messageId: 'shape-without-tracker', content: draft('Decisions recorded; write the spec next.') });
    chatFixture.sessionStatus = 'idle';
    emit('session.idle', {});
    await until(`!document.querySelector('#chat-finish-complete').disabled
        && document.querySelector('#chat-log').textContent.includes('Decisions ready.')`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-finish-tracker').hidden`), true,
        'Grill with docs without a tracker does not offer unrelated tracker folders');
    const desktopSwitch = `document.querySelector('#chat-desktop-computer-use')`;
    await until(`${desktopSwitch}.matches(':enabled') && !${desktopSwitch}.closest('label').hidden`);
    assert.match(await contents.executeJavaScript(`${desktopSwitch}.getAttribute('aria-description')`), /app access is requested separately/i);
    const toolbarSize = window.getContentSize();
    try {
        window.setContentSize(460, 760);
        await until(`document.querySelector('.chat-composer').clientWidth < 480`);
        assert.ok(await contents.executeJavaScript(`(() => {
            const toolbar = document.querySelector('.chat-toolbar');
            const bounds = toolbar.getBoundingClientRect();
            return ['#chat-desktop-computer-use-control', '#chat-mode', '#chat-permissions', '#chat-send'].every(selector => {
                const control = toolbar.querySelector(selector);
                const rect = control.getBoundingClientRect();
                return rect.width > 0 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1
                    && control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
            });
        })()`), 'The narrow toolbar fits and keeps both Mode and Permissions reachable');
        await contents.executeJavaScript(`document.querySelector('#chat-permissions').click()`);
        await until(`document.querySelector('#chat-picker-menu:popover-open .picker-section-header[aria-expanded="true"]')
            ?.textContent.includes('Permissions')`);
        await escape();
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'forced-colors', value: 'active' }]
        });
        assert.deepEqual(await contents.executeJavaScript(`[
            getComputedStyle(${desktopSwitch}).opacity,
            ${desktopSwitch}.getBoundingClientRect().width > 0,
            ${desktopSwitch}.nextElementSibling.checkVisibility()
        ]`), ['1', true, false], 'Forced colors show the native checkbox instead of the decorative track');
    } finally {
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
        });
        window.setContentSize(...toolbarSize);
    }
    await contents.executeJavaScript(`${desktopSwitch}.click()`);
    await until(`${desktopSwitch}.checked && !${desktopSwitch}.disabled
        && document.querySelector('#chat-permissions').value === 'assisted' && !document.querySelector('#chat-permissions').disabled`);
    assert.equal(chatFixture.chatDesktopUse, true);
    await contents.executeJavaScript(`${desktopSwitch}.click()`);
    await until(`!${desktopSwitch}.checked && !${desktopSwitch}.disabled`);
    assert.equal(chatFixture.chatDesktopUse, false);
    emit('assistant.turn_start', {});
    emit('assistant.message', { messageId: 'missing-tracker', content: draft('Tracker folder: .scratch/missing\n\nNo spec or map exists yet.')
        .replace('Decisions ready.', 'Decisions ready; tracker planned.') });
    chatFixture.sessionStatus = 'idle';
    emit('session.idle', {});
    await until(`!document.querySelector('#chat-finish-complete').disabled
        && document.querySelector('#chat-log').textContent.includes('Decisions ready; tracker planned.')`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-finish-tracker').hidden`), true,
        'A proposed path without a spec or map does not show the tracker picker after grilling');
    emit('assistant.turn_start', {});
    emit('assistant.message', { messageId: 'claimed-tracker', content: draft('Tracker folder: .scratch/claimed\n\nReference only.')
        .replace('Decisions ready.', 'Decisions ready; see the parent tracker.') });
    chatFixture.sessionStatus = 'idle';
    emit('session.idle', {});
    await until(`!document.querySelector('#chat-finish-complete').disabled
        && document.querySelector('#chat-log').textContent.includes('Decisions ready; see the parent tracker.')`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-finish-tracker').hidden`), true,
        'A tracker owned by another workflow is not preselected from a handoff');
    emit('assistant.turn_start', {});
    emit('assistant.message', { messageId: 'legitimate-handoff', content: draft(`Tracker folder: .scratch/proposed\n\n${note}`) });
    chatFixture.sessionStatus = 'idle';
    emit('session.idle', {});
    await until(`!document.querySelector('#chat-finish-complete').disabled
        && document.querySelector('#chat-log').textContent.includes('Decisions ready.')`);
    const tracker = `document.querySelector('#chat-finish-tracker:not([hidden]) select')`;
    await until(`${tracker}?.value === '.scratch/proposed'`);
    assert.deepEqual(await contents.executeJavaScript(`Array.from(${tracker}.options, option => option.value)`),
        ['', '.scratch/proposed', '.scratch/corrected'], 'Only available trackers appear in the picker');
    assert.ok(await contents.executeJavaScript(`${tracker}.closest('#chat-finish-details[inert]') !== null`),
        'The valid preselection is hidden under More');
    await contents.executeJavaScript(`document.querySelector('#chat-finish-more').click()`);
    assert.ok(await contents.executeJavaScript(`${tracker}.closest('#chat-finish-details:not([inert])') !== null`));
    await contents.executeJavaScript(`${tracker}.value = '.scratch/corrected'; ${tracker}.dispatchEvent(new Event('change', { bubbles: true }))`);
    await contents.executeJavaScript(`document.querySelector('#chat-finish-more').click()`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#chat-finish-details').inert
        && !document.querySelector('#chat-log').textContent.includes('saved files only')
        && !document.querySelector('#chat-log').textContent.includes('A different work item.')`), 'Closing More hides finish details and keeps them out of the transcript');
    await contents.executeJavaScript(`document.querySelector('#chat-finish-complete').click()`);
    const disclosure = `document.querySelector('.timeline details')`;
    await until(`${disclosure}?.querySelector('.timeline-notes')?.textContent.includes('saved files only')`);
    await until(`(${closedChat}) && !document.querySelector('#chat-restore').disabled
        && document.querySelector('#chat-restore').checkVisibility()`);
    assert.equal(queue.find(item => item.id === skillRequest.workId).trackerFolder, '.scratch/corrected');
    projectFixture.projectWorkflows = [];
    trackerOwner.project = originalProject;
    unlinkedTracker.project = originalUnlinkedProject;
    delete unlinkedTracker.unlinkedTracker;
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const detail = ${disclosure};
        const note = detail.querySelector('.timeline-notes');
        const before = !detail.open && !note.checkVisibility();
        detail.querySelector('summary').click();
        return [before, detail.open, note.querySelector('strong').textContent];
    })()`), [true, true, 'saved files only']);
    await contents.executeJavaScript(`${disclosure}.querySelector('.outcome-notes button').click()`);
    const editor = `${disclosure}.querySelector('textarea')`;
    assert.equal(await contents.executeJavaScript(`${editor}.value`), note);
    await contents.executeJavaScript(`${editor}.value += '\\n- Verify references.'; ${editor}.dispatchEvent(new Event('input'));
        ${disclosure}.querySelector('.outcome-notes button.primary').click()`);
    await until(`${disclosure}?.querySelector('.timeline-notes')?.textContent.includes('Verify references.')`);
    await contents.executeJavaScript(`document.querySelector('.open-chat').click()`);
    await until(`(${closedChat}) && document.querySelector('#chat-restore').checkVisibility()`);
    await contents.executeJavaScript(`document.querySelector('#chat-restore').click()`);
    await until(`document.querySelector('#chat-dialog[open][data-read-only="false"]') && document.querySelector('#chat-restore').hidden
        && !document.querySelector('#chat-input').readOnly && document.querySelector('#chat-log').textContent.includes('Decisions ready.')`);
    assert.equal(queue.find(item => item.id === skillRequest.workId).currentStepId, skillRequest.stepId);
    await contents.executeJavaScript(`document.querySelector('#chat-close').click()`);

    await contents.executeJavaScript(`document.querySelector('[data-work-id="fixture"] .item-select').click()`);
    const showChat = `Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Open chat')`;
    await until(`${showChat}?.checkVisibility()`);
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    const popup = `document.querySelector('#chat-dialog')`;
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        ${showChat}.click();
        const dialog = ${popup};
        const open = dialog.matches(':modal') && dialog.checkVisibility() && !dialog.getAnimations().length;
        document.querySelector('#chat-close').click();
        return [open, !dialog.open && !dialog.checkVisibility() && !dialog.getAnimations().length];
    })()`), [true, true], 'Reduced motion opens and closes the chat immediately with the close button');
    for (const dismiss of [escape, () => clickAt(5, 5)]) {
        await contents.executeJavaScript(`${showChat}.click()`);
        await until(`${popup}.matches(':modal')`);
        await dismiss();
        await until(`!${popup}.open && !${popup}.checkVisibility()`);
    }
    chatFixture.checkHistoryPaging = true;
    await contents.executeJavaScript(`${showChat}.click()`);
    await until(`document.querySelector('.chat-history-status')?.textContent.startsWith('Loading older')`);
    assert.deepEqual(historyRequests, ['older-fixture'], 'Prefetch starts without scrolling or clicking');
    assert.ok(await contents.executeJavaScript(`(() => {
        const log = document.querySelector('#chat-log');
        log.scrollTop = log.clientHeight * 2;
        const anchor = log.querySelector('.chat-history-pager').nextElementSibling;
        const top = anchor.getBoundingClientRect().top;
        document.querySelector('#chat-input').value = 'Unsent paging draft';
        window.verifyHistoryAnchor = () => anchor.isConnected && Math.abs(anchor.getBoundingClientRect().top - top) <= 1;
        return log.scrollTop > 0 && !log.textContent.includes('Prefetched message 1');
    })()`), 'The transcript can scroll up before the earliest history loads');
    firstHistoryPage.resolve();
    await until(`document.querySelector('#chat-log').textContent.includes('Prefetched message 100')`);
    assert.ok(await contents.executeJavaScript(`window.verifyHistoryAnchor()`));
    assert.deepEqual(historyRequests, ['older-fixture'], 'Stop prefetching once the buffer is full');
    await contents.executeJavaScript(`(() => {
        const log = document.querySelector('#chat-log');
        log.scrollTop = log.clientHeight * 3;
    })()`);
    await until(`document.querySelector('.chat-history-status')?.textContent.startsWith('Loading older')`);
    assert.deepEqual(historyRequests, ['older-fixture', 'earlier-fixture'], 'Fetch while the reader is still three screens from the top');
    olderHistoryPage.resolve();
    await until(`!document.querySelector('.chat-history-pager button').hidden`);
    assert.deepEqual(historyRequests, ['older-fixture', 'earlier-fixture', 'earliest-fixture'], 'Keep fetching if a page leaves the buffer low');
    await contents.executeJavaScript(`document.querySelector('.chat-history-pager button').click()`);
    await until(`document.querySelector('.chat-history-status')?.textContent === 'No more history available'`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#chat-log').textContent.includes('Earliest fixture message')
        && document.querySelector('#chat-log .chat-tool-result').textContent === 'Earlier result'
        && document.querySelector('#chat-input').value === 'Unsent paging draft'`), 'Paging in history keeps earlier messages and the unsent draft');
    await checkToolBurst(contents, { until, event, chatFixture });
    await sampleMotion('chat streaming', async () => {
        const chunk = '\n- **Animation profile**: parse and display this chunk.';
        const chunks = 120;
        await contents.executeJavaScript(`(() => {
            window.profileRenders = 0;
            const observer = new MutationObserver(records => {
                for (const { target } of records) {
                    if (target.matches?.('.chat-message.assistant[data-text*="Animation profile"]')) window.profileRenders++;
                }
            });
            observer.observe(document.querySelector('#chat-log'), { subtree: true, childList: true });
        })()`);
        for (let index = 0; index < chunks; index++) {
            emit('assistant.message_delta', { messageId: 'motion-profile', delta: chunk });
            await delay(8);
        }
        const content = chunk.repeat(chunks);
        emit('assistant.message', { messageId: 'motion-profile', content });
        await until(`(() => {
            const message = [...document.querySelectorAll('#chat-log .chat-message.assistant')]
                .find(node => node.dataset.text === ${JSON.stringify(content)});
            return message?.querySelectorAll('li').length === ${chunks};
        })()`);
        return { chunks, messageMutations: await contents.executeJavaScript('window.profileRenders') };
    });
    await contents.executeJavaScript(`(() => {
        const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
        const frames = new Map();
        let id = 0;
        window.requestAnimationFrame = callback => { frames.set(--id, callback); return id; };
        window.cancelAnimationFrame = id => id < 0 ? frames.delete(id) : cancel.call(window, id);
        window.runReplyFrame = () => {
            const callbacks = [...frames.values()];
            frames.clear();
            for (const callback of callbacks) callback(performance.now());
        };
        window.restoreReplyFrames = () => {
            window.requestAnimationFrame = request;
            window.cancelAnimationFrame = cancel;
            delete window.runReplyFrame;
            delete window.restoreReplyFrames;
        };
    })()`);
    const reply = prefix => `document.querySelector('#chat-log [data-text^="${prefix}"]')`;
    const delta = (messageId, text) => chatFixture.publish(event('assistant.message_delta', { messageId, delta: text }));
    try {
        assert.deepEqual(await contents.executeJavaScript(`(async () => {
            const { createTranscriptRenderer } = await import('/chat-transcript.mjs');
            const main = document.createElement('div'), observer = document.createElement('div');
            main.className = observer.className = 'chat-log';
            document.body.append(main, observer);
            try {
                const renderer = createTranscriptRenderer({ log: main, summaryIcon: () => document.createElement('span') });
                const live = renderer.createTranscript(main, { surface: 'live' });
                const preview = renderer.createTranscript(observer);
                live.renderEvent({ type: 'assistant.message_delta', data: { messageId: 'live', delta: '**discarded**' } });
                preview.renderEvent({ type: 'assistant.message_delta', data: { messageId: 'observer', delta: '**retained**' } });
                renderer.dropQueuedTranscriptRenders(main);
                window.runReplyFrame();
                return [main.querySelector('strong')?.textContent ?? null, observer.querySelector('strong')?.textContent ?? null];
            } finally {
                main.remove();
                observer.remove();
            }
        })()`), [null, 'retained'], 'Resetting the main transcript does not discard another feed’s queued content');
        await contents.executeJavaScript(`${logScroll} = 0`);
        delta('frame-test', 'Batch fixture');
        delta('frame-test', ' **latest**');
        await until(`${reply('Batch fixture')}?.dataset.text === 'Batch fixture **latest**'`);
        assert.equal(await contents.executeJavaScript(`${reply('Batch fixture')}.querySelector('strong')`), null,
            'The stream accumulates text before painting a frame');
        await contents.executeJavaScript('window.runReplyFrame()');
        assert.equal(await contents.executeJavaScript(`${reply('Batch fixture')}.querySelector('strong')?.textContent`), 'latest');
        assert.equal(await contents.executeJavaScript(logScroll), 0, 'A batched reply does not move an unpinned reader');

        await contents.executeJavaScript(`${logScroll} = document.querySelector('#chat-log').scrollHeight`);
        delta('frame-test', ' not final');
        await until(`${reply('Batch fixture')}.dataset.text.endsWith('not final')`);
        chatFixture.publish(event('assistant.message', { messageId: 'frame-test', content: 'Batch fixture **final**' }));
        await until(`${reply('Batch fixture')}.querySelector('strong')?.textContent === 'final'`);
        await contents.executeJavaScript('window.runReplyFrame()');
        assert.equal(await contents.executeJavaScript(`${reply('Batch fixture')}.querySelector('strong')?.textContent`), 'final',
            'A final event paints immediately and supersedes queued text');
        assert.ok(await contents.executeJavaScript(`(() => {
            const log = document.querySelector('#chat-log');
            return log.scrollHeight - log.clientHeight - log.scrollTop <= 1;
        })()`), 'A batched reply keeps a pinned reader at the bottom');

        const imageTable = [
            '| Owned | Ordered |', '| --- | --- |',
            '| ![Owned](artifacts/runs/desktop.png) | ![Ordered](file:///C:/mock/ordered.png) |',
            '| ![Missing](missing.png) | ![Remote](https://example.invalid/image.png) |'
        ].join('\n');
        delta('image-table', imageTable);
        await until(reply('| Owned |'));
        await contents.executeJavaScript('window.runReplyFrame()');
        await until(`document.querySelector('#chat-log td img[alt="Owned"]')?.naturalWidth === 1
            && document.querySelector('#chat-log td img[alt="Ordered"]')?.naturalWidth === 1`);
        await until(`document.querySelector('#chat-log').textContent.includes('Missing: File not found.')`);
        assert.ok(await contents.executeJavaScript(`!document.querySelector('#chat-log td img[alt="Remote"]')`));
        const imageUrl = await contents.executeJavaScript(`document.querySelector('#chat-log td img[alt="Owned"]').src`);
        chatFixture.publish(event('assistant.message', { messageId: 'image-table', content: imageTable + '\n\nImages finished' }));
        await until(`document.querySelector('#chat-log').textContent.includes('Images finished')`);
        assert.equal(await contents.executeJavaScript(`document.querySelector('#chat-log td img[alt="Owned"]')?.src`), imageUrl);

        delta('end-test', 'Turn end fixture **retained**');
        await until(reply('Turn end fixture'));
        chatFixture.publish(event('assistant.turn_end', {}));
        await until(`${reply('Turn end fixture')}.querySelector('strong')?.textContent === 'retained'`);

        const reasoning = reply('Reasoning batch fixture');
        const reasoningDelta = text => chatFixture.publish(event('assistant.reasoning_delta', { reasoningId: 'reasoning-batch', delta: text }));
        reasoningDelta('Reasoning batch fixture');
        reasoningDelta(' ready\n\n**Deferred** body');
        await until(`${reasoning}?.dataset.text.endsWith('body')`);
        assert.equal(await contents.executeJavaScript(`${reasoning}.querySelector('.chat-tool-summary') !== null`), false,
            'Reasoning chunks wait for the same frame queue as replies');
        await contents.executeJavaScript('window.runReplyFrame()');
        assert.deepEqual(await contents.executeJavaScript(`[${reasoning}.querySelector('.chat-tool-summary').textContent,
            ${reasoning}.lastElementChild.childElementCount]`), ['Reasoning batch fixture ready', 0],
        'The collapsed block renders only its latest summary');
        await contents.executeJavaScript(`${reasoning}.open = true`);
        await until(`${reasoning}.lastElementChild.querySelector('strong')?.textContent === 'Deferred'`);
        reasoningDelta(' first');
        reasoningDelta(' second');
        await until(`${reasoning}.dataset.text.endsWith('first second')`);
        assert.equal(await contents.executeJavaScript(`${reasoning}.lastElementChild.textContent.includes('first second')`), false);
        await contents.executeJavaScript('window.runReplyFrame()');
        assert.equal(await contents.executeJavaScript(`${reasoning}.lastElementChild.textContent.includes('first second')`), true);
        reasoningDelta(' obsolete');
        await until(`${reasoning}.dataset.text.endsWith('obsolete')`);
        chatFixture.publish(event('assistant.reasoning', { reasoningId: 'reasoning-batch', content: 'Reasoning batch fixture final\n\n**Final** body' }));
        await until(`${reasoning}.lastElementChild.querySelector('strong')?.textContent === 'Final'`);
        await contents.executeJavaScript('window.runReplyFrame()');
        assert.equal(await contents.executeJavaScript(`${reasoning}.lastElementChild.textContent.includes('obsolete')`), false,
            'Final reasoning replaces queued content immediately');

        const choices = ['Keep it manual', 'Use the fast path (RECOMMENDED)', 'Use the stable path (recommended)'];
        const requestId = 'recommended-question';
        chatFixture.publish(event('workbench.input', { requestId, question: 'Which path should we use?', choices, allowFreeform: true }));
        await until(`document.querySelector('#chat-pending-requests .question .chat-choices button')`);
        assert.deepEqual(await contents.executeJavaScript(`Array.from(
            document.querySelectorAll('#chat-pending-requests .question button'),
            button => [button.textContent, button.classList.contains('primary')]
        )`), [[choices[0], false], [choices[1], true], [choices[2], false], ['Answer', false]],
        'The first case-insensitive match is the only primary button and choices keep their order');
        await contents.executeJavaScript(`document.querySelector('#chat-pending-requests .question .chat-choices .primary').click()`);
        await until(`document.querySelector('#chat-pending-reveal').inert`);
        assert.equal(responses.at(-1)?.requestId, requestId);
        assert.equal(responses.at(-1)?.answer, choices[1]);

        await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
            width: 1200, height: 1400, deviceScaleFactor: 1, mobile: false
        });
        try {
            assert.deepEqual(await chatPopupGaps(), [16, 16], 'The chat popup keeps the same margins in a tall viewport');
        } finally {
            await contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
        }

        delta('close-test', 'Closed fixture **not painted**');
        await until(reply('Closed fixture'));
        await contents.executeJavaScript(`window.closedReply = ${reply('Closed fixture')}; document.querySelector('#chat-close').click()`);
        await contents.executeJavaScript('window.runReplyFrame()');
        assert.equal(await contents.executeJavaScript(`window.closedReply.querySelector('strong')`), null,
            'Closing discards queued renders');
    } finally {
        await contents.executeJavaScript('window.restoreReplyFrames(); delete window.closedReply');
    }
}

async function checkBubbleTails(contents) {
    for (const expanded of [false, true]) {
        await contents.executeJavaScript(`(() => {
            const user = [...document.querySelectorAll('#chat-log .chat-message.user')];
            const last = document.querySelector('#chat-log .chat-summary-stack').lastElementChild;
            last.open = ${expanded};
            document.querySelector('#chat-log .chat-request-details').open = ${expanded};
            if (${expanded}) {
                last.lastElementChild.style.maxHeight = 'none';
                last.lastElementChild.style.minHeight = '200vh';
            }
            for (const bubble of user) bubble.style.setProperty('--line', 'white');
            last.style.setProperty('--chat-stack-edge', 'white');
        })()`);
        for (const selector of ['.user:not(.chat-request-bubble)', '.chat-request-bubble', '.chat-summary-stack > :last-child']) {
            const { edge, bottom, direction, scale } = await contents.executeJavaScript(`(async () => {
                const bubble = document.querySelector(${JSON.stringify(`#chat-log ${selector}`)});
                bubble.scrollIntoView({ block: ${expanded} && !bubble.matches('.user') ? 'end' : 'center', behavior: 'instant' });
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const { left, right, bottom } = bubble.getBoundingClientRect();
                const user = bubble.matches('.user');
                return { edge: user ? right : left, bottom, direction: user ? 1 : -1, scale: devicePixelRatio };
            })()`);
            let rows;
            for (let attempt = 0; attempt < 5; attempt += 1) {
                const image = await contents.capturePage();
                const { width } = image.getSize();
                const bitmap = image.toBitmap();
                rows = Array.from({ length: 11 }, (_, i) => {
                    const x = Math.floor((edge + direction * (i - 5)) * scale);
                    const y = Math.round(bottom * scale);
                    return [-3, -2, -1, 0, 1, 2].filter(offset => bitmap[4 * ((y + offset) * width + x)] > 120);
                });
                if (rows[0].length) break;
                await delay(30);
            }
            // Fractional zoom can spread the edge over two pixels; compare its bottommost pixel.
            assert.ok(rows[0].length && rows.every(row => row.at(-1) === rows[0].at(-1)),
                `Tail bottom for ${selector} should line up (${expanded ? 'expanded' : 'collapsed'}, scale ${scale}): ${JSON.stringify(rows)}`);
        }
    }
    await contents.executeJavaScript(`(() => {
        const last = document.querySelector('#chat-log .chat-summary-stack').lastElementChild;
        last.lastElementChild.style.removeProperty('max-height');
        last.lastElementChild.style.removeProperty('min-height');
        last.open = document.querySelector('#chat-log .chat-request-details').open = false;
        last.style.removeProperty('--chat-stack-edge');
        for (const element of document.querySelectorAll('#chat-log .chat-message.user')) element.style.removeProperty('--line');
    })()`);
}

async function checkToolBurst(contents, { until, event, chatFixture }) {
    const count = 120;
    const files = Array.from({ length: count }, (_, index) => `File ${index}.md`);
    for (const pinned of [false, true]) {
        await contents.executeJavaScript(`(() => {
            const log = document.querySelector('#chat-log');
            log.scrollTop = ${pinned ? 'log.scrollHeight' : '0'};
            const { get } = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
            window.toolBatchReads = 0;
            window.toolPreviewWrites = 0;
            window.toolPreviewObserver = new MutationObserver(records => {
                window.toolPreviewWrites += records.filter(({ target }) =>
                    target.matches('.chat-group > summary > .chat-tool-summary')).length;
            });
            window.toolPreviewObserver.observe(log, { subtree: true, attributes: true, attributeFilter: ['title'] });
            Object.defineProperty(log, 'scrollHeight', { configurable: true, get() {
                window.toolBatchReads++;
                return get.call(this);
            } });
        })()`);
        for (const [index, summary] of files.entries()) {
            const toolCallId = `batch-${pinned}-${index}`;
            chatFixture.publish(event('tool.execution_start', { toolCallId, toolName: 'view', title: 'Read burst fixture', summary }));
            chatFixture.publish(event('tool.execution_complete', { toolCallId, success: true, result: 'Burst result' }));
        }
        const boundary = `Tool burst boundary ${pinned}`;
        chatFixture.publish(event('assistant.message', { messageId: boundary, content: boundary }));
        await until(`document.querySelector('#chat-log .chat-message:last-child')?.dataset.text === ${JSON.stringify(boundary)}`);
        const burst = await contents.executeJavaScript(`(() => {
            const log = document.querySelector('#chat-log');
            delete log.scrollHeight;
            window.toolPreviewObserver.disconnect();
            const stack = log.lastElementChild.previousElementSibling;
            const scrollTop = log.scrollTop;
            // Ask Chromium to clamp to the bottom instead of mixing rounded heights with a fractional offset.
            if (${pinned}) log.scrollTo({ top: log.scrollHeight, behavior: 'instant' });
            return { reads: window.toolBatchReads, previewWrites: window.toolPreviewWrites,
                scrollTop, expectedScrollTop: ${pinned ? 'log.scrollTop' : '0'},
                preview: stack.querySelector('.chat-group > summary > .chat-tool-summary')?.title,
                badge: stack.querySelector('.chat-group > summary > .chat-group-count')?.textContent,
                results: [...stack.querySelectorAll('.chat-tool-result')].filter(node => node.textContent === 'Burst result').length };
        })()`);
        assert.equal(burst.results, count, 'Tool results render before the following reply');
        assert.equal(burst.preview, files.join(' \u00b7 '), 'The group preview preserves all files in order');
        assert.equal(burst.badge, `\u00d7${count}`);
        assert.equal(burst.scrollTop, burst.expectedScrollTop, pinned
            ? 'A tool burst follows the bottom when the reader is pinned'
            : 'A tool burst leaves the reader at the top when scrolled up');
        assert.ok(burst.reads < 12, `A tool burst must not measure scroll geometry per tool: ${burst.reads} reads`);
        assert.ok(burst.previewWrites < count / 2,
            `A tool burst must not rebuild the group preview per tool: ${burst.previewWrites} writes`);
    }
}
