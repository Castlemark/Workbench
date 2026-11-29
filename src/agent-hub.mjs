import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { sessionTurnStatus } from './session-status.mjs';

import { WorkbenchError as AgentError, requireValue } from './errors.mjs';
export { WorkbenchError as AgentError } from './errors.mjs';

export const agentModes = ['interactive', 'plan', 'autopilot'];
export const permissionModes = ['manual', 'assisted', 'allow-all'];
const humanDecision = { outcome: 'prompted_user', source: 'human_response', surface: 'sdk', responseCapability: 'interactive' };
const assistedDecision = { outcome: 'auto_approved', source: 'assisted_approval', surface: 'sdk', responseCapability: 'interactive' };
const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const maxAttachmentBytes = 10 * 1024 * 1024;
const maxResultChars = 4000;
const maxBufferedEvents = 5000;
const reasoningSummary = 'detailed';
const contextChanges = new Set(['session.usage_info', 'session.compaction_complete', 'session.truncation']);
const slashCommands = {
    context: { outcome: 'text' },
    usage: { outcome: 'text' },
    rename: { outcome: 'text', input: 'name' },
    research: { outcome: 'agent-prompt', input: 'topic' }
};
const planNames = {
    free: 'Copilot Free', edu: 'Copilot Education', pro: 'Copilot Pro', pro_plus: 'Copilot Pro+',
    business: 'Copilot Business', enterprise: 'Copilot Enterprise', access: 'Copilot Access', max: 'Copilot Max'
};

function clip(value, max) {
    const text = typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value);
    return text.length > max ? `${text.slice(0, max)}\u2026` : text;
}

const argumentKeys = ['command', 'path', 'pattern', 'skill', 'description', 'query', 'url', 'prompt', 'name'];

export function toolSummary(toolName, args) {
    if (!args || typeof args !== 'object') {
        return '';
    }
    if (toolName === 'read_agent') {
        return '';
    }
    if (toolName === 'write_agent') {
        return typeof args.message === 'string' ? clip(args.message, 240) : '';
    }
    const key = argumentKeys.find(candidate => typeof args[candidate] === 'string' && args[candidate].trim());
    const value = key ? args[key] : Object.values(args).find(candidate => typeof candidate === 'string' && candidate.trim());
    return clip(toolName === 'task' && args.agent_type ? `${args.agent_type}: ${value ?? ''}` : value ?? '', 240);
}

function permissionSummary(request) {
    switch (request?.kind) {
        case 'shell':
            return { title: 'Run shell command', detail: request.fullCommandText, warning: request.warning };
        case 'write':
            return { title: `Edit ${request.fileName}`, detail: clip(request.diff, maxResultChars) };
        case 'read':
            return { title: 'Read path', detail: request.path };
        case 'url':
            return { title: 'Fetch URL', detail: request.url };
        case 'mcp':
            return { title: `${request.serverDisplayName ?? request.serverName}: ${request.toolTitle ?? request.toolName}`, detail: clip(request.args, 1000) };
        case 'memory':
            return { title: 'Store memory', detail: clip(request.fact ?? request, 1000) };
        default:
            return { title: `Use ${request?.toolName ?? request?.kind ?? 'tool'}`, detail: clip(request?.args ?? '', 1000) };
    }
}

const toolVerbs = { view: 'Reading', edit: 'Editing', create: 'Creating', bash: 'Running', grep: 'Searching', glob: 'Finding files', skill: 'Loading skill', task: 'Delegating', web_fetch: 'Fetching', web_search: 'Searching the web' };

function firstLine(markdown) {
    const line = markdown.split('\n').map(text => text.replace(/^[#>*\-\s\d.]+/, '').replace(/[*_`]/g, '').trim()).find(Boolean);
    return line ? clip(line, 160) : null;
}

// One line describing what the agent last did, shown on the dashboard's active step.
export function activitySummary(event) {
    const { type, data = {} } = event;
    if (event.agentId || data.parentToolCallId) {
        return null;
    }
    switch (type) {
        case 'assistant.intent':
            return data.intent || null;
        case 'tool.execution_start': {
            const target = data.summary && /[\\/]/.test(data.summary) && !data.summary.includes(' ') ? path.basename(data.summary) : data.summary;
            return clip(`${toolVerbs[data.toolName] ?? data.title}${target ? ` ${target}` : ''}`, 160);
        }
        case 'assistant.message':
            return firstLine(data.content ?? '');
        case 'permission.requested':
            return clip(`Needs permission: ${data.title}${data.detail && data.kind === 'read' ? ` ${path.basename(data.detail)}` : ''}`, 160);
        case 'workbench.input':
            return clip(`Asks: ${data.question}`, 160);
        case 'workbench.plan':
            return 'Plan ready for your review';
        case 'abort':
            return 'Stopped';
        default:
            return null;
    }
}

function diffPath(header, editPaths) {
    const name = header.split('\t', 1)[0].replace(/^"(.*)"$/, '$1').replace(/^[ab]\//, '');
    if (name === '/dev/null') {
        return null;
    }
    // Tool patches may strip the leading slash from an absolute path after the Git prefix.
    return path.isAbsolute(name) || editPaths.includes(`/${name}`) ? path.basename(name) : name;
}

function fileDiffStats(diff, editPaths) {
    if (!editPaths.length || typeof diff !== 'string') {
        return null;
    }
    const patches = [];
    let file;
    let oldRemaining = 0;
    let newRemaining = 0;
    let inHunk = false;
    let remaining = maxResultChars;
    let truncated = false;
    let added = 0;
    let removed = 0;

    function appendLine(line) {
        const text = `${file.text ? '\n' : ''}${line}`;
        if (text.length > remaining) {
            truncated = true;
            file.truncated = true;
        }
        file.text += text.slice(0, remaining);
        remaining = Math.max(0, remaining - text.length);
    }

    for (const line of diff.split(/\r?\n/)) {
        if (line.startsWith('diff --git ')) {
            file = { name: null, text: '', added: 0, removed: 0, truncated: false };
            patches.push(file);
            inHunk = false;
            continue;
        }
        if (!file) {
            continue;
        }
        const hunk = line.match(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/);
        if (hunk) {
            oldRemaining = Number(hunk[1] ?? 1);
            newRemaining = Number(hunk[2] ?? 1);
            inHunk = true;
        } else if (!inHunk && line.startsWith('--- ')) {
            file.name = diffPath(line.slice(4), editPaths);
            continue;
        } else if (!inHunk && line.startsWith('+++ ')) {
            file.name = diffPath(line.slice(4), editPaths) ?? file.name;
            continue;
        } else if (inHunk && line.startsWith('+') && newRemaining > 0) {
            newRemaining -= 1;
            added += 1;
            file.added += 1;
        } else if (inHunk && line.startsWith('-') && oldRemaining > 0) {
            oldRemaining -= 1;
            removed += 1;
            file.removed += 1;
        } else if (inHunk && line.startsWith(' ') && oldRemaining > 0 && newRemaining > 0) {
            oldRemaining -= 1;
            newRemaining -= 1;
        } else if (!inHunk || line !== '\\ No newline at end of file') {
            inHunk = false;
            continue;
        }
        appendLine(line);
    }

    return added || removed ? {
        added, removed, truncated, patches: patches.map((file, index) => ({
            ...file, name: file.name ?? (editPaths[index] ? path.basename(editPaths[index]) : 'Changed file')
        }))
    } : null;
}

const subagentEvents = new Set([
    'user.message', 'assistant.message', 'assistant.message_delta',
    'tool.execution_start', 'tool.execution_complete', 'assistant.intent', 'assistant.reasoning', 'assistant.reasoning_delta',
    'permission.requested', 'permission.completed', 'user_input.requested'
]);

// Reduces runtime events to the stable, size-bounded subset the chat renders.
function pickerModelId(id, autoTier, fusionRoutingIds) {
    // The runtime reports Fusion sessions as Auto with a Fusion routing tier.
    return id === 'auto' && fusionRoutingIds?.has(autoTier) ? 'fusion' : id;
}

export function normalizeEvent(event, fusionRoutingIds) {
    const { type, data = {}, agentId } = event;
    const base = { type, id: event.id, timestamp: event.timestamp, ...(agentId ? { agentId } : {}) };
    const parent = data.parentToolCallId ? { parentToolCallId: data.parentToolCallId } : {};
    const delegated = Boolean(agentId || data.parentToolCallId);
    if (agentId && !subagentEvents.has(type) && !type.startsWith('subagent.')) {
        return null;
    }
    switch (type) {
        case 'user.message':
            return { ...base, data: {
                ...parent, content: delegated ? clip(data.content, maxResultChars) : data.content ?? '', source: data.source,
                ...(data.clientTurnId ? { clientTurnId: data.clientTurnId } : {}),
                attachments: (data.attachments ?? []).map(item => item.displayName ?? (item.path ? path.basename(item.path) : item.type))
            } };
        case 'assistant.message_delta':
            return { ...base, data: { ...parent, messageId: data.messageId, delta: delegated ? clip(data.deltaContent, maxResultChars) : data.deltaContent } };
        case 'assistant.message':
            return (!data.content && !data.reasoningText) ? null : { ...base, data: {
                ...parent, messageId: data.messageId, content: delegated ? clip(data.content, maxResultChars) : data.content ?? '',
                ...(data.reasoningText ? { reasoningText: delegated ? clip(data.reasoningText, maxResultChars) : data.reasoningText, apiCallId: data.apiCallId } : {})
            } };
        case 'assistant.reasoning_delta':
            return data.deltaContent ? { ...base, data: { ...parent, reasoningId: data.reasoningId, delta: data.deltaContent } } : null;
        case 'assistant.reasoning':
            return data.content ? { ...base, data: {
                ...parent, reasoningId: data.reasoningId, content: data.content,
                ...(data.apiCallId ? { apiCallId: data.apiCallId } : {})
            } } : null;
        case 'assistant.intent':
            return { ...base, data: { ...parent, intent: clip(data.intent, 300) } };
        case 'tool.execution_start': {
            const agentAction = data.toolName === 'write_agent' ? 'Writing to subagent'
                : data.toolName === 'read_agent' ? 'Reading from subagent' : null;
            const targetAgentId = agentAction && data.arguments?.agent_id;
            return { ...base, data: {
                toolCallId: data.toolCallId, toolName: data.toolName, parentToolCallId: data.parentToolCallId ?? null,
                title: agentAction ?? data.toolTitle ?? data.mcpToolName ?? data.toolName,
                summary: toolSummary(data.toolName, data.arguments),
                ...(typeof targetAgentId === 'string' && targetAgentId ? { targetAgentId } : {})
            } };
        }
        case 'tool.execution_complete': {
            const editPaths = data.success ? (data.fileEdits ?? [])
                .map(edit => edit.path).filter(value => typeof value === 'string' && value) : [];
            const modifiedFiles = [...new Set(editPaths.map(value => path.basename(value)).filter(Boolean))];
            const diffStats = fileDiffStats(data.result?.detailedContent ?? data.result?.content, editPaths);
            return { ...base, data: {
                ...parent, toolCallId: data.toolCallId, success: data.success,
                result: modifiedFiles.length ? '' : clip(data.result?.detailedContent ?? data.result?.content ?? '', maxResultChars),
                error: data.error?.message ?? null,
                ...(modifiedFiles.length ? { modifiedFiles } : {}),
                ...(diffStats ? { diffStats } : {})
            } };
        }
        case 'subagent.started':
            return { ...base, data: {
                toolCallId: data.toolCallId, name: data.agentName, displayName: data.agentDisplayName,
                description: clip(data.agentDescription, 300), model: data.model ?? null
            } };
        case 'subagent.completed':
        case 'subagent.failed':
            return { ...base, data: {
                toolCallId: data.toolCallId, displayName: data.agentDisplayName, durationMs: data.durationMs ?? null,
                cancelled: Boolean(data.cancelled), error: data.error ?? null
            } };
        case 'permission.requested':
            return { ...base, data: {
                requestId: data.requestId, kind: data.permissionRequest?.kind,
                ...(delegated ? { delegated: true } : {}),
                ...(data.permissionRequest?.toolCallId ? { toolCallId: data.permissionRequest.toolCallId } : {}),
                canOfferSessionApproval: Boolean(data.permissionRequest?.canOfferSessionApproval),
                intention: data.permissionRequest?.intention ?? '', ...permissionSummary(data.permissionRequest),
                assisted: data.permissionRequest?.assistedApproval
                    ? { recommendation: data.permissionRequest.assistedApproval.recommendation, reason: clip(data.permissionRequest.assistedApproval.reason ?? '', 500) }
                    : null
            } };
        case 'permission.completed':
            return { ...base, data: {
                requestId: data.requestId, result: data.result?.kind ?? null,
                ...(data.toolCallId ? { toolCallId: data.toolCallId } : {})
            } };
        case 'user_input.requested':
            return data.requestId && data.toolCallId
                ? { ...base, data: { requestId: data.requestId, toolCallId: data.toolCallId, ...(delegated ? { delegated: true } : {}) } }
                : null;
        case 'session.error':
            return { ...base, data: { message: data.message } };
        case 'session.warning':
        case 'session.info':
            return { ...base, data: { message: data.message ?? '' } };
        case 'session.model_change':
            return { ...base, data: { model: pickerModelId(data.newModel, data.autoTier, fusionRoutingIds), effort: data.reasoningEffort ?? null,
                ...(data.contextTier !== undefined ? { contextTier: data.contextTier } : {}) } };
        case 'session.mode_changed':
            return { ...base, data: { mode: data.newMode } };
        case 'session.permissions_changed':
            return data.mode ? { ...base, data: { permissionMode: data.mode } } : null;
        case 'subagent.selected':
            return { ...base, data: { agent: data.agentName ?? null } };
        case 'subagent.deselected':
            return { ...base, data: { agent: null } };
        case 'session.title_changed':
            return { ...base, data: { title: data.title } };
        case 'assistant.turn_end':
            return delegated ? null : { ...base, data: {} };
        case 'assistant.turn_start':
        case 'session.usage_info':
        case 'session.compaction_complete':
        case 'session.truncation':
        case 'session.idle':
        case 'abort':
            return { ...base, data: {} };
        default:
            return null;
    }
}

function historicalInput(event, questions) {
    const { type, data } = event;
    if (event.agentId || data?.parentToolCallId || !data?.toolCallId) {
        return null;
    }
    const { toolCallId } = data;
    if (type === 'tool.execution_start' && data.toolName === 'ask_user') {
        questions.set(toolCallId, data.arguments);
    } else if (type === 'tool.execution_complete' && questions.has(toolCallId)) {
        const request = questions.get(toolCallId);
        questions.delete(toolCallId);
        // The journal keeps the tool call and result, not the live input events.
        const answer = typeof data.result?.content === 'string' && data.result.content.match(/^User selected: ([\s\S]+)$/)?.[1];
        if (data.success && answer && typeof request?.question === 'string' && Array.isArray(request.choices)
            && request.choices.every(choice => typeof choice === 'string') && request.choices.includes(answer)) {
            return { type: 'workbench.input_history', id: event.id, timestamp: event.timestamp, data: {
                toolCallId, requestId: `history:${toolCallId}`, question: request.question, choices: request.choices,
                allowFreeform: request.allowFreeform !== false, answer
            } };
        }
    }
    return null;
}

function sessionIdText(value) {
    return typeof value === 'string' && /^[\w.-]{1,200}$/.test(value);
}

function restoreTurn(state, event) {
    const { type, data } = event;
    if (type === 'subagent.completed' && data?.cancelled && state.turnEnded) {
        state.delegatesCancelled = true;
    }
    if (event.agentId || data?.parentToolCallId) return;
    if (type === 'assistant.turn_start' || type === 'session.shutdown') {
        // Shutdown can end the owning turn before it cancels its delegates.
        if (type === 'session.shutdown' && state.delegatesCancelled) state.status = 'stopped';
        state.turnEnded = false;
        state.delegatesCancelled = false;
    } else if (type === 'assistant.turn_end') {
        state.turnEnded = true;
    }
    state.status = sessionTurnStatus(state.status, type);
}

async function savedSessionHistory(sessionId) {
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(sessionId)) return [];
    const file = path.join(process.env.COPILOT_HOME || path.join(homedir(), '.copilot'), 'session-state', sessionId, 'events.jsonl');
    let journal;
    try {
        journal = await readFile(file, 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
    }
    return journal.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
}

export function validateSettings(settings, catalog) {
    requireValue(settings && typeof settings === 'object' && !Array.isArray(settings), 'Settings must be an object.');
    requireValue(Object.keys(settings).every(key => ['agent', 'mode', 'permissionMode', 'model', 'effort', 'contextTier'].includes(key)), 'Unexpected setting.');
    const { agent = null, mode = 'interactive', permissionMode = 'manual', model = null, effort = null, contextTier = null } = settings;
    requireValue(agentModes.includes(mode), 'Unknown agent mode.');
    requireValue(permissionModes.includes(permissionMode), 'Unknown permission mode.');
    requireValue(agent === null || catalog.agents.some(candidate => candidate.name === agent), 'Unknown agent profile.');
    const modelInfo = model === null ? null : catalog.models.find(candidate => candidate.id === model);
    requireValue(model === null || modelInfo, 'Unknown model.');
    requireValue(effort === null || (efforts.includes(effort) && modelInfo?.efforts.includes(effort)), 'This model does not support that reasoning effort.');
    requireValue(contextTier === null || (typeof contextTier === 'string' && Object.hasOwn(modelInfo?.contextSizes ?? {}, contextTier)),
        'This model does not support that context size.');
    return { agent, mode, permissionMode, model, effort, contextTier };
}

// Keeps only resumed-session settings the pickers can represent; the rest fall back to defaults.
export function tolerantSettings(raw, catalog) {
    const model = catalog.models.find(candidate => candidate.id === raw.model);
    return {
        agent: catalog.agents.some(candidate => candidate.name === raw.agent) ? raw.agent : null,
        mode: agentModes.includes(raw.mode) ? raw.mode : 'interactive',
        permissionMode: permissionModes.includes(raw.permissionMode) ? raw.permissionMode : 'manual',
        model: model ? model.id : null,
        effort: model?.efforts.includes(raw.effort) ? raw.effort : null,
        contextTier: Object.hasOwn(model?.contextSizes ?? {}, raw.contextTier) ? raw.contextTier : null
    };
}

export function validateAttachments(attachments) {
    requireValue(attachments === undefined || (Array.isArray(attachments) && attachments.length <= 10), 'Attach at most 10 files.');
    return (attachments ?? []).map(item => {
        requireValue(item && typeof item.name === 'string' && item.name.length <= 200 && typeof item.mimeType === 'string'
            && item.mimeType.length <= 200 && typeof item.data === 'string', 'Invalid attachment.');
        const bytes = Buffer.from(item.data, 'base64');
        requireValue(bytes.length > 0 && bytes.length <= maxAttachmentBytes, `Attachment "${item.name}" must be 1 byte to 10 MB.`);
        return { name: path.basename(item.name).replace(/[^\w.\- ]/g, '_') || 'attachment', mimeType: item.mimeType, bytes };
    });
}

function modelPricing(prices, batchSize, unit) {
    if (!prices || !Number.isSafeInteger(batchSize) || batchSize <= 0 || !['ai_credits', 'nano_aiu'].includes(unit)) {
        return null;
    }
    const rates = {
        input: prices.inputPrice, output: prices.outputPrice,
        cacheRead: prices.cacheReadPrice ?? prices.cachePrice, cacheWrite: prices.cacheWritePrice
    };
    const divisor = unit === 'nano_aiu' ? 1e9 : 1;
    const credits = Object.fromEntries(Object.entries(rates)
        .filter(([, rate]) => Number.isFinite(rate) && rate >= 0)
        .map(([name, rate]) => [name, rate / divisor]));
    return Object.keys(credits).length ? { batchSize, credits } : null;
}

function modelContextSizes(prices) {
    const standard = prices?.maxPromptTokens ?? prices?.contextMax;
    const long = prices?.longContext?.maxPromptTokens ?? prices?.longContext?.contextMax;
    return Number.isSafeInteger(standard) && standard > 0 && Number.isSafeInteger(long) && long > standard
        ? { default: standard, long_context: long } : null;
}

function modelListNotices(model) {
    const retirement = model.infoMessages?.find(notice => notice.code === 'model_pending_deprecation');
    const promo = model.billing?.promo;
    const discount = promo?.discountPercent;
    return {
        retirement: retirement?.message ? clip(retirement.message, 300) : null,
        promotion: Number.isFinite(discount) && discount > 0 && discount <= 100
            && (promo.startsAt == null || Date.parse(promo.startsAt) <= Date.now())
            && (promo.endsAt == null || Date.parse(promo.endsAt) > Date.now())
            ? { discount, endsAt: promo.endsAt ?? null, message: clip(promo.message ?? '', 300) } : null
    };
}

export function createAgentHub({ repo, attachmentDirectory, createClient, agentBrowser, editorBridge, readSavedHistory = savedSessionHistory, preferences = { load: async () => ({}), save: async () => {} }, log = () => {} }) {
    let clientPromise;
    let catalogPromise;
    let fusionTier;
    const fusionRoutingIds = new Set();
    const live = new Map();
    const attaching = new Map();
    const savedStatuses = new Map();

    function client() {
        clientPromise ??= (async () => {
            const created = await createClient({ workingDirectory: repo, logLevel: 'error' });
            await created.start();
            return created;
        })().catch(error => {
            clientPromise = undefined;
            throw new AgentError('AGENT_UNAVAILABLE', `Cannot start Copilot: ${error.message}`);
        });
        return clientPromise;
    }

    async function catalog() {
        const options = await loadCatalog();
        let defaults = {};
        try {
            defaults = validateSettings(await preferences.load() ?? {}, options);
        } catch {
            // Stale preferences (for example a model that is no longer offered) fall back to defaults.
        }
        return { ...options, defaults };
    }

    function remember(settings) {
        void Promise.resolve(preferences.save(settings)).catch(error => log(`Saving chat preferences failed: ${error.message}`));
    }

    async function loadCatalog() {
        catalogPromise ??= (async () => {
            const copilot = await client();
            const [auth, { models, auto }, discovered] = await Promise.all([
                copilot.getAuthStatus(),
                copilot.rpc.models.list(),
                copilot.rpc.agents.discover({ projectPaths: [repo] })
            ]);
            const fusionTiers = ['standard', 'high', 'max'].map(tier =>
                auto?.tiers.find(route => route.fusionTier === tier && route.status.enabled && route.status.pickerVisible)
            ).filter(Boolean);
            const fusion = fusionTiers[0];
            fusionTier = fusion?.fusionTier;
            for (const route of auto?.tiers ?? []) {
                if (route.fusionTier) fusionRoutingIds.add(route.id);
            }
            const priceUnits = new Map();
            if (models.some(model => model.policy?.state !== 'disabled' && model.billing?.tokenPrices)) {
                try {
                    const { units } = await copilot.rpc.models.listTokenPriceUnits();
                    for (const { modelId, unit } of units) priceUnits.set(modelId, unit);
                } catch (error) {
                    log(`Model pricing unavailable: ${error.message}`);
                }
            }
            return {
                auth: { authenticated: Boolean(auth.isAuthenticated), login: auth.login ?? null, message: auth.statusMessage ?? null },
                models: [...(fusion ? [{
                    id: 'fusion', name: 'Copilot Fusion', description: 'Picks or combines models to suit your task.',
                    efforts: [], defaultEffort: null, contextSizes: null, pricing: null, longContextPricing: null,
                    ...modelListNotices(fusion)
                }] : []), ...models.filter(model => model.id !== 'fusion' && model.policy?.state !== 'disabled').map(model => {
                    const prices = model.billing?.tokenPrices;
                    const unit = priceUnits.get(model.id);
                    return {
                        id: model.id, name: model.name ?? model.id,
                        efforts: model.capabilities?.supports?.reasoningEffort ? model.supportedReasoningEfforts ?? [] : [],
                        defaultEffort: model.defaultReasoningEffort ?? null,
                        ...modelListNotices(model),
                        contextSizes: modelContextSizes(prices),
                        pricing: modelPricing(prices, prices?.batchSize, unit),
                        longContextPricing: modelPricing(prices?.longContext, prices?.batchSize, unit)
                    };
                })],
                agents: discovered.agents.filter(agent => agent.userInvocable !== false).map(agent => ({
                    name: agent.name, displayName: agent.displayName ?? agent.name, description: clip(agent.description, 300)
                }))
            };
        })().catch(error => {
            catalogPromise = undefined;
            throw error instanceof AgentError ? error : new AgentError('AGENT_UNAVAILABLE', `Cannot load Copilot options: ${error.message}`);
        });
        return catalogPromise;
    }

    function transcriptEvent(raw, previousStatus, seq) {
        const data = raw.type === 'assistant.turn_start' && previousStatus === 'stopped'
            ? { ...raw.data, resumed: true } : raw.data;
        return { ...raw, data, seq };
    }

    function emit(entry, raw) {
        const previousStatus = entry.status;
        const status = sessionTurnStatus(previousStatus, raw.type);
        const resume = raw.type === 'assistant.turn_start' && entry.queuedFromStopped;
        if (raw.type === 'assistant.turn_start' || raw.type === 'session.idle' || raw.type === 'abort') {
            entry.lastTurnEvent = raw;
            entry.queuedFromStopped = false;
        }
        if (previousStatus === 'stopped' && status === 'busy') entry.summary = null;
        entry.status = status;
        entry.summary = activitySummary(raw) ?? entry.summary;
        if (raw.type === 'permission.requested') {
            if (raw.data.assisted?.recommendation === 'approve' && entry.session) {
                approveAssisted(entry, raw);
            } else {
                entry.pending.set(raw.data.requestId, { kind: 'permission', data: raw.data });
            }
        } else if (raw.type === 'permission.completed') {
            entry.pending.delete(raw.data.requestId);
            entry.assisting.delete(raw.data.requestId);
        } else if (raw.type === 'session.model_change') {
            entry.settings = { ...entry.settings, model: raw.data.model, effort: raw.data.effort,
                contextTier: raw.data.contextTier === undefined && raw.data.model === entry.settings.model
                    ? entry.settings.contextTier : raw.data.contextTier ?? null };
        } else if (raw.type === 'session.mode_changed') {
            entry.settings = { ...entry.settings, mode: raw.data.mode };
        } else if (raw.type === 'session.permissions_changed') {
            entry.settings = { ...entry.settings, permissionMode: raw.data.permissionMode };
        }
        const event = transcriptEvent(raw, resume ? 'stopped' : previousStatus, entry.seq += 1);
        // Usage notifications invalidate live metrics, not the transcript.
        if (replayable(raw)) {
            entry.events.push(event);
            if (entry.events.length > maxBufferedEvents) {
                entry.events.splice(0, entry.events.length - maxBufferedEvents);
            }
        }
        for (const listener of entry.listeners) {
            listener(event);
        }
    }

    function replayable({ type, data }) {
        return type !== 'assistant.intent' && !type.endsWith('_delta') && !contextChanges.has(type)
            && !(type === 'permission.requested' && data.delegated);
    }

    // In assisted mode the runtime's judge only recommends; the client applies the approval.
    function approveAssisted(entry, raw) {
        const { requestId } = raw.data;
        entry.assisting.add(requestId);
        entry.session.rpc.permissions.handlePendingPermissionRequest({ requestId, result: { kind: 'approve-once' }, decisionContext: assistedDecision })
            .then(() => entry.assisting.delete(requestId), () => {
                // Only fall back while the runtime still waits on this request.
                if (!entry.assisting.delete(requestId) || entry.pending.has(requestId)) {
                    return;
                }
                const data = { ...raw.data, assisted: { recommendation: 'error', reason: 'Automatic approval failed.' } };
                entry.pending.set(requestId, { kind: 'permission', data });
                emit(entry, { ...raw, id: randomUUID(), data });
            });
    }

    function handle(entry, event) {
        const normalized = normalizeEvent(event, fusionRoutingIds);
        if (normalized) {
            emit(entry, normalized);
        }
    }

    function interaction(kind, toData, toResult) {
        return (request, invocation) => {
            const entry = live.get(invocation.sessionId);
            if (!entry) {
                throw new AgentError('NOT_FOUND', 'Session is not attached.');
            }
            requireValue(!entry.summarizing, 'This completion-summary turn does not accept interactive requests.', 'SESSION_BUSY');
            const requestId = request.requestId ?? randomUUID();
            return new Promise(resolve => {
                entry.pending.set(requestId, { kind, data: { requestId, ...toData(request) }, resolve: answer => resolve(toResult(answer)) });
                emit(entry, { type: `workbench.${kind}`, id: randomUUID(), timestamp: new Date().toISOString(), data: { requestId, ...toData(request) } });
            });
        };
    }

    const onUserInputRequest = interaction('input',
        request => ({ question: request.question, choices: request.choices ?? [], allowFreeform: request.allowFreeform !== false }),
        answer => ({ answer: answer.answer, wasFreeform: answer.wasFreeform }));
    const onExitPlanModeRequest = interaction('plan',
        request => ({ summary: request.summary, plan: clip(request.planContent ?? '', 20000), actions: request.actions ?? [], recommendedAction: request.recommendedAction ?? null }),
        answer => answer);

    function sessionConfig(settings) {
        return {
            workingDirectory: repo, enableConfigDiscovery: true, streaming: true, interactiveUser: true,
            clientName: 'workbench', reasoningSummary, includeSubAgentStreamingEvents: true,
            ...(agentBrowser || editorBridge ? { tools: [...(agentBrowser?.tools ?? []), ...(editorBridge ? [editorBridge.tool] : [])] } : {}),
            onUserInputRequest, onExitPlanModeRequest,
            // Registering a handler tells the runtime someone can approve; without it every request is denied.
            // "no-result" leaves the request pending so the chat's permission card answers it.
            onPermissionRequest: () => ({ kind: 'no-result' }),
            permissionMode: settings.permissionMode,
            ...(settings.model ? { model: settings.model } : {}),
            ...(settings.model === 'fusion' ? { capi: { fusionTier } } : {}),
            ...(settings.effort ? { reasoningEffort: settings.effort } : {}),
            ...(settings.contextTier ? { contextTier: settings.contextTier } : {}),
            ...(settings.agent ? { agent: settings.agent } : {})
        };
    }

    async function register(sessionId, open, settings) {
        const entry = {
            sessionId, session: null, events: [], listeners: new Set(), pending: new Map(), assisting: new Set(),
            status: 'idle', seq: 0, settings, deliveries: 0, compacting: false
        };
        live.set(sessionId, entry);
        try {
            entry.session = await open(event => handle(entry, event));
        } catch (error) {
            live.delete(sessionId);
            throw error;
        }
        return entry;
    }

    async function resume(sessionId) {
        const copilot = await client();
        try {
            const catalog = await loadCatalog();
            const entry = await register(sessionId, onEvent => copilot.resumeSession(sessionId, { ...sessionConfig({ permissionMode: 'manual' }), onEvent }), {});
            const history = await entry.session.getEvents();
            const { items: pendingPermissions } = await entry.session.rpc.permissions.pendingRequests();
            const resolvedDuringAttach = new Set(entry.events.filter(event => event.type === 'permission.completed').map(event => event.data.requestId));
            const startedDuringAttach = entry.events.some(event => event.type === 'assistant.turn_start');
            const pendingIds = new Set(pendingPermissions.map(item => item.requestId).filter(id => !resolvedDuringAttach.has(id)));
            entry.events = [];
            entry.seq = 0;
            const restored = {};
            const turn = { status: 'idle' };
            const questions = new Map();
            for (const event of history) {
                const normalized = historicalInput(event, questions) ?? normalizeEvent(event, fusionRoutingIds);
                const previousStatus = turn.status;
                restoreTurn(turn, event);
                if (normalized) {
                    if (normalized.type === 'permission.requested' && pendingIds.has(normalized.data.requestId)) {
                        const data = normalized.data;
                        if (data.assisted?.recommendation === 'approve') {
                            data.assisted = { recommendation: 'error', reason: 'Approval is still pending after reconnecting.' };
                        }
                        entry.pending.set(data.requestId, { kind: 'permission', data });
                    }
                    if (replayable(normalized)) {
                        entry.events.push(transcriptEvent(normalized, previousStatus, entry.seq += 1));
                    }
                    if (normalized.type === 'session.model_change') {
                        Object.assign(restored, normalized.data);
                    }
                }
            }
            if (!startedDuringAttach && entry.status === 'idle' && turn.status === 'stopped') entry.status = turn.status;
            entry.settings = tolerantSettings({ ...restored, ...await currentSettings(entry.session) }, catalog);
            return entry;
        } catch (error) {
            throw new AgentError('SESSION_UNAVAILABLE', `Cannot resume the session: ${error.message}`);
        }
    }

    async function attach(sessionId) {
        requireValue(sessionIdText(sessionId), 'A valid session ID is required.');
        const existing = live.get(sessionId);
        if (existing?.session) {
            return existing;
        }
        if (!attaching.has(sessionId)) {
            attaching.set(sessionId, resume(sessionId).finally(() => attaching.delete(sessionId)));
        }
        return attaching.get(sessionId);
    }

    async function currentSettings(session) {
        const [mode, agent, permission, model] = await Promise.all([
            session.rpc.mode.get().catch(() => null),
            session.rpc.agent.getCurrent().catch(() => null),
            session.rpc.permissions.getMode?.().catch(() => null),
            session.rpc.model?.getCurrent?.().catch(() => null)
        ]);
        return {
            ...(mode ? { mode } : {}),
            ...(agent ? { agent: agent.agent?.name ?? null } : {}),
            ...(permission?.mode ? { permissionMode: permission.mode } : {}),
            ...(model?.modelId ? {
                model: pickerModelId(model.modelId, model.pendingAutoTier !== undefined
                    ? model.pendingAutoTier : model.activatingAutoTier !== undefined ? model.activatingAutoTier : model.autoTier, fusionRoutingIds),
                effort: model.reasoningEffort ?? null, contextTier: model.contextTier ?? null
            } : {})
        };
    }

    async function toAttachments(sessionId, attachments) {
        const results = [];
        for (const item of attachments) {
            if (/^image\/(png|jpe?g|gif|webp)$/.test(item.mimeType)) {
                results.push({ type: 'blob', data: item.bytes.toString('base64'), mimeType: item.mimeType, displayName: item.name });
                continue;
            }
            const directory = path.join(attachmentDirectory, sessionId);
            await mkdir(directory, { recursive: true });
            const file = path.join(directory, `${randomUUID().slice(0, 8)}-${item.name}`);
            await writeFile(file, item.bytes, { flag: 'wx' });
            results.push({ type: 'file', path: file, displayName: item.name });
        }
        return results;
    }

    async function sendTo(entry, { prompt, skill, command, displayPrompt = prompt, attachments = [], mode, clientTurnId, stepStart }) {
        requireValue(!entry.compacting, 'Wait for conversation compaction to finish.', 'SESSION_BUSY');
        entry.deliveries += 1;
        try {
            const message = command ? { prompt: (await invokeCommand(entry, command, prompt)).prompt, displayPrompt }
                : skill ? { prompt: await expandSkill(entry, skill, prompt), displayPrompt } : { prompt };
            if (mode && mode !== entry.settings.mode) {
                await entry.session.rpc.mode.set({ mode });
                entry.settings = { ...entry.settings, mode };
            }
            try {
                const files = await toAttachments(entry.sessionId, attachments);
                const lastTurnEvent = entry.lastTurnEvent;
                const messageId = await entry.session.send({
                    ...message, ...(clientTurnId ? { clientTurnId } : {}),
                    attachments: files, agentMode: entry.settings.mode ?? 'interactive'
                });
                // A step can attach after send is acknowledged but before the runtime reports its turn.
                if (stepStart && entry.lastTurnEvent === lastTurnEvent && entry.status !== 'busy') {
                    entry.queuedFromStopped = entry.status === 'stopped';
                    entry.status = 'busy';
                    entry.summary = null;
                }
                return messageId;
            } catch (error) {
                throw new AgentError('DELIVERY_FAILED', error.message);
            }
        } finally {
            entry.deliveries -= 1;
        }
    }

    async function sessionSkills(entry) {
        try {
            return (await entry.session.rpc.skills.list()).skills;
        } catch (error) {
            throw new AgentError('SKILL_UNAVAILABLE', `Cannot list the session's skills: ${error.message}`);
        }
    }

    async function listSkills(sessionId) {
        let skills;
        if (sessionId) {
            skills = await sessionSkills(await attach(sessionId));
        } else {
            const copilot = await client();
            try {
                ({ skills } = await copilot.rpc.skills.discover({ projectPaths: [repo] }));
            } catch (error) {
                throw new AgentError('SKILL_UNAVAILABLE', `Cannot discover skills: ${error.message}`);
            }
        }
        const commands = new Map();
        for (const skill of skills) {
            const name = skill.commandName ?? skill.name;
            if (skill.enabled && skill.userInvocable && /^[\w.:-]{1,120}$/.test(name) && !commands.has(name)) {
                commands.set(name, { name, description: clip(skill.description ?? '', 300) });
            }
        }
        return [...commands.values()].sort((a, b) => a.name.localeCompare(b.name));
    }

    async function listCommands(sessionId) {
        const { session } = await attach(sessionId);
        try {
            const { commands } = await session.rpc.commands.list({ includeBuiltins: true, includeSkills: false, includeClientCommands: false });
            return commands.filter(({ kind, name }) => kind === 'builtin' && Object.hasOwn(slashCommands, name))
                .map(({ name, description, allowDuringAgentExecution }) => ({
                    name, description: clip(description, 300), allowDuringAgentExecution,
                    sendsMessage: slashCommands[name].outcome === 'agent-prompt'
                }));
        } catch (error) {
            throw new AgentError('COMMAND_UNAVAILABLE', `Cannot list Copilot commands: ${error.message}`);
        }
    }

    async function invokeCommand(entry, name, input) {
        let result;
        try {
            result = await entry.session.rpc.commands.invoke({ name, input });
        } catch (error) {
            throw new AgentError('COMMAND_UNAVAILABLE', `Cannot run /${name}: ${error.message}`);
        }
        const outcome = slashCommands[name].outcome;
        if (result?.kind !== outcome || typeof (outcome === 'text' ? result.text : result.prompt) !== 'string') {
            throw new AgentError('COMMAND_UNAVAILABLE', `/${name} returned a result Workbench cannot display.`);
        }
        return result;
    }

    // Workflow skills such as grill-with-docs disable model invocation, so they must run as user slash commands.
    async function expandSkill(entry, skill, input) {
        const skills = await sessionSkills(entry);
        const matches = skills.filter(item => item.commandName === skill);
        const candidates = matches.length ? matches : skills.filter(item => item.name === skill || item.declaredName === skill);
        const match = candidates.find(item => item.enabled && item.userInvocable) ?? candidates[0];
        if (!match || !match.userInvocable) {
            throw new AgentError('SKILL_UNAVAILABLE', `The "${skill}" skill is not available in this repository. Install the plugin that provides it (for example mattpocock-skills), then retry.`);
        }
        if (!match.enabled) {
            throw new AgentError('SKILL_UNAVAILABLE', `The "${skill}" skill is disabled. Enable it in your Copilot skill settings, then retry.`);
        }
        let result;
        try {
            result = await entry.session.rpc.commands.invoke({ name: match.commandName ?? match.name, input });
        } catch (error) {
            throw new AgentError('SKILL_UNAVAILABLE', `Cannot invoke /${match.commandName ?? match.name}: ${error.message}`);
        }
        if (result?.kind !== 'agent-prompt' || typeof result.prompt !== 'string') {
            throw new AgentError('SKILL_UNAVAILABLE', `/${match.commandName ?? match.name} did not produce an agent prompt.`);
        }
        return result.prompt;
    }

    async function start({ previousSessionId = null, reuse = false, settings: requested, prompt, skill, attachments }) {
        const settings = validateSettings(requested, await loadCatalog());
        const files = validateAttachments(attachments);
        requireValue(typeof prompt === 'string' && prompt.trim(), 'A prompt is required.');
        requireValue(skill === undefined || (typeof skill === 'string' && /^[\w.:-]{1,120}$/.test(skill)), 'Invalid skill name.');
        remember(settings);
        requireValue(previousSessionId === null || sessionIdText(previousSessionId), 'Invalid previous session.');
        requireValue(!reuse || previousSessionId, 'There is no previous session to continue.');
        let entry;
        if (reuse) {
            entry = await attach(previousSessionId);
            await configure(previousSessionId, settings);
        } else {
            const copilot = await client();
            if (previousSessionId) {
                await remove(previousSessionId);
            }
            const sessionId = randomUUID();
            try {
                entry = await register(sessionId, onEvent => copilot.createSession({ ...sessionConfig(settings), sessionId, onEvent }), settings);
            } catch (error) {
                throw Object.assign(new AgentError('AGENT_UNAVAILABLE', `Cannot create the session: ${error.message}`), { previousDeleted: Boolean(previousSessionId) });
            }
        }
        try {
            if (!reuse && settings.mode !== 'interactive') {
                await entry.session.rpc.mode.set({ mode: settings.mode });
            }
            const messageId = await sendTo(entry, { prompt, skill, attachments: files, mode: settings.mode, stepStart: Boolean(skill) });
            return { sessionId: entry.sessionId, messageId };
        } catch (error) {
            error.sessionId = entry.sessionId;
            throw error;
        }
    }

    async function send(sessionId, { prompt, attachments, mode, clientTurnId, skill, command }) {
        requireValue(typeof prompt === 'string' && (prompt.trim() || attachments?.length), 'Write a message or attach a file.');
        requireValue(mode === undefined || agentModes.includes(mode), 'Unknown agent mode.');
        requireValue(clientTurnId === undefined || sessionIdText(clientTurnId), 'Invalid client turn ID.');
        requireValue(skill === undefined || command === undefined, 'Choose either a skill or a command.');
        const slash = skill === undefined && command === undefined ? null : /^\/([\w.:-]{1,120})(?:\s+([\s\S]*))?$/.exec(prompt.trim());
        requireValue(skill === undefined || slash?.[1] === skill, 'The skill must match the slash command.');
        requireValue(command === undefined || (slash?.[1] === command && Object.hasOwn(slashCommands, command)), 'Unsupported slash command.');
        const input = slash?.[2] ?? '';
        const files = validateAttachments(attachments);
        const spec = command === undefined ? null : slashCommands[command];
        if (spec) {
            requireValue(spec.input ? Boolean(input) : !input, spec.input ? `Provide a ${spec.input} after /${command}.` : `/${command} does not take arguments.`);
            requireValue(spec.outcome !== 'text' || !files.length, `/${command} does not accept attachments.`);
        }
        const entry = await attach(sessionId);
        requireValue(!entry.summarizing, 'Wait for the workflow summary to finish.', 'SESSION_BUSY');
        if (spec?.outcome === 'text') {
            const result = await invokeCommand(entry, command, input);
            return { commandOutput: clip(stripVTControlCharacters(result.text), 16000) };
        }
        if (spec) requireValue(entry.status !== 'busy' && entry.deliveries === 0, 'Wait for the agent to finish before starting research.', 'SESSION_BUSY');
        return { messageId: await sendTo(entry, {
            prompt: slash ? input : prompt || 'See the attached files.', skill, command, displayPrompt: prompt,
            attachments: files, mode, clientTurnId
        }) };
    }

    async function configure(sessionId, changes) {
        const entry = await attach(sessionId);
        requireValue(!entry.summarizing, 'Wait for the workflow summary to finish.', 'SESSION_BUSY');
        requireValue(!entry.compacting, 'Wait for conversation compaction to finish.', 'SESSION_BUSY');
        entry.configuring = (entry.configuring ?? 0) + 1;
        try {
            return await configureEntry(entry, changes);
        } finally {
            entry.configuring -= 1;
        }
    }

    async function configureEntry(entry, changes) {
        const catalog = await loadCatalog();
        const next = validateSettings({ ...entry.settings,
            ...(changes.model !== undefined && changes.model !== entry.settings.model ? { contextTier: null } : {}),
            ...changes }, catalog);
        const { session } = entry;
        const contextChanged = next.model === entry.settings.model && next.contextTier !== entry.settings.contextTier;
        if (contextChanged) requireValue(entry.status !== 'busy', 'Wait for the agent to finish before changing context size.', 'SESSION_BUSY');
        if (changes.agent !== undefined && changes.agent !== entry.settings.agent) {
            await (next.agent ? session.rpc.agent.select({ name: next.agent }) : session.rpc.agent.deselect());
        }
        if (changes.mode !== undefined && changes.mode !== entry.settings.mode) {
            await session.rpc.mode.set({ mode: next.mode });
        }
        if (changes.permissionMode !== undefined && changes.permissionMode !== entry.settings.permissionMode) {
            await session.rpc.permissions.setMode({ mode: next.permissionMode });
        }
        if (next.model && (next.model !== entry.settings.model || next.effort !== entry.settings.effort || contextChanged)) {
            const options = { reasoningSummary,
                ...(next.effort !== null || entry.settings.effort !== null ? { reasoningEffort: next.effort } : {}),
                ...(next.model === 'fusion' ? { fusionTier } : {}),
                ...(next.model === 'auto' && fusionTier ? { autoTier: null } : {}),
                ...(next.contextTier ? { contextTier: next.contextTier } : {}) };
            if (contextChanged) {
                const result = await session.rpc.model.switchTo({ modelId: next.model, ...options, runCompactionPreflight: true });
                requireValue(result.status !== 'confirmation_required',
                    'Compact the conversation before switching to this context size.', 'SESSION_BUSY');
                requireValue(!result.deferred, 'The context size change is queued until the current turn finishes.', 'SESSION_BUSY');
            } else {
                await session.setModel(next.model, options);
            }
        }
        entry.settings = next;
        remember(next);
        return snapshot(entry);
    }

    async function summarize(sessionId, prompt) {
        const entry = await attach(sessionId);
        const busy = () => entry.status === 'busy' || entry.deliveries || entry.configuring
            || entry.compacting || entry.pending.size || entry.assisting.size;
        const busyMessage = 'Wait for the current agent turn to finish before generating a summary.';
        requireValue(!entry.summarizing && !busy(), busyMessage, 'SESSION_BUSY');
        entry.summarizing = true;
        const { session } = entry;
        const permissions = session.rpc.permissions;
        let previous;
        let discard = false;
        try {
            const { processing } = await session.rpc.metadata.isProcessing();
            requireValue(!processing && !busy(), busyMessage, 'SESSION_BUSY');
            ({ mode: previous } = await permissions.getMode());
            requireValue(permissionModes.includes(previous), 'Cannot determine the session permission mode.', 'SESSION_UNAVAILABLE');
            await permissions.setMode({ mode: 'allow-all' });
            try {
                await session.sendAndWait({ prompt, agentMode: 'interactive' }, 180000);
            } catch (error) {
                try {
                    await session.abort();
                } catch (abortError) {
                    discard = true;
                    throw new AgentError('SUMMARY_FAILED', `${error.message} Could not stop the summary turn: ${abortError.message}`);
                }
                throw new AgentError('SUMMARY_FAILED', `The summary turn did not finish: ${error.message}`);
            }
        } finally {
            try {
                if (permissionModes.includes(previous)) {
                    try {
                        await permissions.setMode({ mode: previous });
                        entry.settings = { ...entry.settings, permissionMode: previous };
                    } catch (error) {
                        discard = true;
                        throw new AgentError('SUMMARY_FAILED', `Could not restore the session permission mode: ${error.message}`);
                    }
                }
            } finally {
                try {
                    if (discard) await release(sessionId);
                } finally {
                    entry.summarizing = false;
                }
            }
        }
    }

    function pendingEntry(entry, requestId, kind) {
        const pending = entry.pending.get(requestId);
        requireValue(pending && pending.kind === kind, 'That request is no longer pending.', 'NOT_FOUND');
        return pending;
    }

    async function respond(sessionId, { requestId, kind, ...answer }) {
        const entry = await attach(sessionId);
        requireValue(typeof requestId === 'string', 'A request ID is required.');
        const pending = pendingEntry(entry, requestId, kind);
        if (kind === 'permission') {
            requireValue(['once', 'session', 'reject'].includes(answer.decision), 'Unknown permission decision.');
            requireValue(answer.decision !== 'session' || pending.data.canOfferSessionApproval, 'Session approval is not available for this request.');
            const result = answer.decision === 'once' ? { kind: 'approve-once', approvedInteractively: true }
                : answer.decision === 'session' ? { kind: 'approve-for-session' }
                    : { kind: 'reject', ...(answer.feedback ? { feedback: clip(answer.feedback, 2000) } : {}) };
            const applied = await entry.session.rpc.permissions.handlePendingPermissionRequest({ requestId, result, decisionContext: humanDecision });
            requireValue(applied.success, 'Copilot did not apply this permission decision. The request may no longer be active.', 'NOT_FOUND');
            return { ok: true };
        }
        if (kind === 'input') {
            requireValue(typeof answer.answer === 'string' && answer.answer.trim() && answer.answer.length <= 12000, 'An answer is required.');
            pending.resolve({ answer: answer.answer, wasFreeform: !pending.data.choices.includes(answer.answer) });
        } else if (kind === 'plan') {
            requireValue(typeof answer.approved === 'boolean', 'Approve or reject the plan.');
            requireValue(answer.selectedAction === undefined || pending.data.actions.includes(answer.selectedAction), 'Unknown plan action.');
            pending.resolve({
                approved: answer.approved,
                ...(answer.selectedAction ? { selectedAction: answer.selectedAction } : {}),
                ...(answer.feedback ? { feedback: clip(answer.feedback, 12000) } : {})
            });
        } else {
            requireValue(false, 'Unknown request kind.');
        }
        entry.pending.delete(requestId);
        const outcome = kind === 'input' ? { answer: clip(answer.answer, 500) }
            : { approved: answer.approved, ...(answer.selectedAction ? { selectedAction: answer.selectedAction } : {}) };
        emit(entry, { type: 'workbench.resolved', id: randomUUID(), timestamp: new Date().toISOString(), data: { requestId, kind, ...outcome } });
        return { ok: true };
    }

    function snapshot(entry) {
        return {
            sessionId: entry.sessionId, status: entry.status, settings: entry.settings,
            pending: [...entry.pending.values()].map(({ kind, data }) => ({ ...data, kind }))
        };
    }

    async function subscribe(sessionId, listener) {
        const entry = await attach(sessionId);
        listener({ type: 'workbench.snapshot', seq: entry.seq, data: { ...snapshot(entry), events: entry.events } });
        entry.listeners.add(listener);
        return () => entry.listeners.delete(listener);
    }

    async function readQuota(entry) {
        const projection = await entry.session.rpc.quota.get();
        const missingReset = !Object.values(projection?.snapshots ?? {}).some(snapshot => snapshot?.resetDateEpochMs);
        if (!missingReset || entry.quotaRefreshed) {
            return projection;
        }
        // The cached projection omits reset dates until the provider catalog has been fetched once.
        entry.quotaRefreshed = true;
        return entry.session.rpc.quota.refresh().catch(error => {
            log(`Cannot refresh quota: ${error.message}`);
            return projection;
        });
    }

    function accountInfo(projection) {
        if (!projection) {
            return null;
        }
        const snapshots = projection.snapshots ?? {};
        const snapshot = snapshots.premium_interactions ?? Object.values(snapshots).find(Boolean);
        const remaining = snapshot?.remainingPercentage;
        return {
            plan: planNames[projection.planTier] ?? null,
            quota: snapshot ? {
                unit: snapshot.tokenBasedBilling || projection.isTbbUser ? 'credits' : 'premium requests',
                unlimited: Boolean(snapshot.isUnlimitedEntitlement),
                usedPercent: Number.isFinite(remaining) ? Math.min(100, Math.max(0, 100 - remaining)) : null,
                used: Number.isFinite(snapshot.usedRequests) ? snapshot.usedRequests : null,
                entitlement: snapshot.entitlementRequests > 0 ? snapshot.entitlementRequests : null,
                resetAt: Number.isFinite(snapshot.resetDateEpochMs) ? snapshot.resetDateEpochMs : null
            } : null
        };
    }

    async function readAttribution(entry) {
        const result = await entry.session.rpc.metadata.getContextAttribution();
        if (result?.contextAttribution) {
            // Mode and model changes discard the built tools again, so allow another rebuild after any later loss.
            entry.toolsInitialized = false;
        }
        return result;
    }

    async function readContext(entry) {
        const result = await readAttribution(entry);
        if (result?.contextAttribution || entry.toolsInitialized || entry.status === 'busy') {
            return result;
        }
        // Resumed sessions report no attribution until their system prompt and tools are built, which normally waits for the next turn.
        entry.toolsInitialized = true;
        try {
            await entry.session.rpc.tools.initializeAndValidate();
        } catch (error) {
            log(`Cannot initialize session tools: ${error.message}`);
            return result;
        }
        return readAttribution(entry);
    }

    async function sessionInfo(sessionId) {
        const entry = await attach(sessionId);
        const { session } = entry;
        const [contextResult, costResult, quotaResult] = await Promise.allSettled([
            readContext(entry),
            session.rpc.usage.getMetrics(),
            readQuota(entry)
        ]);
        const errors = [];
        if (quotaResult.status === 'rejected') {
            log(`Cannot read account quota: ${quotaResult.reason.message}`);
        }
        for (const [result, label] of [[contextResult, 'context usage'], [costResult, 'session cost']]) {
            if (result.status === 'rejected') {
                log(`Cannot read ${label}: ${result.reason.message}`);
                errors.push(`Could not read ${label}.`);
            }
        }
        const attribution = contextResult.value?.contextAttribution;
        const { categories } = attribution ?? {};
        const { aiCreditsStatus, totalNanoAiu } = costResult.value ?? {};
        return {
            context: attribution?.limit > 0 && categories ? {
                used: attribution.totalTokens, limit: attribution.limit, reserve: attribution.bufferTokens,
                systemPrompt: categories.systemPrompt, customInstructions: categories.customInstructions,
                toolDefinitions: categories.systemTools + categories.mcpTools, messages: categories.messages
            } : null,
            cost: ['complete', 'partial'].includes(aiCreditsStatus) && Number.isFinite(totalNanoAiu) && totalNanoAiu >= 0
                ? { credits: totalNanoAiu / 1e9, partial: aiCreditsStatus === 'partial' } : null,
            account: accountInfo(quotaResult.value),
            errors
        };
    }

    async function mcpInfo(sessionId) {
        const { session } = await attach(sessionId);
        const [configured, offered] = await Promise.all([
            session.rpc.mcp.listConfigured(),
            session.rpc.mcp.getToolTokenBreakdown()
        ]).catch(error => {
            log(`Cannot read MCP integrations (runtime error ${error.code ?? 'unknown'}).`);
            throw new AgentError('MCP_UNAVAILABLE', 'The Copilot runtime could not report MCP status.');
        });
        const tools = new Map(offered.servers.map(server => [server.serverName, server.tools.map(tool => tool.name)]));
        const servers = configured.servers.map(({ name, source, enabled, live }) => {
            const names = tools.get(name) ?? [];
            tools.delete(name);
            return { name, source, status: enabled ? live?.status ?? 'not-started' : 'disabled', tools: enabled ? names : [] };
        });
        for (const [name, names] of tools) {
            servers.push({ name, status: 'available', tools: names });
        }
        return { servers };
    }

    async function compact(sessionId) {
        const entry = await attach(sessionId);
        requireValue(!entry.summarizing, 'Wait for the workflow summary to finish.', 'SESSION_BUSY');
        const busy = () => entry.status === 'busy' || entry.deliveries || entry.pending.size || entry.assisting.size;
        const message = 'Wait until the agent is idle before compacting the conversation.';
        requireValue(!entry.compacting && !busy(), message, 'SESSION_BUSY');
        entry.compacting = true;
        try {
            const { processing } = await entry.session.rpc.metadata.isProcessing();
            requireValue(live.get(sessionId) === entry, 'The session was closed.', 'NOT_FOUND');
            requireValue(!processing && !busy(), message, 'SESSION_BUSY');
            const result = await entry.session.rpc.history.compact({ trigger: 'manual' });
            requireValue(result.success, 'Copilot could not compact this conversation.', 'COMPACTION_FAILED');
            return { tokensRemoved: result.tokensRemoved };
        } finally {
            entry.compacting = false;
        }
    }

    async function abort(sessionId) {
        const entry = await attach(sessionId);
        requireValue(!entry.summarizing, 'Wait for the workflow summary to finish.', 'SESSION_BUSY');
        agentBrowser?.close(sessionId);
        await entry.session.abort();
        return { ok: true };
    }

    async function release(sessionId) {
        const entry = live.get(sessionId);
        if (!entry) {
            return;
        }
        live.delete(sessionId);
        savedStatuses.delete(sessionId);
        agentBrowser?.close(sessionId);
        for (const pending of entry.pending.values()) {
            pending.resolve?.({ answer: 'The user closed this session.', wasFreeform: true, approved: false });
        }
        emit(entry, { type: 'workbench.released', id: randomUUID(), timestamp: new Date().toISOString(), data: {} });
        entry.listeners.clear();
        await entry.session?.disconnect().catch(error => log(`Disconnect failed: ${error.message}`));
    }

    async function remove(sessionId, { strict = false, requireIdle = false } = {}) {
        if (requireIdle) {
            const entry = live.get(sessionId);
            requireValue(!entry || (entry.status === 'idle' && !entry.pending.size && !entry.deliveries
                && !entry.compacting && !entry.summarizing), 'Wait for the setup agent to finish.', 'SESSION_BUSY');
        }
        if (strict) {
            const copilot = await client();
            await copilot.deleteSession(sessionId);
            await release(sessionId);
            return;
        }
        await release(sessionId);
        const copilot = await client();
        await copilot.deleteSession(sessionId).catch(error => log(`Delete session ${sessionId} failed: ${error.message}`));
    }

    async function stop() {
        await Promise.all([...live.keys()].map(release));
        if (clientPromise) {
            await (await clientPromise.catch(() => null))?.stop();
        }
    }

    const busyCount = () => [...live.values()].filter(entry => entry.status === 'busy' || entry.pending.size || entry.compacting || entry.summarizing).length;

    const activity = () => Object.fromEntries([...live.values()].map(entry => [entry.sessionId, {
        status: entry.pending.size ? 'waiting' : entry.status,
        summary: entry.status === 'stopped' && !entry.pending.size ? null : entry.summary ?? null
    }]));

    async function activityFor(sessionId) {
        requireValue(sessionIdText(sessionId), 'A valid session ID is required.');
        if (live.has(sessionId) && !attaching.has(sessionId)) return activity()[sessionId];
        if (!savedStatuses.has(sessionId)) {
            savedStatuses.set(sessionId, Promise.resolve().then(() => readSavedHistory(sessionId)).then(history => {
                const turn = { status: 'idle' };
                for (const event of history) restoreTurn(turn, event);
                return turn.status === 'stopped' ? { status: 'stopped', summary: null } : null;
            }).catch(error => {
                log(`Cannot read saved session status: ${error.message}`);
                savedStatuses.delete(sessionId);
                throw new AgentError('SESSION_UNAVAILABLE', 'Cannot read saved session status.');
            }));
        }
        const saved = await savedStatuses.get(sessionId);
        return live.has(sessionId) && !attaching.has(sessionId) ? activity()[sessionId] : saved;
    }

    return { catalog, listSkills, listCommands, start, send, configure, summarize, respond, subscribe, sessionInfo, mcpInfo, compact, abort, release, remove, stop, busyCount, activity, activityFor, isLive: sessionId => live.has(sessionId) };
}
