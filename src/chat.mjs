import { createTranscriptRenderer } from './chat-transcript.mjs';
export { toolGroupTitle } from './chat-transcript.mjs';
import { evidenceInputs } from './context.mjs';
import { attachTip, hideTip } from './tooltip.mjs';
import { pickaxe } from './graph.mjs';
import { installDiffPreview, installSubagentPreview } from './preview.mjs';
import { installDictation } from './dictation.mjs';
import { sessionFinishPanel, sessionTurnStatus } from './session-status.mjs';
import { hasStepDelivery, isStepDeliveryUncertain, needsDeliveryVerification } from './step-state.mjs';

const $ = selector => document.querySelector(selector);
const maxFiles = 10;
const maxFileBytes = 10 * 1024 * 1024;
const maxTotalBytes = 18 * 1024 * 1024;
const resumePrompt = 'Continue where you left off. If applicable, restart cancelled subagents so they may continue their work';
const subagentStateLabels = { running: 'Running', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' };
const slashIcons = {
    skill: 'M8 1.5l1.7 4.8 4.8 1.7-4.8 1.7L8 14.5 6.3 9.7 1.5 8l4.8-1.7z',
    command: 'M2.5 4l4 4-4 4m6-1h5',
    action: 'M9 1.5L3.5 9H8l-1 5.5L12.5 7H8z',
    file: 'M4 1.5h5l3 3v10H4zM9 1.5v3h3'
};

export function canEditLiveChat(work, step) {
    return Boolean(work && !work.closed && work.sessionId && step
        && work.currentStepId === step.id
        && hasStepDelivery(work.status));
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

function slashIcon(category) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('class', 'chat-slash-icon');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', slashIcons[category]);
    svg.append(path);
    return svg;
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
const effortDescriptions = {
    '': 'Use the default reasoning effort for this model.',
    high: 'More reasoning for complex tasks.',
    max: 'The most reasoning this model offers.',
    low: 'Less reasoning for faster responses.',
    medium: 'Balanced reasoning and speed.',
    xhigh: 'Extra reasoning for demanding tasks.'
};
const tokenCount = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const contextSizeLabel = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 0 });
const exactCount = new Intl.NumberFormat();
const creditCount = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const priceCount = new Intl.NumberFormat(undefined, { maximumFractionDigits: 9 });
const percent = new Intl.NumberFormat(undefined, { style: 'percent' });
const discountPercent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 });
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

export function chatActions({ readOnly, starting, completing, loading, submitting, attaching, deliveryUncertain,
    compacting, status, sessionId, hasSnapshot, waiting, finishStatus, resuming }) {
    const editable = !readOnly && !completing;
    const canSubmit = editable && !loading && !submitting && !attaching && !deliveryUncertain && !compacting;
    const resumeOnly = !starting && !readOnly && (status === 'stopped' || resuming);
    const send = canSubmit && !resumeOnly;
    const panel = sessionFinishPanel({
        status, ready: !readOnly && sessionId && hasSnapshot && !loading && !waiting, canComplete: hasStepDelivery(finishStatus)
    });
    return {
        editable, send, panel, inputDisabled: Boolean(starting || resumeOnly),
        attach: editable,
        dictate: send && !starting,
        stop: editable && Boolean(sessionId) && status === 'busy',
        complete: editable && panel === 'complete',
        retry: editable && panel === 'complete' && isStepDeliveryUncertain(finishStatus),
        continueSession: canSubmit && !starting && panel === 'continue'
    };
}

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
    const loading = $('#chat-loading');
    const readOnlyBadge = $('#chat-read-only');
    const completeButton = $('#chat-finish-complete');
    const completeLabel = completeButton.textContent;
    const intent = $('#chat-intent');
    const intentLabel = intent.querySelector('span');
    const defaultIntent = intentLabel.textContent;
    intent.prepend(pickaxe('busy'));
    const subagents = $('#chat-subagents');
    const delegatedCount = $('#chat-delegated-count');
    const subagentList = subagents.querySelector('ul');
    const subagentPreview = installSubagentPreview(dialog, intent);
    const showDiffPreview = installDiffPreview(dialog, log, patch => request('editor/diff', patch));
    const { append, markdown, nearBottom, stackSummary, createTranscript, appendPreviousStepDivider,
        appendMessageAttachments, appendResumed, groupFinishedSummaries, updateToolGroup, renderMessage, makeToolRow, finishToolRow,
        linkDependentAction, describeRow, showProgress, clearProgress } =
        createTranscriptRenderer({ log, showDiffPreview, summaryIcon, toolPreview, subagentStateLabels });
    const pendingReveal = $('#chat-pending-reveal');
    const pendingRequests = $('#chat-pending-requests');
    let requestResize;
    let requestWidth;
    new ResizeObserver(([entry]) => {
        const { width } = entry.contentRect;
        if (width === requestWidth) return;
        requestWidth = width;
        if (!pendingReveal.inert) fitPermissionActions();
    }).observe(pendingReveal);
    const requestPager = element('div', undefined, 'chat-request-pager');
    requestPager.setAttribute('role', 'group');
    requestPager.setAttribute('aria-label', 'Pending requests');
    const requestPosition = element('span');
    requestPosition.setAttribute('role', 'status');
    const [previousRequest, nextRequest] = [-1, 1].map(offset => {
        const label = offset < 0 ? 'Previous request' : 'Next request';
        const control = button('', 'quiet', () => switchRequest(offset));
        control.title = label;
        control.setAttribute('aria-label', label);
        control.append(element('span', undefined, 'picker-section-chevron'));
        return control;
    });
    requestPager.append(previousRequest, requestPosition, nextRequest);
    const input = $('#chat-input');
    const skillHighlight = $('#chat-skill-highlight');
    const skillMenu = $('#chat-skill-menu');
    const skillOptions = $('#chat-skill-options');
    const skillStatus = $('#chat-skill-status');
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
    const slashActions = [
        { name: 'attach', key: 'attach', description: 'Attach files to the draft', button: $('#chat-attach') },
        { name: 'dictate', key: 'dictate', description: 'Toggle voice dictation', button: $('#chat-dictate') },
        { name: 'stop', key: 'stop', description: 'Stop the current agent turn', button: $('#chat-stop') },
        { name: 'complete-step', key: 'complete', description: 'Complete the current workflow step', button: completeButton }
    ].map(action => ({ ...action, category: 'action' }));
    const dictation = installDictation({ button: $('#chat-dictate'), input, status: $('#chat-dictation-status'), token, showError });
    window.addEventListener('pagehide', dictation.cancel);
    const chatHeader = dialog.querySelector('.chat-header');
    const statusIcon = pickaxe();
    $('#chat-status').after(statusIcon);
    const pickers = {
        agent: $('#chat-agent'), mode: $('#chat-mode'), permissionMode: $('#chat-permissions'),
        model: $('#chat-model'), effort: $('#chat-effort')
    };
    const unavailableEffort = pickers.effort.options[0];
    let catalog;
    let context;
    let source;
    let attachments = [];
    const outgoingMessages = new Map();
    let settings = { agent: null, mode: 'interactive', permissionMode: 'manual', model: null, effort: null, contextTier: null };
    let view;
    let info;
    let finish = null;
    let evidence = evidenceInputs();
    let submitting = false;
    let connecting = false;
    let skillLookup;
    let composingDraft = false;
    let acceptedSlash;
    let skillMatch;
    let fileLookup;
    let projectFileAttachment;
    let activeSkill = -1;

    function isReadOnly() {
        return !context || context.readOnly || view?.status === 'released';
    }

    function currentActions() {
        return chatActions({
            readOnly: isReadOnly(), starting: context?.starting, completing: context?.completing,
            loading: connecting, submitting, attaching: projectFileAttachment !== undefined && projectFileAttachment === context,
            deliveryUncertain: context?.deliveryUncertain, compacting: info?.compacting,
            status: view?.status, sessionId: context?.sessionId, hasSnapshot: view?.hasSnapshot,
            waiting: view?.pending.size > 0, finishStatus: finish?.status, resuming: context?.resuming
        });
    }

    function allowInteraction() {
        if (context?.completing) {
            showError('Wait for step completion to finish.');
            return false;
        }
        if (!isReadOnly()) {
            return true;
        }
        showError('This chat is read-only. Open the active workflow step to interact.');
        return false;
    }

    function syncInteractionControls() {
        const readOnly = isReadOnly();
        const starting = Boolean(context?.starting);
        const actions = currentActions();
        dialog.dataset.readOnly = String(readOnly);
        dialog.dataset.starting = String(starting);
        readOnlyBadge.hidden = !readOnly;
        input.readOnly = !actions.editable;
        input.disabled = actions.inputDisabled;
        if (input.readOnly || input.disabled) hideSkillMenu();
        sendButton.disabled = !actions.send;
        dictation.setDisabled(!actions.dictate);
        $('#chat-attach').disabled = !actions.attach;
        $('#chat-continue').disabled = !actions.continueSession;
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
            for (const control of dialog.querySelectorAll('.chat-card button:not(.chat-request-pager button), .chat-card textarea')) {
                control.disabled = true;
            }
        }
        $('#chat-stop').hidden = !actions.stop;
        syncSessionInfoControls(actions);
        renderFinish(actions);
        renderSlashOptions(skillMatch);
    }

    function renderFinish(actions) {
        const reveal = $('#chat-finish-reveal');
        const { panel } = actions;
        const stopped = panel === 'continue';
        const open = panel !== null;
        reveal.dataset.open = String(open);
        reveal.inert = !open;
        const finishControls = $('#chat-finish-controls');
        finishControls.hidden = stopped;
        finishControls.inert = stopped;
        $('#chat-continue-controls').hidden = !stopped;
        $('#chat-finish').setAttribute('aria-label', stopped ? 'Continue session' : 'Finish this step');
        completeButton.disabled = !actions.complete;
        $('#chat-finish-more').hidden = Boolean(context?.setup);
        $('#chat-finish-retry').hidden = !actions.retry;
        if (panel !== 'complete') {
            return;
        }
        const interrupted = isStepDeliveryUncertain(finish.status);
        $('#chat-finish-hint').textContent = interrupted
            ? 'Delivery may have been interrupted. Check the chat, note what you verified under More, then complete the step or allow a retry.'
            : context?.setup ? 'Review the configuration, then finish setup to unlock workflows.'
                : `Review the agent's work, then complete this step${finish.choosesPath ? ' and pick the next path in the chart' : ''}.`;
    }

    function resetFinish() {
        $('#chat-finish-notes').value = '';
        evidence = evidenceInputs();
        $('#chat-finish-evidence').replaceChildren(evidence.element);
        setFoldable($('#chat-finish-more'), $('#chat-finish-details'), false);
        setCompleting(false);
    }

    function setCompleting(pending) {
        completeButton.setAttribute('aria-busy', String(pending));
        completeButton.textContent = pending ? 'Completing\u2026' : context?.setup ? 'Finish setup' : completeLabel;
    }

    function resetView(preserveDisclosure = false) {
        subagentPreview.hide();
        $('#diff-preview:popover-open')?.hidePopover();
        clearInterval(view?.timer);
        view = { ...createTranscript(log), cards: new Map(), inputTools: new Map(), subagents: new Map(), subagentIds: new Map(), pending: new Set(), status: 'idle', hasSnapshot: false, timer: null, stepTitle: null };
        view.delegatedInputs = new Set();
        clearProgress();
        log.replaceChildren();
        renderPendingRequests();
        subagentList.replaceChildren();
        if (!preserveDisclosure) subagents.open = false;
        intentLabel.textContent = defaultIntent;
        syncWorkingIndicator();
    }

    function showError(message) {
        $('#chat-error').hidden = !message;
        $('#chat-error').textContent = message ?? '';
    }

    function setLoading(pending) {
        connecting = pending;
        loading.hidden = !pending;
        log.setAttribute('aria-busy', String(pending));
        syncInteractionControls();
        syncWorkingIndicator();
    }

    function syncWorkingIndicator() {
        const readOnly = isReadOnly();
        intent.hidden = readOnly || connecting || !view?.hasSnapshot || view.status !== 'busy' || view.pending.size > 0;
        const running = readOnly ? 0 : subagentList.childElementCount;
        subagents.hidden = connecting || !running;
        if (running) {
            view.timer ??= setInterval(tickSubagents, 1000);
            if (intent.nextElementSibling !== delegatedCount) delegatedCount.before(intent);
            delegatedCount.textContent = `${running} delegated ${running === 1 ? 'task' : 'tasks'} running`;
        } else {
            if (view?.timer != null) {
                clearInterval(view.timer);
                view.timer = null;
            }
            if (intent.nextElementSibling !== subagents) subagents.before(intent);
        }
    }

    function setStatus(status) {
        view.status = status;
        if (status === 'released') {
            context.readOnly = true;
        }
        const state = !context?.sessionId ? 'next' : isReadOnly() ? 'released' : view.pending.size ? 'waiting' : status;
        const label = { next: 'Not started', waiting: 'Needs your input', busy: 'Working', released: 'Closed',
            stopped: 'Stopped', loading: 'Connecting', idle: 'Idle' }[state] ?? 'Idle';
        const pill = $('#chat-status');
        pill.textContent = label;
        pill.dataset.state = state;
        chatHeader.dataset.state = state;
        statusIcon.dataset.motion = state;
        syncInteractionControls();
        if (status !== 'busy' || state === 'released') {
            intentLabel.textContent = defaultIntent;
            clearProgress();
        }
        syncWorkingIndicator();
    }

    function animateCompletedChat() {
        const animate = window.matchMedia('(prefers-reduced-motion: no-preference)').matches;
        const panel = $('#chat-finish');
        const from = animate ? panel.getBoundingClientRect() : null;
        const { backgroundColor, borderColor } = animate ? getComputedStyle(panel) : {};
        setStatus('released');
        if (!from?.width || !from.height) return;
        const to = readOnlyBadge.getBoundingClientRect();
        if (!to.width || !to.height) return;
        const timing = { duration: 260, easing: 'ease-out' };
        readOnlyBadge.animate([
            {
                transformOrigin: 'top left',
                transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`,
                backgroundColor, borderColor
            },
            { transformOrigin: 'top left', transform: 'none' }
        ], timing);
        for (const child of readOnlyBadge.children) {
            child.animate([{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], timing);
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

    function syncSessionInfoControls(actions = currentActions()) {
        infoButton.hidden = !context?.sessionId || isReadOnly();
        if (infoButton.hidden && infoPopover.matches(':popover-open')) infoPopover.hidePopover();
        compactButton.disabled = !actions.send || !info?.data?.context?.messages
            || !['idle', 'stopped'].includes(view.status) || view.pending.size > 0;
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
        return current && current === info && dialog.open && context?.sessionId && !isReadOnly();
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
        const models = catalog.models.filter(model => model.id !== 'fusion');
        const fusion = catalog.models.find(model => model.id === 'fusion');
        pickers.model.replaceChildren(...(fusion ? [option(fusion.id, fusion.name)] : []),
            option(null, 'Default model'), ...models.map(model => option(model.id, model.name)));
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
            settings.contextTier = null;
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
            const changes = key === 'model' ? { model: settings.model, effort: settings.effort, contextTier: null } : { [key]: settings[key] };
            const result = await request('agent/settings', { sessionId: context.sessionId, ...changes });
            settings = result.settings;
            syncPickers();
            if (key === 'model' || key === 'contextTier') {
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
    const pickerGroups = [...dialog.querySelectorAll('.chat-options .chat-picker-group')];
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

    function setFoldable(trigger, reveal, open) {
        if (!open && reveal.contains(document.activeElement)) trigger.focus();
        trigger.setAttribute('aria-expanded', String(open));
        reveal.dataset.open = String(open);
        reveal.inert = !open;
    }

    function choosePickerOption(select, option) {
        pickerMenu.hidePopover();
        if (select.value !== option.value) {
            select.value = option.value;
            select.dispatchEvent(new Event('change'));
        }
        (select.getClientRects().length ? select : menuSelect)?.focus();
    }

    function pickerSection(select, open) {
        const key = pickerKeys.get(select);
        const section = element('section', undefined, 'picker-section');
        const header = button(undefined, 'picker-section-header', () => setFoldable(header, list, list.inert));
        const value = element('span', undefined, 'picker-section-value');
        const chosen = select.selectedOptions[0];
        const icon = chosen?.querySelector('.opt-icon')?.cloneNode(true);
        value.append(...(icon ? [icon] : []), element('span', optionLabel(chosen)));
        header.append(element('span', undefined, 'picker-section-chevron'), element('span', pickerNames[key], 'picker-section-name'), value);
        const list = element('div', undefined, 'picker-section-options foldable-reveal');
        list.id = `chat-picker-options-${key}`;
        header.setAttribute('aria-controls', list.id);
        const inner = element('div', undefined, 'picker-section-list');
        list.append(inner);
        section.append(header, list);
        setFoldable(header, list, open);
        if (key === 'effort') {
            renderEffortOptions(select, inner);
            const model = catalog?.models.find(candidate => candidate.id === settings.model);
            const pricing = pricingDetails(model);
            if (model?.contextSizes) renderContextSizes(model, inner, pricing);
            inner.append(pricing);
            return section;
        }
        list.setAttribute('role', 'listbox');
        list.setAttribute('aria-label', pickerNames[key]);
        for (const option of select.options) {
            if (option.hidden) {
                continue;
            }
            const { icon: optionIcon, text } = optionParts(option);
            const model = key === 'model' ? catalog?.models.find(candidate => candidate.id === option.value) : null;
            const summary = option.selected && model ? modelSettingsLabel(model) : '';
            const item = button(undefined, 'picker-option', () => {
                if (!summary) {
                    choosePickerOption(select, option);
                    return;
                }
                const effortHeader = pickerMenu.querySelector('[aria-controls="chat-picker-options-effort"]');
                setFoldable(effortHeader, $('#chat-picker-options-effort'), true);
                effortHeader.focus();
            });
            item.setAttribute('role', 'option');
            item.setAttribute('aria-selected', String(option.selected));
            item.disabled = option.disabled || select.disabled;
            item.title = option.title;
            const check = element('span', undefined, 'picker-option-check');
            if (key === 'model') {
                item.classList.add('picker-model-option');
                const label = text.querySelector('.opt-label');
                label.classList.add('picker-model-label');
                const promotion = model?.promotion;
                const activePromo = promotion && (!promotion.endsAt || Date.parse(promotion.endsAt) > Date.now());
                if (activePromo) {
                    const discount = discountPercent.format(promotion.discount / 100);
                    const fusion = model.id === 'fusion';
                    label.append(element('span', fusion ? `${discount} discount` : `${discount} off`,
                        fusion ? 'picker-model-badge fusion-promo' : 'picker-model-badge promo'));
                }
                if (model?.description) text.append(element('span', model.description, 'picker-model-description'));
                if (model?.retirement) {
                    item.dataset.retiring = '';
                    label.append(element('span', 'Retiring', 'picker-model-badge retiring'));
                }
                item.title = [model?.retirement, activePromo && promotion.message].filter(Boolean).join('\n');
                check.setAttribute('aria-hidden', 'true');
                item.append(check, text);
                if (summary) {
                    const value = element('span', undefined, 'picker-model-settings');
                    value.append(element('span', summary, 'picker-model-settings-label'), element('span', undefined, 'picker-section-chevron'));
                    item.setAttribute('aria-description', 'Open reasoning effort and context settings');
                    item.append(value);
                }
            } else {
                item.append(...(optionIcon ? [optionIcon] : []), text, check);
            }
            inner.append(item);
            if (model?.id === 'fusion') {
                const divider = element('hr');
                divider.setAttribute('aria-hidden', 'true');
                inner.append(divider);
            }
        }
        return section;
    }

    function modelSettingsLabel(model) {
        const effort = model.efforts?.length ? settings.effort ?? model.defaultEffort : null;
        const effortLabel = effortChoices.find(choice => choice.value === (effort ?? ''))?.label ?? previousEffortLabels[effort];
        const size = model.contextSizes?.[settings.contextTier ?? 'default'];
        return [model.efforts?.length && effortLabel?.replace(/ effort$/, ''), size && contextSizeLabel.format(size)]
            .filter(Boolean).join(' \u00b7 ');
    }

    function renderEffortOptions(select, container) {
        if (select.disabled) {
            container.append(element('p', optionLabel(unavailableEffort), 'picker-effort-unavailable'));
            return;
        }
        const segments = element('div', undefined, 'effort-segments');
        segments.setAttribute('role', 'listbox');
        segments.setAttribute('aria-orientation', 'horizontal');
        segments.setAttribute('aria-label', pickerNames.effort);
        for (const option of select.options) {
            if (option.hidden) continue;
            const text = effortDescriptions[option.value];
            const item = button(optionLabel(option).replace(/ effort$/, ''), 'picker-option', () => choosePickerOption(select, option));
            item.setAttribute('role', 'option');
            item.setAttribute('aria-selected', String(option.selected));
            item.dataset.tip = text;
            attachTip(item);
            segments.append(item);
        }
        container.append(segments);
    }

    function renderContextSizes(model, container, pricing) {
        const segments = element('div', undefined, 'effort-segments context-segments');
        segments.setAttribute('role', 'listbox');
        segments.setAttribute('aria-orientation', 'horizontal');
        segments.setAttribute('aria-label', 'Context size');
        let pending = false;
        for (const [tier, size] of Object.entries(model.contextSizes)) {
            const item = button(contextSizeLabel.format(size), 'picker-option', async () => {
                if (pending || tier === (settings.contextTier ?? 'default')) return;
                pending = true;
                segments.setAttribute('aria-busy', 'true');
                try {
                    await changeSetting('contextTier', tier);
                    const modelLabel = pickerMenu.querySelector('.picker-model-settings-label');
                    if (modelLabel && settings.model === model.id) modelLabel.textContent = modelSettingsLabel(model);
                    for (const option of segments.children) {
                        option.setAttribute('aria-selected', String(option.dataset.tier === (settings.contextTier ?? 'default')));
                    }
                    const updated = pricingDetails(model);
                    updated.open = pricing.open;
                    pricing.replaceWith(updated);
                    pricing = updated;
                } finally {
                    pending = false;
                    segments.removeAttribute('aria-busy');
                }
            });
            item.dataset.tier = tier;
            item.title = `${exactCount.format(size)} prompt tokens`;
            item.setAttribute('aria-description', item.title);
            item.setAttribute('role', 'option');
            item.setAttribute('aria-selected', String(tier === (settings.contextTier ?? 'default')));
            segments.append(item);
        }
        container.append(segments);
    }

    function pricingDetails(model) {
        const details = element('details', undefined, 'picker-pricing');
        const summary = element('summary', undefined, 'picker-pricing-heading');
        summary.append(element('span', undefined, 'picker-section-chevron'), 'Pricing details');
        details.append(summary);
        const pricing = settings.contextTier === 'long_context' ? model?.longContextPricing : model?.pricing;
        if (!pricing) {
            details.append(element('p', 'No token prices reported for this model.'));
            return details;
        }
        details.append(element('p', `Credits per ${tokenCount.format(pricing.batchSize)} tokens`));
        const rows = element('dl');
        for (const [key, label] of [['input', 'Input'], ['output', 'Output'], ['cacheRead', 'Cache Read'], ['cacheWrite', 'Cache Write']]) {
            const rate = pricing.credits[key];
            if (rate !== undefined) rows.append(element('dt', label), element('dd', priceCount.format(rate)));
        }
        details.append(rows);
        return details;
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
        if (menuSelect) delete menuSelect.dataset.pickerOpen;
        menuSelect = select;
        const sections = [...group.querySelectorAll('select')].map(other => pickerSection(other, other === select));
        pickerMenu.replaceChildren(...sections.flatMap((section, index) => index ? [element('hr'), section] : [section]));
        // The popover returns focus to whatever was focused when it opened.
        select.focus({ preventScroll: true });
        pickerMenu.showPopover();
        select.dataset.pickerOpen = '';
        const open = pickerMenu.querySelector('.picker-section-header[aria-expanded="true"]').parentElement;
        const initial = open.querySelector('.picker-option[aria-selected="true"]:enabled') ?? open.querySelector('.picker-option:enabled') ?? open.querySelector('.picker-section-header');
        initial.focus();
        hideTip(initial);
    }

    // `toggle` events coalesce when light dismiss and reopen happen in one click, so track closing here.
    pickerMenu.addEventListener('beforetoggle', event => {
        if (event.newState === 'closed') {
            menuClosedAt = performance.now();
            if (menuSelect) delete menuSelect.dataset.pickerOpen;
            const tipAnchor = pickerMenu.querySelector('[aria-describedby~="workbench-tooltip"]');
            if (tipAnchor) hideTip(tipAnchor);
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
        const segments = event.target.closest('.effort-segments');
        const horizontal = segments && ['ArrowLeft', 'ArrowRight'].includes(event.key);
        if (!horizontal && !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            return;
        }
        const items = [...(horizontal ? segments : pickerMenu).querySelectorAll('button:enabled, .picker-pricing-heading')].filter(item => !item.closest('[inert]'));
        const index = items.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
            : (index + (['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1) + items.length) % items.length;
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

    function attachmentLimitError(file) {
        if (attachments.length >= maxFiles) return `Attach at most ${maxFiles} files.`;
        if (file.size > maxFileBytes || attachments.reduce((sum, item) => sum + item.size, 0) + file.size > maxTotalBytes) {
            return `"${file.name}" is too large (10 MB per file, 18 MB in total).`;
        }
        return null;
    }

    async function addFiles(files) {
        const opening = context;
        const starting = opening?.starting;
        if (!allowInteraction()) {
            return 0;
        }
        showError(null);
        let added = 0;
        for (const file of files) {
            const error = attachmentLimitError(file);
            if (error) {
                showError(error);
                if (attachments.length >= maxFiles) break;
                continue;
            }
            let data;
            try {
                data = await readFile(file);
            } catch (error) {
                if (context === opening && dialog.open) showError(`Cannot attach "${file.name}": ${error.message}`);
                continue;
            }
            if (context !== opening || opening.starting !== starting || !dialog.open || !allowInteraction()) return added;
            const lateError = attachmentLimitError(file);
            if (lateError) {
                showError(lateError);
                continue;
            }
            const name = file.name && file.name !== 'image.png' ? file.name
                : `pasted-${new Date().toISOString().replace(/[:.]/g, '-')}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
            attachments.push({ name, mimeType: file.type || 'application/octet-stream', size: file.size, data });
            added += 1;
            renderAttachments();
        }
        return added;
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

    function appendSessionAction(label) {
        const bubble = element('div', undefined, 'chat-message user');
        bubble.append(element('p', label, 'chat-tool-title'));
        append(bubble);
    }

    function toolRow(data, transcript) {
        const target = data.targetAgentId && view.subagentIds.get(data.targetAgentId);
        const preview = [target ? target.assignment || target.displayName : data.targetAgentId, data.summary].filter(Boolean).join(': ');
        const row = makeToolRow(data, transcript, { kind: toolKind(data.toolName), icon: toolIconKind(data.toolName), preview });
        const agent = transcript === view && view.subagents.get(data.toolCallId);
        if (agent) {
            attachDispatch(agent, row);
        } else {
            append(row, transcript.log);
        }
        if (transcript === view && data.toolName === 'ask_user') {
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

    function completeTool(data, transcript) {
        const row = transcript.tools.get(data.toolCallId);
        if (!row) {
            return;
        }
        finishToolRow(row, data);
        const agent = transcript === view && view.subagents.get(data.toolCallId);
        if (agent) {
            const follow = nearBottom(agent.transcript.log);
            row.hidden = false;
            subagentPreview.refresh(agent, follow);
        } else if (!row.hasAttribute('data-input-tool')) {
            if (transcript !== view || !linkToolResult(row, data.toolCallId)) {
                groupFinishedSummaries(row, transcript.log);
            }
        }
    }

    function permissionToolCallId(card) {
        const { data, completedToolCallId } = card.request;
        if (data.toolCallId && completedToolCallId && data.toolCallId !== completedToolCallId) return undefined;
        return completedToolCallId || data.toolCallId;
    }

    function linkToolResult(row, toolCallId) {
        if (!toolCallId) return;
        return linkDependentAction(row, card =>
            !card.parentElement.classList.contains('neutral') && permissionToolCallId(card) === toolCallId);
    }

    function renderSubagent(agent, follow = false) {
        if (agent.state !== 'running') {
            agent.row?.remove();
            subagentPreview.refresh(agent, follow);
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
        name.textContent = agent.assignment || agent.displayName;
        name.setAttribute('aria-label', `Preview subagent chat: ${name.textContent}`);
        row.querySelector('.chat-subagent-state').textContent = subagentStateLabels.running;
        const activity = row.querySelector('.chat-subagent-activity');
        activity.textContent = agent.activity;
        activity.title = activity.textContent;
        activity.hidden = !activity.textContent;
        updateSubagentTime(agent);
        subagentPreview.refresh(agent, follow);
    }

    function renderSubagentLaunch(agent) {
        const assignment = agent.assignment || agent.displayName;
        const detail = agent.description && agent.description !== assignment ? `${assignment}\n\n${agent.description}` : assignment;
        let row = agent.launchRow;
        if (!row) {
            row = element('details', undefined, 'chat-tool');
            row.dataset.kind = row.dataset.icon = 'agent';
            const summary = element('summary', undefined, 'transcript-summary');
            summary.append(summaryIcon('agent'), element('span', 'Launched subagent', 'chat-tool-title'), element('code', undefined, 'chat-tool-summary'),
                element('span', undefined, 'visually-hidden'));
            subagentPreview.attach(agent, summary);
            row.append(summary, element('pre', undefined, 'chat-tool-result chat-summary-detail'));
            agent.launchRow = append(row);
        }
        const preview = row.querySelector('.chat-tool-summary');
        describeRow(row, { title: 'Launched subagent', preview: assignment });
        preview.textContent = assignment;
        row.lastElementChild.textContent = detail;
        const group = row.parentElement.closest('.chat-group');
        if (row.dataset.launchState === agent.state) {
            if (group) updateToolGroup(group);
            return;
        }
        const stick = nearBottom();
        const previous = group && row.previousElementSibling;
        const next = group && row.nextElementSibling;
        if (group) group.replaceWith(...row.parentElement.children);

        row.dataset.launchState = agent.state;
        row.querySelector('.visually-hidden').textContent = subagentStateLabels[agent.state];
        row.classList.remove('neutral', 'succeeded', 'failed');
        row.classList.add(agent.state === 'running' ? 'neutral' : agent.state === 'done' ? 'succeeded' : 'failed');
        // Regroup the changed row and the runs on either side without changing launch order.
        for (const candidate of [row, previous, next]) {
            if (!candidate) continue;
            const regrouped = groupFinishedSummaries(candidate, log);
            if (regrouped && group?.open) regrouped.open = true;
        }
        subagentPreview.place();
        if (stick) log.scrollTop = log.scrollHeight;
    }

    function attachDispatch(agent, tool) {
        const stick = nearBottom();
        const parent = tool.parentElement;
        agent.assignment = tool.dataset.summary;
        tool.querySelector(':scope > summary > .chat-tool-summary:not(.chat-modified-files)')?.remove();
        tool.querySelector('.chat-tool-title').textContent = 'Dispatch details';
        tool.hidden = tool.classList.contains('running');
        agent.transcript.log.append(tool);
        if (parent?.classList.contains('chat-group-items')) {
            const group = parent.parentElement;
            if (parent.childElementCount === 1) {
                group.replaceWith(parent.firstElementChild);
            } else {
                updateToolGroup(group);
            }
        } else if (parent?.classList.contains('chat-summary-stack') && !parent.childElementCount) {
            parent.remove();
        }
        renderSubagent(agent);
        if (agent.launchRow) renderSubagentLaunch(agent);
        if (stick) log.scrollTop = log.scrollHeight;
    }

    function subagentFor(event) {
        return view.subagents.get(event.data?.parentToolCallId)
            ?? view.subagentIds.get(event.agentId)
            ?? view.subagents.get(event.agentId);
    }

    function renderTranscriptEvent(type, data, transcript) {
        if (type === 'tool.execution_start') return toolRow(data, transcript);
        if (type === 'tool.execution_complete') return completeTool(data, transcript);
        if (type === 'user.message' && transcript === view) {
            outgoingMessages.get(data.clientTurnId)?.bubble.remove();
            outgoingMessages.delete(data.clientTurnId);
            if (data.content === resumePrompt && !data.attachments?.length) {
                appendResumed(data.content);
                return;
            }
        }
        renderMessage(type, data, transcript);
    }

    function updateSubagentTime(agent) {
        agent.row.querySelector('.chat-subagent-time').textContent =
            duration(agent.durationMs ?? Date.now() - agent.startedAt);
    }

    function tickSubagents() {
        for (const agent of view.subagents.values()) {
            if (agent.state === 'running') {
                updateSubagentTime(agent);
            }
        }
    }

    function cancelRunningSubagents(endedAt = Date.now()) {
        for (const agent of view.subagents.values()) {
            if (agent.state !== 'running') continue;
            agent.state = 'cancelled';
            agent.durationMs = Math.max(0, endedAt - agent.startedAt);
            renderSubagent(agent);
            renderSubagentLaunch(agent);
        }
    }

    function permissionCard(data) {
        const card = element('div', undefined, 'chat-card permission');
        const heading = element('div', undefined, 'chat-request-heading permission-heading');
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
        const row = element('div', undefined, 'permission-row');
        if (data.detail) {
            row.append(element('pre', data.detail));
        }
        card.append(row);
        const actions = element('div', undefined, 'dialog-actions');
        const answer = decision => respond(card, { kind: 'permission', requestId: data.requestId, decision });
        actions.append(button('Deny', 'quiet', () => answer('reject')));
        if (data.canOfferSessionApproval) {
            actions.append(button('Allow for this session', 'primary', () => answer('session')));
        }
        actions.append(button('Allow once', data.canOfferSessionApproval ? 'quiet' : 'primary', () => answer('once')));
        row.append(actions);
        return card;
    }

    function inputCard(data) {
        const card = element('div', undefined, 'chat-card question');
        const heading = element('div', undefined, 'chat-request-heading');
        heading.append(element('p', 'QUESTION / WAITING FOR ANSWER', 'eyebrow'));
        card.append(heading, element('div', undefined, 'markdown-body'));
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
        const heading = element('div', undefined, 'chat-request-heading');
        heading.append(element('p', 'PLAN READY', 'eyebrow'));
        card.append(heading, element('div', undefined, 'markdown-body'));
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
            const editGroup = kind === 'permission' && data.kind === 'write'
                ? { title: 'Edit file', outcome: outcome?.label } : undefined;
            groupFinishedSummaries(row, log, editGroup);
        }
    }

    function fitPermissionActions() {
        const row = pendingRequests.querySelector('.permission-row:has(> pre)');
        if (!row) return;
        const preview = row.querySelector('pre');
        row.removeAttribute('data-stacked');
        const horizontalHeight = row.getBoundingClientRect().height;
        const horizontalWidth = preview.getBoundingClientRect().width;
        row.setAttribute('data-stacked', '');
        const stackedHeight = row.getBoundingClientRect().height;
        const stackedWidth = preview.getBoundingClientRect().width;
        row.toggleAttribute('data-stacked', stackedHeight < horizontalHeight
            || (stackedHeight === horizontalHeight && stackedWidth > horizontalWidth));
    }

    function renderPendingRequests(fallbackIndex = 0, closingCard) {
        const ids = [...view.pending];
        const selected = ids.indexOf(view.selectedRequestId);
        const index = selected < 0 ? Math.min(fallbackIndex, ids.length - 1) : selected;
        view.selectedRequestId = ids[index];
        const card = view.cards.get(view.selectedRequestId);
        const replacing = card?.parentElement !== pendingRequests;
        const from = replacing && card && closingCard?.parentElement === pendingRequests && !connecting
            && matchMedia('(prefers-reduced-motion: no-preference)').matches
            && !pendingReveal.getAnimations().some(animation => animation.transitionProperty === 'grid-template-rows')
            ? pendingReveal.getBoundingClientRect().height : 0;
        if (replacing) requestResize?.cancel();
        pendingReveal.inert = !card;
        pendingReveal.dataset.open = String(Boolean(card));
        if (card && replacing) {
            pendingRequests.replaceChildren(card);
            pendingRequests.scrollTop = 0;
        } else if (!card) {
            if (closingCard?.parentElement === pendingRequests) {
                // The live card returns to the transcript immediately; only its visual copy slides away.
                const leaving = closingCard.cloneNode(true);
                pendingRequests.replaceChildren(leaving);
                const slides = pendingReveal.getAnimations();
                if (slides.length) void Promise.allSettled(slides.map(slide => slide.finished)).then(() => leaving.remove());
                else leaving.remove();
            } else {
                pendingRequests.replaceChildren();
            }
        }
        if (ids.length < 2) {
            requestPager.remove();
        } else {
            requestPosition.textContent = `${index + 1}/${ids.length}`;
            previousRequest.disabled = index === 0;
            nextRequest.disabled = index === ids.length - 1;
            const heading = card.firstElementChild;
            if (requestPager.parentElement !== heading) heading.append(requestPager);
        }
        if (card && replacing) fitPermissionActions();
        if (from) {
            const to = pendingReveal.getBoundingClientRect().height;
            if (Math.abs(to - from) > 0.5) {
                requestResize = pendingReveal.animate([{ blockSize: `${from}px` }, { blockSize: `${to}px` }],
                    { duration: 220, easing: 'ease-in-out' });
            }
        }
    }

    function switchRequest(offset) {
        const ids = [...view.pending];
        const nextId = ids[ids.indexOf(view.selectedRequestId) + offset];
        if (nextId === undefined) return;
        view.selectedRequestId = nextId;
        renderPendingRequests();
        if (isReadOnly()) syncInteractionControls();
        const control = offset < 0 ? previousRequest : nextRequest;
        (control.disabled ? (offset < 0 ? nextRequest : previousRequest) : control).focus({ preventScroll: true });
    }

    function resolveCard(requestId, outcome, toolCallId) {
        const card = view.cards.get(requestId);
        if (view.pending.has(requestId)) {
            const index = requestId === view.selectedRequestId ? [...view.pending].indexOf(requestId) : 0;
            view.pending.delete(requestId);
            renderPendingRequests(index, card);
            if (card.request.data.delegated || view.delegatedInputs.has(requestId)) {
                card.request.anchor.remove();
            } else {
                card.request.anchor.replaceWith(card);
            }
            delete card.request.anchor;
        }
        if (card?.request.data.delegated || (card && view.delegatedInputs.has(requestId))) {
            card.remove();
            view.cards.delete(requestId);
            setStatus(view.status);
            return;
        }
        if (toolCallId && card?.request.kind === 'permission') {
            card.request.completedToolCallId = toolCallId;
        }
        if (card && !card.classList.contains('resolved')) {
            card.classList.add('resolved');
            compactCard(card, outcome);
        }
        if (outcome && card?.request.kind === 'permission') {
            const callId = permissionToolCallId(card);
            const row = callId && view.tools.get(callId);
            if (row && !row.classList.contains('running')) linkToolResult(row, callId);
        }
        setStatus(view.status);
    }

    async function respond(card, answer) {
        if (!allowInteraction()) {
            return;
        }
        const controls = card.querySelectorAll('button:not(.chat-request-pager button), textarea');
        controls.forEach(control => { control.disabled = true; });
        try {
            showError(null);
            await request('agent/respond', { sessionId: context.sessionId, ...answer });
            resolveCard(answer.requestId, answerOutcome(answer));
        } catch (error) {
            controls.forEach(control => { control.disabled = isReadOnly(); });
            showError(error.message);
        }
    }

    function addCard(kind, data) {
        if (view.cards.has(data.requestId)) {
            return;
        }
        const card = kind === 'permission' ? permissionCard(data) : kind === 'input' ? inputCard(data) : planCard(data);
        // Keep the request's original transcript position for its resolved summary.
        const anchor = element('span', undefined, 'chat-request-anchor');
        anchor.hidden = true;
        card.request = { kind, data, anchor };
        view.cards.set(data.requestId, card);
        if (kind === 'input') {
            mergeInputTool(data.requestId);
        }
        view.pending.add(data.requestId);
        append(anchor);
        renderPendingRequests();
        setStatus(view.status);
    }

    function handle(event, replaying = false) {
        const { data = {} } = event;
        switch (event.type) {
            case 'workbench.snapshot':
                resetView(true);
                for (const past of data.events) {
                    handle(past, true);
                }
                for (const { bubble } of outgoingMessages.values()) append(bubble);
                if (data.settings?.mode) settings = { ...settings, ...data.settings };
                syncPickers();
                for (const card of view.cards.keys()) {
                    if (!data.pending.some(pending => pending.requestId === card)) {
                        resolveCard(card, null);
                    }
                }
                for (const pending of data.pending) {
                    addCard(pending.kind, pending);
                }
                if (['idle', 'stopped', 'released'].includes(data.status)) cancelRunningSubagents();
                view.hasSnapshot = true;
                setStatus(data.status);
                log.scrollTop = log.scrollHeight;
                break;
            case 'assistant.turn_start':
                clearProgress();
                if (data.resumed) appendResumed();
                setStatus(sessionTurnStatus(view.status, event.type));
                break;
            case 'assistant.turn_end':
                clearProgress();
                break;
            case 'user.message':
            case 'assistant.message_delta':
            case 'assistant.message':
            case 'assistant.reasoning_delta':
            case 'assistant.reasoning':
            case 'tool.execution_start':
            case 'tool.execution_complete': {
                const delegated = event.agentId || data.parentToolCallId;
                const agent = delegated ? subagentFor(event) : null;
                if (!delegated) {
                    renderTranscriptEvent(event.type, data, view);
                } else if (agent) {
                    const follow = nearBottom(agent.transcript.log);
                    renderTranscriptEvent(event.type, data, agent.transcript);
                    if (event.type === 'tool.execution_start') {
                        agent.activity = `${data.title}${data.summary ? `: ${data.summary}` : ''}`;
                        renderSubagent(agent, follow);
                    } else {
                        subagentPreview.refresh(agent, follow);
                    }
                }
                break;
            }
            case 'assistant.intent':
                if (event.agentId || data.parentToolCallId) {
                    const agent = subagentFor(event);
                    if (agent) {
                        agent.intent = data.intent;
                        agent.activity = data.intent;
                        renderSubagent(agent);
                    }
                } else {
                    intentLabel.textContent = data.intent || defaultIntent;
                    if (!replaying && !isReadOnly() && view.status === 'busy') showProgress(data.intent);
                }
                break;
            case 'subagent.started': {
                const existing = view.subagents.get(data.toolCallId);
                const agent = existing ?? {
                    transcript: createTranscript(element('div', undefined, 'chat-log'))
                };
                Object.assign(agent, {
                    displayName: data.displayName || data.name || agent.displayName || 'Subagent',
                    description: data.description ?? agent.description, state: 'running',
                    startedAt: Date.parse(event.timestamp) || Date.now(), durationMs: null, activity: '', intent: '', error: null
                });
                view.subagents.set(data.toolCallId, agent);
                if (event.agentId) view.subagentIds.set(event.agentId, agent);
                renderSubagent(agent);
                const dispatch = view.tools.get(data.toolCallId);
                if (dispatch && !existing) attachDispatch(agent, dispatch);
                renderSubagentLaunch(agent);
                syncWorkingIndicator();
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
                    renderSubagentLaunch(agent);
                    syncWorkingIndicator();
                }
                break;
            }
            case 'permission.requested':
                if (data.assisted?.recommendation === 'approve') {
                    if (!data.delegated) {
                        append(element('p', `Assisted permissions allowed: ${data.title}${data.detail ? ` · ${data.detail}` : ''}`, 'chat-notice chat-assisted'));
                    }
                } else {
                    addCard('permission', data);
                }
                break;
            case 'permission.completed':
                resolveCard(data.requestId, permissionOutcome(data.result), data.toolCallId);
                break;
            case 'user_input.requested':
                if (data.delegated) {
                    view.delegatedInputs.add(data.requestId);
                    const card = view.cards.get(data.requestId);
                    if (card?.request.kind === 'input' && card.classList.contains('resolved')) {
                        const row = card.closest('.chat-request');
                        const stack = row?.parentElement;
                        row?.remove();
                        if (stack?.matches('.chat-summary-stack:empty')) stack.remove();
                        view.cards.delete(data.requestId);
                    }
                } else {
                    view.inputTools.set(data.requestId, data.toolCallId);
                    mergeInputTool(data.requestId);
                }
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
                settings = { ...settings, model: data.model, effort: data.effort,
                    contextTier: data.contextTier === undefined && data.model === settings.model
                        ? settings.contextTier : data.contextTier ?? null };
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
            case 'session.idle': {
                clearProgress();
                if (event.type === 'abort') appendSessionAction('Session stopped');
                cancelRunningSubagents(Date.parse(event.timestamp) || Date.now());
                setStatus(sessionTurnStatus(view.status, event.type));
                break;
            }
            case 'workbench.released':
                if (context.completing) {
                    context.completing.released = true;
                } else {
                    setStatus('released');
                }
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
        setLoading(true);
        const connection = new EventSource(`/api/agent/events?${new URLSearchParams({ sessionId, token })}`);
        source = connection;
        connection.onmessage = message => {
            if (source !== connection) {
                return;
            }
            const event = JSON.parse(message.data);
            if (event.type === 'workbench.error') {
                connection.close();
                view.hasSnapshot = false;
                log.querySelector('.chat-start-feedback')?.remove();
                setLoading(false);
                handle(event);
                return;
            }
            if (!preview) {
                handle(event);
                if (event.type === 'workbench.snapshot') {
                    setLoading(false);
                    log.scrollTop = log.scrollHeight;
                }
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
            for (const id of view.pending) resolveCard(id, null);
            for (const control of log.querySelectorAll('.chat-card button, .chat-card textarea')) {
                control.disabled = true;
            }
            if (log.children.length) {
                appendPreviousStepDivider(view.stepTitle ?? context.previousStepTitle ?? 'Earlier conversation');
            }
            setStatus('idle');
            setLoading(false);
            log.scrollTop = log.scrollHeight;
        };
        connection.onerror = () => {
            if (source === connection && (connecting || connection.readyState === EventSource.CLOSED)) {
                connection.close();
                view.hasSnapshot = false;
                log.querySelector('.chat-start-feedback')?.remove();
                setLoading(false);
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
    }

    function prepare(work, step, workflow) {
        dictation.cancel();
        hideSkillMenu();
        skillLookup = undefined;
        outgoingMessages.clear();
        $('#chat-eyebrow').textContent = `${workflow.title.toUpperCase()} / ${step ? `${step.title.toUpperCase()} \u00b7 /${step.skill}` : 'CHAT'}`;
        $('#chat-title').textContent = work.title;
        dialog.className = `chat-dialog ${workflow.accent}`;
        attachments = [];
        renderAttachments();
        input.value = '';
        renderSkillHighlight();
        showError(null);
        resetView();
        clearSessionInfo();
        renderSessionInfo();
        resetFinish();
    }

    async function show(opening) {
        if (!dialog.open) {
            if (opening.setup) dialog.show();
            else dialog.showModal();
        }
        try {
            await loadCatalog();
            if (context !== opening || !dialog.open) {
                return;
            }
            syncPickers();
            if (!catalog.auth.authenticated) {
                showError(`Copilot is not signed in${catalog.auth.message ? `: ${catalog.auth.message}` : ''}. Run "copilot login" in a terminal and reopen the chat.`);
            }
        } catch (error) {
            if (context === opening && dialog.open) showError(error.message);
        }
        if (context === opening && dialog.open) input.focus();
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

    async function openStart({ work, step, workflow, prompt, start, checkSession, finish: onFinish, setup = false }) {
        source?.close();
        source = undefined;
        const previousStepId = work.status === 'choosing' ? work.currentStepId : work.history?.at(-1)?.stepId;
        context = {
            workId: work.id, sessionId: null, previousSessionId: work.sessionId ?? null,
            previousStepTitle: workflow.steps.find(candidate => candidate.id === previousStepId)?.title,
            sessionChoice: work.sessionId ? 'continue' : 'new', start, checkSession, skill: step.skill,
            starting: true, setup, readOnly: !setup && !canStartChat(work, step, workflow)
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
        setLoading(true);
        await show(opening);
        if (context !== opening || !dialog.open) return;
        if (settings.agent && catalog && !catalog.agents.some(agent => agent.name === settings.agent)) {
            const profile = settings.agent;
            settings = { ...settings, agent: null };
            syncPickers();
            if (catalog.auth.authenticated) {
                showError(`Agent profile "${profile}" is unavailable. Select another profile or start without one.`);
            }
        }
        if (context.sessionChoice === 'continue') {
            connect(context.previousSessionId, true);
        } else {
            setLoading(false);
        }
    }

    async function openLive({ work, step, workflow, finish: onFinish, readOnly = false, setup = false }) {
        readOnly = readOnly || (!setup && !canEditLiveChat(work, step));
        if (context?.sessionId === work.sessionId && !context.starting && context.readOnly === readOnly && dialog.open) {
            return;
        }
        source?.close();
        source = undefined;
        context = { workId: work.id, sessionId: work.sessionId, starting: false, readOnly, setup };
        finish = readOnly ? null : onFinish ?? null;
        prepare(work, step, workflow);
        $('#chat-start').hidden = true;
        $('#chat-session-choice').hidden = true;
        setSendAction();
        setStatus('loading');
        const opening = context;
        setLoading(true);
        await show(opening);
        if (context === opening && dialog.open) connect();
    }

    function connectStartedSession(sessionId) {
        Object.assign(context, { sessionId, starting: false, deliveryUncertain: false });
        void updateSkillMenu({ showMenu: false });
        $('#chat-start').hidden = true;
        $('#chat-session-choice').hidden = true;
        setSendAction();
        connect();
    }

    function showPendingSkill(session) {
        log.querySelector('.chat-start-feedback')?.remove();
        const bubble = element('div', undefined, 'chat-message user chat-start-feedback');
        const skill = element('code', `/${context.skill}`);
        const status = element('p', session === 'new' ? 'Starting session\u2026' : 'Sending skill request\u2026', 'chat-start-progress');
        status.setAttribute('role', 'status');
        bubble.append(skill, status);
        append(bubble);
        return { bubble, status };
    }

    function showPendingMessage(clientTurnId, message, files, resume) {
        const bubble = element('div', undefined, 'chat-message user chat-outgoing');
        if (message && !resume) bubble.append(element('p', message));
        appendMessageAttachments(bubble, files.map(file => file.name));
        const status = element('p', resume ? 'Sending resume request\u2026' : 'Sending\u2026', 'chat-start-progress');
        status.setAttribute('role', 'status');
        bubble.append(status);
        append(bubble);
        const pending = { bubble, status };
        outgoingMessages.set(clientTurnId, pending);
        return pending;
    }

    function showSkillStartError(opening, pending, error) {
        const uncertain = !error.notSent;
        opening.deliveryUncertain = uncertain;
        pending.status.className = 'chat-error';
        pending.status.setAttribute('role', 'alert');
        pending.status.textContent = uncertain && error.code !== 'DELIVERY_FAILED'
            ? `Could not confirm skill delivery. ${error.message}` : error.message;
        if (!uncertain) return;
        const check = button('Check session', 'quiet', async () => {
            check.disabled = true;
            try {
                const recovered = await opening.checkSession();
                if (context !== opening || !dialog.open) return;
                finish = recovered.finish;
                pending.status.className = 'chat-start-progress';
                pending.status.setAttribute('role', 'status');
                pending.status.textContent = 'Loading session\u2026';
                check.remove();
                connectStartedSession(recovered.sessionId);
            } catch (recoveryError) {
                if (context === opening && dialog.open) {
                    pending.status.textContent = recoveryError.message;
                    check.disabled = false;
                }
            }
        });
        pending.bubble.append(check);
    }

    async function submit({ resume = false } = {}) {
        if (!allowInteraction()) {
            return;
        }
        const opening = context;
        if (resume ? !currentActions().continueSession : input.disabled && !opening.starting) return;
        if (projectFileAttachment === opening) {
            showError('Wait for the project file to finish attaching.');
            return;
        }
        const draft = resume ? '' : input.value;
        const message = resume ? resumePrompt : draft.trim();
        const action = slashActions.find(item => item.name === leadingSlash(draft)?.[1]);
        if (action) {
            if (message !== `/${action.name}` || !actionAvailable(action)) {
                showError(message !== `/${action.name}` ? `/${action.name} does not take arguments.` : `/${action.name} is not available right now.`);
                return;
            }
            input.value = '';
            hideSkillMenu();
            renderSkillHighlight();
            showError(null);
            action.button.click();
            return;
        }
        if (!resume && !currentActions().send) return;
        if (opening.sessionId && leadingSlash(draft) && skillLookup?.sessionId === opening.sessionId && !skillLookup.entries) {
            showError('Wait for slash suggestions to finish loading, then try again.');
            return;
        }
        const files = resume ? [] : [...attachments];
        if (!opening.starting && !message && !files.length) return;
        const entry = draftSlash(draft)?.entry;
        const skill = opening.sessionId && entry?.category === 'skill' ? entry.name : undefined;
        const command = opening.sessionId && entry?.category === 'command' ? entry : null;
        const commandOutput = command && !command.sendsMessage;
        hideSkillMenu();
        const pendingSkill = opening.starting ? showPendingSkill(opening.sessionChoice) : null;
        const clientTurnId = pendingSkill || commandOutput ? null : crypto.randomUUID();
        const pendingMessage = clientTurnId ? showPendingMessage(clientTurnId, message, files, resume) : null;
        const payload = files.map(({ size, ...item }) => item);
        const clearSubmittedDraft = () => {
            if (resume) return;
            if (input.value === draft) {
                input.value = '';
                renderSkillHighlight();
            }
            attachments = attachments.filter(file => !files.includes(file));
            renderAttachments();
        };
        if (resume) opening.resuming = true;
        submitting = true;
        syncInteractionControls();
        showError(null);
        try {
            if (pendingSkill) {
                const sessionId = await opening.start({ session: opening.sessionChoice, settings, note: message,
                    attachments: payload });
                if (context !== opening || !dialog.open) return;
                pendingSkill.status.textContent = 'Loading session\u2026';
                connectStartedSession(sessionId);
            } else {
                const result = await request('agent/send', {
                    sessionId: opening.sessionId, prompt: message, clientTurnId: clientTurnId ?? undefined,
                    attachments: payload, skill, command: command?.name
                });
                if (commandOutput && context === opening && dialog.open) {
                    if (typeof result.commandOutput !== 'string') throw new Error(`/${command.name} returned no command output.`);
                    const output = element('section', undefined, 'chat-card chat-command-output');
                    output.append(element('strong', `/${command.name}`), element('pre', result.commandOutput));
                    append(output);
                }
            }
            if (context !== opening || !dialog.open) return;
            if (pendingMessage && outgoingMessages.has(clientTurnId)) {
                pendingMessage.status.className = 'chat-notice';
                pendingMessage.status.textContent = 'Sent \u00b7 waiting for transcript';
            }
            clearSubmittedDraft();
        } catch (error) {
            if (context !== opening || !dialog.open) return;
            if (pendingSkill) {
                showSkillStartError(opening, pendingSkill, error);
            } else if (commandOutput) {
                showError(error.message);
            } else if (!outgoingMessages.has(clientTurnId)) {
                clearSubmittedDraft();
            } else if (['INVALID_INPUT', 'SESSION_UNAVAILABLE', 'AGENT_UNAVAILABLE', 'SESSION_BUSY', 'SKILL_UNAVAILABLE', 'COMMAND_UNAVAILABLE'].includes(error.code)) {
                pendingMessage.bubble.remove();
                outgoingMessages.delete(clientTurnId);
                showError(error.message);
            } else {
                pendingMessage.status.className = 'chat-error';
                pendingMessage.status.setAttribute('role', 'alert');
                pendingMessage.status.textContent = `Delivery unconfirmed. Check the conversation before resending. ${error.message}`;
            }
        } finally {
            if (resume) opening.resuming = false;
            submitting = false;
            syncInteractionControls();
            if (context === opening && dialog.open && !opening.deliveryUncertain && !input.disabled) input.focus();
        }
    }

    function leadingSlash(value) {
        return /^\s*\/([\w.:-]+)(?=\s|$)/.exec(value);
    }

    function actionAvailable({ key }) {
        return currentActions()[key] && (key !== 'dictate' || dictation.isAvailable());
    }

    function draftSlash(value) {
        const match = leadingSlash(value);
        if (!match) return null;
        const remote = skillLookup?.sessionId === context?.sessionId ? skillLookup?.entries : null;
        const action = slashActions.find(item => item.name === match[1]);
        const entry = action ? (actionAvailable(action) ? action : null) : remote?.find(item => item.name === match[1]);
        return entry ? { match, entry } : null;
    }

    function syncSkillHighlight() {
        if (skillHighlight.hidden) return;
        skillHighlight.style.width = `${input.clientWidth}px`;
        skillHighlight.scrollTop = input.scrollTop;
        skillHighlight.scrollLeft = input.scrollLeft;
    }

    function renderSkillHighlight() {
        const value = input.value;
        if (!composingDraft && acceptedSlash && leadingSlash(value)?.[1] !== acceptedSlash) {
            acceptedSlash = undefined;
        }
        const slash = composingDraft ? null : draftSlash(value);
        skillHighlight.hidden = !slash;
        if (!slash) {
            skillHighlight.replaceChildren();
            return;
        }
        const { match, entry } = slash;
        const end = match[0].length;
        const name = match[1];
        const mark = element('mark');
        mark.dataset.category = entry.category;
        if (acceptedSlash === name) {
            const prefix = element('span', '/', 'chat-slash-prefix');
            prefix.append(slashIcon(entry.category));
            mark.append(prefix, name);
        } else {
            mark.textContent = `/${name}`;
        }
        skillHighlight.replaceChildren(value.slice(0, end - name.length - 1),
            mark, value.slice(end) + '\n');
        syncSkillHighlight();
    }

    function hideSkillMenu() {
        skillMatch = undefined;
        fileLookup = undefined;
        skillMenu.hidden = true;
        input.removeAttribute('aria-activedescendant');
    }

    function setActiveSkill(index) {
        skillOptions.children[activeSkill]?.setAttribute('aria-selected', 'false');
        activeSkill = index;
        const option = skillOptions.children[index];
        option.setAttribute('aria-selected', 'true');
        input.setAttribute('aria-activedescendant', option.id);
        option.scrollIntoView({ block: 'nearest' });
    }

    function insertSkill(name) {
        const { start, end } = skillMatch;
        const space = /^\s/.test(input.value.slice(end)) ? '' : ' ';
        input.setRangeText(`/${name}${space}`, start, end, 'end');
        acceptedSlash = name;
        hideSkillMenu();
        renderSkillHighlight();
    }

    async function attachProjectFile(file) {
        if (projectFileAttachment === context || !allowInteraction()) return;
        const opening = context;
        const draft = input.value;
        const { start, end } = skillMatch;
        hideSkillMenu();
        projectFileAttachment = opening;
        syncInteractionControls();
        try {
            const blob = await request(`project-files/attachment?${new URLSearchParams({ path: file })}`, undefined, { blob: true });
            if (context !== opening || !dialog.open) return;
            const selected = new File([blob], file.split('/').at(-1), { type: blob.type });
            if (await addFiles([selected]) && context === opening && input.value === draft) {
                input.setRangeText('', start, end, 'end');
                renderSkillHighlight();
                if (skillMatch?.kind === 'file') hideSkillMenu();
            }
        } catch (error) {
            if (context === opening && dialog.open) showError(`Cannot attach "${file}": ${error.message}`);
        } finally {
            if (projectFileAttachment === opening) projectFileAttachment = undefined;
            if (context === opening && dialog.open) syncInteractionControls();
        }
    }

    function renderSlashOptions(match) {
        if (match?.kind !== 'slash' || skillMatch !== match) return;
        const lookup = skillLookup;
        const remote = lookup?.entries ?? [];
        const actions = slashActions.filter(actionAvailable);
        const reserved = new Set(slashActions.map(item => item.name));
        const commands = remote.filter(item => item.category === 'command' && (view?.status !== 'busy' || item.allowDuringAgentExecution));
        for (const command of remote) if (command.category === 'command') reserved.add(command.name);
        const skills = remote.filter(item => item.category === 'skill' && !reserved.has(item.name));
        const matches = [...actions, ...commands, ...skills].filter(item => item.name.toLowerCase().includes(match.query));
        const status = lookup?.error || (!lookup?.entries ? 'Loading slash suggestions\u2026'
            : matches.length ? '' : 'No matching slash entries.');
        renderAutocomplete(matches, status, entry => insertSkill(entry.name));
    }

    function renderAutocomplete(matches, status, select) {
        const keys = matches.map(item => `${item.category}:${item.name}`);
        const existing = [...skillOptions.children];
        if (keys.length !== existing.length || keys.some((key, index) => key !== existing[index].dataset.key)) {
            const previous = existing[activeSkill]?.dataset.key;
            const options = matches.map((entry, index) => {
                const option = element('li');
                option.id = `chat-skill-option-${index}`;
                option.dataset.key = keys[index];
                option.dataset.category = entry.category;
                option.setAttribute('role', 'option');
                option.setAttribute('aria-selected', 'false');
                const text = entry.category === 'file' ? entry.name : `/${entry.name}`;
                const label = `${entry.category}: ${text}${entry.description ? ` \u2014 ${entry.description}` : ''}`;
                option.setAttribute('aria-label', label);
                option.title = label;
                option.append(slashIcon(entry.category), element('strong', text));
                if (entry.description) option.append(element('span', entry.description));
                option.addEventListener('mousedown', event => event.preventDefault());
                option.addEventListener('click', () => select(entry));
                return option;
            });
            skillOptions.replaceChildren(...options);
            activeSkill = -1;
            input.removeAttribute('aria-activedescendant');
            if (options.length) setActiveSkill(Math.max(0, keys.indexOf(previous)));
        }
        skillStatus.hidden = !status;
        skillStatus.textContent = status;
    }

    function openAutocomplete(match, label) {
        skillMatch = match;
        skillMenu.hidden = false;
        skillOptions.setAttribute('aria-label', label);
        input.removeAttribute('aria-activedescendant');
        activeSkill = -1;
        skillOptions.replaceChildren();
    }

    async function updateFileMenu(match) {
        openAutocomplete(match, 'Project file suggestions');
        renderAutocomplete([], 'Loading project files\u2026');
        fileLookup ??= request('project-files');
        const lookup = fileLookup;
        try {
            const files = await lookup;
            if (skillMatch !== match) return;
            const matches = [];
            for (const name of files) {
                if (name.toLowerCase().includes(match.query)) matches.push({ category: 'file', name });
                if (matches.length === 100) break;
            }
            renderAutocomplete(matches, matches.length ? '' : 'No matching project files.', entry => void attachProjectFile(entry.name));
        } catch (error) {
            if (fileLookup === lookup) fileLookup = undefined;
            if (skillMatch === match) renderAutocomplete([], `Could not load project files: ${error.message}`);
        }
    }

    async function updateSkillMenu({ showMenu = true } = {}) {
        renderSkillHighlight();
        const opening = context;
        const caret = input.selectionStart;
        if (opening && showMenu && !composingDraft && !input.readOnly && !input.disabled
            && caret === input.selectionEnd) {
            const file = /(<[^<>\r\n]*)$/.exec(input.value.slice(0, caret));
            if (file) {
                await updateFileMenu({ kind: 'file', start: caret - file[1].length, end: caret,
                    query: file[1].slice(1).trim().replaceAll('\\', '/').toLowerCase() });
                return;
            }
        }
        const token = /^\s*(\/[\w.:-]*)/.exec(input.value);
        const start = token ? token[0].length - token[1].length : 0;
        const end = token?.[0].length;
        if (!opening || input.readOnly || input.disabled || !token) {
            hideSkillMenu();
            return;
        }
        const match = showMenu && caret > start && caret <= end && caret === input.selectionEnd
            ? { kind: 'slash', start, end, query: input.value.slice(start + 1, caret).toLowerCase() } : undefined;
        if (match) {
            fileLookup = undefined;
            openAutocomplete(match, 'Slash suggestions: actions, Copilot commands, and skills');
        } else {
            hideSkillMenu();
            if (token[1].length === 1) return;
        }
        const sessionId = opening.sessionId;
        if (!skillLookup || skillLookup.sessionId !== sessionId) {
            const query = sessionId ? `?${new URLSearchParams({ sessionId })}` : '';
            const lookup = { sessionId };
            const sources = [['skill', request(`agent/skills${query}`)]];
            if (sessionId) sources.unshift(['command', request(`agent/commands${query}`)]);
            lookup.promise = Promise.allSettled(sources.map(([, result]) => result)).then(results => {
                const errors = [];
                lookup.entries = results.flatMap((result, index) => {
                    const [category] = sources[index];
                    if (result.status === 'fulfilled') return result.value.map(item => ({ ...item, category }));
                    errors.push(`Could not load ${category}s: ${result.reason.message}`);
                    return [];
                });
                lookup.error = errors.join(' ');
            });
            skillLookup = lookup;
        }
        const lookup = skillLookup;
        renderSlashOptions(match);
        if (lookup.entries) return;
        await lookup.promise;
        if (skillLookup !== lookup || context !== opening || opening.sessionId !== sessionId) return;
        renderSkillHighlight();
        renderSlashOptions(match);
    }

    new ResizeObserver(syncSkillHighlight).observe(input);
    input.addEventListener('scroll', syncSkillHighlight);
    input.addEventListener('input', event => { if (!event.isComposing) void updateSkillMenu(); });
    input.addEventListener('compositionstart', () => {
        composingDraft = true;
        skillHighlight.hidden = true;
    });
    input.addEventListener('compositionend', () => {
        composingDraft = false;
        void updateSkillMenu();
    });
    input.addEventListener('click', () => void updateSkillMenu());
    input.addEventListener('blur', hideSkillMenu);
    $('#chat-composer').onsubmit = event => {
        event.preventDefault();
        void submit();
    };
    input.addEventListener('keydown', event => {
        if (!skillMenu.hidden && !event.isComposing && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
            if (event.key === 'Escape') {
                event.preventDefault();
                hideSkillMenu();
                return;
            }
            const count = skillOptions.children.length;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (count) setActiveSkill((activeSkill + (event.key === 'ArrowDown' ? 1 : count - 1)) % count);
                return;
            }
            if (event.key === 'Enter') {
                event.preventDefault();
                if (count) skillOptions.children[activeSkill].click();
                return;
            }
        }
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            void submit();
        }
    });
    $('#chat-stop').onclick = async () => {
        if (!allowInteraction()) {
            return;
        }
        if (!currentActions().stop) return;
        try {
            await request('agent/abort', { sessionId: context.sessionId });
        } catch (error) {
            showError(error.message);
        }
    };
    function close() {
        dictation.cancel();
        hideSkillMenu();
        subagentPreview.hide();
        for (const animation of readOnlyBadge.getAnimations({ subtree: true })) animation.cancel();
        source?.close();
        source = undefined;
        clearInterval(view?.timer);
        clearSessionInfo();
        setLoading(false);
        dialog.close();
    }
    $('#chat-close').onclick = () => { if (!context?.setup) close(); };
    $('#chat-continue').onclick = () => void submit({ resume: true });
    $('#chat-finish-more').onclick = () => {
        const details = $('#chat-finish-details');
        setFoldable($('#chat-finish-more'), details, details.inert);
        if (!details.inert) {
            $('#chat-finish-notes').focus({ preventScroll: true });
        }
    };
    completeButton.onclick = async () => {
        if (!allowInteraction()) {
            return;
        }
        if (!currentActions().complete) return;
        const completing = context;
        const notes = $('#chat-finish-notes').value;
        if (needsDeliveryVerification(finish.status) && !notes.trim()) {
            setFoldable($('#chat-finish-more'), $('#chat-finish-details'), true);
            $('#chat-finish-notes').focus({ preventScroll: true });
            showError('Delivery was interrupted: note what you verified in the chat before completing the step.');
            return;
        }
        const completion = { released: false };
        completing.completing = completion;
        setCompleting(true);
        syncInteractionControls();
        showError(null);
        try {
            if (await finish.complete({ notes, evidence: evidence.value() }) && context === completing && dialog.open) {
                animateCompletedChat();
                source?.close();
                source = undefined;
            }
        } catch (error) {
            if (context === completing && dialog.open) {
                if (completion.released) setStatus('released');
                showError(error.message);
            }
        } finally {
            completing.completing = null;
            if (context === completing) {
                setCompleting(false);
                syncInteractionControls();
            }
        }
    };
    $('#chat-finish-retry').onclick = async () => {
        if (!allowInteraction()) {
            return;
        }
        if (!currentActions().retry) return;
        if (window.confirm('Check the chat first. A request may already be queued or running. Only continue if it is safe to invoke this skill again. Allow retry?')
            && await finish.retry()) {
            close();
        }
    };
    dialog.addEventListener('cancel', event => {
        event.preventDefault();
        if (!skillMenu.hidden) {
            hideSkillMenu();
            return;
        }
        if (pickerMenu.matches(':popover-open')) {
            pickerMenu.hidePopover();
            return;
        }
        if (infoPopover.matches(':popover-open')) {
            infoPopover.hidePopover();
            infoButton.focus();
            return;
        }
        if (subagentPreview.hide()) return;
        if (!context?.setup) close();
    });

    function watchCompletion(sessionId, target, reportProgress) {
        target.replaceChildren();
        const transcript = createTranscript(target);
        const stream = new EventSource(`/api/agent/events?${new URLSearchParams({ sessionId, token })}`);
        const { promise: ready, resolve, reject } = Promise.withResolvers();
        const timer = setTimeout(() => reject(new Error('Timed out connecting to the summary session.')), 10000);
        let connected = false;
        stream.onmessage = message => {
            const event = JSON.parse(message.data);
            if (event.type === 'workbench.snapshot') {
                connected = true;
                clearTimeout(timer);
                resolve();
                return;
            }
            if (event.type === 'workbench.error') {
                if (!connected) reject(new Error(event.data.message));
                else reportProgress(event.data.message);
                return;
            }
            if (!connected || event.agentId || event.data?.parentToolCallId) return;
            if (event.type === 'assistant.intent' && event.data.intent) reportProgress(event.data.intent);
            if (['user.message', 'assistant.message', 'assistant.message_delta', 'assistant.reasoning',
                'assistant.reasoning_delta', 'tool.execution_start', 'tool.execution_complete'].includes(event.type)) {
                renderTranscriptEvent(event.type, event.data, transcript);
            }
        };
        stream.onerror = () => {
            if (!connected) reject(new Error('Cannot connect to the summary session.'));
            else reportProgress('Live updates interrupted. Waiting for the summary run to finish.');
        };
        return { ready, close: () => { clearTimeout(timer); stream.close(); } };
    }

    return { openStart, openLive, close, watchCompletion, showError, isOpen: () => dialog.open };
}
