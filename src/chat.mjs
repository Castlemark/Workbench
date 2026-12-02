import { createTranscriptRenderer, firstSummaryLine } from './chat-transcript.mjs';
export { toolGroupTitle } from './chat-transcript.mjs';
import { evidenceInputs } from './context.mjs';
import { attachTip, hideTip } from './tooltip.mjs';
import { createTicketGraph, pickaxe } from './graph.mjs';
import { installDiffPreview, installSubagentPreview } from './preview.mjs';
import { installDictation } from './dictation.mjs';
import { sessionFinishPanel, sessionTurnStatus } from './session-status.mjs';
import { hasStepDelivery, isStepDeliveryUncertain, needsDeliveryVerification, restorableChat } from './step-state.mjs';
import { createChatSession, createSessionFeed } from './chat-session.mjs';
import { createPendingRequests } from './chat-requests.mjs';
import { createDownloadCard } from './download-card.mjs';
import { createComposerAttachments } from './chat-attachments.mjs';
import { acceptsStepSkillInput } from './workflows.mjs';
import { readHandoffDraft } from './markdown.mjs';
import { createMotionVisibilityObserver, motionAllowed } from './motion.mjs';

const $ = selector => document.querySelector(selector);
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

export function chatActions({ readOnly, starting, stepSkill, completing, loading, submitting, attaching, deliveryUncertain,
    compacting, status, sessionId, hasSnapshot, waiting, finishStatus, resuming, freestyle }) {
    const editable = !readOnly && !completing;
    const canSubmit = editable && !waiting && !loading && !submitting && !attaching && !deliveryUncertain && !compacting;
    const resumeOnly = !freestyle && !starting && !readOnly && (status === 'stopped' || resuming);
    const send = canSubmit && !resumeOnly;
    const inputDisabled = resumeOnly || Boolean(waiting || (starting && !acceptsStepSkillInput(stepSkill)));
    const panel = freestyle ? null : sessionFinishPanel({
        status, ready: !readOnly && sessionId && hasSnapshot && !loading && !waiting, canComplete: hasStepDelivery(finishStatus)
    });
    return {
        editable, send, panel, inputDisabled,
        attach: editable && !waiting,
        dictate: send && !inputDisabled,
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

function observeChatMotion(...dialogs) {
    const selector = '.chat-tool > summary, .chat-subagent';
    const visibility = createMotionVisibilityObserver();
    const inChat = node => dialogs.some(dialog => dialog.contains(node));
    const visit = (root, callback) => {
        if (!(root instanceof Element)) return;
        if (root.matches(selector) || root.hasAttribute('data-motion-offscreen')) callback(root);
        for (const target of root.querySelectorAll(selector)) callback(target);
    };
    const changes = new MutationObserver(records => {
        const added = new Set();
        const removed = new Set();
        for (const record of records) {
            for (const node of record.addedNodes) visit(node, target => added.add(target));
            for (const node of record.removedNodes) visit(node, target => removed.add(target));
        }
        for (const target of removed) {
            if (inChat(target)) continue;
            visibility.unobserve(target);
            target.removeAttribute('data-motion-offscreen');
        }
        for (const target of added) {
            if (inChat(target)) visibility.observe(target);
        }
    });
    for (const dialog of dialogs) {
        visit(dialog, target => visibility.observe(target));
        changes.observe(dialog, { childList: true, subtree: true });
    }
}

export function createChat({ token, request, restoreChat }) {
    const dialog = $('#chat-dialog');
    observeChatMotion(dialog, $('#complete-workflow-dialog'));
    const log = $('#chat-log');
    const loading = $('#chat-loading');
    const readOnlyBadge = $('#chat-read-only');
    const restoreButton = $('#chat-restore');
    const completeButton = $('#chat-finish-complete');
    const outcomeNotes = $('#chat-finish-notes');
    const trackerRow = $('#chat-finish-tracker');
    const trackerSelect = trackerRow.querySelector('select');
    const trackerHint = $('#chat-finish-tracker-hint');
    let trackerChoice;
    trackerSelect.onchange = () => {
        trackerChoice = trackerSelect.value;
        renderTrackerFolder(currentActions().panel === 'complete');
    };
    let handoffStep = false;
    let handoffDraft = null;
    const completeLabel = completeButton.textContent;
    const intent = $('#chat-intent');
    const intentLabel = intent.querySelector('span');
    const defaultIntent = intentLabel.textContent;
    intent.prepend(pickaxe('busy'));
    const subagents = $('#chat-subagents');
    const delegatedCount = $('#chat-delegated-count');
    const subagentList = subagents.querySelector('ul');
    const subagentPreview = installSubagentPreview(dialog, intent);
    const ticketPanel = $('#chat-tickets');
    const renderTickets = createTicketGraph(ticketPanel, (source, node) => {
        subagentPreview.attach(() => {
            let latest;
            for (const agent of view.subagents.values()) {
                if (agent.ticketSource === source && (!latest || agent.startedAt >= latest.startedAt)) latest = agent;
            }
            return latest;
        }, node, { focusPreview: true });
    });
    const showDiffPreview = installDiffPreview(dialog, log);
    const turnDiff = $('#chat-turn-diff');
    const { append: appendToTranscript, markdown, nearBottom: transcriptNearBottom, duringReplay, isReplaying, stackSummary, createTranscript, appendPreviousStepDivider, withMotion, trackResize,
        appendMessageAttachments, appendResumed, groupFinishedSummaries, updateToolGroup, renderMessage, makeToolRow, finishToolRow,
        linkDependentAction, describeRow, showProgress, clearProgress, stampMessage, stampSummary, syncStackTime, renderTurnDiff,
        dropQueuedTranscriptRenders, flushQueuedTranscriptRenders } =
        createTranscriptRenderer({ log, showDiffPreview, summaryIcon, toolPreview, subagentStateLabels,
            loadMedia: ({ sessionId, id }) => request(`agent/media?${new URLSearchParams({ sessionId, id })}`, undefined, { blob: true })
        });
    const pendingRequests = $('#chat-pending-requests');
    const updatePendingRequests = createPendingRequests($('#chat-pending-reveal'), pendingRequests, {
        getView: () => view,
        isLoading: () => session.loading,
        afterSwitch: () => { if (isReadOnly()) syncInteractionControls(); }
    });
    const renderPendingRequests = (index, closingCard) => {
        if (!isReplaying()) updatePendingRequests(index, closingCard);
    };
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
    const desktopUse = $('#chat-desktop-computer-use');
    const desktopUseControl = $('#chat-desktop-computer-use-control');
    const unavailableEffort = pickers.effort.options[0];
    let catalog;
    let catalogRequest;
    let pricedCatalog;
    let settingsInitialized = false;
    let context;
    const session = createChatSession(token, syncSessionControls);
    const attachments = createComposerAttachments($('#chat-attachments'), {
        getScope: () => context,
        canEdit: () => dialog.open && allowInteraction() && currentActions().attach,
        showError
    });
    let settings = { agent: null, mode: 'interactive', permissionMode: 'manual', model: null, effort: null, contextTier: null };
    let view;
    let renderingOlderHistory = false;
    let stopHistoryPaging;
    const append = (node, target = view?.log ?? log) => appendToTranscript(node, target);
    const nearBottom = (target = view?.log ?? log) => transcriptNearBottom(target);
    let chatTornDown = true;
    let info;
    let finish = null;
    let evidence = evidenceInputs();
    let skillLookup;
    let composingDraft = false;
    let acceptedSlash;
    let skillMatch;
    let fileLookup;
    let projectFileAttachment;
    let activeSkill = -1;
    let autocompleteOptions = [];

    function isReadOnly() {
        return !context || context.readOnly || view?.status === 'released';
    }

    function sessionInteractionReady() {
        const draftOnly = context?.starting || (context?.freestyle && !context.sessionId);
        const openingFreestyle = context?.freestyle && !context.sessionId
            && (session.submitting || session.deliveryUncertain);
        return !session.loading && !context?.desktopConnecting && !openingFreestyle
            && Boolean(draftOnly ? context.catalogReady && !context.checkingFreestyle : session.hasSnapshot);
    }

    function currentActions() {
        return chatActions({
            readOnly: isReadOnly(), starting: context?.starting, stepSkill: context?.skill, completing: context?.completing,
            loading: !sessionInteractionReady(),
            submitting: session.submitting, attaching: projectFileAttachment !== undefined && projectFileAttachment === context,
            deliveryUncertain: session.deliveryUncertain || Boolean(context?.unconfirmedTurn), compacting: info?.compacting,
            status: view?.status, sessionId: context?.sessionId, hasSnapshot: session.hasSnapshot,
            waiting: view?.pending.size > 0 || Boolean(context?.branchQuestion), finishStatus: finish?.status, resuming: session.resuming,
            freestyle: context?.freestyle
        });
    }

    function allowInteraction() {
        if (!sessionInteractionReady()) return false;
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
        const waitingForSession = !sessionInteractionReady();
        dialog.dataset.readOnly = String(readOnly);
        dialog.dataset.starting = String(starting);
        readOnlyBadge.hidden = !readOnly;
        syncRestoreButton();
        input.readOnly = waitingForSession || !actions.editable;
        input.disabled = actions.inputDisabled;
        if (input.readOnly || input.disabled) hideSkillMenu();
        sendButton.disabled = !actions.send;
        dictation.setDisabled(!actions.dictate);
        $('#chat-attach').disabled = waitingForSession || !actions.attach;
        $('#chat-continue').disabled = !actions.continueSession;
        $('#chat-files').disabled = waitingForSession || !actions.attach;
        $('#chat-attachments').inert = waitingForSession || !actions.attach;
        $('#chat-session-change').disabled = readOnly;
        desktopUseControl.hidden = readOnly || starting || context?.setup || !context?.desktopUse;
        desktopUse.disabled = waitingForSession || context?.desktopConnecting ||
            view?.pending.size > 0 || !['idle', 'stopped'].includes(view?.status);
        desktopUse.checked = context?.desktopUse?.enabled === true;
        desktopUseControl.title = context?.desktopUse?.reason ?? 'Desktop computer use';
        for (const [key, picker] of Object.entries(pickers)) {
            picker.disabled = readOnly || waitingForSession || !context.catalogReady ||
                (key === 'effort'
                && !(catalog?.models.find(model => model.id === settings.model)?.efforts ?? []).length);
        }

        if (readOnly) {
            if (pickerMenu.matches(':popover-open')) {
                pickerMenu.hidePopover();
            }
            for (const control of dialog.querySelectorAll('.chat-card button:not(.chat-request-pager button), .chat-card textarea, .chat-card select')) {
                control.disabled = true;
            }
        }
        $('#chat-stop').hidden = waitingForSession || !actions.stop;
        syncSessionInfoControls(actions);
        renderFinish(actions);
        renderSlashOptions(skillMatch);
    }

    function syncRestoreButton() {
        restoreButton.hidden = !isReadOnly() || !context?.restoreId;
        restoreButton.disabled = Boolean(context?.restoring || context?.completing);
        restoreButton.textContent = context?.restoring ? 'Restoring\u2026' : 'Restore chat';
    }

    function syncRestore(work) {
        const restore = restorableChat(work);
        context.restoreId = restore?.sessionId === context.sessionId && restore?.stepId === context.stepId
            ? restore?.id : undefined;
        syncRestoreButton();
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
        renderTrackerFolder(panel === 'complete');
        if (panel !== 'complete') {
            return;
        }
        const interrupted = isStepDeliveryUncertain(finish.status);
        $('#chat-finish-hint').textContent = interrupted
            ? 'Delivery may have been interrupted. Check the chat, note what you verified under More, then complete the step or allow a retry.'
            : context?.setup ? 'Review the configuration, then finish setup to unlock workflows.'
                : `Review the agent's work, then complete this step${finish.choosesPath ? ' and pick the next path in the chart' : ''}.`;
    }

    function proposedTrackerFolder() {
        return handoffDraft?.split('\n', 1)[0].match(/^Tracker folder:[ \t]*(.+)$/i)?.[1].trim();
    }

    function renderTrackerFolder(show) {
        const tracker = show && finish?.tracker?.();
        const proposed = proposedTrackerFolder();
        trackerRow.hidden = !tracker || Boolean(tracker.saved)
            || (!tracker.suggested && !(tracker.allowUnlinkedSelection
                ? proposed || tracker.folders.length
                : tracker.folders.includes(proposed)));
        if (trackerRow.hidden) {
            trackerSelect.value = '';
            return;
        }
        const choices = ['', ...tracker.folders];
        if (JSON.stringify(choices) !== JSON.stringify(Array.from(trackerSelect.options, option => option.value))) {
            trackerSelect.replaceChildren(...choices.map(folder => new Option(folder || 'Choose a tracker folder', folder)));
        }
        const selected = trackerChoice ?? proposed ?? tracker.suggested ?? '';
        trackerSelect.value = choices.includes(selected) ? selected : '';
        const details = $('#chat-finish-details');
        const underMore = details.contains(trackerRow);
        if (Boolean(trackerSelect.value) !== underMore) {
            const focused = document.activeElement === trackerSelect;
            if (trackerSelect.value) {
                $('#chat-finish-notes').after(trackerRow);
            } else {
                details.before(trackerRow);
            }
            if (focused) {
                (trackerSelect.value && details.inert ? $('#chat-finish-more') : trackerSelect).focus({ preventScroll: true });
            }
        }
        trackerHint.textContent = proposed && !choices.includes(proposed)
            ? `Workbench hasn’t found ${proposed}. Choose a discovered folder or refresh the dashboard.`
            : 'Saved when you complete the step.';
    }

    function resetFinish() {
        outcomeNotes.value = '';
        trackerChoice = undefined;
        trackerRow.hidden = true;
        handoffStep = false;
        handoffDraft = null;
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
        dropQueuedTranscriptRenders();
        stopHistoryPaging?.();
        subagentPreview.hide();
        $('#diff-preview:popover-open')?.hidePopover();
        renderTurnDiff(turnDiff);
        clearInterval(view?.timer);
        view = { ...createTranscript(log), cards: new Map(), inputTools: new Map(), subagents: new Map(), subagentIds: new Map(), pending: new Set(), status: 'idle', timer: null, stepTitle: null };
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

    function syncSessionControls() {
        loading.hidden = !session.loading;
        log.setAttribute('aria-busy', String(session.loading));
        syncInteractionControls();
        syncWorkingIndicator();
    }

    function syncWorkingIndicator() {
        if (isReplaying() || renderingOlderHistory) return;
        const readOnly = isReadOnly();
        intent.hidden = readOnly || session.loading || !session.hasSnapshot || view?.status !== 'busy' || view.pending.size > 0;
        const running = readOnly ? 0 : subagentList.childElementCount;
        subagents.hidden = session.loading || !running;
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
        if (renderingOlderHistory) return;
        if (status === 'released') {
            context.readOnly = true;
        }
        const state = context?.checkingFreestyle || status === 'unavailable' ? status
            : !context?.sessionId ? 'next' : isReadOnly() ? 'released' : view.pending.size ? 'waiting' : status;
        if (status !== 'busy' || state === 'released') {
            intentLabel.textContent = defaultIntent;
            clearProgress();
        }
        if (isReplaying()) return;
        const label = { next: 'Not started', waiting: 'Needs your input', busy: 'Working', released: 'Closed',
            stopped: 'Stopped', loading: 'Connecting', 'retry-open': 'Retry needed', unavailable: 'Unavailable', idle: 'Idle' }[state] ?? 'Idle';
        const pill = $('#chat-status');
        pill.textContent = label;
        pill.dataset.state = state;
        chatHeader.dataset.state = state;
        statusIcon.dataset.motion = state;
        syncInteractionControls();
        syncWorkingIndicator();
    }

    function animateCompletedChat() {
        const animate = motionAllowed();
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
    }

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

    let unavailableAgentOption;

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

    function syncAgentPicker() {
        const select = pickers.agent;
        const current = settings.agent ?? '';
        const unavailable = current && catalog && !catalog.agents.some(agent => agent.name === current);
        if (!unavailable || unavailableAgentOption?.value !== current) {
            unavailableAgentOption?.remove();
            unavailableAgentOption = undefined;
            if (unavailable) {
                unavailableAgentOption = option(current, `${current} (unavailable)`);
                unavailableAgentOption.hidden = true;
                unavailableAgentOption.disabled = true;
                select.append(unavailableAgentOption);
            }
        }
        select.value = current;
        describePicker(select, 'Agent profile');
    }

    function syncPickers() {
        if (isReplaying()) return;
        syncAgentPicker();
        pickers.mode.value = settings.mode;
        pickers.permissionMode.value = settings.permissionMode;
        pickers.model.value = settings.model ?? '';
        describePicker(pickers.permissionMode, 'Permissions');
        syncEffortPicker();
        dialog.dataset.mode = settings.mode;
        syncInteractionControls();
    }

    async function changeSetting(key, value) {
        if (!allowInteraction() || !context.catalogReady) {
            return;
        }
        const opening = context;
        const previous = settings;
        const next = { ...settings, [key]: value || null };
        if (key === 'model') {
            const efforts = catalog.models.find(model => model.id === next.model)?.efforts ?? [];
            next.effort = efforts.includes(next.effort) ? next.effort : null;
            next.contextTier = null;
        }
        if (key === 'mode' || key === 'permissionMode') {
            next[key] = value;
        }
        const liveChat = opening.sessionId && !opening.starting;
        const waitForConfirmation = liveChat && key === 'permissionMode';
        if (!waitForConfirmation) settings = next;
        syncPickers();
        if (!liveChat) {
            return;
        }
        const changes = key === 'model' ? { model: next.model, effort: next.effort, contextTier: null } : { [key]: next[key] };
        try {
            showError(null);
            const result = await request('agent/settings', { sessionId: opening.sessionId, ...changes });
            if (context !== opening || !dialog.open) return;
            settings = result.settings;
            syncPickers();
            if (key === 'model' || key === 'contextTier') {
                queueSessionInfo();
            }
        } catch (error) {
            if (context !== opening || !dialog.open) return;
            if (!waitForConfirmation) {
                const rollback = Object.keys(changes).filter(field => settings[field] === next[field]);
                settings = { ...settings, ...Object.fromEntries(rollback.map(field => [field, previous[field]])) };
            }
            syncPickers();
            showError(error.message);
        }
    }

    for (const [key, picker] of Object.entries(pickers)) {
        picker.onchange = () => { void changeSetting(key, picker.value); };
    }

    desktopUse.onchange = async () => {
        const opening = context;
        if (desktopUse.disabled || !allowInteraction()) {
            syncInteractionControls();
            return;
        }
        const enabled = desktopUse.checked;
        opening.desktopConnecting = true;
        syncInteractionControls();
        try {
            showError(null);
            const result = await request('agent/desktop-computer-use', { sessionId: opening.sessionId, enabled });
            if (context !== opening || !dialog.open) return;
            opening.desktopUse = result.desktopUse;
            settings = result.settings;
            syncPickers();
        } catch (error) {
            if (context === opening && dialog.open) showError(error.message);
        } finally {
            opening.desktopConnecting = false;
            if (context === opening && dialog.open) syncInteractionControls();
        }
    };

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
        const key = settings.contextTier === 'long_context' ? 'longContextPricing' : 'pricing';
        details.addEventListener('toggle', async () => {
            if (!details.open || details.childElementCount > 1) return;
            const status = element('p', 'Loading token prices\u2026');
            details.append(status);
            try {
                pricedCatalog ??= request('agent/catalog').catch(error => {
                    pricedCatalog = undefined;
                    throw error;
                });
                const { models } = await pricedCatalog;
                status.remove();
                appendPricing(details, models.find(candidate => candidate.id === model?.id)?.[key]);
            } catch (error) {
                status.textContent = `Cannot load token prices: ${error.message}`;
            }
        });
        return details;
    }

    function appendPricing(details, pricing) {
        if (!pricing) {
            details.append(element('p', 'No token prices reported for this model.'));
            return;
        }
        details.append(element('p', `Credits per ${tokenCount.format(pricing.batchSize)} tokens`));
        const rows = element('dl');
        for (const [key, label] of [['input', 'Input'], ['output', 'Output'], ['cacheRead', 'Cache Read'], ['cacheWrite', 'Cache Write']]) {
            const rate = pricing.credits[key];
            if (rate !== undefined) rows.append(element('dt', label), element('dd', priceCount.format(rate)));
        }
        details.append(rows);
    }

    function openPickerMenu(select) {
        if (!allowInteraction() || !context.catalogReady) {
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
        pickerMenu.firstElementChild.replaceChildren(...sections.flatMap((section, index) => index ? [element('hr'), section] : [section]));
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

    const addFiles = attachments.add;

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
        if (currentActions().attach && event.dataTransfer?.types.includes('Files')) {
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

    function appendSessionAction(label, timestamp) {
        const bubble = element('div', undefined, 'chat-message user');
        bubble.append(element('p', label, 'chat-tool-title'));
        stampMessage(bubble, timestamp);
        append(bubble);
    }

    function toolRow(data, transcript) {
        const target = data.targetAgentId && view.subagentIds.get(data.targetAgentId);
        const preview = [data.targetAgentId && (target?.assignment || 'Subagent'), data.summary].filter(Boolean).join(': ');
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
        syncStackTime(stack);
        view.tools.delete(toolCallId);
    }

    function completeTool(data, transcript, timestamp) {
        const row = transcript.tools.get(data.toolCallId);
        if (!row) {
            return;
        }
        finishToolRow(row, data, timestamp);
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
        if (renderingOlderHistory) return;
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
        name.textContent = agent.assignment;
        name.setAttribute('aria-label', `Preview subagent chat: ${name.textContent}`);
        row.querySelector('.chat-subagent-state').textContent = subagentStateLabels.running;
        const activity = row.querySelector('.chat-subagent-activity');
        activity.textContent = agent.activity;
        activity.title = activity.textContent;
        activity.hidden = !activity.textContent;
        updateSubagentTime(agent);
        subagentPreview.refresh(agent, follow);
    }

    function renderSubagentLaunch(agent, timestamp) {
        const assignment = agent.assignment;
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
        trackResize(row);
        stampSummary(row, timestamp);
        if (group) group.replaceWith(...row.parentElement.children);

        row.dataset.launchState = agent.state;
        row.querySelector('.visually-hidden').textContent = subagentStateLabels[agent.state];
        row.classList.remove('neutral', 'succeeded', 'failed');
        row.classList.add(agent.state === 'running' ? 'neutral' : agent.state === 'done' ? 'succeeded' : 'failed');
        // Regroup the changed row and the runs on either side without changing launch order.
        for (const candidate of [row, previous, next]) {
            if (!candidate) continue;
            const regrouped = groupFinishedSummaries(candidate, view.log);
            if (regrouped && group?.open) regrouped.open = true;
        }
        if (!renderingOlderHistory) subagentPreview.place();
        if (stick) log.scrollTop = log.scrollHeight;
    }

    function attachDispatch(agent, tool) {
        const stick = nearBottom();
        const parent = tool.parentElement;
        const stack = tool.closest('.chat-summary-stack');
        trackResize(tool);
        agent.assignment = tool.dataset.summary || 'Subagent';
        agent.ticketSource = tool.dataset.ticketSource;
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
        }
        syncStackTime(stack);
        renderSubagent(agent);
        if (agent.launchRow) renderSubagentLaunch(agent);
        if (stick) log.scrollTop = log.scrollHeight;
    }

    function subagentFor(event) {
        return view.subagents.get(event.data?.parentToolCallId)
            ?? view.subagentIds.get(event.agentId)
            ?? view.subagents.get(event.agentId);
    }

    function renderTranscriptEvent({ type, data, timestamp }, transcript) {
        if (type === 'tool.execution_start') return toolRow(data, transcript);
        if (type === 'tool.execution_complete') return completeTool(data, transcript, timestamp);
        if (type === 'user.message' && transcript === view) {
            if (!renderingOlderHistory) {
                session.acknowledge(data.clientTurnId);
                if (context?.unconfirmedTurn && context.unconfirmedTurn === data.clientTurnId) {
                    context.unconfirmedTurn = undefined;
                    syncInteractionControls();
                }
            }
            if (data.request?.kind === 'resume' || (!data.request && data.content === resumePrompt && !data.attachments?.length)) {
                appendResumed(data.content, timestamp, transcript.log);
                return;
            }
        }
        renderMessage(type, data, transcript, timestamp);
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

    function cancelRunningSubagents(timestamp) {
        const endedAt = Date.parse(timestamp) || Date.now();
        for (const agent of view.subagents.values()) {
            if (agent.state !== 'running') continue;
            agent.state = 'cancelled';
            agent.durationMs = Math.max(0, endedAt - agent.startedAt);
            renderSubagent(agent);
            renderSubagentLaunch(agent, timestamp);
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

    const downloadOutcomes = {
        ready: { label: 'Verified', tone: 'succeeded' },
        declined: { label: 'Download declined', tone: 'neutral' },
        cancelled: { label: 'Download cancelled', tone: 'neutral' },
        failed: { label: 'Download failed', tone: 'failed' }
    };
    const buildOutcomes = {
        ready: { label: 'Build succeeded', tone: 'succeeded' },
        declined: { label: 'Build declined', tone: 'neutral' },
        cancelled: { label: 'Build cancelled', tone: 'neutral' },
        failed: { label: 'Build failed', tone: 'failed' }
    };

    function downloadCard(data) {
        return createDownloadCard(data, (card, decision) => respond(card, { kind: 'download', requestId: data.requestId, decision }));
    }

    function inputCard(data, answer = (card, value) => respond(card, { kind: 'input', requestId: data.requestId, answer: value })) {
        const card = element('div', undefined, 'chat-card question');
        const heading = element('div', undefined, 'chat-request-heading');
        heading.append(element('p', data.dotnetScope ? '.NET ANALYSIS SCOPE' : 'QUESTION / WAITING FOR ANSWER', 'eyebrow'));
        card.append(heading, element('div', undefined, 'markdown-body'));
        markdown(card.lastChild, data.question);
        const actions = element('div', undefined, 'chat-choices');
        const recommendedIndex = data.dotnetScope ? -1 : data.choices.findIndex(choice => /recommended/i.test(choice));
        for (const [index, choice] of data.choices.entries()) {
            actions.append(button(choice, index === recommendedIndex ? 'primary' : 'quiet', () => answer(card, choice)));
        }
        if (data.dotnetScope) {
            actions.append(button('Dismiss', 'quiet', () => respond(card, { kind: 'input', requestId: data.requestId, dismissed: true })));
        }
        card.append(actions);
        if (data.allowFreeform) {
            const form = element('form', undefined, 'chat-freeform');
            const field = element('textarea');
            field.rows = 2;
            field.maxLength = 12000;
            field.placeholder = data.choices.length ? 'Or write your own answer\u2026' : 'Your answer\u2026';
            field.setAttribute('aria-label', 'Your answer');
            const submit = element('button', 'Answer', recommendedIndex === -1 ? 'primary' : 'quiet');
            submit.type = 'submit';
            form.append(field, submit);
            form.onsubmit = event => {
                event.preventDefault();
                if (field.value.trim()) {
                    answer(card, field.value.trim());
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

    function desktopApprovalCard(data) {
        const card = element('div', undefined, 'chat-card');
        const heading = element('div', undefined, 'chat-request-heading');
        heading.append(element('p', 'DESKTOP COMPUTER USE', 'eyebrow'));
        const actions = element('div', undefined, 'dialog-actions');
        const answer = (decision, choice) => respond(card, {
            kind: 'desktopApproval', requestId: data.requestId, decision, ...(choice === undefined ? {} : { choice })
        });
        const submit = button('Submit response', 'quiet', () => {
            if (!select || select.value !== '') void answer('submit', select ? Number(select.value) : undefined);
        });
        card.append(heading, element('p', data.message),
            element('p', 'The plugin determines the access granted. Workbench cannot verify that it is limited to this window or action.'));
        let select;
        if (data.choices.length) {
            select = element('select');
            select.setAttribute('aria-label', 'Plugin response');
            const placeholder = new Option('Choose a response', '');
            placeholder.disabled = true;
            select.append(placeholder, ...data.choices.map((label, index) => new Option(label, String(index))));
            select.value = '';
            submit.disabled = true;
            select.onchange = () => { submit.disabled = !select.value; };
            card.append(select);
        }
        actions.append(button('Decline', 'quiet', () => answer('decline')), submit);
        card.append(actions);
        return card;
    }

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
        if (answer.kind === 'download') return (answer.action === 'build' ? buildOutcomes : downloadOutcomes)[answer.outcome];
        if (answer.kind === 'desktopApproval') return {
            label: answer.decision === 'submit' ? 'Response submitted' : answer.decision === 'decline' ? 'Declined' : 'Dismissed',
            tone: 'neutral'
        };
        return answer.kind === 'permission' ? permissionOutcomes[answer.decision]
            : answer.kind === 'input' ? answer.dismissed ? { label: 'Dismissed', tone: 'neutral' }
                : { label: answer.answer, answer: answer.answer, tone: 'succeeded' }
                : answer.approved ? { label: answer.selectedAction ? actionLabel(answer.selectedAction) : 'Approved', tone: 'succeeded' }
                    : { label: 'Sent back for more planning', tone: 'neutral' };
    }

    // Once decided, a request card folds into a tool-style row; expanding it shows the original request.
    function compactCard(card, outcome) {
        const { kind, data } = card.request;
        const [title, summary] = kind === 'permission' ? [data.title, firstSummaryLine(data.detail) || data.intention]
            : kind === 'download' ? [data.title, data.reason]
                : kind === 'input' ? [data.dotnetScope ? '.NET analysis scope' : 'Question', firstSummaryLine(data.question)]
                : kind === 'desktopApproval' ? ['Desktop computer use', data.message]
                    : ['Plan', firstSummaryLine(data.summary)];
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
        if (kind === 'desktopApproval') card.querySelector('select')?.remove();
        card.querySelector('.permission-row:empty')?.remove();
        if (kind === 'download') card.querySelector('[role=status]')?.remove();
        if (kind === 'input') {
            if (!data.dotnetScope) card.querySelector('.eyebrow').textContent = 'QUESTION';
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
        card.classList.add('chat-summary-detail');
        card.replaceWith(row);
        row.append(line, card);
        stackSummary(row);
        const editGroup = kind === 'permission' && data.kind === 'write'
            ? { title: 'Edit file', outcome: outcome?.label } : undefined;
        groupFinishedSummaries(row, view.log, editGroup);
    }

    function resolveCard(requestId, outcome, toolCallId, timestamp) {
        const card = view.cards.get(requestId);
        if (view.pending.has(requestId)) {
            const index = requestId === view.selectedRequestId ? [...view.pending].indexOf(requestId) : 0;
            trackResize(card.request.anchor);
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
        const summary = card?.closest('.chat-request');
        if (summary) stampSummary(summary, timestamp);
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
        const controls = card.querySelectorAll('button:not(.chat-request-pager button), textarea, select');
        const disabled = Array.from(controls, control => control.disabled);
        controls.forEach(control => { control.disabled = true; });
        try {
            showError(null);
            await request('agent/respond', { sessionId: context.sessionId, ...answer });
            if (answer.kind !== 'download') {
                withMotion(() => resolveCard(answer.requestId, answerOutcome(answer), undefined,
                    card.classList.contains('resolved') ? undefined : Date.now()));
            }
        } catch (error) {
            controls.forEach((control, index) => { control.disabled = isReadOnly() || disabled[index]; });
            showError(error.message);
        }
    }

    function addCard(kind, data) {
        const existing = view.cards.get(data.requestId);
        if (existing) {
            if (kind === 'download' && view.pending.has(data.requestId) && data.phase) existing.setDownloadPhase(data.phase);
            return;
        }
        const card = kind === 'download' ? downloadCard(data)
            : kind === 'desktopApproval' ? desktopApprovalCard(data)
                : kind === 'permission' ? permissionCard(data) : kind === 'input' ? inputCard(data) : planCard(data);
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

    function projectHandoff({ type, data }) {
        if (type === 'user.message' && data.request?.kind === 'step') {
            handoffStep = data.request.workId === context?.workId && data.request.stepId === context?.stepId;
            handoffDraft = null;
        } else if (type === 'assistant.message' && handoffStep && finish && !context.starting && !context.readOnly) {
            handoffDraft = readHandoffDraft(data.content) ?? handoffDraft;
        }
    }

    function handle(event, replaying = false, replay) {
        const { data = {} } = event;
        switch (event.type) {
            case 'workbench.snapshot':
                resetView(true);
                context.desktopUse = data.desktopUse;
                handoffStep = Boolean(data.handoff && data.handoff.workId === context.workId && data.handoff.stepId === context.stepId);
                handoffDraft = handoffStep && finish && !context.starting && !context.readOnly ? data.handoff.draft : null;
                duringReplay(() => {
                    replay(past => handle(past, true));
                    session.replayPending(({ bubble, status }, key) => {
                        if (key === pendingSkillTurn) status.textContent = 'Waiting for skill request\u2026';
                        append(bubble);
                    });
                    const pendingIds = new Set(data.pending.map(pending => pending.requestId));
                    for (const card of view.cards.keys()) {
                        if (!pendingIds.has(card)) resolveCard(card, null);
                    }
                    for (const pending of data.pending) addCard(pending.kind, pending);
                });
                if (data.settings?.mode) {
                    settings = { ...settings, ...data.settings };
                    settingsInitialized = true;
                }
                syncPickers();
                renderPendingRequests();
                if (['idle', 'stopped', 'released'].includes(data.status)) cancelRunningSubagents();
                setStatus(data.status);
                break;
            case 'assistant.turn_start':
                if (!renderingOlderHistory) {
                    clearProgress();
                    if (view.status === 'idle' || view.status === 'stopped') renderTurnDiff(turnDiff);
                }
                if (data.resumed) appendResumed(undefined, event.timestamp, view.log);
                setStatus(sessionTurnStatus(view.status, event.type));
                break;
            case 'assistant.turn_end':
                if (!renderingOlderHistory && !replaying) flushQueuedTranscriptRenders();
                if (!renderingOlderHistory) clearProgress();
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
                    if (!renderingOlderHistory && event.type === 'user.message') renderTurnDiff(turnDiff);
                    if (!renderingOlderHistory && event.type === 'user.message' && Date.parse(event.timestamp) >= context?.skillSubmittedAt
                        && (context.setup ? data.request?.kind === 'setup'
                            : data.request?.kind === 'step' && data.request.workId === context.workId && data.request.stepId === context.stepId)) {
                        session.acknowledge(pendingSkillTurn);
                    }
                    if (!renderingOlderHistory) projectHandoff(event);
                    renderTranscriptEvent(event, view);
                    if (!renderingOlderHistory && event.type === 'tool.execution_complete' && data.turnDiff) {
                        renderTurnDiff(turnDiff, data.turnDiff);
                    }
                } else if (agent) {
                    const follow = nearBottom(agent.transcript.log);
                    renderTranscriptEvent(event, agent.transcript);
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
                    if (renderingOlderHistory) break;
                    intentLabel.textContent = data.intent || defaultIntent;
                    if (!replaying && !isReadOnly() && view.status === 'busy') showProgress(data.intent);
                }
                break;
            case 'subagent.started': {
                const existing = view.subagents.get(data.toolCallId);
                const agent = existing ?? {
                    assignment: 'Subagent',
                    transcript: createTranscript(element('div', undefined, 'chat-log'))
                };
                Object.assign(agent, {
                    description: data.description ?? agent.description, state: 'running',
                    startedAt: Date.parse(event.timestamp) || Date.now(), durationMs: null, activity: '', intent: '', error: null
                });
                view.subagents.set(data.toolCallId, agent);
                if (event.agentId) view.subagentIds.set(event.agentId, agent);
                renderSubagent(agent);
                const dispatch = view.tools.get(data.toolCallId);
                if (dispatch && !existing) attachDispatch(agent, dispatch);
                delete agent.launchRow?.dataset.finishedAt;
                renderSubagentLaunch(agent);
                syncStackTime(agent.launchRow.closest('.chat-summary-stack'));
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
                    renderSubagentLaunch(agent, event.timestamp);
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
                resolveCard(data.requestId, permissionOutcome(data.result), data.toolCallId, event.timestamp);
                break;
            case 'user_input.requested':
                if (data.delegated) {
                    view.delegatedInputs.add(data.requestId);
                    const card = view.cards.get(data.requestId);
                    if (card?.request.kind === 'input' && card.classList.contains('resolved')) {
                        const row = card.closest('.chat-request');
                        const stack = row?.parentElement;
                        row?.remove();
                        syncStackTime(stack);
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
                resolveCard(data.requestId, answerOutcome({ kind: 'input', answer: data.answer }), undefined, event.timestamp);
                break;
            case 'workbench.plan':
                addCard('plan', data);
                break;
            case 'workbench.desktopApproval':
                addCard('desktopApproval', data);
                break;
            case 'workbench.download':
            case 'workbench.download-progress':
                addCard('download', data);
                break;
            case 'workbench.resolved':
                resolveCard(data.requestId, data.kind ? answerOutcome(data) : null, undefined, event.timestamp);
                break;
            case 'session.error':
                append(element('p', data.message, 'chat-error'));
                break;
            case 'session.warning':
                append(element('p', data.message, 'chat-notice'));
                break;
            case 'session.model_change':
                if (renderingOlderHistory) break;
                settings = { ...settings, model: data.model, effort: data.effort,
                    contextTier: data.contextTier === undefined && data.model === settings.model
                        ? settings.contextTier : data.contextTier ?? null };
                syncPickers();
                break;
            case 'session.mode_changed':
                if (renderingOlderHistory) break;
                settings = { ...settings, mode: data.mode };
                syncPickers();
                break;
            case 'session.permissions_changed':
                if (renderingOlderHistory) break;
                settings = { ...settings, permissionMode: data.permissionMode };
                syncPickers();
                break;
            case 'subagent.selected':
            case 'subagent.deselected':
                if (renderingOlderHistory) break;
                settings = { ...settings, agent: data.agent };
                syncPickers();
                break;
            case 'abort':
            case 'session.idle': {
                if (!renderingOlderHistory && !replaying) flushQueuedTranscriptRenders();
                if (!renderingOlderHistory) clearProgress();
                if (event.type === 'abort') appendSessionAction('Session stopped', event.timestamp);
                cancelRunningSubagents(event.timestamp);
                setStatus(sessionTurnStatus(view.status, event.type));
                break;
            }
            case 'workbench.desktopComputerUse':
                if (!replaying) {
                    context.desktopUse = data;
                    syncInteractionControls();
                }
                break;
            case 'workbench.released':
                if (renderingOlderHistory) break;
                if (!replaying) flushQueuedTranscriptRenders();
                if (context.completing) {
                    context.completing.released = true;
                } else {
                    setStatus('released');
                }
                break;
            case 'workbench.error':
                if (!renderingOlderHistory) showError(data.message);
                break;
            default:
                break;
        }
        if (!replaying && ['workbench.snapshot', 'session.usage_info', 'session.compaction_complete', 'session.truncation',
            'session.model_change', 'session.idle'].includes(event.type)) {
            queueSessionInfo();
        }
    }

    function prependHistory(events, control) {
        const currentView = view;
        const older = element('div', undefined, 'chat-log');
        view = { ...createTranscript(older), cards: new Map(), inputTools: new Map(), subagents: new Map(),
            subagentIds: new Map(), pending: new Set(), delegatedInputs: new Set(), status: 'idle' };
        renderingOlderHistory = true;
        try {
            duringReplay(() => {
                for (const event of events) handle(event, true);
                for (const id of view.pending) resolveCard(id, null);
                cancelRunningSubagents(events.at(-1)?.timestamp);
            });
        } finally {
            view = currentView;
            renderingOlderHistory = false;
        }
        const anchor = control.nextElementSibling;
        const top = anchor?.getBoundingClientRect().top;
        control.after(...older.childNodes);
        return () => {
            if (anchor) log.scrollTop += anchor.getBoundingClientRect().top - top;
        };
    }

    function showHistoryPager(sessionId, before) {
        if (!before) return;
        const control = element('div', undefined, 'chat-history-pager');
        const button = element('button', 'Retry loading older messages', 'quiet');
        button.type = 'button';
        button.hidden = true;
        const status = element('span', undefined, 'chat-history-status');
        status.setAttribute('role', 'status');
        control.append(button, status);
        log.prepend(control);
        let frame;
        let loadingPage = false;
        let first = true;
        let failed = false;
        const active = () => stopHistoryPaging === stop && dialog.open;
        const size = new ResizeObserver(schedule);
        log.addEventListener('scroll', schedule, { passive: true });
        size.observe(log);
        stopHistoryPaging = stop;
        function stop() {
            cancelAnimationFrame(frame);
            size.disconnect();
            log.removeEventListener('scroll', schedule);
            stopHistoryPaging = undefined;
        }

        function schedule() {
            if (!active() || frame !== undefined || loadingPage || failed || !before) return;
            frame = requestAnimationFrame(() => {
                frame = undefined;
                if (active() && log.clientHeight && (first || log.scrollTop <= log.clientHeight * 5)) {
                    first = false;
                    void loadOlder();
                }
            });
        }

        async function loadOlder() {
            if (!active() || loadingPage || !before) return;
            loadingPage = true;
            button.disabled = true;
            status.textContent = 'Loading older messages\u2026';
            try {
                const page = await request(`agent/history?${new URLSearchParams({ sessionId, before })}`);
                if (!active()) return;
                const restoreScroll = prependHistory(page.events, control);
                before = page.before;
                status.textContent = before ? '' : 'No more history available';
                if (document.activeElement === button) log.focus({ preventScroll: true });
                button.hidden = true;
                restoreScroll();
                if (!before) stop();
            } catch (error) {
                if (!active()) return;
                failed = true;
                status.textContent = error.message;
                button.hidden = false;
            } finally {
                loadingPage = false;
                button.disabled = false;
                schedule();
            }
        }
        button.onclick = () => {
            failed = false;
            void loadOlder();
        };
        frame = requestAnimationFrame(() => {
            frame = undefined;
            schedule();
        });
    }

    function connect(sessionId = context.sessionId, preview = false) {
        const startedAt = performance.now();
        function measureTranscript(label) {
            const end = performance.now();
            const firstRow = log.firstElementChild;
            if (!firstRow) return;
            performance.measure(`workbench.chat.${label}.dom`, { start: startedAt, end });
            requestAnimationFrame(() => requestAnimationFrame(() => {
                if (context === opening && dialog.open && firstRow.isConnected) {
                    performance.measure(`workbench.chat.${label}.frame`, { start: startedAt, end: performance.now() });
                }
            }));
        }
        const opening = context;
        session.connect(sessionId, {
            mode: preview ? 'preview' : 'live',
            onHistory(event) {
                resetView();
                duringReplay(() => {
                    for (const past of event.data.events) renderTranscriptEvent(past, view);
                    if (opening.unconfirmedTurn) {
                        session.replayPending(({ bubble }, key) => {
                            if (key === opening.unconfirmedTurn) append(bubble);
                        });
                    }
                });
                log.scrollTop = log.scrollHeight;
                measureTranscript('provisional');
            },
            onEvent: event => withMotion(() => handle(event)),
            onSnapshot(event, replay) {
                const replayStartedAt = performance.now();
                if (!preview) {
                    handle(event, false, replay);
                    showHistoryPager(sessionId, event.data.before);
                    log.scrollTop = log.scrollHeight;
                    performance.measure('workbench.chat.snapshot.replay', { start: replayStartedAt, end: performance.now(),
                        detail: { count: event.data.events.length, attach: event.data.timings } });
                    performance.measure('workbench.chat.snapshot.ready', { start: startedAt, end: performance.now() });
                    measureTranscript('authoritative');
                    return;
                }
                resetView();
                const currentSettings = settings;
                const readOnly = context.readOnly;
                duringReplay(() => {
                    replay(past => handle(past, true));
                    for (const id of view.pending) resolveCard(id, null);
                });
                settings = currentSettings;
                context.readOnly = readOnly;
                syncPickers();
                for (const control of log.querySelectorAll('.chat-card button, .chat-card textarea, .chat-card select')) control.disabled = true;
                if (log.children.length) appendPreviousStepDivider(view.stepTitle ?? context.previousStepTitle ?? 'Earlier conversation');
                setStatus('idle');
                showHistoryPager(sessionId, event.data.before);
                log.scrollTop = log.scrollHeight;
                performance.measure('workbench.chat.preview.replay', { start: replayStartedAt, end: performance.now(),
                    detail: { count: event.data.events.length, attach: event.data.timings } });
                measureTranscript('authoritative');
            },
            onError(message, { terminal }) {
                if (!terminal) return;
                session.acknowledge(pendingSkillTurn, false);
                log.querySelector('.chat-start-feedback')?.remove();
                if (opening.freestyle) setStatus('unavailable');
                showError(message);
            }
        });
    }

    // Lifecycle --------------------------------------------------------------

    async function loadCatalog() {
        if (catalog) return catalog;
        catalogRequest ??= request('agent/catalog?pricing=deferred').then(options => {
            catalog = options;
            fillPickers();
            return options;
        }).finally(() => { catalogRequest = undefined; });
        return catalogRequest;
    }

    function prepare(work, step, workflow) {
        chatTornDown = false;
        dictation.cancel();
        hideSkillMenu();
        skillLookup = undefined;
        session.reset();
        $('#chat-eyebrow').textContent = `${workflow.title.toUpperCase()} / ${step ? `${step.title.toUpperCase()} \u00b7 /${step.skill}` : 'CHAT'}`;
        $('#chat-title').textContent = work.title;
        const inline = context.setup || context.freestyle;
        dialog.className = `chat-dialog chat-frame ${workflow.accent}${inline ? ' surface-reveal' : ''}`;
        dialog.setAttribute('closedby', inline ? 'none' : 'any');
        delete dialog.dataset.leaving;
        attachments.clear();
        input.value = '';
        renderSkillHighlight();
        showError(null);
        const reopenNotice = $('#chat-reopen-error');
        reopenNotice.hidden = true;
        reopenNotice.replaceChildren();
        resetView();
        context.liveTickets = isTicketImplementation();
        ticketPanel.open = context.liveTickets;
        renderTickets(work.project?.tickets ?? []);
        clearSessionInfo();
        $('#chat-start .workflow-branch-question')?.remove();
        renderSessionInfo();
        resetFinish();
    }

    function isTicketImplementation() {
        return !context.readOnly && ['implement', 'implement-spec'].includes(context.stepId);
    }

    function updateTickets(items) {
        if (!dialog.open || !context || context.setup) return;
        const work = items.find(item => item.id === context.workId);
        syncRestore(work);
        const live = isTicketImplementation() && !work?.closed && (context.starting || work?.currentStepId === context.stepId);
        if (context.liveTickets !== live) ticketPanel.open = live;
        context.liveTickets = live;
        renderTickets(work?.project?.tickets ?? [], live);
        renderTrackerFolder(currentActions().panel === 'complete');
        subagentPreview.place();
    }

    async function show(opening) {
        if (!dialog.open) {
            if (opening.setup || opening.freestyle) dialog.show();
            else dialog.showModal();
        }
        input.focus();
        try {
            await loadCatalog();
            if (context !== opening || !dialog.open) {
                return;
            }
            if (!catalog.auth.authenticated) {
                showError(`Copilot is not signed in${catalog.auth.message ? `: ${catalog.auth.message}` : ''}. Run "copilot login" in a terminal and reopen the chat.`);
            } else {
                if (!settingsInitialized) {
                    settings = { ...settings, ...catalog.defaults };
                    settingsInitialized = true;
                }
                opening.catalogReady = true;
            }
            syncPickers();
        } catch (error) {
            if (context === opening && dialog.open) showError(error.message);
        }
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
        session.disconnect();
        resetView();
        setStatus('idle');
        if (context.sessionChoice === 'continue') {
            connect(context.previousSessionId, true);
        }
    };

    async function openStart({ work, step, workflow, prompt, start, checkSession, finish: onFinish, setup = false, needsBranch = false }) {
        const previousStepId = work.status === 'choosing' ? work.currentStepId : work.history?.at(-1)?.stepId;
        context = {
            workId: work.id, stepId: step.id, sessionId: null, previousSessionId: work.sessionId ?? null,
            previousStepTitle: workflow.steps.find(candidate => candidate.id === previousStepId)?.title,
            sessionChoice: work.sessionId ? 'continue' : 'new', start, checkSession, skill: step.skill,
            starting: true, setup, needsBranch, readOnly: !setup && !canStartChat(work, step, workflow)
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
        session.setLoading(true);
        const showing = show(opening);
        if (opening.sessionChoice === 'continue') connect(opening.previousSessionId, true);
        await showing;
        if (context !== opening || !dialog.open) return;
        if (settings.agent && catalog && !catalog.agents.some(agent => agent.name === settings.agent)) {
            settings = { ...settings, agent: null };
            syncPickers();
        }
        if (opening.sessionChoice !== 'continue') {
            session.setLoading(false);
        }
    }

    async function openLive({ work, step, workflow, finish: onFinish, readOnly = false, setup = false }) {
        readOnly = readOnly || (!setup && !canEditLiveChat(work, step));
        if (context?.sessionId === work.sessionId && !context.starting && context.readOnly === readOnly && dialog.open) {
            return;
        }
        context = { workId: work.id, stepId: step?.id, sessionId: work.sessionId, starting: false, readOnly, setup };
        finish = readOnly ? null : onFinish ?? null;
        prepare(work, step, workflow);
        syncRestore(work);
        $('#chat-start').hidden = true;
        $('#chat-session-choice').hidden = true;
        setSendAction();
        setStatus('loading');
        const opening = context;
        session.setLoading(true);
        const showing = show(opening);
        connect();
        await showing;
    }

    const pendingSkillTurn = Symbol();

    function connectStartedSession(sessionId, pending) {
        Object.assign(context, { sessionId, starting: false });
        session.trackPending(pendingSkillTurn, pending);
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
        stampMessage(bubble, Date.now());
        withMotion(() => append(bubble));
        return { bubble, status };
    }

    function showPendingMessage(clientTurnId, message, files, resume) {
        const bubble = element('div', undefined, 'chat-message user chat-outgoing');
        if (message && !resume) bubble.append(element('p', message));
        appendMessageAttachments(bubble, files.map(file => file.name));
        const status = element('p', resume ? 'Sending resume request\u2026' : 'Sending\u2026', 'chat-start-progress');
        status.setAttribute('role', 'status');
        bubble.append(status);
        stampMessage(bubble, Date.now());
        withMotion(() => append(bubble));
        return { bubble, status };
    }

    function showSkillStartError(opening, pending, error, clearSubmittedDraft) {
        const uncertain = !error.notSent;
        pending.status.className = 'chat-error';
        pending.status.setAttribute('role', 'alert');
        pending.status.textContent = uncertain && error.code !== 'DELIVERY_FAILED'
            ? `Could not confirm skill delivery. ${error.message}` : error.message;
        if (!uncertain) return;
        session.requireRecovery(opening.checkSession);
        const check = button('Check session', 'quiet', async () => {
            check.disabled = true;
            try {
                const recovered = await session.recover();
                if (!recovered || context !== opening || !dialog.open) return;
                finish = recovered.finish;
                pending.status.className = 'chat-start-progress';
                pending.status.setAttribute('role', 'status');
                pending.status.textContent = 'Loading session\u2026';
                check.remove();
                connectStartedSession(recovered.sessionId, pending);
                clearSubmittedDraft();
            } catch (recoveryError) {
                if (context === opening && dialog.open) {
                    pending.status.textContent = recoveryError.message;
                    check.disabled = false;
                }
            }
        });
        pending.bubble.append(check);
    }

    function freestyleConversation(workId) {
        return request(`freestyle/conversation?${new URLSearchParams({ workId })}`);
    }

    async function recoverFreestyleSend(opening, clientTurnId, pending) {
        session.requireRecovery(() => freestyleConversation(opening.workId));
        const check = button('Check conversation', 'quiet', recover);
        const notice = $('#chat-reopen-error');
        if (pending) pending.bubble.append(check);
        else {
            notice.replaceChildren(check);
            notice.hidden = false;
        }
        await recover();

        async function recover() {
            check.disabled = true;
            try {
                const linked = await session.recover();
                if (!linked || context !== opening || !dialog.open) return;
                check.remove();
                if (!pending) notice.hidden = true;
                if (linked.sessionId) {
                    opening.sessionId = linked.sessionId;
                    if (pending) {
                        opening.unconfirmedTurn = clientTurnId;
                        pending.bubble.append(button('Dismiss unconfirmed turn', 'quiet', () => {
                            if (context !== opening || opening.unconfirmedTurn !== clientTurnId) return;
                            opening.unconfirmedTurn = undefined;
                            session.acknowledge(clientTurnId, false);
                            syncInteractionControls();
                        }));
                        showError(null);
                    }
                    connect();
                } else {
                    if (pending) {
                        session.acknowledge(clientTurnId, false);
                        showError('The conversation has not started. Try sending again.');
                    }
                    syncInteractionControls();
                }
            } catch (error) {
                if (context !== opening || !dialog.open) return;
                showError(error.message);
                check.disabled = false;
            }
        }
    }

    function askWorkflowBranch(opening, error, previousAnswer = '') {
        const card = inputCard({ question: 'What should the new workflow branch be called?', choices: [], allowFreeform: true }, (_, value) => {
            card.remove();
            opening.branchQuestion = false;
            syncInteractionControls();
            void submit({ workflowBranch: value });
        });
        card.classList.add('workflow-branch-question');
        const field = card.querySelector('textarea');
        field.maxLength = 200;
        field.value = previousAnswer;
        field.setAttribute('aria-label', 'Workflow branch name');
        if (error) {
            const message = element('p', error, 'chat-error');
            message.setAttribute('role', 'alert');
            card.append(message);
        }
        opening.branchQuestion = true;
        $('#chat-start').append(card);
        syncInteractionControls();
        field.focus();
    }

    async function submit({ resume = false, workflowBranch } = {}) {
        if (!allowInteraction()) {
            return;
        }
        const opening = context;
        if (resume ? !currentActions().continueSession : input.disabled && !opening.starting) return;
        if (projectFileAttachment === opening) {
            showError('Wait for the project file to finish attaching.');
            return;
        }
        const draft = resume || input.disabled ? '' : input.value;
        const message = resume ? resumePrompt : draft.trim();
        const action = !opening.starting && slashActions.find(item => item.name === leadingSlash(draft)?.[1]);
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
        if (opening.starting && opening.needsBranch && !workflowBranch) {
            askWorkflowBranch(opening);
            return;
        }
        if ((opening.sessionId || opening.freestyle) && leadingSlash(draft) &&
            skillLookup && skillLookup.sessionId === opening.sessionId && !skillLookup.entries) {
            showError('Wait for slash suggestions to finish loading, then try again.');
            return;
        }
        const files = resume ? [] : attachments.snapshot();
        if (!opening.starting && !message && !files.length) return;
        const entry = draftSlash(draft)?.entry;
        const skill = (opening.sessionId || opening.freestyle) && entry?.category === 'skill' ? entry.name : undefined;
        const command = opening.sessionId && entry?.category === 'command' ? entry : null;
        const commandOutput = command && !command.sendsMessage;
        hideSkillMenu();
        const pendingSkill = opening.starting ? showPendingSkill(opening.sessionChoice) : null;
        if (pendingSkill) opening.skillSubmittedAt = Date.now();
        const clientTurnId = pendingSkill || commandOutput ? null : crypto.randomUUID();
        const pendingMessage = clientTurnId ? showPendingMessage(clientTurnId, message, files, resume) : null;
        const payload = files.map(({ size, ...item }) => item);
        const clearSubmittedDraft = () => {
            if (resume) return;
            if (opening.rejectedSkill?.draft === draft) opening.rejectedSkill = undefined;
            if (input.value === draft) {
                input.value = '';
                renderSkillHighlight();
            }
            attachments.remove(files);
        };
        const submission = session.beginSubmission(resume);
        showError(null);
        try {
            if (pendingSkill) {
                const sessionId = await opening.start({ session: opening.sessionChoice, settings, note: message || undefined,
                    attachments: payload, workflowBranch });
                if (context !== opening || !dialog.open) return;
                pendingSkill.status.textContent = 'Loading session\u2026';
                connectStartedSession(sessionId, pendingSkill);
            } else {
                const send = async () => {
                    const turn = { prompt: message, clientTurnId: clientTurnId ?? undefined,
                        attachments: payload, skill, command: command?.name, resume: resume ? true : undefined
                    };
                    if (!opening.freestyle || opening.sessionId) {
                        return request('agent/send', { ...turn, sessionId: opening.sessionId });
                    }
                    const result = await request('freestyle/send', { ...turn, workId: opening.workId, settings });
                    if (context === opening && dialog.open) {
                        opening.sessionId = result.sessionId;
                        connect();
                    }
                    return result;
                };
                if (pendingMessage) {
                    const delivery = await session.deliver(clientTurnId, { ...pendingMessage, clearDraft: clearSubmittedDraft }, send);
                    if (!delivery || context !== opening || !dialog.open) return;
                    if (delivery.state === 'sent') {
                        pendingMessage.status.className = 'chat-notice';
                        pendingMessage.status.textContent = 'Sent \u00b7 waiting for transcript';
                    } else if (delivery.state === 'rejected') {
                        showError(delivery.error.message);
                        if (opening.freestyle && !opening.sessionId) {
                            if (skill && ['SKILL_UNAVAILABLE', 'PERMISSION_MODE_REJECTED'].includes(delivery.error.code)) {
                                opening.rejectedSkill = { draft, entry };
                            }
                            await recoverFreestyleSend(opening);
                        }
                    } else {
                        pendingMessage.status.className = 'chat-error';
                        pendingMessage.status.setAttribute('role', 'alert');
                        pendingMessage.status.textContent = `Delivery unconfirmed. Check the conversation before resending. ${delivery.error.message}`;
                        if (opening.freestyle && !opening.sessionId) {
                            await recoverFreestyleSend(opening, clientTurnId, pendingMessage);
                        }
                    }
                    return;
                }
                const result = await send();
                if (context === opening && dialog.open) {
                    if (typeof result.commandOutput !== 'string') throw new Error(`/${command.name} returned no command output.`);
                    const output = element('section', undefined, 'chat-card chat-command-output');
                    output.append(element('strong', `/${command.name}`), element('pre', result.commandOutput));
                    append(output);
                }
            }
            if (context !== opening || !dialog.open) return;
            clearSubmittedDraft();
        } catch (error) {
            if (context !== opening || !dialog.open) return;
            if (pendingSkill) {
                if (error.workflowBranchSaved) opening.needsBranch = false;
                if (workflowBranch && error.notSent && !error.workflowBranchSaved) {
                    pendingSkill.bubble.remove();
                    askWorkflowBranch(opening, error.message, workflowBranch);
                    return;
                }
                showSkillStartError(opening, pendingSkill, error, clearSubmittedDraft);
            } else {
                showError(error.message);
            }
        } finally {
            session.endSubmission(submission);
            if (context === opening && dialog.open && !opening.branchQuestion && !session.deliveryUncertain
                && !opening.unconfirmedTurn && !input.disabled) input.focus();
        }
    }

    function leadingSlash(value) {
        return /^\s*\/([\w.:-]+)(?=\s|$)/.exec(value);
    }

    function actionAvailable({ key }) {
        return currentActions()[key] && (key !== 'dictate' || dictation.isAvailable());
    }

    function draftSlash(value) {
        if (context?.starting) return null;
        const match = leadingSlash(value);
        if (!match) return null;
        if (context?.rejectedSkill?.draft === value) return { match, entry: context.rejectedSkill.entry };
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
        if (skillMenu.matches(':popover-open')) skillMenu.hidePopover();
        input.removeAttribute('aria-activedescendant');
    }

    function setActiveSkill(index) {
        autocompleteOptions[activeSkill]?.setAttribute('aria-selected', 'false');
        activeSkill = index;
        const option = autocompleteOptions[index];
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
        const recommended = skills.filter(item => item.recommended);
        const matches = [...recommended, ...actions, ...commands, ...skills.filter(item => !item.recommended)]
            .filter(item => item.name.toLowerCase().includes(match.query));
        const status = lookup?.error || (!lookup?.entries ? 'Loading slash suggestions\u2026'
            : matches.length ? '' : 'No matching slash entries.');
        renderAutocomplete(matches, status, entry => insertSkill(entry.name));
    }

    function renderAutocomplete(matches, status, select) {
        const keys = matches.map(item => `${item.recommended ? 'recommended' : item.category}:${item.name}`);
        const existing = autocompleteOptions;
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
            const groupSize = matches.filter(item => item.recommended).length;
            if (groupSize) {
                const label = 'Recommended for language adapters';
                const group = element('li');
                group.setAttribute('role', 'group');
                group.setAttribute('aria-label', label);
                const list = element('ul');
                list.setAttribute('role', 'presentation');
                list.append(...options.slice(0, groupSize));
                const heading = element('p', label, 'chat-skill-group-label');
                heading.setAttribute('aria-hidden', 'true');
                group.append(heading, list);
                skillOptions.replaceChildren(group, ...options.slice(groupSize));
            } else {
                skillOptions.replaceChildren(...options);
            }
            autocompleteOptions = options;
            activeSkill = -1;
            input.removeAttribute('aria-activedescendant');
            if (options.length) setActiveSkill(Math.max(0, keys.indexOf(previous)));
        }
        skillStatus.hidden = !status;
        skillStatus.textContent = status;
    }

    function openAutocomplete(match, label) {
        skillMatch = match;
        if (!skillMenu.matches(':popover-open')) skillMenu.showPopover();
        skillOptions.setAttribute('aria-label', label);
        input.removeAttribute('aria-activedescendant');
        activeSkill = -1;
        autocompleteOptions = [];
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
        if (!opening || opening.starting || input.readOnly || input.disabled || !token) {
            hideSkillMenu();
            return;
        }
        const match = showMenu && caret > start && caret <= end && caret === input.selectionEnd
            ? { kind: 'slash', start, end, query: input.value.slice(start + 1, caret).toLowerCase() } : undefined;
        // Settings can change in another view while this chat stays open.
        const newSessionPicker = opening.sessionId && match && skillMatch?.kind !== 'slash';
        if (match) {
            fileLookup = undefined;
            openAutocomplete(match, 'Slash suggestions: actions, Copilot commands, and skills');
        } else {
            hideSkillMenu();
            if (token[1].length === 1) return;
        }
        const sessionId = opening.sessionId;
        if (!skillLookup || skillLookup.sessionId !== sessionId || newSessionPicker) {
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
        if (skillMenu.matches(':popover-open') && !event.isComposing && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
            if (event.key === 'Escape') {
                event.preventDefault();
                hideSkillMenu();
                return;
            }
            const count = autocompleteOptions.length;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (count) setActiveSkill((activeSkill + (event.key === 'ArrowDown' ? 1 : count - 1)) % count);
                return;
            }
            if (event.key === 'Enter') {
                event.preventDefault();
                if (count) autocompleteOptions[activeSkill].click();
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
    function teardown() {
        if (chatTornDown) return;
        chatTornDown = true;
        dropQueuedTranscriptRenders();
        stopHistoryPaging?.();
        dictation.cancel();
        hideSkillMenu();
        subagentPreview.hide();
        for (const animation of readOnlyBadge.getAnimations({ subtree: true })) animation.cancel();
        session.reset();
        clearInterval(view?.timer);
        clearSessionInfo();
        syncSessionControls();
    }

    function close() {
        teardown();
        dialog.close();
    }
    dialog.addEventListener('close', () => { if (!dialog.open) teardown(); });
    $('#chat-close').onclick = () => { if (!context?.setup) close(); };
    restoreButton.onclick = async () => {
        const opening = context;
        if (restoreButton.hidden || restoreButton.disabled || !opening?.restoreId) return;
        opening.restoring = true;
        syncRestoreButton();
        showError(null);
        try {
            const restored = await restoreChat(opening.workId, opening.restoreId);
            if (context === opening && dialog.open) await openLive(restored);
        } catch (error) {
            if (context === opening && dialog.open) showError(error.message);
        } finally {
            opening.restoring = false;
            if (context === opening) syncRestoreButton();
        }
    };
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
        if (!trackerRow.hidden && proposedTrackerFolder() && !trackerSelect.value) {
            trackerSelect.focus();
            showError('Choose a discovered tracker folder before completing this step.');
            return;
        }
        const completing = context;
        const notes = outcomeNotes.value;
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
            const draft = proposedTrackerFolder() ? handoffDraft.split('\n').slice(1).join('\n').trim() : handoffDraft;
            const savedNotes = [draft, notes.trim()].filter(Boolean).join('\n\n');
            const trackerFolder = trackerSelect.value || undefined;
            if (await finish.complete({ notes: savedNotes, evidence: evidence.value(), trackerFolder }) && context === completing && dialog.open) {
                animateCompletedChat();
                session.disconnect();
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
        if (skillMenu.matches(':popover-open')) {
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
        if (!context?.setup && !context?.freestyle) close();
    });

    function watchCompletion(sessionId, target, reportProgress) {
        target.replaceChildren();
        const transcript = createTranscript(target);
        const { promise: ready, resolve, reject } = Promise.withResolvers();
        const observer = createSessionFeed(token);
        observer.connect(sessionId, {
            mode: 'observe', timeout: 10000, onSnapshot: () => resolve(),
            onEvent(event) {
                if (event.agentId || event.data?.parentToolCallId) return;
                if (event.type === 'assistant.intent' && event.data.intent) reportProgress(event.data.intent);
                if (['user.message', 'assistant.message', 'assistant.message_delta', 'assistant.reasoning',
                    'assistant.reasoning_delta', 'tool.execution_start', 'tool.execution_complete'].includes(event.type)) {
                    renderTranscriptEvent(event, transcript);
                }
            },
            onError(message, { initialized, terminal }) {
                if (!initialized) reject(new Error(message));
                else reportProgress(terminal ? message : 'Live updates interrupted. Waiting for the summary run to finish.');
            }
        });
        return { ready, close: observer.close };
    }

    function openSetup(opening) {
        return (opening.work.sessionId ? openLive : openStart)({ ...opening, setup: true });
    }

    async function openFreestyle({ work, workflow }) {
        const opening = context = { workId: work.id, starting: false, readOnly: false, freestyle: true, checkingFreestyle: true };
        finish = null;
        prepare(work, undefined, workflow);
        $('#chat-start').hidden = true;
        $('#chat-session-choice').hidden = true;
        setSendAction();
        const showing = show(opening);
        await lookup();
        await showing;

        async function lookup() {
            setStatus('loading');
            const notice = $('#chat-reopen-error');
            notice.hidden = true;
            notice.replaceChildren();
            try {
                const { sessionId } = await freestyleConversation(work.id);
                if (context !== opening || !dialog.open) return;
                opening.checkingFreestyle = false;
                if (sessionId) {
                    opening.sessionId = sessionId;
                    session.setLoading(true);
                    connect();
                } else {
                    setStatus('idle');
                }
            } catch (error) {
                if (context !== opening || !dialog.open) return;
                if (error.code === 'STORAGE_BUSY' || error.code === 'NETWORK_ERROR') {
                    setStatus('retry-open');
                    const message = error.code === 'STORAGE_BUSY' ? 'This conversation is busy.'
                        : `Could not check the saved conversation. ${error.message}`;
                    notice.append(`${message} `, button('Retry', 'quiet', lookup));
                    notice.hidden = false;
                } else {
                    setStatus('unavailable');
                    showError(error.message);
                }
            }
        }
    }

    return {
        openStart, openLive, openSetup, openFreestyle, close, updateTickets, watchCompletion, showError, isOpen: () => dialog.open,
        keepsFreestyleOpen: workId => Boolean(dialog.open && context?.freestyle && context.workId === workId),
        keepsSetupOpen: sessionId => dialog.open && context?.setup
            && (!sessionId || context.sessionId === sessionId || session.submitting || session.deliveryUncertain),
        async leaveSetup() {
            dialog.dataset.leaving = '';
            await Promise.allSettled(dialog.getAnimations().map(animation => animation.finished));
        }
    };
}
