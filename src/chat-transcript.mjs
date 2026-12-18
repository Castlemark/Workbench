import { renderMarkdown } from './markdown.mjs';
import { installDiffPreview, installSubagentPreview, renderFileChanges } from './preview.mjs';
import { measureBlockSize, motionAllowed, prepareBlockSizeAnimation } from './motion.mjs';

function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) {
        node.textContent = text;
    }
    if (className) {
        node.className = className;
    }
    return node;
}

export function toolGroupTitle(title, count) {
    if (count < 2) {
        return title;
    }
    if (title === 'skill') {
        return 'Skills';
    }
    return title
        .replace(/\b(file|path|command|URL|question|plan|skill|document|folder|tool|ticket|issue|request|test|image|agent|subagent|message|change|resource|link|session)$/i, '$1s')
        .replace(/\b(memory|directory|query)$/i, noun => `${noun.slice(0, -1)}ies`);
}

function transcriptDisclosure(className) {
    const row = element('details', undefined, className);
    row.dataset.foldLayout = 'transcript';
    return row;
}

const firstSummaryLine = text => (text ?? '').replace(/[*_`#>]/g, '').trim().split('\n')[0];

function toolPreview(text) {
    const node = element('code', text, 'chat-tool-summary');
    node.title = text;
    return node;
}

const permissionIconKinds = {
    read: 'fileTree',
    write: 'fileEdit',
    shell: 'shell',
    url: 'globe',
    mcp: 'plug',
    memory: 'bookmark'
};

export function permissionIconKind(kind) {
    return permissionIconKinds[kind] ?? 'permission';
}

const toolKinds = [
    ['ask', /^(ask_user|exit_plan_mode)$/],
    ['agent', /^(skill|task|read_agent|write_agent|list_agents)$/],
    ['edit', /^(edit|create|write|apply_patch|str_replace_editor)$/],
    ['shell', /(bash|powershell|shell)$/],
    ['read', /^(view|read|glob|grep|rg|ls|lsp|web_fetch|web_search|fetch)/]
];

function toolIconKind(toolName, kind) {
    if (toolName === 'skill') return 'skill';
    if (/^(grep|rg|web_search|search)/.test(toolName)) return 'search';
    if (/^(glob|ls)$/.test(toolName)) return 'files';
    return kind;
}

const lookupLabels = new Map([
    ['grep', 'Search'], ['rg', 'Search'], ['glob', 'Search'],
    ['ls', 'List'], ['view', 'View']
]);

const subagentStateLabels = { running: 'Running', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' };

export function sameSentMessage(a, b) {
    return a && b && a.text === b.text && a.attachmentIds.length === b.attachmentIds.length
        && a.attachmentIds.every((id, index) => id === b.attachmentIds[index]);
}

function transcriptState(log, resumePrompt) {
    return { log, replies: new Map(), reasoning: new Map(), stepTitle: null, tools: new Map(), resumePrompt };
}

function updateSubagentTime(agent) {
    const seconds = Math.max(0, Math.round((agent.durationMs ?? Date.now() - agent.startedAt) / 1000));
    agent.row.querySelector('.chat-subagent-time').textContent =
        seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

const ageUnits = [
    ['year', 365 * 86400], ['month', 30 * 86400], ['week', 7 * 86400],
    ['day', 86400], ['hour', 3600], ['minute', 60]
];

export function relativeChatTime(timestamp, now = Date.now()) {
    const seconds = (now - timestamp) / 1000;
    for (const [unit, size] of ageUnits) {
        const count = Math.floor(seconds / size);
        if (count === 1) return `${unit === 'hour' ? 'an' : 'a'} ${unit} ago`;
        if (count > 1) return `${count} ${unit}s ago`;
    }
    return 'just now';
}

function exactChatTime(date) {
    const pad = value => String(value).padStart(2, '0');
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
        + ` - ${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
}

const timestampValue = value => typeof value === 'number' ? value : Date.parse(value);

export function createTranscriptRenderer({ log, summaryIcon, delegation, loadMedia }) {
    const records = new WeakMap();
    const pairs = new WeakMap();
    const pairGroups = new WeakMap();
    const resizing = new WeakMap();
    const following = new WeakMap();
    const transcriptOwners = new WeakMap();
    const transcriptAgents = new WeakMap();
    const loadingMedia = new Map();
    let changes;
    let transcriptBatch;
    let progress;
    const { dialog, intent, disclosure, count } = delegation ?? {};
    const subagentList = disclosure?.querySelector('ul');
    const subagentPreview = delegation && installSubagentPreview(dialog, intent, scrollToBottom);
    const showDiffPreview = dialog && installDiffPreview(dialog, log);
    let activeDelegation;
    let subagentClock;

    function attachTicketPreview(source, node) {
        subagentPreview.attach(() => {
            let latest;
            for (const agent of activeDelegation?.byCallId.values() ?? []) {
                if (agent.ticketSource === source && (!latest || agent.startedAt >= latest.startedAt)) latest = agent;
            }
            return latest;
        }, node, { focusPreview: true });
    }

    function syncDelegation({ readOnly, loading }) {
        const running = readOnly ? 0 : subagentList.childElementCount;
        disclosure.hidden = loading || !running;
        if (running) {
            subagentClock ??= setInterval(() => {
                for (const agent of activeDelegation.byCallId.values()) {
                    if (agent.state === 'running') updateSubagentTime(agent);
                }
            }, 1000);
            if (intent.nextElementSibling !== count) count.before(intent);
            count.textContent = `${running} delegated ${running === 1 ? 'task' : 'tasks'} running`;
        } else {
            clearInterval(subagentClock);
            subagentClock = undefined;
            if (intent.nextElementSibling !== disclosure) disclosure.before(intent);
        }
    }

    function suspendDelegation() {
        subagentPreview.hide();
        clearInterval(subagentClock);
        subagentClock = undefined;
    }

    function resetDelegation(preserveDisclosure) {
        suspendDelegation();
        subagentList.replaceChildren();
        if (!preserveDisclosure) disclosure.open = false;
    }

    function updateRelativeTime(time, value, now) {
        const label = relativeChatTime(value, now);
        if (time.firstElementChild.textContent !== label) time.firstElementChild.textContent = label;
    }

    function refreshRelativeTimes() {
        if (document.hidden) return;
        const now = Date.now();
        for (const time of document.querySelectorAll('time.chat-timestamp')) {
            updateRelativeTime(time, Date.parse(time.dateTime), now);
        }
    }
    setInterval(refreshRelativeTimes, 5000);
    document.addEventListener('visibilitychange', refreshRelativeTimes);

    function stampMessage(bubble, timestamp, { once = false } = {}) {
        const value = timestampValue(timestamp);
        if (!Number.isFinite(value)) return;
        let time = bubble.querySelector(':scope > .chat-timestamp');
        if (time && once) return;
        if (!time) {
            time = element('time', undefined, 'chat-timestamp');
            time.tabIndex = 0;
            time.setAttribute('aria-live', 'off');
            time.append(element('span', '', 'chat-timestamp-relative'), element('span', '', 'chat-timestamp-exact'));
            time.lastElementChild.setAttribute('aria-hidden', 'true');
            bubble.prepend(time);
        }
        const date = new Date(value);
        if (time.dateTime !== date.toISOString()) {
            time.dateTime = date.toISOString();
            time.lastElementChild.textContent = exactChatTime(date);
            time.setAttribute('aria-label', time.lastElementChild.textContent);
        }
        updateRelativeTime(time, value);
    }

    function syncStackTime(stack) {
        if (!stack?.matches('.chat-summary-stack')) return;
        const first = stack.firstElementChild;
        if (!first || (!first.nextElementSibling && first.matches('.chat-timestamp'))) {
            stack.remove();
        } else if (transcriptBatch) {
            transcriptBatch.stacks.add(stack);
        } else {
            renderStackTime(stack);
        }
    }

    function renderStackTime(stack) {
        const finished = stack.querySelectorAll('[data-finished-at]:not([hidden])');
        let latest = -Infinity;
        for (const row of finished) latest = Math.max(latest, Number(row.dataset.finishedAt));
        if (Number.isFinite(latest)) {
            stampMessage(stack, latest);
        } else {
            stack.querySelector(':scope > .chat-timestamp')?.remove();
        }
    }

    function stampSummary(row, timestamp) {
        const value = timestampValue(timestamp);
        if (!Number.isFinite(value)) return;
        row.dataset.finishedAt = value;
        syncStackTime(row.closest('.chat-summary-stack'));
    }

    function withMotion(update) {
        if (changes || !motionAllowed()) return update();
        const transaction = changes = new Map();
        try {
            return update();
        } finally {
            changes = undefined;
            const targets = [...transaction].map(([target, { items, stick }]) => ({
                target, stick, items: [...items].filter(([item]) => item.parentElement === target && item.checkVisibility())
            }));
            for (const { items } of targets) {
                for (const [item] of items) resizing.get(item)?.cancel();
            }
            const prepared = targets.map(({ target, stick, items }) => ({
                target, stick, plans: items.flatMap(([item, from]) => {
                    const play = prepareBlockSizeAnimation(item, from, { reveal: true });
                    return play ? [{ item, play }] : [];
                })
            }));
            for (const { target, stick, plans } of prepared) {
                const animations = plans.map(({ item, play }) => {
                    const animation = play();
                    resizing.set(item, animation);
                    return animation;
                });
                if (stick && animations.length) followMotion(target, animations);
            }
        }
    }

    function track(node, target = node?.closest('.chat-log'), entering = false) {
        if (!changes || transcriptBatch?.animate === false || !target || !node) return;
        let item = node;
        if (!entering) {
            while (item && item.parentElement !== target) item = item.parentElement;
            if (!item) return;
        }
        if (changes.get(target)?.items.has(item)) return;
        const visible = transcriptBatch ? batchTarget(target).visible : target.checkVisibility();
        if (!visible) return;
        if (!changes.has(target)) changes.set(target, { items: new Map(), stick: nearBottom(target) });
        const { items } = changes.get(target);
        items.set(item, entering ? 0 : measureBlockSize(item));
    }

    function followMotion(target, animations) {
        if (transcriptBatch) batchTarget(target).scroll = false;
        const previous = following.get(target);
        if (previous) cancelAnimationFrame(previous.frame);
        animations.push(...(previous?.animations ?? []).filter(animation => animation.pending || animation.playState === 'running'));
        const bottom = () => Math.max(0, target.scrollHeight - target.clientHeight);
        let top = bottom();
        if (target.scrollTop !== top) target.scrollTop = top;
        const follow = () => {
            if (!target.isConnected) {
                following.delete(target);
                return;
            }
            const scrollTop = target.scrollTop;
            const next = bottom();
            if (scrollTop < top - 1 && next - scrollTop > 1) {
                following.delete(target);
                return;
            }
            if (scrollTop !== next) target.scrollTop = next;
            top = next;
            if (animations.some(animation => animation.pending || animation.playState === 'running')) {
                following.set(target, { frame: requestAnimationFrame(follow), animations });
            } else {
                following.delete(target);
            }
        };
        following.set(target, { frame: requestAnimationFrame(follow), animations });
    }

    function describeRow(row, data) {
        records.set(row, { ...records.get(row), ...data });
    }

    function makeToolRow(data, agentsById) {
        const kind = toolKinds.find(([, pattern]) => pattern.test(data.toolName ?? ''))?.[0] ?? 'other';
        const icon = toolIconKind(data.toolName, kind);
        const target = data.targetAgentId && agentsById?.get(data.targetAgentId);
        const preview = [data.targetAgentId && (target?.assignment || 'Subagent'), data.summary].filter(Boolean).join(': ');
        const row = transcriptDisclosure('chat-tool running');
        row.dataset.kind = kind;
        row.dataset.icon = icon;
        if (data.toolName === 'ask_user') row.dataset.inputTool = '';
        if (data.summary) row.dataset.summary = data.summary;
        if (data.ticketSource) row.dataset.ticketSource = data.ticketSource;
        const summary = element('summary', undefined, 'transcript-summary');
        summary.append(summaryIcon(icon), element('span', data.title, 'chat-tool-title'));
        if (preview) summary.append(toolPreview(preview));
        const body = element('div', undefined, 'chat-tool-body');
        body.append(element('pre', 'Running\u2026', 'chat-tool-result chat-summary-detail'));
        row.append(summary, body);
        describeRow(row, { title: data.title, preview, toolName: data.toolName, shellCommandCallId: data.shellCommandCallId });
        return row;
    }

    function finishToolRow(row, data, timestamp) {
        track(row);
        stampSummary(row, timestamp);
        row.classList.remove('running');
        row.classList.add(data.success ? 'succeeded' : 'failed');
        const output = row.lastElementChild.firstElementChild;
        if (data.modifiedFiles?.length) {
            const summary = row.firstElementChild;
            const edit = { files: data.modifiedFiles, ...data.diffStats };
            describeRow(row, { edit });
            renderFileSummaries(summary, [edit]);
            const changes = element('div', undefined, 'chat-file-changes chat-summary-detail');
            changes.append(renderFileChanges(edit));
            output.replaceWith(changes);
            renderDiffButton(summary, edit.patches ? [edit] : []);
        } else if (data.media?.length) {
            const details = element('div', undefined, 'chat-summary-detail');
            if (data.result) details.append(element('pre', data.result, 'chat-tool-result'));
            for (const media of data.media) details.append(mediaPreview(media, row));
            output.replaceWith(details);
        } else {
            output.textContent = data.error ?? (data.mediaUnavailable
                ? [data.result, 'Image preview unavailable.'].filter(Boolean).join('\n')
                : data.result || '(no output)');
        }
    }

    function distanceFromBottom(target = log, height = target.clientHeight) {
        return target.scrollHeight - target.scrollTop - height;
    }

    function preserveScrollAnchor(anchor, update) {
        const top = anchor?.getBoundingClientRect().top;
        const active = following.get(log);
        if (active) {
            cancelAnimationFrame(active.frame);
            following.delete(log);
        }
        try {
            return update();
        } finally {
            if (anchor?.isConnected) log.scrollTop += anchor.getBoundingClientRect().top - top;
        }
    }

    function keepBottomPinned(update) {
        const pinned = distanceFromBottom() <= 1;
        update();
        if (pinned) scrollToBottom(log);
    }

    let replaying = false;
    function duringReplay(render) {
        replaying = true;
        try {
            return render();
        } finally {
            replaying = false;
        }
    }

    function nearBottom(target = log) {
        if (transcriptBatch) return batchTarget(target).stick;
        return !replaying && distanceFromBottom(target) < 80;
    }

    function batchTarget(target) {
        let state = transcriptBatch.targets.get(target);
        if (!state) {
            state = { stick: distanceFromBottom(target) < 80,
                visible: transcriptBatch.animate && motionAllowed() && target.checkVisibility(), scroll: false };
            transcriptBatch.targets.set(target, state);
        }
        return state;
    }

    function shouldFollow(target) {
        return target.isConnected && nearBottom(target);
    }

    function scrollToBottom(target) {
        if (transcriptBatch) {
            batchTarget(target).scroll = true;
            return;
        }
        target.scrollTop = target.scrollHeight;
    }

    function withTranscriptBatch(update, { animate = true } = {}) {
        if (transcriptBatch || replaying) return update();
        const batch = transcriptBatch = { animate, targets: new Map(), previews: new Set(), groups: new Map(), stacks: new Set() };
        const renderBatch = () => {
            try {
                return update();
            } finally {
                for (const [group, render] of batch.groups) {
                    if (group.parentElement?.matches('.chat-summary-stack')) render(group);
                }
                for (const stack of batch.stacks) {
                    if (stack.parentElement) renderStackTime(stack);
                }
            }
        };
        try {
            return animate ? withMotion(renderBatch) : renderBatch();
        } finally {
            transcriptBatch = undefined;
            for (const agent of batch.previews) subagentPreview.refresh(agent);
            for (const [target, state] of batch.targets) {
                if (state.scroll) scrollToBottom(target);
            }
        }
    }

    function refreshSubagentPreview(agent) {
        if (transcriptBatch) transcriptBatch.previews.add(agent);
        else subagentPreview.refresh(agent);
    }

    function createEventQueue(render) {
        let frame;
        let events = [];
        function drop() {
            if (frame !== undefined) cancelAnimationFrame(frame);
            frame = undefined;
            events = [];
        }
        function flush() {
            const queued = events;
            drop();
            if (queued.length) withTranscriptBatch(() => {
                for (const event of queued) render(event);
            }, { animate: false });
        }
        return {
            drop, flush,
            push(event) {
                if (event.type === 'tool.execution_start' || event.type === 'tool.execution_complete') {
                    events.push(event);
                    frame ??= requestAnimationFrame(flush);
                } else {
                    flush();
                    if (event.type === 'assistant.message' || event.type === 'assistant.reasoning') {
                        withTranscriptBatch(() => render(event));
                    } else {
                        withMotion(() => render(event));
                    }
                }
            }
        };
    }

    function isDelegated(event) {
        return Boolean(event.agentId || event.data?.parentToolCallId);
    }

    let transcriptHeight = log.clientHeight;
    new ResizeObserver(() => {
        const height = log.clientHeight;
        // Keep a pinned transcript at the bottom as the finish panel takes up space.
        if (height > 0 && height < transcriptHeight && distanceFromBottom(log, transcriptHeight) <= 1) {
            scrollToBottom(log);
        }
        transcriptHeight = height;
    }).observe(log);

    function precedingSummary(before) {
        const anchors = [];
        while (before?.matches('.chat-request-anchor')) {
            anchors.unshift(before);
            before = before.previousElementSibling;
        }
        return { before, anchors };
    }

    function stackSummary(row) {
        if (row.parentElement.matches('.chat-summary-stack')) return;
        const { before, anchors } = precedingSummary(row.previousElementSibling);
        const after = row.nextElementSibling;
        if (before?.classList.contains('chat-summary-stack')) {
            track(before);
            before.append(...anchors, row);
            if (after?.classList.contains('chat-summary-stack')) {
                before.append(...after.querySelectorAll(':scope > :not(.chat-timestamp)'));
                after.remove();
            }
            syncStackTime(before);
        } else if (after?.classList.contains('chat-summary-stack')) {
            track(after);
            const time = after.querySelector(':scope > .chat-timestamp');
            if (time) time.after(...anchors, row);
            else after.prepend(...anchors, row);
            syncStackTime(after);
        } else {
            const stack = element('div', undefined, 'chat-summary-stack');
            track(stack, row.parentElement, true);
            row.replaceWith(stack);
            stack.append(...anchors, row);
            syncStackTime(stack);
        }
    }

    function insertRow(node, target) {
        const next = target === log ? progress ?? null : null;
        const summary = node.matches('.chat-tool, .chat-reasoning');
        if (summary && transcriptBatch && changes) {
            const { before } = precedingSummary(next ? next.previousElementSibling : target.lastElementChild);
            if (before?.classList.contains('chat-summary-stack')) track(before, target);
        }
        if (!node.hidden) track(node, target, true);
        target.insertBefore(node, next);
        if (summary) stackSummary(node);
    }

    function append(node, target = log) {
        const stick = nearBottom(target);
        insertRow(node, target);
        if (stick) {
            scrollToBottom(target);
        }
        return node;
    }

    function showProgress(intent) {
        const text = intent?.trim();
        if (!text) {
            clearProgress();
            return;
        }
        if (progress?.textContent === text) return;
        const stick = nearBottom();
        if (!progress) {
            progress = element('div', undefined, 'chat-message assistant markdown-body chat-progress');
            track(progress, log, true);
            log.append(progress);
        } else {
            track(progress);
        }
        progress.textContent = text;
        if (stick) scrollToBottom(log);
    }

    function clearProgress() {
        progress?.remove();
        progress = undefined;
    }

    function replaceMarkdownSuffix(node, html, timestamp) {
        const template = document.createElement('template');
        template.innerHTML = html;
        markReplyEdges(node, false);
        // Compare rendered blocks, since a later definition can change earlier Markdown.
        let current = timestamp ? timestamp.nextSibling : node.firstChild;
        while (current && current.isEqualNode(template.content.firstChild)) {
            template.content.firstChild.remove();
            current = current.nextSibling;
        }
        while (current) {
            const next = current.nextSibling;
            current.remove();
            current = next;
        }
        node.append(template.content);
    }

    function markdown(node, text, target = log, { reusePrefix = false, reply = false } = {}) {
        const stick = nearBottom(target);
        track(node, target);
        const time = node.querySelector(':scope > .chat-timestamp');
        const timeFocused = time && document.activeElement === time;
        const html = renderMarkdown(text, undefined, { hideHandoff: true, sourceLinks: true });
        if (reusePrefix) {
            replaceMarkdownSuffix(node, html, time);
        } else {
            node.innerHTML = html;
            if (time) node.prepend(time);
            if (timeFocused) time.focus({ preventScroll: true });
        }
        if (reply) markReplyEdges(node, true);
        if (stick) {
            scrollToBottom(target);
        }
    }

    // The pending panel supplies the card; the transcript owns its slot and resolved row.
    function createRequestPresentation(transcript) {
        const target = transcript.log;
        const requests = new Map();
        const inputTools = new Map();
        const delegatedInputs = new Set();
        const permissionCalls = new WeakMap();

        function mergeInputTool(requestId) {
            if (requests.get(requestId)?.kind !== 'input') return;
            const toolCallId = inputTools.get(requestId);
            if (!toolCallId) return;
            const row = transcript.tools.get(toolCallId);
            if (!row?.hasAttribute('data-input-tool')) return;
            const stack = row.parentElement;
            row.remove();
            syncStackTime(stack);
            transcript.tools.delete(toolCallId);
        }

        function linkToolPermission(toolCallId) {
            const row = toolCallId && transcript.tools.get(toolCallId);
            return Boolean(row && !row.classList.contains('running') &&
                linkDependentAction(row, card => permissionCalls.get(card) === toolCallId));
        }

        return {
            addRequest(kind, data, createCard) {
                if (requests.has(data.requestId)) return;
                const card = createCard();
                const anchor = element('span', undefined, 'chat-request-anchor');
                anchor.hidden = true;
                requests.set(data.requestId, { kind, data, card, anchor });
                if (kind === 'input') mergeInputTool(data.requestId);
                insertRow(anchor, target);
                return card;
            },
            resolveRequest(requestId, { outcome, toolCallId, timestamp, releaseCard } = {}) {
                const request = requests.get(requestId);
                if (!request) return;
                const { kind, data, card, anchor } = request;
                const delegated = data.delegated || delegatedInputs.has(requestId);
                if (anchor) {
                    if (changes && anchor.parentElement !== target) track(anchor, target);
                    else if (changes && !delegated) {
                        const { before } = precedingSummary(anchor.previousElementSibling);
                        const adjacent = before?.matches('.chat-summary-stack') ? before : anchor.nextElementSibling;
                        if (adjacent?.matches('.chat-summary-stack')) track(adjacent, target);
                    }
                    releaseCard?.(card);
                    if (delegated) anchor.remove();
                    else anchor.replaceWith(card);
                    delete request.anchor;
                }
                if (delegated) {
                    card.remove();
                    requests.delete(requestId);
                    return;
                }
                if (!request.row) request.row = compactRequest(card, kind, data, outcome, target);
                stampSummary(request.row, timestamp);
                if (kind !== 'permission') return;

                if (toolCallId) request.completedToolCallId = toolCallId;
                const completed = request.completedToolCallId;
                const call = data.toolCallId && completed && data.toolCallId !== completed
                    ? undefined : completed || data.toolCallId;
                if (call && !request.row.classList.contains('neutral')) permissionCalls.set(card, call);
                else permissionCalls.delete(card);
                if (outcome) linkToolPermission(call);
            },
            inputRequested({ requestId, toolCallId, delegated }) {
                if (delegated) {
                    delegatedInputs.add(requestId);
                    const request = requests.get(requestId);
                    if (request?.kind === 'input' && request.row) {
                        const stack = request.row.parentElement;
                        request.row.remove();
                        syncStackTime(stack);
                        requests.delete(requestId);
                    }
                } else {
                    inputTools.set(requestId, toolCallId);
                    mergeInputTool(requestId);
                }
            },
            inputToolStarted(toolCallId) {
                for (const [requestId, callId] of inputTools) {
                    if (callId === toolCallId) {
                        mergeInputTool(requestId);
                        break;
                    }
                }
            },
            linkToolPermission
        };
    }

    function compactRequest(card, kind, data, outcome, target) {
        const [title, summary] = kind === 'permission' ? [data.title, firstSummaryLine(data.detail) || data.intention]
            : kind === 'download' ? [data.title, data.reason]
                : kind === 'input' ? [data.dotnetScope ? '.NET analysis scope' : data.languagePage ? 'Language results' : 'Question',
                    firstSummaryLine(data.question)]
                : kind === 'desktopApproval' ? ['Desktop computer use', data.message]
                    : ['Plan', firstSummaryLine(data.summary)];
        const row = transcriptDisclosure(`chat-tool chat-request ${outcome?.tone ?? 'neutral'}`);
        describeRow(row, { title, preview: summary, outcome: outcome?.label });
        row.dataset.kind = kind === 'permission' ? 'permission' : 'ask';
        row.dataset.icon = kind === 'plan' ? 'plan'
            : kind === 'permission' ? permissionIconKind(data.kind) : row.dataset.kind;
        const line = element('summary', undefined, 'transcript-summary');
        line.append(summaryIcon(row.dataset.icon), element('span', title, 'chat-tool-title'));
        if (summary) {
            line.append(toolPreview(summary));
        }
        if (outcome) {
            const label = element('span', outcome.label, 'chat-request-outcome');
            label.title = outcome.label;
            line.append(label);
        }
        card.querySelectorAll('.dialog-actions, .chat-choices, .chat-freeform, textarea').forEach(node => node.remove());
        if (kind === 'desktopApproval') card.querySelector('select')?.remove();
        card.querySelector('.permission-row:empty')?.remove();
        if (kind === 'download') card.querySelector('[role=status]')?.remove();
        if (kind === 'input') {
            if (!data.dotnetScope && !data.languagePage) card.querySelector('.eyebrow').textContent = 'QUESTION';
            const body = card.querySelector('.markdown-body');
            if (data.choices.length) {
                const disclosure = element('details', undefined, 'chat-question-choices');
                const summary = element('summary', 'Choices');
                summary.append(element('span', `: ${data.choices.join(' \u00b7 ')}`, 'chat-question-choices-preview'));
                const choices = element('ul');
                choices.append(...data.choices.map(choice => element('li', choice)));
                disclosure.append(summary, choices);
                body.append(disclosure);
            }
            if (outcome?.answer !== undefined) {
                const answer = element('p');
                answer.append(element('strong', 'Answer:'), ' ', element('span', outcome.answer, 'chat-question-answer'));
                body.append(answer);
            }
        }
        card.classList.add('resolved', 'chat-summary-detail');
        card.replaceWith(row);
        row.append(line, card);
        stackSummary(row);
        const editGroup = kind === 'permission' && data.kind === 'write'
            ? { title: 'Edit file', outcome: outcome?.label } : undefined;
        groupFinishedSummaries(row, target, editGroup);
        return row;
    }

    function createTranscript(target, { resumePrompt, surface = 'preview' } = {}) {
        const transcript = transcriptState(target, resumePrompt);
        if (surface !== 'preview') transcript.sentMessages = [];
        transcriptOwners.set(target, target);
        const agents = surface === 'preview' ? undefined : { byCallId: new Map(), byId: new Map() };
        const requests = agents && createRequestPresentation(transcript);
        if (surface === 'live') activeDelegation = agents;

        return {
            log: target,
            sentMessages: transcript.sentMessages,
            isDelegated,
            addRequest: requests?.addRequest,
            resolveRequest: requests?.resolveRequest,
            renderEvent(event, { provisional = false } = {}) {
                if (!provisional && agents) {
                    switch (event.type) {
                        case 'user_input.requested':
                        case 'workbench.input_history':
                            requests.inputRequested(event.data);
                            return true;
                        case 'subagent.started':
                        case 'subagent.completed':
                        case 'subagent.failed':
                            return renderSubagentEvent(event, transcript, agents);
                        case 'system.notification': {
                            const agent = agents.byId.get(event.data.agentId);
                            if (!['agent_idle', 'agent_completed'].includes(event.data.kind)
                                || !agent || agent.state !== 'running' || !agent.resumed) return false;
                            finishResumedAgent(agent, event.data.status, event.timestamp, target);
                            return true;
                        }
                    }
                }
                // Provisional history is a flat transcript until the full snapshot supplies delegation state.
                if (!provisional && isDelegated(event)) {
                    return agents ? renderDelegatedEvent(event, agents, target) : false;
                }
                const rendered = renderRowEvent(event, transcript, {
                    dispatches: agents?.byCallId,
                    agentsById: surface === 'preview' ? activeDelegation?.byId : agents?.byId,
                    linkToolPermission: requests?.linkToolPermission
                });
                if (event.type === 'tool.execution_start' && event.data.toolName === 'ask_user') {
                    requests?.inputToolStarted(event.data.toolCallId);
                }
                return rendered;
            },
            cancelRunningSubagents(timestamp, { preserveResumed = false } = {}) {
                const endedAt = Date.parse(timestamp) || Date.now();
                for (const agent of agents?.byCallId.values() ?? []) {
                    if (agent.state !== 'running' || (preserveResumed && agent.resumed)) continue;
                    agent.state = 'cancelled';
                    agent.durationMs = Math.max(0, endedAt - agent.startedAt);
                    renderSubagent(agent, target);
                    renderSubagentLaunch(agent, target, timestamp);
                }
            },
            appendHistoryDivider: fallback => appendPreviousStepDivider(transcript.stepTitle ?? fallback, target)
        };
    }

    function renderRowEvent(event, transcript, { dispatches, agentsById, linkToolPermission, deferScroll = false }) {
        const { type, data, timestamp } = event;
        const target = transcript.log;
        if (type === 'tool.execution_start') {
            const row = makeToolRow(data, agentsById);
            transcript.tools.set(data.toolCallId, row);
            const agent = dispatches?.get(data.toolCallId);
            if (agent) attachDispatch(agent, row, target);
            else if (deferScroll) insertRow(row, target);
            else append(row, target);
        } else if (type === 'tool.execution_complete') {
            const row = transcript.tools.get(data.toolCallId);
            if (!row) return true;
            finishToolRow(row, data, timestamp);
            const observed = data.agentStatus;
            const observedAgent = observed && agentsById?.get(observed.agentId);
            if (observedAgent?.state === 'running' && observedAgent.resumed
                && Date.parse(observed.requestedAt) >= observedAgent.startedAt) {
                finishResumedAgent(observedAgent, observed.status, timestamp, target);
            }
            const agent = dispatches?.get(data.toolCallId);
            if (agent) {
                const childLog = agent.transcript.log;
                const follow = shouldFollow(childLog);
                row.hidden = false;
                refreshSubagentPreview(agent);
                if (follow) scrollToBottom(childLog);
            } else if (!row.hasAttribute('data-input-tool')) {
                groupCompletedTool(transcript, row, data, linkToolPermission);
            }
        } else {
            return renderMessageEvent(event, transcript, transcript.resumePrompt);
        }
        return true;
    }

    function groupCompletedTool(transcript, row, { toolCallId, shellCommand }, linkPermission) {
        if (shellCommand) describeRow(row, { shellCommand: true });
        const permissionLinked = linkPermission?.(toolCallId);
        const commandId = shellCommand ? toolCallId : records.get(row).shellCommandCallId;
        if (commandId && (shellCommand || !permissionLinked)) {
            groupShellReads(transcript.tools.get(commandId), commandId, transcript.log);
        }
        if (!permissionLinked) groupFinishedSummaries(row, transcript.log);
    }

    function finishResumedAgent(agent, status, timestamp, target) {
        agent.state = status === 'failed' ? 'failed' : 'done';
        agent.durationMs = Math.max(0, (Date.parse(timestamp) || Date.now()) - agent.startedAt);
        renderSubagent(agent, target);
        renderSubagentLaunch(agent, target, timestamp);
    }

    function renderSubagentEvent({ type, data, timestamp, agentId }, transcript, { byCallId, byId }) {
        const target = transcript.log;
        const existing = byCallId.get(data.toolCallId);
        if (type === 'subagent.started') {
            const agent = existing ?? {
                assignment: 'Subagent',
                transcript: transcriptState(element('div', undefined, 'chat-log'))
            };
            transcriptOwners.set(agent.transcript.log, transcriptOwners.get(target));
            transcriptAgents.set(agent.transcript.log, agent);
            Object.assign(agent, {
                description: data.description ?? agent.description, state: 'running', resumed: false,
                startedAt: Date.parse(timestamp) || Date.now(), durationMs: null, activity: '', intent: '', error: null
            });
            byCallId.set(data.toolCallId, agent);
            if (agentId) byId.set(agentId, agent);
            renderSubagent(agent, target);
            const dispatch = transcript.tools.get(data.toolCallId);
            if (dispatch && !existing) attachDispatch(agent, dispatch, target);
            delete agent.launchRow?.dataset.finishedAt;
            renderSubagentLaunch(agent, target);
            syncStackTime(agent.launchRow.closest('.chat-summary-stack'));
        } else {
            if (!existing) return false;
            existing.state = type === 'subagent.failed' ? 'failed' : data.cancelled ? 'cancelled' : 'done';
            existing.durationMs = data.durationMs ?? Date.now() - existing.startedAt;
            existing.error = data.error;
            renderSubagent(existing, target);
            renderSubagentLaunch(existing, target, timestamp);
        }
        return true;
    }

    function renderDelegatedEvent(event, { byCallId, byId }, target) {
        const { type, data, agentId } = event;
        const agent = byCallId.get(data?.parentToolCallId) ?? byId.get(agentId) ?? byCallId.get(agentId);
        if (!agent) return false;
        if (type === 'user.message' && agent.state !== 'running') {
            Object.assign(agent, { state: 'running', resumed: true, startedAt: Date.parse(event.timestamp) || Date.now(),
                durationMs: null, activity: '', intent: '', error: null });
            delete agent.launchRow?.dataset.finishedAt;
            renderSubagent(agent, target);
            renderSubagentLaunch(agent, target);
        }
        if (type === 'assistant.intent') {
            agent.intent = agent.activity = data.intent;
            renderSubagent(agent, target);
            return true;
        }
        const childLog = agent.transcript.log;
        const streaming = type === 'assistant.message_delta' || type === 'assistant.reasoning_delta';
        const follow = !streaming && shouldFollow(childLog);
        if (!renderRowEvent(event, agent.transcript, { agentsById: byId, deferScroll: true })) return false;
        if (type === 'tool.execution_start') {
            agent.activity = `${data.title}${data.summary ? `: ${data.summary}` : ''}`;
            renderSubagent(agent, target);
        } else if (!streaming) {
            refreshSubagentPreview(agent);
        }
        if (follow) scrollToBottom(childLog);
        return true;
    }

    function renderSubagent(agent, target) {
        if (target !== log) return;
        if (agent.state !== 'running') {
            agent.row?.remove();
            refreshSubagentPreview(agent);
            return;
        }
        let row = agent.row;
        if (!row) {
            row = element('li', undefined, 'chat-subagent');
            agent.previewButton = element('button', undefined, 'chat-subagent-name');
            agent.previewButton.type = 'button';
            subagentPreview.attach(agent, agent.previewButton, { activate: true });
            row.append(element('span', undefined, 'chat-subagent-indicator'), agent.previewButton,
                element('span', undefined, 'chat-subagent-activity'), element('span', undefined, 'chat-subagent-state'),
                element('span', undefined, 'chat-subagent-time'));
            row.firstElementChild.setAttribute('aria-hidden', 'true');
            agent.row = row;
        }
        if (!row.parentElement) subagentList.append(row);
        const name = agent.previewButton;
        name.textContent = agent.assignment;
        name.setAttribute('aria-label', `Preview subagent chat: ${name.textContent}`);
        row.querySelector('.chat-subagent-state').textContent = subagentStateLabels.running;
        const activity = row.querySelector('.chat-subagent-activity');
        activity.textContent = agent.activity;
        activity.title = activity.textContent;
        activity.hidden = !activity.textContent;
        updateSubagentTime(agent);
        refreshSubagentPreview(agent);
    }

    function renderSubagentLaunch(agent, target, timestamp) {
        const assignment = agent.assignment;
        const detail = agent.description && agent.description !== assignment ? `${assignment}\n\n${agent.description}` : assignment;
        let row = agent.launchRow;
        if (!row) {
            row = transcriptDisclosure('chat-tool');
            row.dataset.kind = row.dataset.icon = 'agent';
            const summary = element('summary', undefined, 'transcript-summary');
            summary.append(summaryIcon('agent'), element('span', 'Launched subagent', 'chat-tool-title'), element('code', undefined, 'chat-tool-summary'),
                element('span', undefined, 'visually-hidden'));
            subagentPreview.attach(agent, summary);
            row.append(summary, element('pre', undefined, 'chat-tool-result chat-summary-detail'));
            agent.launchRow = append(row, target);
        }
        const preview = row.querySelector('.chat-tool-summary');
        describeRow(row, { title: 'Launched subagent', preview: assignment });
        preview.textContent = assignment;
        row.lastElementChild.textContent = agent.error ? `${detail}\n\nError: ${agent.error}` : detail;
        const group = row.parentElement.closest('.chat-group');
        if (row.dataset.launchState === agent.state) {
            if (group) updateToolGroup(group);
            return;
        }
        const stick = nearBottom(target);
        const previous = group && row.previousElementSibling;
        const next = group && row.nextElementSibling;
        track(row);
        stampSummary(row, timestamp);
        if (group) group.replaceWith(...row.parentElement.children);

        row.dataset.launchState = agent.state;
        row.querySelector('.visually-hidden').textContent = subagentStateLabels[agent.state];
        row.classList.remove('neutral', 'succeeded', 'failed');
        row.classList.add(agent.state === 'running' ? 'neutral' : agent.state === 'done' ? 'succeeded' : 'failed');
        // Regroup the changed row and the runs on either side without changing launch order.
        for (const candidate of [row, previous, next]) {
            if (!candidate) continue;
            const regrouped = groupFinishedSummaries(candidate, target);
            if (regrouped && group?.open) regrouped.open = true;
        }
        if (target === log) subagentPreview.place();
        if (stick) scrollToBottom(target);
    }

    function attachDispatch(agent, tool, target) {
        const stick = nearBottom(target);
        const parent = tool.parentElement;
        const stack = tool.closest('.chat-summary-stack');
        track(tool);
        agent.assignment = tool.dataset.summary || 'Subagent';
        agent.ticketSource = tool.dataset.ticketSource;
        tool.querySelector(':scope > summary > .chat-tool-summary:not(.chat-modified-files)')?.remove();
        tool.querySelector('.chat-tool-title').textContent = 'Dispatch details';
        tool.hidden = tool.classList.contains('running');
        insertRow(tool, agent.transcript.log);
        if (parent?.classList.contains('chat-group-items')) {
            updateRemainingToolGroup(parent.parentElement);
        }
        syncStackTime(stack);
        renderSubagent(agent, target);
        if (agent.launchRow) renderSubagentLaunch(agent, target);
        if (stick) scrollToBottom(target);
    }

    const noteMarker = '\n\nMessage from the user for this step:\n\n';

    function appendPreviousStepDivider(title, target = log) {
        append(element('div', `Previous step: ${title}`, 'chat-step-divider'), target);
    }

    function fetchMedia(media) {
        const key = JSON.stringify([media.sessionId, media.id]);
        let pending = loadingMedia.get(key);
        if (!pending) {
            pending = Promise.resolve().then(() => loadMedia(media)).finally(() => loadingMedia.delete(key));
            loadingMedia.set(key, pending);
        }
        return pending;
    }

    function mediaPreview(media, parentDisclosure) {
        const container = element('div', undefined, 'chat-media');
        const status = element('p', undefined, 'chat-media-status');
        status.setAttribute('role', 'status');
        const unavailable = 'Attachment is no longer available.';
        let downloadFailed = false;
        let previewStatus = '';
        const updateStatus = () => { status.textContent = downloadFailed ? unavailable : previewStatus; };
        const download = element('button', 'Download');
        download.type = 'button';
        download.setAttribute('aria-label', `Download ${media.name}`);
        download.onclick = async () => {
            download.disabled = true;
            downloadFailed = false;
            updateStatus();
            try {
                const blob = await fetchMedia(media);
                const url = URL.createObjectURL(blob);
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                const link = element('a');
                link.href = url;
                link.download = media.name;
                link.click();
            } catch {
                downloadFailed = true;
                updateStatus();
            } finally {
                download.disabled = false;
            }
        };
        container.append(download, status);
        if (!media.preview) return container;
        const body = element('div', undefined, 'chat-media-body');
        body.dataset.preview = media.preview;
        container.append(body);
        let previewRequest = 0;
        async function preview(request) {
            const current = () => request === previewRequest && parentDisclosure.open && container.isConnected;
            try {
                const blob = await fetchMedia(media);
                if (!current()) return;
                if (media.preview === 'image') {
                    const image = element('img');
                    image.alt = media.name;
                    const url = URL.createObjectURL(blob);
                    try {
                        image.src = url;
                        await image.decode();
                        if (current()) body.append(image);
                    } catch {
                        if (current()) {
                            previewStatus = 'Image preview unavailable.';
                            updateStatus();
                        }
                    } finally {
                        URL.revokeObjectURL(url);
                    }
                    return;
                }
                const limit = 64 * 1024;
                const text = await blob.slice(0, limit).text();
                if (!current()) return;
                if (media.preview === 'markdown') {
                    const template = element('template');
                    template.innerHTML = renderMarkdown(text);
                    for (const image of template.content.querySelectorAll('img')) image.replaceWith(image.alt);
                    for (const link of template.content.querySelectorAll('a')) link.removeAttribute('href');
                    body.classList.add('markdown-body');
                    body.append(template.content);
                } else body.append(element('pre', text));
                if (blob.size > limit) {
                    previewStatus = 'Preview truncated. Download for the full file.';
                    updateStatus();
                }
            } catch {
                if (current()) {
                    previewStatus = unavailable;
                    updateStatus();
                }
            }
        }
        let wasOpen = false;
        function onToggle() {
            const open = parentDisclosure.open && container.isConnected;
            if (open === wasOpen) return;
            wasOpen = open;
            previewRequest += 1;
            previewStatus = '';
            if (open) {
                downloadFailed = false;
                void preview(previewRequest);
            } else {
                body.replaceChildren();
            }
            updateStatus();
        }
        parentDisclosure.addEventListener('toggle', onToggle);
        if (parentDisclosure.open) queueMicrotask(onToggle);
        return container;
    }

    function appendMessageAttachments(bubble, attachments) {
        if (!attachments?.length) return;
        const list = element('ul', undefined, 'chat-attachments sent');
        for (const media of attachments) {
            if (typeof media === 'string') {
                list.append(element('li', media, 'chat-chip'));
            } else {
                const item = element('li', undefined, 'chat-media-item');
                const details = element('details');
                details.append(element('summary', media.name, 'transcript-summary'), mediaPreview(media, details));
                item.append(details);
                list.append(item);
            }
        }
        bubble.append(list);
    }

    function foldedRequest(label, request, preview) {
        const bubble = element('div', undefined, 'chat-message user chat-request-bubble');
        const details = element('details', undefined, 'chat-request-details');
        const summary = element('summary', undefined, 'transcript-summary');
        summary.append(element('span', label, 'chat-tool-title'));
        if (preview) summary.append(toolPreview(preview));
        details.append(summary, element('pre', request));
        bubble.append(details);
        return bubble;
    }

    function appendResumed(prompt, timestamp, target = log) {
        const previous = target === log && progress ? progress.previousElementSibling : target.lastElementChild;
        if (!prompt && previous?.dataset.resume === 'request') return;
        const bubble = prompt ? foldedRequest('Session resumed', prompt) : element('div', undefined, 'chat-message user');
        bubble.dataset.resume = prompt ? 'request' : 'marker';
        if (!prompt) bubble.append(element('p', 'Session resumed', 'chat-tool-title'));
        if (prompt && previous?.dataset.resume === 'marker') previous.remove();
        stampMessage(bubble, timestamp);
        append(bubble, target);
    }

    function userMessage(event, transcript) {
        const { data, timestamp } = event;
        const request = data.request;
        if (['summary', 'roadmap'].includes(request?.kind) || (!request && data.content.startsWith('Write a short Markdown completion summary for the Workbench workflow "'))) {
            const bubble = foldedRequest(request?.label ?? 'Workflow summary request', data.content);
            stampMessage(bubble, timestamp);
            append(bubble, transcript.log);
            return;
        }
        const [, stepTitle, skill] = request ? [null, request.title, request.skill]
            : /^The user clicked "([^"\n]+)" in (?:[^\n,]+ )?Workbench, which invoked(?: the "([^"\n]+)" skill)?/.exec(data.content) ?? [];
        if (stepTitle) {
            if (transcript.stepTitle) {
                appendPreviousStepDivider(transcript.stepTitle, transcript.log);
            }
            transcript.stepTitle = stepTitle;
        }
        const bubble = element('div', undefined, 'chat-message user');
        let note = request?.noteLength ? data.content.slice(-request.noteLength).trim() : '';
        if (stepTitle && (skill || data.content.length > 500)) {
            const noteStart = request ? request.noteLength ? request.promptLength : -1 : data.content.indexOf(noteMarker);
            const prompt = noteStart === -1 ? data.content : data.content.slice(0, noteStart);
            if (!request && noteStart !== -1) note = data.content.slice(noteStart + noteMarker.length).trim();
            const skillBubble = foldedRequest(request?.label ?? 'Skill request', prompt, skill ? `${stepTitle} \u00b7 /${skill}` : stepTitle);
            stampMessage(skillBubble, timestamp);
            append(skillBubble, transcript.log);
            if (note) {
                bubble.append(element('p', note));
            }
        } else {
            bubble.append(element('p', data.content));
        }
        const sentText = request || stepTitle ? note : data.content;
        if (transcript.sentMessages && !isDelegated(event) && sentText && !(data.attachments?.length && sentText === 'See the attached files.')) {
            const message = { text: sentText, attachmentIds: (data.attachments ?? []).map(item =>
                typeof item === 'string' ? item : item.id ?? item.name) };
            if (!sameSentMessage(transcript.sentMessages.at(-1), message)) transcript.sentMessages.push(message);
        }
        appendMessageAttachments(bubble, data.attachments);
        if (bubble.childElementCount) {
            stampMessage(bubble, timestamp);
            append(bubble, transcript.log);
        }
    }

    function assistantMessage({ messageId }, transcript) {
        let node = transcript.replies.get(messageId);
        if (!node) {
            node = append(element('div', undefined, 'chat-message assistant markdown-body'), transcript.log);
            node.dataset.text = '';
            transcript.replies.set(messageId, node);
        }
        return node;
    }

    const deferredReasoningBodies = new WeakSet();

    function reasoningBlock(reasoningId, apiCallId, transcript) {
        const callKey = apiCallId ? `api-call:${apiCallId}` : null;
        const streamed = transcript.reasoning.get(reasoningId);
        const archived = callKey && transcript.reasoning.get(callKey);
        let block = streamed || archived;
        if (streamed && archived && streamed !== archived) {
            streamed.open ||= archived.open;
            const stack = archived.parentElement;
            track(stack);
            archived.remove();
            syncStackTime(stack);
            for (const [alias, node] of transcript.reasoning) {
                if (node === archived) {
                    transcript.reasoning.set(alias, streamed);
                }
            }
        }
        if (!block) {
            block = append(transcriptDisclosure('chat-reasoning'), transcript.log);
            const summary = element('summary', undefined, 'transcript-summary');
            summary.append(summaryIcon('thinking'),
                element('span', 'Thinking', 'chat-tool-title'));
            block.append(summary, element('div', undefined, 'markdown-body chat-summary-detail'));
            block.dataset.text = '';
            block.addEventListener('toggle', () => {
                const target = transcript.log;
                if (!block.open || !target.contains(block) || !target.checkVisibility()) return;
                if (cancelQueuedRender(block)) {
                    renderReasoning(block, target, true);
                } else if (deferredReasoningBodies.delete(block)) {
                    markdown(block.lastElementChild, block.dataset.text, target);
                }
            });
        }
        transcript.reasoning.set(reasoningId, block);
        if (callKey) {
            transcript.reasoning.set(callKey, block);
        }
        return block;
    }

    function renderReasoning(block, target, deferBody = false) {
        const text = block.dataset.text;
        const collapsed = deferBody && !block.open;
        const stick = (collapsed || transcriptBatch) && nearBottom(target);
        track(block, target);
        const summary = block.firstElementChild;
        const preview = summary.querySelector('.chat-tool-summary');
        const line = firstSummaryLine(text);
        if (line && preview) {
            preview.textContent = preview.title = line;
        } else if (line) {
            summary.append(toolPreview(line));
        } else {
            preview?.remove();
        }
        if (collapsed) {
            deferredReasoningBodies.add(block);
        } else {
            deferredReasoningBodies.delete(block);
            markdown(block.lastElementChild, text, target);
        }
        if (collapsed && stick) scrollToBottom(target);
    }

    function updateReasoning(block, text, target, streaming = false) {
        block.dataset.text = text;
        const live = batchesMessages(target);
        if (live && streaming) {
            queueTranscriptRender(block, target);
        } else {
            if (live) cancelQueuedRender(block);
            renderReasoning(block, target, live);
        }
    }

    function renderFileSummaries(summary, edits) {
        let list = summary.querySelector(':scope > .chat-tool-summary');
        if (!list) {
            list = element('span', undefined, 'chat-tool-summary');
            summary.append(list);
        }
        list.classList.add('chat-modified-files');
        const files = new Set();
        for (const edit of edits) {
            for (const name of edit.patches?.map(patch => patch.name) ?? edit.files) files.add(name);
        }
        list.title = [...files].join('\n');
        list.textContent = files.size > 1 ? `${files.size} files changed` : list.title;
    }

    function renderDiffButton(summary, edits, label = 'Preview total changes') {
        if (!edits.length) {
            return;
        }
        const added = edits.reduce((total, edit) => total + edit.added, 0);
        const removed = edits.reduce((total, edit) => total + edit.removed, 0);
        let button = summary.querySelector(':scope > .chat-diff-button');
        if (!button) {
            button = element('button', undefined, 'chat-diff-button');
            button.type = 'button';
            button.setAttribute('aria-haspopup', 'dialog');
            button.setAttribute('aria-controls', 'diff-preview');
            summary.append(button);
        }
        button.title = label;
        button.setAttribute('aria-label', `${added} added, ${removed} removed`);
        button.replaceChildren(element('span', `+${added}`, 'diff-added'), element('span', `\u2212${removed}`, 'diff-removed'));
        button.onclick = event => {
            event.preventDefault();
            showDiffPreview(button, edits);
        };
        return button;
    }

    function renderTurnDiff(container, diff) {
        const oldButton = container.firstElementChild;
        const edits = diff?.patches?.length ? [diff] : [];
        container.hidden = !edits.length && !diff?.unavailable;
        if (edits.length) {
            const button = renderDiffButton(container, edits, 'Preview net changes from file edits in this request');
            showDiffPreview(button, edits, { refresh: true });
        } else {
            if (oldButton) showDiffPreview(oldButton, [], { refresh: true });
            container.textContent = diff?.unavailable ? 'Net diff unavailable' : '';
        }
    }

    const rowTone = row => ['succeeded', 'failed', 'neutral'].find(tone => row.classList.contains(tone));
    const shortSummary = text => /^\/\S+$/.test(text) ? text.slice(text.lastIndexOf('/') + 1) : text;

    function groupHeading(icon, title) {
        const line = element('summary', undefined, 'transcript-summary');
        line.append(summaryIcon(icon), element('span', title, 'chat-tool-title'),
            element('span', undefined, 'chat-group-count'));
        return line;
    }

    function showGroupCount(badge, count) {
        badge.hidden = !count;
        badge.textContent = count ? `\u00d7${count}` : '';
    }

    function moveSummary(row, parent, before = null) {
        if (row.parentElement === parent && row.nextElementSibling === before) return;
        const focused = row.contains(document.activeElement) ? document.activeElement : null;
        parent.insertBefore(row, before);
        focused?.focus({ preventScroll: true });
    }

    function groupShellReads(command, commandId, target) {
        if (!records.get(command)?.shellCommand || !command.classList.contains('succeeded')) return;
        const items = command.parentElement?.matches('.chat-pair-items, .chat-group-items') ? command.parentElement : null;
        if (items && items.lastElementChild !== command) return;
        const anchor = items?.parentElement ?? command;
        const stack = anchor.parentElement;
        if (!stack?.matches('.chat-summary-stack')) return;
        const followsCommand = read => read?.matches('.succeeded:not(.chat-dependent-action)')
            && records.get(read)?.shellCommandCallId === commandId;
        const firstRead = row => row?.matches('.chat-group') ? row.lastElementChild.firstElementChild : row;
        if (!followsCommand(firstRead(anchor.nextElementSibling))) return;
        track(stack, target);
        const stick = nearBottom(target);
        const body = command.lastElementChild;
        let list = body.querySelector(':scope > .chat-shell-reads');
        if (!list) {
            list = element('div', undefined, 'chat-shell-reads chat-nested-summaries');
            body.append(list);
        }
        for (let sibling = anchor.nextElementSibling; followsCommand(firstRead(sibling)); sibling = anchor.nextElementSibling) {
            const group = sibling.matches('.chat-group') ? sibling : null;
            const read = firstRead(sibling);
            const focused = read.contains(document.activeElement) ? document.activeElement : null;
            if (read.open || focused || group?.open) {
                command.open = true;
                if (items) anchor.open = true;
            }
            moveSummary(read, list);
            if (group && !followsCommand(firstRead(group))) updateRemainingToolGroup(group, anchor.firstElementChild);
        }
        if (stick) scrollToBottom(target);
    }

    function groupFinishedSummaries(row, target, options = {}) {
        const { title: toolTitle, toolName } = records.get(row) ?? {};
        const { title = toolTitle, outcome } = options;
        const tone = rowTone(row);
        if (!title || !tone || !row.parentElement?.classList.contains('chat-summary-stack')) {
            return;
        }
        row.dataset.groupTitle = title;
        const lookup = tone === 'succeeded' && !row.classList.contains('chat-request') && lookupLabels.has(toolName);
        const key = row.dataset.group = lookup ? 'local-lookup'
            : [row.dataset.kind, title, outcome ?? row.dataset.launchState ?? tone].join('|');
        let first = row;
        while (first.previousElementSibling?.dataset.group === key) {
            first = first.previousElementSibling;
        }
        const rows = [first];
        for (let next = first.nextElementSibling; next?.dataset.group === key; next = next.nextElementSibling) {
            rows.push(next);
        }
        if (rows.length < 2) {
            return;
        }
        track(row, target);
        const stick = nearBottom(target);
        const groups = rows.filter(item => item.classList.contains('chat-group'));
        const items = rows.flatMap(item => item.classList.contains('chat-group') ? [...item.lastElementChild.children] : [item]);
        const group = groups[0] ?? transcriptDisclosure(
            `chat-tool chat-group ${tone}${row.classList.contains('chat-request') ? ' chat-request' : ''}`);
        if (!groups.length) {
            group.dataset.kind = row.dataset.kind;
            group.dataset.icon = lookup ? 'read' : row.dataset.icon;
            group.dataset.group = key;
            group.dataset.groupTitle = title;
            const line = groupHeading(group.dataset.icon, title);
            line.append(element('code', undefined, 'chat-tool-summary'));
            if (row.dataset.launchState) {
                group.dataset.launchState = row.dataset.launchState;
                line.append(element('span', subagentStateLabels[row.dataset.launchState], 'visually-hidden'));
            }
            group.append(line, element('div', undefined, 'chat-group-items chat-nested-summaries'));
        }
        if (group !== first) {
            first.before(group);
        }
        const focused = rows.some(item => item.contains(document.activeElement)) ? document.activeElement : null;
        group.open ||= Boolean(focused) || rows.some(item => item.open);
        const list = group.lastElementChild;
        items.forEach((item, index) => {
            const current = list.children[index];
            if (current !== item) {
                moveSummary(item, list, current ?? null);
            }
        });
        groups.filter(item => item !== group).forEach(item => item.remove());
        if (focused && document.activeElement !== focused) {
            (focused.isConnected ? focused : group.firstElementChild).focus({ preventScroll: true });
        }
        updateToolGroup(group);
        if (stick) {
            scrollToBottom(target);
        }
        return group;
    }

    function updateToolGroup(group) {
        refreshGroup(group, renderToolGroup);
    }

    function updateRemainingToolGroup(group, fallback) {
        const items = group.lastElementChild.children;
        if (items.length > 1) {
            updateToolGroup(group);
            return;
        }
        const row = items[0];
        const focused = group.contains(document.activeElement) ? document.activeElement : null;
        if (row) group.replaceWith(row);
        else group.remove();
        if (focused) {
            (focused.isConnected ? focused : row?.firstElementChild ?? fallback)?.focus({ preventScroll: true });
        }
    }

    function refreshGroup(group, render) {
        if (transcriptBatch) transcriptBatch.groups.set(group, render);
        else render(group);
    }

    function renderToolGroup(group) {
        const items = [...group.lastChild.children];
        const lookups = new Map();
        if (group.dataset.group === 'local-lookup') {
            for (const item of items) {
                const label = lookupLabels.get(records.get(item)?.toolName);
                lookups.set(label, (lookups.get(label) ?? 0) + 1);
            }
        }
        const mixed = lookups.size > 1 || (lookups.size === 1
            && items.some(item => item.dataset.groupTitle !== items[0].dataset.groupTitle));
        const summary = group.firstElementChild;
        group.classList.toggle('chat-mixed-lookups', mixed);
        const title = summary.querySelector('.chat-tool-title');
        const badge = summary.querySelector(':scope > .chat-group-count');
        if (mixed) {
            title.replaceChildren();
            for (const [label, count] of lookups) {
                if (title.firstChild) title.append(' + ');
                const segment = element('span', undefined, 'chat-lookup-segment');
                const countBadge = element('span', undefined, 'chat-group-count');
                showGroupCount(countBadge, count);
                segment.append(`${label} `, countBadge);
                title.append(segment);
            }
        } else {
            title.textContent = toolGroupTitle(lookups.size ? items[0].dataset.groupTitle : group.dataset.groupTitle, items.length);
        }
        showGroupCount(badge, mixed ? 0 : items.length);
        const edits = items.map(item => records.get(item)?.edit).filter(Boolean);
        if (edits.length) {
            renderFileSummaries(group.firstElementChild, edits);
        } else {
            const previews = items
                .map(item => records.get(item)?.preview)
                .filter(Boolean);
            const preview = group.querySelector(':scope > summary > .chat-tool-summary');
            preview.classList.remove('chat-modified-files');
            preview.textContent = previews.map(shortSummary).join(' \u00b7 ');
            preview.title = previews.join(' \u00b7 ');
        }
        const diffs = edits.filter(edit => edit.patches);
        if (diffs.length) renderDiffButton(group.firstElementChild, diffs);
        else group.querySelector(':scope > summary > .chat-diff-button')?.remove();
        const labels = new Set(items.map(item => records.get(item)?.outcome));
        group.querySelector(':scope > summary .chat-request-outcome')?.remove();
        if (labels.size === 1 && [...labels][0]) {
            const label = element('span', [...labels][0], 'chat-request-outcome');
            label.title = label.textContent;
            group.querySelector(':scope > summary').append(label);
        }
    }

    const pairItems = row => [...row.lastElementChild.children];
    const permissionCards = row => [...row.querySelectorAll('.chat-card.permission.resolved')];

    function renderPairGroup(group) {
        const { count } = pairGroups.get(group);
        const badge = group.firstElementChild.querySelector('.chat-group-count');
        showGroupCount(badge, count > 1 ? count : 0);
        const previews = [...new Set(pairItems(group).filter(item => !item.matches('.chat-request'))
            .flatMap(item => {
                const { edit, preview } = records.get(item) ?? {};
                return edit?.files ?? (preview ? [preview] : []);
            }))];
        const preview = group.firstElementChild.querySelector('.chat-tool-summary');
        preview.hidden = !previews.length;
        preview.textContent = previews.map(shortSummary).join(' \u00b7 ');
        preview.title = previews.join(' \u00b7 ');
    }

    function groupAdjacentPairs(stack, reopened) {
        const rows = [...stack.children];
        let run = [];
        function flush() {
            if (run.length) {
                const { key, kind, request, action } = run[0];
                const groups = run.flatMap(unit => unit.group ? [unit.group] : []);
                const group = groups[0] ?? transcriptDisclosure('chat-tool chat-pair-group');
                const first = run[0].group ?? run[0].items[0];
                if (!groups.length) {
                    group.dataset.kind = kind;
                    const summary = element('summary', undefined, 'transcript-summary');
                    summary.append(summaryIcon(request.icon), element('span', request.title, 'chat-tool-title'),
                        element('span', ' + '), summaryIcon(action.icon), element('span', action.title, 'chat-tool-title'),
                        element('span', undefined, 'chat-group-count'), toolPreview(''));
                    group.append(summary, element('div', undefined, 'chat-pair-items chat-nested-summaries'));
                }
                if (group !== first) first.before(group);
                const items = run.flatMap(unit => unit.items);
                const count = run.reduce((total, unit) => total + unit.count, 0);
                group.open ||= groups.some(item => item.open)
                    || items.some(item => reopened.has(item) || item.contains(document.activeElement));
                const list = group.lastElementChild;
                items.forEach((item, index) => {
                    if (list.children[index] !== item) moveSummary(item, list, list.children[index] ?? null);
                });
                groups.slice(1).forEach(item => item.remove());
                pairGroups.set(group, { key, kind, request, action, count });
                refreshGroup(group, renderPairGroup);
            }
            run = [];
        }

        // Walk backwards so each action can claim only its immediately preceding decisions.
        for (let index = rows.length - 1; index >= 0; index -= 1) {
            const row = rows[index];
            const group = pairGroups.get(row);
            const pair = pairs.get(row);
            let unit;
            if (group) {
                unit = { ...group, group: row, items: pairItems(row) };
            } else if (pair?.requests.every((request, offset) => rows[index - pair.requests.length + offset] === request)) {
                unit = { ...pair, count: 1, items: [...pair.requests, row] };
                index -= pair.requests.length;
            }
            if (!unit || (run.length && run[0].key !== unit.key)) flush();
            if (unit) run.unshift(unit);
        }
        flush();
    }

    function linkDependentAction(row, matchesPermission) {
        const shellReads = row.parentElement?.matches('.chat-shell-reads') ? row.parentElement : null;
        const anchor = row.parentElement?.matches('.chat-group-items') ? row.parentElement.parentElement : row;
        const stack = anchor.closest('.chat-summary-stack');
        if (!stack) return false;
        const decisions = [...stack.children].flatMap(item => pairGroups.has(item) ? pairItems(item) : [item])
            .filter(item => item.matches('.chat-request'))
            .map(request => ({ request, cards: permissionCards(request) }))
            .filter(({ cards }) => cards.some(matchesPermission));
        const requests = decisions.map(({ request }) => request);
        if (!requests.length) return false;

        const after = requests.at(-1);
        const match = pairs.get(row);
        if (row.previousElementSibling === after && match?.requests.length === requests.length
            && requests.every((request, index) => request === match.requests[index])) return true;

        const target = stack.closest('.chat-log') ?? log;
        track(stack, target);
        const stick = nearBottom(target);
        const reopened = new Set();
        if (row.previousElementSibling !== after) {
            for (const group of new Set([anchor, after].map(item => item.closest('.chat-pair-group')).filter(Boolean))) {
                const items = pairItems(group);
                if (group.open) items.forEach(item => reopened.add(item));
                group.replaceWith(...items);
            }
            moveSummary(row, after.parentElement, after.nextElementSibling);
            if (shellReads && !shellReads.childElementCount) shellReads.remove();
            if (anchor !== row) {
                updateRemainingToolGroup(anchor);
            }
        }
        row.classList.add('chat-dependent-action');
        delete row.dataset.group;

        // A permission row shared by multiple calls cannot belong to one whole pair.
        if (decisions.every(({ cards }) => cards.every(matchesPermission))) {
            const { title, toolName } = records.get(row);
            const requestTitle = request => request.dataset.groupTitle ?? records.get(request).title;
            const requestIcon = after.dataset.icon;
            const useActionTint = (requestIcon === 'fileEdit' && toolName === 'apply_patch')
                || (requestIcon === 'fileTree' && row.dataset.icon === 'search')
                || (requestIcon === 'shell' && row.dataset.kind === 'shell');
            const kind = useActionTint ? row.dataset.kind : after.dataset.kind;
            const key = JSON.stringify([kind, row.dataset.kind, row.dataset.icon, title, rowTone(row),
                requests.map(request => [request.dataset.icon, requestTitle(request), rowTone(request)])]);
            pairs.set(row, {
                key, requests, kind,
                request: { icon: requestIcon, title: after.firstElementChild.querySelector('.chat-tool-title').textContent },
                action: { icon: row.dataset.icon, title }
            });
            requests.forEach(request => delete request.dataset.group);
        } else {
            pairs.delete(row);
        }
        groupAdjacentPairs(stack, reopened);
        if (stick) scrollToBottom(target);
        return true;
    }

    const pendingRenders = new Map();
    let renderFrame;

    const batchesMessages = () => !replaying;

    function markReplyEdges(node, marked) {
        const first = node.firstElementChild;
        const last = node.lastElementChild;
        for (let child = first?.matches('.chat-timestamp') ? first.nextElementSibling : first;
            child; child = child.firstElementChild) {
            child.toggleAttribute('data-chat-first-block', marked);
        }
        for (let child = last?.matches('.chat-timestamp') ? last.previousElementSibling : last;
            child; child = child.lastElementChild) {
            child.toggleAttribute('data-chat-last-block', marked);
        }
    }

    function renderReply(node, target) {
        const text = node.dataset.text;
        markdown(node, text, target, { reusePrefix: !replaying && text.length >= 8 * 1024, reply: true });
        node.hidden = ![...node.childNodes].some(child => !child.matches?.('.chat-timestamp'));
    }

    function dropQueuedTranscriptRenders(owner = log) {
        for (const [node, target] of pendingRenders) {
            if (transcriptOwners.get(target) === owner) pendingRenders.delete(node);
        }
        if (!pendingRenders.size && renderFrame !== undefined) {
            cancelAnimationFrame(renderFrame);
            renderFrame = undefined;
        }
    }

    function cancelQueuedRender(node) {
        if (!pendingRenders.delete(node)) return false;
        if (!pendingRenders.size && renderFrame !== undefined) {
            cancelAnimationFrame(renderFrame);
            renderFrame = undefined;
        }
        return true;
    }

    function flushQueuedTranscriptRenders(owner) {
        if (replaying || !pendingRenders.size) return;
        const nodes = [...pendingRenders].filter(([, target]) => !owner || transcriptOwners.get(target) === owner);
        for (const [node] of nodes) pendingRenders.delete(node);
        if (!pendingRenders.size && renderFrame !== undefined) {
            cancelAnimationFrame(renderFrame);
            renderFrame = undefined;
        }
        withTranscriptBatch(() => {
            for (const [node, target] of nodes) {
                if (node.matches('.chat-reasoning')) {
                    if (target.contains(node)) renderReasoning(node, target, true);
                } else if (node.parentElement === target) {
                    renderReply(node, target);
                }
                const agent = transcriptAgents.get(target);
                if (agent) refreshSubagentPreview(agent);
            }
        }, { animate: false });
    }

    function queueTranscriptRender(node, target) {
        pendingRenders.set(node, target);
        renderFrame ??= requestAnimationFrame(() => {
            renderFrame = undefined;
            flushQueuedTranscriptRenders();
        });
    }

    function renderMessageEvent(event, transcript, resumePrompt) {
        const { type, data, timestamp } = event;
        const target = transcript.log;
        switch (type) {
            case 'user.message':
                if (resumePrompt !== undefined && (data.request?.kind === 'resume'
                    || (!data.request && data.content === resumePrompt && !data.attachments?.length))) {
                    appendResumed(data.content, timestamp, target);
                } else {
                    userMessage(event, transcript);
                }
                break;
            case 'assistant.message_delta': {
                const node = assistantMessage(data, transcript);
                node.dataset.text += data.delta;
                stampMessage(node, timestamp, { once: true });
                if (batchesMessages(target)) {
                    queueTranscriptRender(node, target);
                } else {
                    renderReply(node, target);
                }
                break;
            }
            case 'assistant.message':
                if (data.reasoningText) {
                    const block = reasoningBlock(`message:${data.messageId}`, data.apiCallId, transcript);
                    updateReasoning(block, data.reasoningText, target);
                    stampSummary(block, timestamp);
                }
                if (data.content) {
                    const node = assistantMessage(data, transcript);
                    if (batchesMessages(target)) cancelQueuedRender(node);
                    node.dataset.text = data.content;
                    stampMessage(node, timestamp);
                    renderReply(node, target);
                } else if (batchesMessages(target)) {
                    const node = transcript.replies.get(data.messageId);
                    if (cancelQueuedRender(node)) renderReply(node, target);
                }
                break;
            case 'assistant.reasoning_delta':
            case 'assistant.reasoning': {
                const block = reasoningBlock(data.reasoningId, data.apiCallId, transcript);
                const streaming = type === 'assistant.reasoning_delta';
                updateReasoning(block, streaming ? block.dataset.text + data.delta : data.content, target, streaming);
                if (type === 'assistant.reasoning') stampSummary(block, timestamp);
                break;
            }
            default:
                return false;
        }
        return true;
    }

    return { append, markdown, nearBottom, scrollToBottom, preserveScrollAnchor, keepBottomPinned, duringReplay, isReplaying: () => replaying, createTranscript,
        withMotion, createEventQueue, appendMessageAttachments, appendResumed, showProgress, clearProgress, stampMessage, renderTurnDiff,
        attachTicketPreview, syncDelegation, suspendDelegation, resetDelegation,
        hideSubagentPreview: subagentPreview?.hide, placeSubagentPreview: subagentPreview?.place,
        dropQueuedTranscriptRenders, flushQueuedTranscriptRenders };
}
