import { renderMarkdown } from './markdown.mjs';
import { evidenceInputs } from './context.mjs';
import { attachTip } from './tooltip.mjs';
import { pickaxe } from './graph.mjs';
import { installDiffPreview, renderFileChanges } from './preview.mjs';

const $ = selector => document.querySelector(selector);
const maxFiles = 10;
const maxFileBytes = 10 * 1024 * 1024;
const maxTotalBytes = 18 * 1024 * 1024;

export function toolGroupTitle(title, count) {
    if (count < 2) {
        return title;
    }
    if (title === 'skill') {
        return 'Skills';
    }
    return title
        .replace(/\b(file|path|command|URL|question|plan|skill|document|folder|tool|ticket|issue|request|test|image|agent|message|change|resource|link|session)$/i, '$1s')
        .replace(/\b(memory|directory|query)$/i, noun => `${noun.slice(0, -1)}ies`);
}

export function canEditLiveChat(work, step) {
    return Boolean(work && !work.closed && work.sessionId && step
        && work.currentStepId === step.id
        && ['sending', 'awaiting-confirmation', 'delivery-uncertain'].includes(work.status));
}

export function canStartChat(work, step, workflow) {
    if (!work || work.closed || !step) {
        return false;
    }
    return work.status === 'ready' ? work.currentStepId === step.id
        : work.status === 'choosing' && workflow.edges.some(edge => edge.from === work.currentStepId && edge.to === step.id);
}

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

function toolPreview(text) {
    const node = element('code', text, 'chat-tool-summary');
    node.title = text;
    return node;
}

function button(text, className, onClick) {
    const node = element('button', text, className);
    node.type = 'button';
    node.onclick = onClick;
    return node;
}

function duration(ms) {
    const seconds = Math.max(0, Math.round(ms / 1000));
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function readFile(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });
}

const standardEffort = { value: '', label: 'Standard effort', iconPath: 'M2.5 11.5a5.5 5.5 0 1 1 11 0M8 11.5V8' };
const effortChoices = [
    standardEffort,
    { value: 'high', label: 'High effort', iconPath: 'M9 2l-5.5 7h4l-.5 5 5.5-7h-4z' },
    { value: 'max', label: 'Max effort', filled: true, iconPath: 'M6.8 1c2.8 1.8 4 3.8 3.5 6.1-.2 1 .2 1.6.9 1.5.8-.1 1.1-.9.8-1.8-.2-.7-.1-1.5.4-2.1-.1 1.1.5 1.9.9 2.8 1.7 3.5-.2 6.8-3.5 7.5 1.2-1.5.7-2.8-.6-3.9-1-.9-1.4-1.8-1.1-3-1.9 1.8-3.2 4.4-1.2 6.9C3.9 14.5 2 12.5 2 10c0-2 1.1-3.4 2.8-5.1C6 3.7 6.9 2.4 6.8 1z' }
];
const previousEffortLabels = { low: 'Low effort', medium: 'Medium effort', xhigh: 'Extra high effort' };
const tokenCount = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const exactCount = new Intl.NumberFormat();
const creditCount = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat(undefined, { style: 'percent' });
const detailPercent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const resetDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const resetTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const quotaAmount = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

function quotaUsed(usedPercent) {
    return usedPercent > 0 && usedPercent < 1 ? `<${percent.format(0.01)}` : percent.format(usedPercent / 100);
}

const toolKinds = [
    ['ask', /^(ask_user|exit_plan_mode)$/],
    ['agent', /^(skill|task|read_agent|write_agent|list_agents)$/],
    ['edit', /^(edit|create|write|apply_patch|str_replace_editor)$/],
    ['shell', /(bash|powershell|shell)$/],
    ['read', /^(view|read|glob|grep|rg|ls|lsp|web_fetch|web_search|fetch)/]
];

// Groups tools into muted colour families so compact rows are easy to tell apart.
function toolKind(toolName = '') {
    return toolKinds.find(([, pattern]) => pattern.test(toolName))?.[0] ?? 'other';
}

const summaryIconPaths = {
    thinking: 'M7 3a2 2 0 0 0-3.5 1.3A2.5 2.5 0 0 0 2 8.5 2.5 2.5 0 0 0 4 13a2 2 0 0 0 3 0V3m2 0a2 2 0 0 1 3.5 1.3A2.5 2.5 0 0 1 14 8.5a2.5 2.5 0 0 1-2 4.5 2 2 0 0 1-3 0V3M4 5l3 2m5-2L9 7M4 10l3-1m5 1L9 9',
    read: 'M4 1.5h5L12 5v9.5H4zM9 1.5V5h3M6 8h4m-4 3h4',
    search: 'M10.5 6a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0m-1.3 3.2L14 14',
    files: 'M1.5 4h5l1.5 2h6.5v7.5h-13zM1.5 4V2.5h5L8 4h5',
    edit: 'M2 10.5 10.5 2l3.5 3.5L5.5 14H2zM8.5 4l3.5 3.5',
    shell: 'M1.5 2.5h13v11h-13zM4 6l2 2-2 2m4 0h4',
    skill: 'M8 3v11M8 3C5 1.5 3 2 1.5 2.5v10C4 12 6 12.5 8 14m0-11c3-1.5 5-1 6.5-.5v10C12 12 10 12.5 8 14',
    agent: 'M5.5 1.5h5v4h-5zM1.5 10.5h4v4h-4zm9 0h4v4h-4zM8 5.5v2.5M3.5 10.5V8h9v2.5',
    ask: 'M1.5 2.5h13v9h-8l-4 3v-3h-1zM6 5.5a2 2 0 0 1 4 0c0 1-2 1-2 2.5M8 9h.01',
    plan: 'M5 2.5H2.5v12h11v-12H11M5 1.5h6v3H5zM5 8h6m-6 3h6',
    permission: 'M8 1.5 14 4v4c0 3-3 5-6 6.5C5 13 2 11 2 8V4zM5 8l2 2 4-4',
    fileTree: 'M1.5 2h3.5l1 1.2h4.5V6.5h-9zM3.5 6.5v7M3.5 9.5H7M3.5 13.5H7M7 8h5.5v3H7zM7 12h5.5v3H7z',
    fileEdit: 'M3 1.5h6l3.5 3.5v5M9 1.5V5h3.5M5 8h3M5 10.5h2M8 11l4.2-4.2 2 2-4.2 4.2-2.7.7z',
    globe: 'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM1.5 8h13M8 1.5c1.7 1.8 2.5 4 2.5 6.5S9.7 12.7 8 14.5M8 1.5C6.3 3.3 5.5 5.5 5.5 8S6.3 12.7 8 14.5',
    plug: 'M6 2v3M10 2v3M4.5 5h7v3.5a3.5 3.5 0 0 1-7 0zM8 12v2.5M6 14.5h4',
    bookmark: 'M4 2h8v12l-4-2.7L4 14z',
    other: 'M10 2a4 4 0 0 0-5 5l-3 3a2 2 0 0 0 3 3l3-3a4 4 0 0 0 5-5l-3 3-2-2z'
};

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

function summaryIcon(kind) {
    const icon = element('span', undefined, 'chat-tool-icon');
    icon.dataset.icon = kind;
    icon.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', summaryIconPaths[kind] ?? summaryIconPaths.other);
    svg.append(path);
    icon.append(svg);
    return icon;
}

function toolIconKind(toolName = '') {
    if (toolName === 'skill') {
        return 'skill';
    }
    if (/^(grep|rg|web_search|search)/.test(toolName)) {
        return 'search';
    }
    if (/^(glob|ls)$/.test(toolName)) {
        return 'files';
    }
    return toolKind(toolName);
}

export function createChat({ token, request }) {
    const dialog = $('#chat-dialog');
    const log = $('#chat-log');
    const showDiffPreview = installDiffPreview(dialog, log, patch => request('editor/diff', patch));
    const toolEdits = new WeakMap();
    const input = $('#chat-input');
    const infoButton = $('#chat-info-button');
    const infoPopover = $('#chat-info');
    const mcpDetails = $('#chat-info-mcp');
    const mcpStatus = $('#chat-info-mcp-status');
    const mcpServers = $('#chat-info-mcp-servers');
    const mcpRefresh = $('#chat-info-mcp-refresh');
    const editorDetails = $('#chat-info-editor');
    const editorCode = $('#chat-info-editor-code');
    const editorStatus = $('#chat-info-editor-status');
    const editorPair = $('#chat-info-editor-pair');
    const editorDisconnect = $('#chat-info-editor-disconnect');
    const compactButton = $('#chat-info-compact');
    const sendButton = $('#chat-send');
    const chatHeader = dialog.querySelector('.chat-header');
    $('#chat-status').after(pickaxe());
    const pickers = {
        agent: $('#chat-agent'), mode: $('#chat-mode'), permissionMode: $('#chat-permissions'),
        model: $('#chat-model'), effort: $('#chat-effort')
    };
    const unavailableEffort = pickers.effort.options[0];
    let catalog;
    let context;
    let source;
    let attachments = [];
    let settings = { agent: null, mode: 'interactive', permissionMode: 'manual', model: null, effort: null };
    let view;
    let info;
    let finish = null;
    let evidence = evidenceInputs();
    let submitting = false;

    function isReadOnly() {
        return !context || context.readOnly || view?.status === 'released';
    }

    function allowInteraction() {
        if (!isReadOnly()) {
            return true;
        }
        showError('This chat is read-only. Open the active workflow step to interact.');
        return false;
    }

    function syncInteractionControls() {
        const readOnly = isReadOnly();
        dialog.dataset.readOnly = String(readOnly);
        $('#chat-read-only').hidden = !readOnly;
        input.readOnly = readOnly;
        sendButton.disabled = readOnly || submitting || Boolean(info?.compacting);
        $('#chat-attach').disabled = readOnly;
        $('#chat-files').disabled = readOnly;
        $('#chat-session-change').disabled = readOnly;
        for (const [key, picker] of Object.entries(pickers)) {
            picker.disabled = readOnly || (key === 'effort'
                && !(catalog?.models.find(model => model.id === settings.model)?.efforts ?? []).length);
        }
        if (readOnly) {
            if (pickerMenu.matches(':popover-open')) {
                pickerMenu.hidePopover();
            }
            for (const control of log.querySelectorAll('.chat-card button, .chat-card textarea')) {
                control.disabled = true;
            }
        }
        $('#chat-stop').hidden = readOnly || !(context?.sessionId && view?.status === 'busy');
        syncSessionInfoControls();
    }

    function renderFinish() {
        const section = $('#chat-finish');
        section.hidden = isReadOnly() || !finish || !context?.sessionId;
        if (section.hidden) {
            return;
        }
        const interrupted = finish.status !== 'awaiting-confirmation';
        section.dataset.state = view.pending.size ? 'waiting' : view.status;
        $('#chat-finish-hint').textContent = interrupted
            ? 'Delivery may have been interrupted. Check the chat, note what you verified under More, then complete the step or allow a retry.'
            : `When the agent has finished, complete this step${finish.choosesPath ? ', then pick the next path in the chart' : ''}.`;
        $('#chat-finish-retry').hidden = !interrupted;
    }

    function resetFinish() {
        $('#chat-finish-notes').value = '';
        evidence = evidenceInputs();
        $('#chat-finish-evidence').replaceChildren(evidence.element);
        $('#chat-finish-details').hidden = true;
        $('#chat-finish-more').setAttribute('aria-expanded', 'false');
        $('#chat-finish-complete').disabled = false;
    }

    function resetView() {
        $('#diff-preview:popover-open')?.hidePopover();
        view = { messages: new Map(), reasoning: new Map(), tools: new Map(), cards: new Map(), inputTools: new Map(), subagents: new Map(), pending: new Set(), status: 'idle', timer: null, stepTitle: null };
        log.replaceChildren();
        $('#chat-subagents ul').replaceChildren();
        $('#chat-subagents').hidden = true;
        $('#chat-intent').hidden = true;
    }

    function showError(message) {
        $('#chat-error').hidden = !message;
        $('#chat-error').textContent = message ?? '';
    }

    function setStatus(status) {
        view.status = status;
        if (status === 'released') {
            context.readOnly = true;
        }
        const waiting = view.pending.size > 0;
        const label = !context?.sessionId ? 'Not started' : waiting ? 'Needs your input' : status === 'busy' ? 'Working' : status === 'released' ? 'Closed' : 'Idle';
        const pill = $('#chat-status');
        pill.textContent = label;
        pill.dataset.state = waiting ? 'waiting' : status;
        chatHeader.dataset.state = !context?.sessionId ? 'next' : waiting ? 'waiting' : status === 'released' ? 'offline' : status;
        syncInteractionControls();
        if (status !== 'busy') {
            $('#chat-intent').hidden = true;
        }
        if (finish) {
            renderFinish();
        }
    }

    function setSendAction(skillName) {
        const label = $('#chat-send-label');
        label.textContent = skillName ?? '';
        label.hidden = !skillName;
        const startLabel = skillName ? `Start ${skillName}` : null;
        sendButton.setAttribute('aria-label', startLabel ?? 'Send message');
        sendButton.title = startLabel ?? 'Send message (Enter)';
    }

    function syncSessionInfoControls() {
        infoButton.hidden = !context?.sessionId;
        compactButton.disabled = isReadOnly() || !info?.data?.context?.messages || info.compacting || sendButton.disabled
            || view.status !== 'idle' || view.pending.size > 0;
        compactButton.textContent = info?.compacting ? 'Compacting\u2026' : 'Compact Conversation';
    }

    function renderAccountInfo(account) {
        const quota = account?.quota;
        $('#chat-info-account').hidden = !account?.plan && !quota;
        $('#chat-info-plan').textContent = account?.plan ?? 'Copilot';
        $('#chat-info-quota').hidden = !quota;
        if (!quota) {
            return;
        }
        const unit = quota.unit === 'credits' ? 'Credits' : 'Premium requests';
        $('#chat-info-quota-label').textContent = unit;
        const reset = quota.resetAt ? new Date(quota.resetAt) : null;
        $('#chat-info-reset').textContent = reset ? `Resets ${resetDay.format(reset)} at ${resetTime.format(reset)}` : '';
        const [amount, suffix] = $('#chat-info-quota-used').children;
        const absolute = !quota.unlimited && quota.used !== null && quota.entitlement
            ? `${quotaAmount.format(quota.used)} / ${quotaAmount.format(quota.entitlement)}` : '';
        const share = quota.unlimited ? 'Unlimited' : quota.usedPercent === null ? '\u2014' : quotaUsed(quota.usedPercent);
        amount.replaceChildren(Object.assign(document.createElement('span'), { className: 'chat-info-share', textContent: share }));
        if (absolute) {
            amount.append(Object.assign(document.createElement('span'), { className: 'chat-info-absolute', textContent: absolute }));
        }
        suffix.textContent = quota.unlimited ? '' : 'used';
        const usedLine = $('#chat-info-quota-used');
        usedLine.toggleAttribute('data-absolute', Boolean(absolute));
        usedLine.tabIndex = absolute ? 0 : -1;
        usedLine.setAttribute('aria-label', quota.unlimited ? 'Unlimited' : `${share}${absolute ? ` (${absolute})` : ''} used`);
        const fill = quota.unlimited || quota.usedPercent === null ? 0 : quota.usedPercent;
        $('#chat-info-quota-fill').style.width = `${fill}%`;
        $('#chat-info-quota-fill').parentElement.hidden = quota.unlimited || quota.usedPercent === null;
    }

    function renderSessionInfo() {
        const { context: usage, cost, account, errors } = info.data ?? {};
        renderAccountInfo(account);
        const usedShare = usage ? usage.used / usage.limit : 0;
        const fill = Math.min(1, usedShare);
        const reserve = usage ? Math.min(1 - fill, usage.reserve / usage.limit) : 0;
        const usageLabel = usage ? percent.format(usedShare) : '';
        infoButton.setAttribute('aria-label', usage ? `Session info: ${usageLabel} context used` : 'Session info');
        $('#chat-info-ring').setAttribute('stroke-dasharray', `${fill * 100} 100`);
        $('#chat-info-percent').textContent = usageLabel || '\u2014';
        const credits = cost?.credits > 0 && cost.credits < 0.1 ? `<${creditCount.format(0.1)}` : creditCount.format(cost?.credits ?? 0);
        $('#chat-info-cost').textContent = cost
            ? `${credits} credits${cost.partial ? ' (partial)' : ''}`
            : info.data ? 'Unavailable' : 'Loading\u2026';
        const tokens = $('#chat-info-tokens');
        tokens.textContent = usage ? `${tokenCount.format(usage.used)} / ${tokenCount.format(usage.limit)} tokens`
            : info.data ? 'Context usage unavailable' : 'Loading context usage\u2026';
        tokens.title = usage ? `${exactCount.format(usage.used)} / ${exactCount.format(usage.limit)} tokens` : '';
        $('#chat-info-window-percent').textContent = usageLabel;
        $('#chat-info-breakdown').hidden = !usage;
        $('#chat-info-used').style.width = `${fill * 100}%`;
        $('#chat-info-reserved').style.width = `${reserve * 100}%`;
        $('#chat-info-legend').hidden = !usage?.reserve;
        if (usage) {
            for (const [id, count] of [['system', usage.systemPrompt], ['instructions', usage.customInstructions],
                ['tools', usage.toolDefinitions], ['messages', usage.messages]]) {
                const row = $(`#chat-info-${id}`);
                row.textContent = detailPercent.format(count / usage.limit);
                row.title = `${exactCount.format(count)} tokens`;
            }
        }
        $('#chat-info-error').textContent = errors?.join(' ') ?? '';
        syncSessionInfoControls();
    }

    function canRefreshInfo(current) {
        return current && current === info && dialog.open && context?.sessionId && view.status !== 'released';
    }

    function queueSessionInfo(delay = 300) {
        const current = info;
        if (!canRefreshInfo(current) || (current.timer && delay)) {
            return;
        }
        clearTimeout(current.timer);
        current.timer = setTimeout(async () => {
            current.timer = null;
            if (!canRefreshInfo(current)) {
                return;
            }
            if (current.loading) {
                current.refreshAgain = true;
                return;
            }
            current.loading = true;
            try {
                const data = await request(`agent/info?${new URLSearchParams({ sessionId: context.sessionId })}`);
                if (canRefreshInfo(current)) {
                    current.data = data;
                    renderSessionInfo();
                }
            } catch (error) {
                if (canRefreshInfo(current)) {
                    current.data = { errors: [`Cannot load session info: ${error.message}`] };
                    renderSessionInfo();
                }
            } finally {
                current.loading = false;
                if (current.refreshAgain && canRefreshInfo(current)) {
                    current.refreshAgain = false;
                    queueSessionInfo();
                }
            }
        }, delay);
    }

    function clearSessionInfo() {
        clearTimeout(info?.timer);
        info = {};
        syncInteractionControls();
        if (infoPopover.matches(':popover-open')) {
            infoPopover.hidePopover();
        }
        $('#chat-info-compact-status').textContent = '';
        mcpDetails.open = false;
        mcpServers.replaceChildren();
        mcpStatus.textContent = '';
        mcpRefresh.disabled = false;
        editorDetails.open = false;
        editorCode.value = '';
        editorStatus.textContent = '';
    }

    async function updateEditorPairing(action) {
        if (!dialog.open || !editorDetails.open || editorPair.disabled) return;
        const current = info;
        const payload = action === 'pair' ? { code: editorCode.value } : action === 'disconnect' ? {} : undefined;
        editorCode.value = '';
        editorPair.disabled = editorDisconnect.disabled = true;
        try {
            const { paired } = await request(`editor/${action}`, payload);
            if (current === info) editorStatus.textContent = paired ? 'Paired with VS Code.' : 'Not paired.';
        } catch (error) {
            if (current === info) editorStatus.textContent = error.message;
        } finally {
            editorPair.disabled = editorDisconnect.disabled = false;
        }
    }

    editorDetails.addEventListener('toggle', () => void updateEditorPairing('status'));
    editorPair.onclick = () => void updateEditorPairing('pair');
    editorDisconnect.onclick = () => void updateEditorPairing('disconnect');
    editorCode.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            void updateEditorPairing('pair');
        }
    });
    async function refreshMcpInfo() {
        const current = info;
        if (!canRefreshInfo(current) || !mcpDetails.open || mcpRefresh.disabled) return;
        mcpRefresh.disabled = true;
        mcpStatus.textContent = 'Loading MCP status\u2026';
        mcpServers.replaceChildren();
        try {
            const { servers } = await request(`agent/mcp?${new URLSearchParams({ sessionId: context.sessionId })}`);
            if (!canRefreshInfo(current)) return;
            mcpStatus.textContent = !servers.length
                ? 'No MCP integrations found. Configure a server in Copilot CLI, then start a new session.'
                : servers.some(server => server.tools.length) ? 'Tools listed are offered in this session.'
                    : 'No MCP tools currently reported for this session.';
            for (const { name, status, source, tools } of servers) {
                const row = document.createElement('li');
                const title = document.createElement(tools.length ? 'summary' : 'span');
                title.textContent = `${name} (${[status.replaceAll('-', ' '), source].filter(Boolean).join(', ')})`;
                if (tools.length) {
                    const details = document.createElement('details');
                    const list = document.createElement('ul');
                    for (const tool of tools) {
                        const item = document.createElement('li');
                        item.textContent = tool;
                        list.append(item);
                    }
                    details.append(title, list);
                    row.append(details);
                } else {
                    row.append(title);
                }
                mcpServers.append(row);
            }
        } catch (error) {
            if (canRefreshInfo(current)) mcpStatus.textContent = `Cannot load MCP integrations: ${error.message}`;
        } finally {
            if (current === info) mcpRefresh.disabled = false;
        }
    }

    mcpDetails.addEventListener('toggle', refreshMcpInfo);
    mcpRefresh.onclick = refreshMcpInfo;
    infoPopover.addEventListener('toggle', event => {
        if (event.newState === 'open') {
            queueSessionInfo(0);
            refreshMcpInfo();
        }
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && infoPopover.matches(':popover-open')) {
            event.preventDefault();
            infoPopover.hidePopover();
            infoButton.focus();
        }
    });

    compactButton.onclick = async () => {
        if (!allowInteraction()) {
            return;
        }
        if (compactButton.disabled || !context?.sessionId) {
            return;
        }
        const current = info;
        const status = $('#chat-info-compact-status');
        status.textContent = '';
        current.compacting = true;
        syncInteractionControls();
        try {
            const { tokensRemoved } = await request('agent/compact', { sessionId: context.sessionId });
            if (info === current && dialog.open) {
                status.dataset.error = 'false';
                status.textContent = `Conversation compacted. ${exactCount.format(tokensRemoved)} tokens freed.`;
                queueSessionInfo(0);
            }
        } catch (error) {
            if (info === current && dialog.open) {
                status.dataset.error = 'true';
                status.textContent = error.message;
            }
        } finally {
            if (info === current && dialog.open) {
                current.compacting = false;
                syncInteractionControls();
            }
        }
    };

    function nearBottom() {
        return log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    }

    function stackSummary(row) {
        const before = row.previousElementSibling;
        const after = row.nextElementSibling;
        if (before?.classList.contains('chat-summary-stack')) {
            before.append(row);
            if (after?.classList.contains('chat-summary-stack')) {
                before.append(...after.children);
                after.remove();
            }
        } else if (after?.classList.contains('chat-summary-stack')) {
            after.prepend(row);
        } else {
            const stack = element('div', undefined, 'chat-summary-stack');
            row.replaceWith(stack);
            stack.append(row);
        }
    }

    function append(node) {
        const stick = nearBottom();
        log.append(node);
        if (node.matches('.chat-tool, .chat-reasoning')) {
            stackSummary(node);
        }
        if (stick) {
            log.scrollTop = log.scrollHeight;
        }
        return node;
    }

    function markdown(node, text) {
        const stick = nearBottom();
        node.innerHTML = renderMarkdown(text);
        if (stick) {
            log.scrollTop = log.scrollHeight;
        }
    }

    // Settings pickers -------------------------------------------------------

    function option(value, label) {
        const node = element('option', label);
        node.value = value ?? '';
        return node;
    }

    const svgNamespace = 'http://www.w3.org/2000/svg';

    function effortOption({ value, label, iconPath, filled = false }) {
        const node = option(value, '');
        node.setAttribute('aria-label', label);
        const icon = document.createElementNS(svgNamespace, 'svg');
        icon.setAttribute('class', filled ? 'opt-icon opt-icon-filled' : 'opt-icon');
        icon.setAttribute('viewBox', '0 0 16 16');
        icon.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS(svgNamespace, 'path');
        path.setAttribute('d', iconPath);
        icon.append(path);
        const text = element('span', '', 'opt-text');
        text.append(element('span', label, 'opt-label'));
        node.append(icon, text);
        return node;
    }

    // Secondary pickers show only their icon, so the tooltip carries the current choice.
    function describePicker(select, name) {
        const chosen = select.selectedOptions[0];
        select.title = `${name}: ${chosen?.getAttribute('aria-label')?.split(':')[0] ?? chosen?.textContent ?? ''}`;
    }

    function fillPickers() {
        pickers.agent.replaceChildren(option(null, 'Agent'), ...catalog.agents.map(agent => {
            const node = option(agent.name, agent.displayName);
            node.title = agent.description;
            return node;
        }));
        pickers.model.replaceChildren(option(null, 'Default model'), ...catalog.models.map(model => option(model.id, model.name)));
    }

    function syncEffortPicker() {
        const select = pickers.effort;
        const supported = catalog?.models.find(model => model.id === settings.model)?.efforts ?? [];
        const current = supported.includes(settings.effort) ? settings.effort : '';
        const options = supported.length
            ? effortChoices.filter(({ value }) => !value || supported.includes(value)).map(effortOption)
            : [unavailableEffort];
        if (current && !options.some(option => option.value === current)) {
            // Reflect an existing setting without offering it as a new choice.
            const previous = effortOption({ ...standardEffort, value: current, label: previousEffortLabels[current] ?? current });
            previous.hidden = true;
            previous.disabled = true;
            options.push(previous);
        }
        select.disabled = !supported.length;
        select.replaceChildren(select.querySelector('.select-button'), ...options);
        select.value = current;
        describePicker(select, 'Reasoning effort');
    }

    function syncPickers() {
        pickers.agent.value = settings.agent ?? '';
        pickers.mode.value = settings.mode;
        pickers.permissionMode.value = settings.permissionMode;
        pickers.model.value = settings.model ?? '';
        describePicker(pickers.permissionMode, 'Permissions');
        syncEffortPicker();
        dialog.dataset.mode = settings.mode;
        syncInteractionControls();
        fitToolbar();
    }

    async function changeSetting(key, value) {
        if (!allowInteraction()) {
            return;
        }
        const previous = settings;
        settings = { ...settings, [key]: value || null };
        if (key === 'model') {
            const efforts = catalog.models.find(model => model.id === settings.model)?.efforts ?? [];
            settings.effort = efforts.includes(settings.effort) ? settings.effort : null;
        }
        if (key === 'mode' || key === 'permissionMode') {
            settings[key] = value;
        }
        syncPickers();
        if (!context?.sessionId || context.starting) {
            return;
        }
        try {
            showError(null);
            const changes = key === 'model' ? { model: settings.model, effort: settings.effort } : { [key]: settings[key] };
            const result = await request('agent/settings', { sessionId: context.sessionId, ...changes });
            settings = result.settings;
            syncPickers();
            if (key === 'model') {
                queueSessionInfo();
            }
        } catch (error) {
            settings = previous;
            syncPickers();
            showError(error.message);
        }
    }

    for (const [key, picker] of Object.entries(pickers)) {
        picker.onchange = () => { void changeSetting(key, picker.value); };
    }

    // Combined picker menu ----------------------------------------------------
    // Paired pickers share one menu: the clicked picker's section starts unfolded, its partner folded.

    const pickerMenu = $('#chat-picker-menu');
    const pickerNames = { mode: 'Agent mode', permissionMode: 'Permissions', model: 'Model', effort: 'Reasoning effort' };
    const pickerKeys = new Map(Object.entries(pickers).map(([key, select]) => [select, key]));
    const toolbarOptions = $('.chat-options');
    const pickerGroups = [...toolbarOptions.querySelectorAll('.chat-picker-group')];
    let menuSelect = null;
    let menuClosedAt = 0;

    function optionParts(option) {
        const icon = option.querySelector('.opt-icon')?.cloneNode(true);
        let text = option.querySelector('.opt-text')?.cloneNode(true);
        if (!text) {
            text = element('span', undefined, 'opt-text');
            text.append(element('span', option.textContent.trim(), 'opt-label'));
        }
        return { icon, text };
    }

    function optionLabel(option) {
        const label = option?.querySelector('.opt-label')?.cloneNode(true);
        label?.querySelector('.opt-badge')?.remove();
        return (label?.textContent ?? option?.textContent ?? '').trim();
    }

    function setSectionOpen(section, open) {
        section.dataset.open = String(open);
        section.querySelector('.picker-section-header').setAttribute('aria-expanded', String(open));
        section.querySelector('.picker-section-options').inert = !open;
    }

    function pickerSection(select, open) {
        const key = pickerKeys.get(select);
        const section = element('section', undefined, 'picker-section');
        const header = button(undefined, 'picker-section-header', () => setSectionOpen(section, section.dataset.open !== 'true'));
        const value = element('span', undefined, 'picker-section-value');
        const chosen = select.selectedOptions[0];
        const icon = chosen?.querySelector('.opt-icon')?.cloneNode(true);
        value.append(...(icon ? [icon] : []), element('span', optionLabel(chosen)));
        header.append(element('span', undefined, 'picker-section-chevron'), element('span', pickerNames[key], 'picker-section-name'), value);
        const list = element('div', undefined, 'picker-section-options');
        list.setAttribute('role', 'listbox');
        list.setAttribute('aria-label', pickerNames[key]);
        const inner = element('div', undefined, 'picker-section-list');
        for (const option of select.options) {
            if (option.hidden) {
                continue;
            }
            const { icon: optionIcon, text } = optionParts(option);
            const item = button(undefined, 'picker-option', () => {
                pickerMenu.hidePopover();
                if (select.value !== option.value) {
                    select.value = option.value;
                    select.dispatchEvent(new Event('change'));
                }
                select.focus();
            });
            item.setAttribute('role', 'option');
            item.setAttribute('aria-selected', String(option.selected));
            item.disabled = option.disabled || select.disabled;
            item.title = option.title;
            item.append(...(optionIcon ? [optionIcon] : []), text, element('span', undefined, 'picker-option-check'));
            inner.append(item);
        }
        list.append(inner);
        section.append(header, list);
        setSectionOpen(section, open);
        return section;
    }

    function openPickerMenu(select) {
        if (!allowInteraction()) {
            return;
        }
        const group = select.closest('.chat-picker-group');
        if (menuSelect === select && (pickerMenu.matches(':popover-open') || performance.now() - menuClosedAt < 300)) {
            pickerMenu.hidePopover();
            return;
        }
        pickerGroups.forEach(other => { delete other.dataset.menuAnchor; });
        group.dataset.menuAnchor = '';
        menuSelect = select;
        const sections = [...group.querySelectorAll('select')].map(other => pickerSection(other, other === select));
        pickerMenu.replaceChildren(...sections.flatMap((section, index) => index ? [element('hr'), section] : [section]));
        // The popover returns focus to whatever was focused when it opened.
        select.focus({ preventScroll: true });
        pickerMenu.showPopover();
        const open = pickerMenu.querySelector('.picker-section[data-open="true"]');
        (open.querySelector('.picker-option[aria-selected="true"]:enabled') ?? open.querySelector('.picker-option:enabled') ?? open.querySelector('.picker-section-header')).focus();
    }

    // `toggle` events coalesce when light dismiss and reopen happen in one click, so track closing here.
    pickerMenu.addEventListener('beforetoggle', event => {
        if (event.newState === 'closed') {
            menuClosedAt = performance.now();
        }
    });
    pickerMenu.addEventListener('toggle', event => {
        if (event.newState === 'closed') {
            if (pickerMenu.contains(document.activeElement)) {
                menuSelect?.focus();
            }
        }
    });

    pickerMenu.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            pickerMenu.hidePopover();
            return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            return;
        }
        const items = [...pickerMenu.querySelectorAll('button:enabled')].filter(item => !item.closest('[inert]'));
        const index = items.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
            : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
        event.preventDefault();
    });

    for (const select of pickerGroups.flatMap(group => [...group.querySelectorAll('select')])) {
        // Open on click: a popover opened on mousedown is light-dismissed by the same press's pointerup.
        select.addEventListener('mousedown', event => {
            if (event.button === 0) {
                event.preventDefault();
            }
        });
        select.addEventListener('click', event => {
            event.preventDefault();
            if (event.button === 0) {
                openPickerMenu(select);
            }
        });
        select.addEventListener('keydown', event => {
            if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
                event.preventDefault();
                openPickerMenu(select);
            }
        });
    }

    // Narrow toolbars first drop each pair's secondary picker (still reachable in the combined menu), then wrap.
    function toolbarWraps() {
        const visible = [...toolbarOptions.children].filter(child => child.getClientRects().length);
        const firstRow = visible[0]?.getBoundingClientRect().bottom ?? 0;
        return visible.some(child => child.getBoundingClientRect().top >= firstRow);
    }

    function fitToolbar() {
        pickerGroups.forEach(group => { delete group.dataset.compact; });
        for (const group of [...pickerGroups].reverse()) {
            if (!toolbarWraps()) {
                break;
            }
            group.dataset.compact = '';
        }
    }

    let toolbarWidth = 0;
    new ResizeObserver(([entry]) => {
        if (entry.contentRect.width && entry.contentRect.width !== toolbarWidth) {
            toolbarWidth = entry.contentRect.width;
            fitToolbar();
        }
    }).observe($('.chat-toolbar'));

    // Attachments ------------------------------------------------------------

    function renderAttachments() {
        const list = $('#chat-attachments');
        list.replaceChildren(...attachments.map((item, index) => {
            const chip = element('li', undefined, 'chat-chip');
            if (item.mimeType.startsWith('image/')) {
                const preview = element('img');
                preview.src = `data:${item.mimeType};base64,${item.data}`;
                preview.alt = '';
                chip.append(preview);
            }
            chip.append(element('span', item.name));
            chip.append(button('\u00d7', 'chat-chip-remove', () => {
                attachments.splice(index, 1);
                renderAttachments();
            }));
            chip.lastChild.setAttribute('aria-label', `Remove ${item.name}`);
            return chip;
        }));
        list.hidden = attachments.length === 0;
    }

    async function addFiles(files) {
        if (!allowInteraction()) {
            return;
        }
        showError(null);
        for (const file of files) {
            const total = attachments.reduce((sum, item) => sum + item.size, 0);
            if (attachments.length >= maxFiles) {
                showError(`Attach at most ${maxFiles} files.`);
                break;
            }
            if (file.size > maxFileBytes || total + file.size > maxTotalBytes) {
                showError(`"${file.name}" is too large (10 MB per file, 18 MB in total).`);
                continue;
            }
            const name = file.name && file.name !== 'image.png' ? file.name
                : `pasted-${new Date().toISOString().replace(/[:.]/g, '-')}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
            const data = await readFile(file);
            if (!allowInteraction()) {
                return;
            }
            attachments.push({ name, mimeType: file.type || 'application/octet-stream', size: file.size, data });
        }
        renderAttachments();
    }

    $('#chat-attach').onclick = () => {
        if (allowInteraction()) {
            $('#chat-files').click();
        }
    };
    $('#chat-files').onchange = async event => {
        await addFiles([...event.target.files]);
        event.target.value = '';
    };
    input.addEventListener('paste', event => {
        const files = [...event.clipboardData.files];
        if (files.length) {
            event.preventDefault();
            void addFiles(files);
        }
    });
    let dragDepth = 0;
    dialog.addEventListener('dragenter', event => {
        if (!isReadOnly() && event.dataTransfer?.types.includes('Files')) {
            dragDepth += 1;
            dialog.classList.add('dragging');
        }
    });
    dialog.addEventListener('dragleave', () => {
        dragDepth = Math.max(0, dragDepth - 1);
        dialog.classList.toggle('dragging', dragDepth > 0);
    });
    dialog.addEventListener('dragover', event => {
        if (event.dataTransfer?.types.includes('Files')) {
            event.preventDefault();
        }
    });
    dialog.addEventListener('drop', event => {
        event.preventDefault();
        dragDepth = 0;
        dialog.classList.remove('dragging');
        void addFiles([...event.dataTransfer.files]);
    });

    // Transcript -------------------------------------------------------------

    const noteMarker = '\n\nMessage from the user for this step:\n\n';

    function appendPreviousStepDivider(title) {
        append(element('div', `Previous step: ${title}`, 'chat-step-divider'));
    }

    function userMessage(data) {
        const [, stepTitle, skill] = /^The user clicked "([^"\n]+)" in (?:[^\n,]+ )?Workbench, which invoked(?: the "([^"\n]+)" skill)?/.exec(data.content) ?? [];
        if (stepTitle) {
            if (view.stepTitle) {
                appendPreviousStepDivider(view.stepTitle);
            }
            view.stepTitle = stepTitle;
        }
        const bubble = element('div', undefined, 'chat-message user');
        if (stepTitle && (skill || data.content.length > 500)) {
            const noteStart = data.content.indexOf(noteMarker);
            const request = noteStart === -1 ? data.content : data.content.slice(0, noteStart);
            const note = noteStart === -1 ? '' : data.content.slice(noteStart + noteMarker.length).trim();
            const skillBubble = element('div', undefined, 'chat-message user chat-skill-bubble');
            const details = element('details', undefined, 'chat-skill-request');
            const summary = element('summary');
            summary.append(element('span', 'Skill request', 'chat-tool-title'),
                toolPreview(skill ? `${stepTitle} \u00b7 /${skill}` : stepTitle));
            details.append(summary, element('pre', request));
            skillBubble.append(details);
            append(skillBubble);
            if (note) {
                bubble.append(element('p', note));
            }
        } else {
            bubble.append(element('p', data.content));
        }
        if (data.attachments?.length) {
            const list = element('ul', undefined, 'chat-attachments sent');
            list.append(...data.attachments.map(name => element('li', name, 'chat-chip')));
            bubble.append(list);
        }
        if (bubble.childElementCount) {
            append(bubble);
        }
    }

    function assistantMessage(messageId) {
        let node = view.messages.get(messageId);
        if (!node) {
            node = append(element('div', undefined, 'chat-message assistant markdown-body'));
            node.dataset.text = '';
            view.messages.set(messageId, node);
        }
        return node;
    }

    function reasoningBlock(reasoningId, agentId, apiCallId) {
        const key = JSON.stringify([agentId, reasoningId]);
        const callKey = apiCallId ? JSON.stringify([agentId, 'api-call', apiCallId]) : null;
        const streamed = view.reasoning.get(key);
        const archived = callKey && view.reasoning.get(callKey);
        let block = streamed || archived;
        if (streamed && archived && streamed !== archived) {
            streamed.open ||= archived.open;
            const stack = archived.parentElement;
            archived.remove();
            if (!stack.childElementCount) {
                stack.remove();
            }
            for (const [alias, node] of view.reasoning) {
                if (node === archived) {
                    view.reasoning.set(alias, streamed);
                }
            }
        }
        if (!block) {
            block = append(element('details', undefined, 'chat-reasoning'));
            const agentName = agentId && (view.subagents.get(agentId)?.displayName || 'Subagent');
            const summary = element('summary');
            summary.append(summaryIcon('thinking'),
                element('span', agentName ? `Thinking \u00b7 ${agentName}` : 'Thinking', 'chat-tool-title'));
            block.append(summary, element('div', undefined, 'markdown-body chat-summary-detail'));
            block.dataset.text = '';
        }
        view.reasoning.set(key, block);
        if (callKey) {
            view.reasoning.set(callKey, block);
        }
        return block;
    }

    function toolRow(data) {
        const row = element('details', undefined, 'chat-tool running');
        row.dataset.kind = toolKind(data.toolName);
        row.dataset.icon = toolIconKind(data.toolName);
        if (data.toolName === 'ask_user') {
            row.dataset.inputTool = '';
        }
        const summary = element('summary');
        summary.append(summaryIcon(row.dataset.icon), element('span', data.title, 'chat-tool-title'));
        if (data.summary) {
            summary.append(toolPreview(data.summary));
        }
        row.append(summary, element('pre', 'Running\u2026', 'chat-tool-result chat-summary-detail'));
        view.tools.set(data.toolCallId, row);
        append(row);
        if (data.toolName === 'ask_user') {
            for (const [requestId, toolCallId] of view.inputTools) {
                if (toolCallId === data.toolCallId) {
                    mergeInputTool(requestId);
                    break;
                }
            }
        }
    }

    function mergeInputTool(requestId) {
        const toolCallId = view.inputTools.get(requestId);
        const row = view.tools.get(toolCallId);
        if (!row?.hasAttribute('data-input-tool') || view.cards.get(requestId)?.request.kind !== 'input') {
            return;
        }
        const stack = row.parentElement;
        row.remove();
        if (!stack.childElementCount) {
            stack.remove();
        }
        view.tools.delete(toolCallId);
    }

    function completeTool(data) {
        const row = view.tools.get(data.toolCallId);
        if (!row) {
            return;
        }
        row.classList.remove('running');
        row.classList.add(data.success ? 'succeeded' : 'failed');
        const output = row.lastElementChild;
        if (data.modifiedFiles?.length) {
            const summary = row.firstElementChild;
            const edit = { files: data.modifiedFiles, ...data.diffStats };
            toolEdits.set(row, edit);
            renderFileSummaries(summary, [edit]);
            const changes = element('div', undefined, 'chat-file-changes chat-summary-detail');
            changes.append(renderFileChanges(edit));
            output.replaceWith(changes);
            renderDiffButton(summary, edit.patches ? [edit] : []);
        } else {
            output.textContent = data.error ?? (data.result || '(no output)');
        }
        if (!row.hasAttribute('data-input-tool')) {
            groupRow(row);
        }
    }

    function renderFileSummaries(summary, edits) {
        let list = summary.querySelector(':scope > .chat-tool-summary');
        if (!list) {
            list = element('span', undefined, 'chat-tool-summary');
            summary.append(list);
        }
        list.classList.add('chat-modified-files');
        const files = new Map();
        for (const edit of edits) {
            for (const patch of edit.patches ?? edit.files.map(name => ({ name }))) {
                if (!files.has(patch.name)) {
                    files.set(patch.name, []);
                }
                if (patch.added !== undefined && patch.removed !== undefined) {
                    files.get(patch.name).push({ ...patch, patches: [patch] });
                }
            }
        }
        list.replaceChildren();
        list.title = [...files.keys()].join('\n');
        for (const [name, changes] of files) {
            const file = element('span', undefined, 'chat-file-summary');
            const label = element('span', name, 'chat-file-name');
            label.title = name;
            file.append(label);
            if (files.size > 1) {
                renderDiffButton(file, changes, name);
            }
            list.append(file);
        }
    }

    function renderDiffButton(summary, edits, filename) {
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
        button.title = filename ? `Preview ${filename} changes` : 'Preview total changes';
        button.setAttribute('aria-label', `${filename ? `${filename}: ` : ''}${added} added, ${removed} removed`);
        button.replaceChildren(element('span', `+${added}`, 'diff-added'), element('span', `\u2212${removed}`, 'diff-removed'));
        button.onclick = event => {
            event.preventDefault();
            showDiffPreview(button, edits);
        };
    }

    // Finished rows with the same title and outcome fold into one row; unfolding lists each original row.
    const rowTone = row => ['succeeded', 'failed', 'neutral'].find(tone => row.classList.contains(tone));
    const shortSummary = text => /^\/\S+$/.test(text) ? text.slice(text.lastIndexOf('/') + 1) : text;

    function groupRow(row) {
        const tone = rowTone(row);
        if (!tone || !row.isConnected) {
            return;
        }
        row.dataset.group = [row.dataset.kind, row.querySelector('.chat-tool-title')?.textContent, tone].join('|');
        let previous = row.previousElementSibling;
        while (previous?.matches('.chat-tool, .chat-reasoning')) {
            if (previous.dataset.group === row.dataset.group && previous !== row) {
                break;
            }
            previous = previous.previousElementSibling;
        }
        if (previous?.dataset.group !== row.dataset.group) {
            return;
        }
        const stick = nearBottom();
        let group = previous;
        if (!group.classList.contains('chat-group')) {
            group = element('details', undefined, `chat-tool chat-group ${tone}${previous.classList.contains('chat-request') ? ' chat-request' : ''}`);
            group.dataset.kind = previous.dataset.kind;
            group.dataset.icon = previous.dataset.icon;
            group.dataset.group = previous.dataset.group;
            const line = element('summary');
            line.append(summaryIcon(group.dataset.icon), element('span', previous.querySelector('.chat-tool-title').textContent, 'chat-tool-title'),
                element('span', undefined, 'chat-group-count'), element('code', undefined, 'chat-tool-summary'));
            previous.replaceWith(group);
            group.append(line, element('div', undefined, 'chat-group-items'));
            group.lastChild.append(previous);
        }
        group.lastChild.append(row);
        const items = [...group.lastChild.children];
        group.querySelector(':scope > summary .chat-tool-title').textContent = toolGroupTitle(items[0].querySelector('.chat-tool-title').textContent, items.length);
        group.querySelector('.chat-group-count').textContent = `\u00d7${items.length}`;
        const edits = items.map(item => toolEdits.get(item)).filter(Boolean);
        if (edits.length) {
            renderFileSummaries(group.firstElementChild, edits);
        } else {
            const previews = items
                .map(item => item.querySelector(':scope > summary .chat-tool-summary')?.textContent)
                .filter(Boolean);
            const preview = group.querySelector(':scope > summary > .chat-tool-summary');
            preview.textContent = previews.map(shortSummary).join(' \u00b7 ');
            preview.title = previews.join(' \u00b7 ');
        }
        renderDiffButton(group.firstElementChild, edits.filter(edit => edit.patches));
        const labels = new Set(items.map(item => item.querySelector(':scope > summary .chat-request-outcome')?.textContent));
        group.querySelector(':scope > summary .chat-request-outcome')?.remove();
        if (labels.size === 1 && [...labels][0]) {
            const label = element('span', [...labels][0], 'chat-request-outcome');
            label.title = label.textContent;
            group.querySelector(':scope > summary').append(label);
        }
        if (stick) {
            log.scrollTop = log.scrollHeight;
        }
    }

    function renderSubagent(agent) {
        let row = agent.row;
        if (!row) {
            row = element('li', undefined, 'chat-subagent');
            row.append(element('span', undefined, 'chat-subagent-indicator'), element('span', undefined, 'chat-subagent-name'),
                element('span', undefined, 'chat-subagent-activity'), element('span', undefined, 'chat-subagent-time'));
            agent.row = row;
            $('#chat-subagents ul').append(row);
            $('#chat-subagents').hidden = false;
        }
        row.dataset.state = agent.state;
        row.querySelector('.chat-subagent-name').textContent = agent.displayName;
        row.querySelector('.chat-subagent-name').title = agent.description ?? '';
        row.querySelector('.chat-subagent-activity').textContent = agent.state === 'running'
            ? agent.activity || 'Starting\u2026' : agent.state === 'failed' ? agent.error || 'Failed'
                : agent.state === 'cancelled' ? 'Cancelled' : `Done${agent.toolCalls ? ` \u00b7 ${agent.toolCalls} tool calls` : ''}`;
        row.querySelector('.chat-subagent-time').textContent = agent.durationMs !== null
            ? duration(agent.durationMs) : duration(Date.now() - agent.startedAt);
    }

    function subagentFor(event) {
        const key = event.data?.parentToolCallId ?? event.agentId;
        if (key && view.subagents.has(key)) {
            return view.subagents.get(key);
        }
        const running = [...view.subagents.values()].filter(agent => agent.state === 'running');
        return running.length === 1 ? running[0] : null;
    }

    function tickSubagents() {
        clearInterval(view.timer);
        view.timer = setInterval(() => {
            for (const agent of view.subagents.values()) {
                if (agent.state === 'running') {
                    renderSubagent(agent);
                }
            }
        }, 1000);
    }

    function permissionCard(data) {
        const card = element('div', undefined, 'chat-card permission');
        const heading = element('div', undefined, 'permission-heading');
        heading.append(element('p', 'PERMISSION REQUEST', 'eyebrow'), element('h3', data.title));
        card.append(heading);
        if (data.intention) {
            card.append(element('p', data.intention, 'hint'));
        }
        if (data.warning) {
            card.append(element('p', data.warning, 'chat-warning'));
        }
        const review = data.assisted && {
            requireApproval: 'Assisted review flagged this for your approval',
            excluded: 'Assisted review never auto-approves this kind of request',
            error: 'Assisted review could not evaluate this request'
        }[data.assisted.recommendation];
        if (review) {
            card.append(element('p', data.assisted.reason ? `${review}: ${data.assisted.reason}` : `${review}.`, 'hint permission-review'));
        }
        // The decision buttons sit beside the requested path so the card stays compact.
        const row = element('div', undefined, 'permission-row');
        if (data.detail) {
            row.append(element('pre', data.detail));
        }
        card.append(row);
        const actions = element('div', undefined, 'dialog-actions');
        const answer = decision => respond(card, { kind: 'permission', requestId: data.requestId, decision });
        actions.append(button('Deny', 'quiet', () => answer('reject')));
        if (data.canOfferSessionApproval) {
            actions.append(button('Allow for this session', 'quiet', () => answer('session')));
        }
        actions.append(button('Allow once', 'primary', () => answer('once')));
        row.append(actions);
        return card;
    }

    function inputCard(data) {
        const card = element('div', undefined, 'chat-card question');
        card.append(element('p', 'QUESTION / WAITING FOR ANSWER', 'eyebrow'), element('div', undefined, 'markdown-body'));
        markdown(card.lastChild, data.question);
        const actions = element('div', undefined, 'chat-choices');
        for (const choice of data.choices) {
            actions.append(button(choice, 'quiet', () => respond(card, { kind: 'input', requestId: data.requestId, answer: choice })));
        }
        card.append(actions);
        if (data.allowFreeform) {
            const form = element('form', undefined, 'chat-freeform');
            const field = element('textarea');
            field.rows = 2;
            field.maxLength = 12000;
            field.placeholder = data.choices.length ? 'Or write your own answer\u2026' : 'Your answer\u2026';
            field.setAttribute('aria-label', 'Your answer');
            const submit = element('button', 'Answer', 'primary');
            submit.type = 'submit';
            form.append(field, submit);
            form.onsubmit = event => {
                event.preventDefault();
                if (field.value.trim()) {
                    respond(card, { kind: 'input', requestId: data.requestId, answer: field.value.trim() });
                }
            };
            card.append(form);
        }
        return card;
    }

    function planCard(data) {
        const card = element('div', undefined, 'chat-card plan');
        card.append(element('p', 'PLAN READY', 'eyebrow'), element('div', undefined, 'markdown-body'));
        markdown(card.lastChild, data.summary);
        if (data.plan) {
            const details = element('details', undefined, 'chat-plan');
            details.append(element('summary', 'Full plan'), element('div', undefined, 'markdown-body'));
            markdown(details.lastChild, data.plan);
            card.append(details);
        }
        const feedback = element('textarea');
        feedback.rows = 2;
        feedback.placeholder = 'Feedback for the agent (optional)';
        feedback.setAttribute('aria-label', 'Plan feedback');
        const actions = element('div', undefined, 'dialog-actions');
        actions.append(button('Keep planning', 'quiet', () => respond(card, {
            kind: 'plan', requestId: data.requestId, approved: false, ...(feedback.value.trim() ? { feedback: feedback.value.trim() } : {})
        })));
        for (const action of data.actions.length ? data.actions : [null]) {
            const label = action ? actionLabel(action) : 'Approve plan';
            const node = button(label, action === data.recommendedAction || !action ? 'primary' : 'quiet', () => respond(card, {
                kind: 'plan', requestId: data.requestId, approved: true,
                ...(action ? { selectedAction: action } : {}), ...(feedback.value.trim() ? { feedback: feedback.value.trim() } : {})
            }));
            actions.append(node);
        }
        card.append(feedback, actions);
        return card;
    }

    const firstLine = text => (text ?? '').replace(/[*_`#>]/g, '').trim().split('\n')[0];
    const actionLabel = action => action.replace(/[_-]/g, ' ').replace(/^\w/, letter => letter.toUpperCase());
    const permissionOutcomes = {
        once: { label: 'Allowed once', tone: 'succeeded' },
        session: { label: 'Allowed for this session', tone: 'succeeded' },
        reject: { label: 'Denied', tone: 'failed' }
    };

    function permissionOutcome(result) {
        return !result ? null : result === 'approve-for-session' ? permissionOutcomes.session
            : result.startsWith('approve') ? { label: 'Allowed', tone: 'succeeded' } : permissionOutcomes.reject;
    }

    function answerOutcome(answer) {
        return answer.kind === 'permission' ? permissionOutcomes[answer.decision]
            : answer.kind === 'input' ? { label: answer.answer, answer: answer.answer, tone: 'succeeded' }
                : answer.approved ? { label: answer.selectedAction ? actionLabel(answer.selectedAction) : 'Approved', tone: 'succeeded' }
                    : { label: 'Sent back for more planning', tone: 'neutral' };
    }

    // Once decided, a request card folds into a tool-style row; expanding it shows the original request.
    function compactCard(card, outcome) {
        const { kind, data } = card.request;
        const [title, summary] = kind === 'permission' ? [data.title, firstLine(data.detail) || data.intention]
            : kind === 'input' ? ['Question', firstLine(data.question)] : ['Plan', firstLine(data.summary)];
        const row = element('details', undefined, `chat-tool chat-request ${outcome?.tone ?? 'neutral'}`);
        row.dataset.kind = kind === 'permission' ? 'permission' : 'ask';
        row.dataset.icon = kind === 'plan' ? 'plan'
            : kind === 'permission' ? permissionIconKind(data.kind) : row.dataset.kind;
        const line = element('summary');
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
        card.querySelector('.permission-row:empty')?.remove();
        if (kind === 'input') {
            card.querySelector('.eyebrow').textContent = 'QUESTION';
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
            if (outcome) {
                const answer = element('p');
                answer.append(element('strong', 'Answer:'), ' ', element('span', outcome.answer, 'chat-question-answer'));
                body.append(answer);
            }
        }
        card.classList.add('chat-summary-detail');
        card.replaceWith(row);
        row.append(line, card);
        stackSummary(row);
        if (kind !== 'input') {
            groupRow(row);
        }
    }

    function resolveCard(requestId, outcome) {
        view.pending.delete(requestId);
        const card = view.cards.get(requestId);
        if (card && !card.classList.contains('resolved')) {
            card.classList.add('resolved');
            compactCard(card, outcome);
        }
        setStatus(view.status);
    }

    async function respond(card, answer) {
        if (!allowInteraction()) {
            return;
        }
        card.querySelectorAll('button, textarea').forEach(control => { control.disabled = true; });
        try {
            showError(null);
            await request('agent/respond', { sessionId: context.sessionId, ...answer });
            resolveCard(answer.requestId, answerOutcome(answer));
        } catch (error) {
            card.querySelectorAll('button, textarea').forEach(control => { control.disabled = isReadOnly(); });
            showError(error.message);
        }
    }

    function addCard(kind, data) {
        if (view.cards.has(data.requestId)) {
            return;
        }
        const card = kind === 'permission' ? permissionCard(data) : kind === 'input' ? inputCard(data) : planCard(data);
        card.request = { kind, data };
        view.cards.set(data.requestId, card);
        if (kind === 'input') {
            mergeInputTool(data.requestId);
        }
        view.pending.add(data.requestId);
        append(card);
        setStatus(view.status);
    }

    function handle(event, replaying = false) {
        const { data = {} } = event;
        switch (event.type) {
            case 'workbench.snapshot':
                resetView();
                settings = data.settings?.mode ? { ...settings, ...data.settings } : settings;
                syncPickers();
                for (const past of data.events) {
                    handle(past, true);
                }
                for (const card of view.cards.keys()) {
                    if (!data.pending.some(pending => pending.requestId === card)) {
                        resolveCard(card, null);
                    }
                }
                for (const pending of data.pending) {
                    addCard(pending.kind, pending);
                }
                setStatus(data.status);
                log.scrollTop = log.scrollHeight;
                break;
            case 'user.message':
                userMessage(data);
                break;
            case 'assistant.turn_start':
                setStatus('busy');
                break;
            case 'assistant.message_delta': {
                const node = assistantMessage(data.messageId);
                node.dataset.text += data.delta;
                markdown(node, node.dataset.text);
                break;
            }
            case 'assistant.message': {
                if (data.reasoningText) {
                    const block = reasoningBlock(`message:${data.messageId}`, event.agentId, data.apiCallId);
                    block.dataset.text = data.reasoningText;
                    markdown(block.lastChild, data.reasoningText);
                }
                if (data.content) {
                    const node = assistantMessage(data.messageId);
                    node.dataset.text = data.content;
                    markdown(node, data.content);
                }
                break;
            }
            case 'assistant.reasoning_delta': {
                const block = reasoningBlock(data.reasoningId, event.agentId);
                block.dataset.text += data.delta;
                markdown(block.lastChild, block.dataset.text);
                break;
            }
            case 'assistant.reasoning': {
                const block = reasoningBlock(data.reasoningId, event.agentId, data.apiCallId);
                block.dataset.text = data.content;
                markdown(block.lastChild, data.content);
                break;
            }
            case 'assistant.intent':
                if (event.agentId) {
                    const agent = subagentFor(event);
                    if (agent) {
                        agent.activity = data.intent;
                        renderSubagent(agent);
                    }
                } else {
                    $('#chat-intent').textContent = data.intent;
                    $('#chat-intent').hidden = view.status !== 'busy';
                }
                break;
            case 'tool.execution_start': {
                const agent = event.agentId || data.parentToolCallId ? subagentFor(event) : null;
                if (agent) {
                    agent.activity = `${data.title}${data.summary ? `: ${data.summary}` : ''}`;
                    renderSubagent(agent);
                } else if (!event.agentId && !data.parentToolCallId) {
                    toolRow(data);
                }
                break;
            }
            case 'tool.execution_complete':
                completeTool(data);
                break;
            case 'subagent.started': {
                const agent = {
                    displayName: data.displayName || data.name, description: data.description, state: 'running',
                    startedAt: Date.parse(event.timestamp) || Date.now(), durationMs: null, activity: '', toolCalls: 0
                };
                view.subagents.set(data.toolCallId, agent);
                renderSubagent(agent);
                tickSubagents();
                break;
            }
            case 'subagent.completed':
            case 'subagent.failed': {
                const agent = view.subagents.get(data.toolCallId);
                if (agent) {
                    agent.state = event.type === 'subagent.failed' ? 'failed' : data.cancelled ? 'cancelled' : 'done';
                    agent.durationMs = data.durationMs ?? Date.now() - agent.startedAt;
                    agent.error = data.error;
                    renderSubagent(agent);
                }
                break;
            }
            case 'permission.requested':
                if (data.assisted?.recommendation === 'approve') {
                    append(element('p', `Assisted permissions allowed: ${data.title}${data.detail ? ` · ${data.detail}` : ''}`, 'chat-notice chat-assisted'));
                } else {
                    addCard('permission', data);
                }
                break;
            case 'permission.completed':
                resolveCard(data.requestId, permissionOutcome(data.result));
                break;
            case 'user_input.requested':
                view.inputTools.set(data.requestId, data.toolCallId);
                mergeInputTool(data.requestId);
                break;
            case 'workbench.input':
                addCard('input', data);
                break;
            case 'workbench.input_history':
                view.inputTools.set(data.requestId, data.toolCallId);
                addCard('input', data);
                resolveCard(data.requestId, answerOutcome({ kind: 'input', answer: data.answer }));
                break;
            case 'workbench.plan':
                addCard('plan', data);
                break;
            case 'workbench.resolved':
                resolveCard(data.requestId, data.kind ? answerOutcome(data) : null);
                break;
            case 'session.error':
                append(element('p', data.message, 'chat-error'));
                break;
            case 'session.warning':
                append(element('p', data.message, 'chat-notice'));
                break;
            case 'session.model_change':
                settings = { ...settings, model: data.model, effort: data.effort };
                syncPickers();
                break;
            case 'session.mode_changed':
                settings = { ...settings, mode: data.mode };
                syncPickers();
                break;
            case 'session.permissions_changed':
                settings = { ...settings, permissionMode: data.permissionMode };
                syncPickers();
                break;
            case 'subagent.selected':
            case 'subagent.deselected':
                settings = { ...settings, agent: data.agent };
                syncPickers();
                break;
            case 'abort':
                append(element('p', 'Stopped.', 'chat-notice'));
                break;
            case 'session.idle':
                setStatus('idle');
                for (const agent of view.subagents.values()) {
                    if (agent.state === 'running') {
                        agent.state = 'cancelled';
                        agent.durationMs = Date.now() - agent.startedAt;
                        renderSubagent(agent);
                    }
                }
                break;
            case 'workbench.released':
                setStatus('released');
                break;
            case 'workbench.error':
                showError(data.message);
                break;
            default:
                break;
        }
        if (!replaying && ['workbench.snapshot', 'session.usage_info', 'session.compaction_complete', 'session.truncation',
            'session.model_change', 'session.idle'].includes(event.type)) {
            queueSessionInfo();
        }
    }

    function connect(sessionId = context.sessionId, preview = false) {
        source?.close();
        const connection = new EventSource(`/api/agent/events?${new URLSearchParams({ sessionId, token })}`);
        source = connection;
        connection.onmessage = message => {
            if (source !== connection) {
                return;
            }
            const event = JSON.parse(message.data);
            if (!preview) {
                handle(event);
                return;
            }
            if (event.type !== 'workbench.snapshot') {
                return;
            }
            connection.close();
            resetView();
            const currentSettings = settings;
            const readOnly = context.readOnly;
            for (const past of event.data.events) {
                handle(past, true);
            }
            settings = currentSettings;
            context.readOnly = readOnly;
            syncPickers();
            view.pending.clear();
            for (const control of log.querySelectorAll('.chat-card button, .chat-card textarea')) {
                control.disabled = true;
            }
            if (log.children.length) {
                appendPreviousStepDivider(view.stepTitle ?? context.previousStepTitle ?? 'Earlier conversation');
            }
            setStatus('idle');
            log.scrollTop = log.scrollHeight;
        };
        connection.onerror = () => {
            if (source === connection && connection.readyState === EventSource.CLOSED) {
                showError('Lost connection to the session.');
            }
        };
    }

    // Lifecycle --------------------------------------------------------------

    async function loadCatalog() {
        if (catalog) {
            return;
        }
        catalog = await request('agent/catalog');
        settings = { ...settings, ...catalog.defaults };
        fillPickers();
        if (!catalog.auth.authenticated) {
            showError(`Copilot is not signed in${catalog.auth.message ? `: ${catalog.auth.message}` : ''}. Run "copilot login" in a terminal and reopen the chat.`);
        }
    }

    function prepare(work, step, workflow) {
        $('#chat-eyebrow').textContent = `${workflow.title.toUpperCase()} / ${step ? `${step.title.toUpperCase()} \u00b7 /${step.skill}` : 'CHAT'}`;
        $('#chat-title').textContent = work.title;
        dialog.className = `chat-dialog ${workflow.accent}`;
        attachments = [];
        renderAttachments();
        input.value = '';
        showError(null);
        resetView();
        clearSessionInfo();
        renderSessionInfo();
        resetFinish();
    }

    async function show() {
        if (!dialog.open) {
            dialog.showModal();
        }
        try {
            await loadCatalog();
            syncPickers();
        } catch (error) {
            showError(error.message);
        }
        input.focus();
    }

    function renderSessionChoice() {
        const continuing = context.sessionChoice === 'continue';
        const step = context.previousStepTitle ?? 'the last step';
        const title = $('#chat-session-title');
        title.replaceChildren();
        if (continuing) {
            title.append('Continue your session from ');
            const stepName = element('span', step, 'chat-session-step');
            title.append(stepName, ', or');
        } else {
            title.textContent = 'Starting a new session, or';
        }
        title.dataset.tip = continuing
            ? `From ${step}. The agent keeps the previous conversation and context.`
            : `The session from ${step} will be deleted when you start the skill.`;
        title.setAttribute('aria-description', title.dataset.tip);
        $('#chat-session-change').textContent = continuing ? 'Start new session' : `Continue from ${step}`;
    }

    attachTip($('#chat-session-title'));

    $('#chat-session-change').onclick = () => {
        if (!context?.starting || !context.previousSessionId || $('#chat-send').disabled) {
            return;
        }
        if (context.sessionChoice === 'continue') {
            if (!window.confirm('Start a new session for this step? When you start the skill, the last step\'s session will be deleted and its conversation will not carry over.')) {
                return;
            }
            context.sessionChoice = 'new';
        } else {
            context.sessionChoice = 'continue';
        }
        renderSessionChoice();
        source?.close();
        source = null;
        resetView();
        setStatus('idle');
        if (context.sessionChoice === 'continue') {
            connect(context.previousSessionId, true);
        }
    };

    async function openStart({ work, step, workflow, prompt, start, finish: onFinish }) {
        source?.close();
        const previousStepId = work.status === 'choosing' ? work.currentStepId : work.history?.at(-1)?.stepId;
        context = {
            workId: work.id, sessionId: null, previousSessionId: work.sessionId ?? null,
            previousStepTitle: workflow.steps.find(candidate => candidate.id === previousStepId)?.title,
            sessionChoice: work.sessionId ? 'continue' : 'new', start, starting: true, readOnly: !canStartChat(work, step, workflow)
        };
        finish = !context.readOnly && onFinish ? { ...onFinish, status: 'awaiting-confirmation' } : null;
        prepare(work, step, workflow);
        $('#chat-start').hidden = false;
        $('#chat-session-choice').hidden = !context.previousSessionId;
        renderSessionChoice();
        $('#chat-prompt').textContent = prompt;
        setSendAction(`/${step.skill}`);
        setStatus('idle');
        const opening = context;
        await show();
        if (context === opening && dialog.open && context.sessionChoice === 'continue') {
            connect(context.previousSessionId, true);
        }
    }

    async function openLive({ work, step, workflow, finish: onFinish, readOnly = false }) {
        readOnly = readOnly || !canEditLiveChat(work, step);
        if (context?.sessionId === work.sessionId && !context.starting && context.readOnly === readOnly && dialog.open) {
            return;
        }
        context = { workId: work.id, sessionId: work.sessionId, starting: false, readOnly };
        finish = readOnly ? null : onFinish ?? null;
        prepare(work, step, workflow);
        $('#chat-start').hidden = true;
        $('#chat-session-choice').hidden = true;
        setSendAction();
        setStatus('idle');
        await show();
        connect();
    }

    async function submit() {
        if (!allowInteraction()) {
            return;
        }
        if (!context || sendButton.disabled) {
            return;
        }
        const message = input.value.trim();
        submitting = true;
        syncInteractionControls();
        showError(null);
        try {
            if (context.starting) {
                const session = context.sessionChoice;
                const sessionId = await context.start({ session, settings, note: message, attachments: attachments.map(({ size, ...item }) => item) });
                if (!sessionId) {
                    return;
                }
                context = { workId: context.workId, sessionId, starting: false, readOnly: false };
                $('#chat-start').hidden = true;
                $('#chat-session-choice').hidden = true;
                setSendAction();
                renderFinish();
                connect();
            } else {
                if (!message && attachments.length === 0) {
                    return;
                }
                await request('agent/send', {
                    sessionId: context.sessionId, prompt: message,
                    attachments: attachments.map(({ size, ...item }) => item)
                });
            }
            input.value = '';
            attachments = [];
            renderAttachments();
        } catch (error) {
            showError(error.message);
        } finally {
            submitting = false;
            syncInteractionControls();
            input.focus();
        }
    }

    $('#chat-composer').onsubmit = event => {
        event.preventDefault();
        void submit();
    };
    input.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            void submit();
        }
    });
    $('#chat-stop').onclick = async () => {
        if (!allowInteraction()) {
            return;
        }
        try {
            await request('agent/abort', { sessionId: context.sessionId });
        } catch (error) {
            showError(error.message);
        }
    };
    function close() {
        source?.close();
        source = undefined;
        clearInterval(view?.timer);
        clearSessionInfo();
        dialog.close();
    }
    $('#chat-close').onclick = close;
    $('#chat-finish-more').onclick = () => {
        const details = $('#chat-finish-details');
        details.hidden = !details.hidden;
        $('#chat-finish-more').setAttribute('aria-expanded', String(!details.hidden));
        if (!details.hidden) {
            $('#chat-finish-notes').focus();
        }
    };
    $('#chat-finish-complete').onclick = async () => {
        if (!allowInteraction()) {
            return;
        }
        const notes = $('#chat-finish-notes').value;
        if (finish.status === 'sending' && !notes.trim()) {
            $('#chat-finish-details').hidden = false;
            $('#chat-finish-more').setAttribute('aria-expanded', 'true');
            $('#chat-finish-notes').focus();
            showError('Delivery was interrupted: note what you verified in the chat before completing the step.');
            return;
        }
        $('#chat-finish-complete').disabled = true;
        showError(null);
        if (await finish.complete({ notes, evidence: evidence.value() })) {
            close();
        } else {
            $('#chat-finish-complete').disabled = false;
        }
    };
    $('#chat-finish-retry').onclick = async () => {
        if (!allowInteraction()) {
            return;
        }
        if (window.confirm('Check the chat first. A request may already be queued or running. Only continue if it is safe to invoke this skill again. Allow retry?')
            && await finish.retry()) {
            close();
        }
    };
    dialog.addEventListener('cancel', event => {
        event.preventDefault();
        if (pickerMenu.matches(':popover-open')) {
            pickerMenu.hidePopover();
            return;
        }
        if (infoPopover.matches(':popover-open')) {
            infoPopover.hidePopover();
            infoButton.focus();
            return;
        }
        close();
    });

    return { openStart, openLive, showError, isOpen: () => dialog.open };
}
