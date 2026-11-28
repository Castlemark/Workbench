import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export class AgentError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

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

const subagentTranscriptEvents = new Set(['tool.execution_start', 'assistant.intent', 'assistant.reasoning', 'assistant.reasoning_delta']);

// Reduces runtime events to the stable, size-bounded subset the chat renders.
export function normalizeEvent(event) {
    const { type, data = {}, agentId } = event;
    const base = { type, id: event.id, timestamp: event.timestamp, ...(agentId ? { agentId } : {}) };
    if (agentId && !subagentTranscriptEvents.has(type) && !type.startsWith('subagent.')) {
        return null;
    }
    switch (type) {
        case 'user.message':
            return { ...base, data: {
                content: data.content ?? '', source: data.source,
                attachments: (data.attachments ?? []).map(item => item.displayName ?? (item.path ? path.basename(item.path) : item.type))
            } };
        case 'assistant.message_delta':
            return data.parentToolCallId ? null : { ...base, data: { messageId: data.messageId, delta: data.deltaContent } };
        case 'assistant.message':
            return data.parentToolCallId || (!data.content && !data.reasoningText) ? null : { ...base, data: {
                messageId: data.messageId, content: data.content ?? '',
                ...(data.reasoningText ? { reasoningText: data.reasoningText, apiCallId: data.apiCallId } : {})
            } };
        case 'assistant.reasoning_delta':
            return data.deltaContent ? { ...base, data: { reasoningId: data.reasoningId, delta: data.deltaContent } } : null;
        case 'assistant.reasoning':
            return data.content ? { ...base, data: {
                reasoningId: data.reasoningId, content: data.content,
                ...(data.apiCallId ? { apiCallId: data.apiCallId } : {})
            } } : null;
        case 'assistant.intent':
            return { ...base, data: { intent: clip(data.intent, 300) } };
        case 'tool.execution_start':
            return { ...base, data: {
                toolCallId: data.toolCallId, toolName: data.toolName, parentToolCallId: data.parentToolCallId ?? null,
                title: data.toolTitle ?? data.mcpToolName ?? data.toolName, summary: toolSummary(data.toolName, data.arguments)
            } };
        case 'tool.execution_complete': {
            if (data.parentToolCallId) {
                return null;
            }
            const editPaths = data.success ? (data.fileEdits ?? [])
                .map(edit => edit.path).filter(value => typeof value === 'string' && value) : [];
            const modifiedFiles = [...new Set(editPaths.map(value => path.basename(value)).filter(Boolean))];
            const diffStats = fileDiffStats(data.result?.detailedContent ?? data.result?.content, editPaths);
            return { ...base, data: {
                toolCallId: data.toolCallId, success: data.success,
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
                canOfferSessionApproval: Boolean(data.permissionRequest?.canOfferSessionApproval),
                intention: data.permissionRequest?.intention ?? '', ...permissionSummary(data.permissionRequest),
                assisted: data.permissionRequest?.assistedApproval
                    ? { recommendation: data.permissionRequest.assistedApproval.recommendation, reason: clip(data.permissionRequest.assistedApproval.reason ?? '', 500) }
                    : null
            } };
        case 'permission.completed':
            return { ...base, data: { requestId: data.requestId, result: data.result?.kind ?? null } };
        case 'user_input.requested':
            return data.requestId && data.toolCallId
                ? { ...base, data: { requestId: data.requestId, toolCallId: data.toolCallId } }
                : null;
        case 'session.error':
            return { ...base, data: { message: data.message } };
        case 'session.warning':
        case 'session.info':
            return { ...base, data: { message: data.message ?? '' } };
        case 'session.model_change':
            return { ...base, data: { model: data.newModel, effort: data.reasoningEffort ?? null } };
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

function requireValue(condition, message, code = 'INVALID_INPUT') {
    if (!condition) {
        throw new AgentError(code, message);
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

export function validateSettings(settings, catalog) {
    requireValue(settings && typeof settings === 'object' && !Array.isArray(settings), 'Settings must be an object.');
    requireValue(Object.keys(settings).every(key => ['agent', 'mode', 'permissionMode', 'model', 'effort'].includes(key)), 'Unexpected setting.');
    const { agent = null, mode = 'interactive', permissionMode = 'manual', model = null, effort = null } = settings;
    requireValue(agentModes.includes(mode), 'Unknown agent mode.');
    requireValue(permissionModes.includes(permissionMode), 'Unknown permission mode.');
    requireValue(agent === null || catalog.agents.some(candidate => candidate.name === agent), 'Unknown agent profile.');
    const modelInfo = model === null ? null : catalog.models.find(candidate => candidate.id === model);
    requireValue(model === null || modelInfo, 'Unknown model.');
    requireValue(effort === null || (efforts.includes(effort) && modelInfo?.efforts.includes(effort)), 'This model does not support that reasoning effort.');
    return { agent, mode, permissionMode, model, effort };
}

// Keeps only resumed-session settings the pickers can represent; the rest fall back to defaults.
export function tolerantSettings(raw, catalog) {
    const model = catalog.models.find(candidate => candidate.id === raw.model);
    return {
        agent: catalog.agents.some(candidate => candidate.name === raw.agent) ? raw.agent : null,
        mode: agentModes.includes(raw.mode) ? raw.mode : 'interactive',
        permissionMode: permissionModes.includes(raw.permissionMode) ? raw.permissionMode : 'manual',
        model: model ? model.id : null,
        effort: model?.efforts.includes(raw.effort) ? raw.effort : null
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

export function createAgentHub({ repo, attachmentDirectory, createClient, agentBrowser, editorBridge, preferences = { load: async () => ({}), save: async () => {} }, log = () => {} }) {
    let clientPromise;
    let catalogPromise;
    const live = new Map();
    const attaching = new Map();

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
            const [auth, models, discovered] = await Promise.all([
                copilot.getAuthStatus(),
                copilot.listModels(),
                copilot.rpc.agents.discover({ projectPaths: [repo] })
            ]);
            return {
                auth: { authenticated: Boolean(auth.isAuthenticated), login: auth.login ?? null, message: auth.statusMessage ?? null },
                models: models.filter(model => model.policy?.state !== 'disabled').map(model => ({
                    id: model.id, name: model.name ?? model.id,
                    efforts: model.capabilities?.supports?.reasoningEffort ? model.supportedReasoningEfforts ?? [] : [],
                    defaultEffort: model.defaultReasoningEffort ?? null
                })),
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

    function emit(entry, raw) {
        entry.summary = activitySummary(raw) ?? entry.summary;
        if (raw.type === 'assistant.turn_start') {
            entry.status = 'busy';
        } else if (raw.type === 'session.idle') {
            entry.status = 'idle';
        } else if (raw.type === 'permission.requested') {
            if (raw.data.assisted?.recommendation === 'approve' && entry.session) {
                approveAssisted(entry, raw);
            } else {
                entry.pending.set(raw.data.requestId, { kind: 'permission', data: raw.data });
            }
        } else if (raw.type === 'permission.completed') {
            entry.pending.delete(raw.data.requestId);
            entry.assisting.delete(raw.data.requestId);
        } else if (raw.type === 'session.model_change') {
            entry.settings = { ...entry.settings, model: raw.data.model, effort: raw.data.effort };
        } else if (raw.type === 'session.mode_changed') {
            entry.settings = { ...entry.settings, mode: raw.data.mode };
        } else if (raw.type === 'session.permissions_changed') {
            entry.settings = { ...entry.settings, permissionMode: raw.data.permissionMode };
        }
        const event = { ...raw, seq: entry.seq += 1 };
        // Usage notifications invalidate live metrics, not the transcript.
        if (replayable(raw.type)) {
            entry.events.push(event);
            if (entry.events.length > maxBufferedEvents) {
                entry.events.splice(0, entry.events.length - maxBufferedEvents);
            }
        }
        for (const listener of entry.listeners) {
            listener(event);
        }
    }

    function replayable(type) {
        return !type.endsWith('_delta') && !contextChanges.has(type);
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
        const normalized = normalizeEvent(event);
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
            ...(settings.effort ? { reasoningEffort: settings.effort } : {}),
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
            const entry = await register(sessionId, onEvent => copilot.resumeSession(sessionId, { ...sessionConfig({ permissionMode: 'manual' }), onEvent }), {});
            const history = await entry.session.getEvents();
            entry.events = [];
            entry.seq = 0;
            const restored = {};
            const questions = new Map();
            for (const event of history) {
                const normalized = historicalInput(event, questions) ?? normalizeEvent(event);
                if (normalized && replayable(normalized.type)) {
                    entry.events.push({ ...normalized, seq: entry.seq += 1 });
                    if (normalized.type === 'session.model_change') {
                        Object.assign(restored, normalized.data);
                    }
                }
            }
            entry.settings = tolerantSettings({ ...restored, ...await currentSettings(entry.session) }, await loadCatalog());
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
        const [mode, agent, permission] = await Promise.all([
            session.rpc.mode.get().catch(() => null),
            session.rpc.agent.getCurrent().catch(() => null),
            session.rpc.permissions.getMode?.().catch(() => null)
        ]);
        return {
            ...(mode ? { mode } : {}),
            ...(agent ? { agent: agent.agent?.name ?? null } : {}),
            ...(permission?.mode ? { permissionMode: permission.mode } : {})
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

    async function sendTo(entry, { prompt, skill, attachments = [], mode }) {
        requireValue(!entry.compacting, 'Wait for conversation compaction to finish.', 'SESSION_BUSY');
        entry.deliveries += 1;
        try {
            const message = skill ? { prompt: await expandSkill(entry, skill, prompt), displayPrompt: prompt } : { prompt };
            if (mode && mode !== entry.settings.mode) {
                await entry.session.rpc.mode.set({ mode });
                entry.settings = { ...entry.settings, mode };
            }
            try {
                return await entry.session.send({
                    ...message, attachments: await toAttachments(entry.sessionId, attachments), agentMode: entry.settings.mode ?? 'interactive'
                });
            } catch (error) {
                throw new AgentError('DELIVERY_FAILED', error.message);
            }
        } finally {
            entry.deliveries -= 1;
        }
    }

    // Workflow skills such as grill-with-docs disable model invocation, so they must run as user slash commands.
    async function expandSkill(entry, skill, input) {
        let skills;
        try {
            ({ skills } = await entry.session.rpc.skills.list());
        } catch (error) {
            throw new AgentError('SKILL_UNAVAILABLE', `Cannot list the session's skills: ${error.message}`);
        }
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
            if (settings.mode !== 'interactive') {
                await entry.session.rpc.mode.set({ mode: settings.mode });
            }
        }
        try {
            return { sessionId: entry.sessionId, messageId: await sendTo(entry, { prompt, skill, attachments: files, mode: settings.mode }) };
        } catch (error) {
            error.sessionId = entry.sessionId;
            throw error;
        }
    }

    async function send(sessionId, { prompt, attachments, mode }) {
        requireValue(typeof prompt === 'string' && (prompt.trim() || attachments?.length), 'Write a message or attach a file.');
        requireValue(mode === undefined || agentModes.includes(mode), 'Unknown agent mode.');
        const files = validateAttachments(attachments);
        const entry = await attach(sessionId);
        return { messageId: await sendTo(entry, { prompt: prompt || 'See the attached files.', attachments: files, mode }) };
    }

    async function configure(sessionId, changes) {
        const entry = await attach(sessionId);
        requireValue(!entry.compacting, 'Wait for conversation compaction to finish.', 'SESSION_BUSY');
        const next = validateSettings({ ...entry.settings, ...changes }, await loadCatalog());
        const { session } = entry;
        if (changes.agent !== undefined && changes.agent !== entry.settings.agent) {
            await (next.agent ? session.rpc.agent.select({ name: next.agent }) : session.rpc.agent.deselect());
        }
        if (changes.mode !== undefined && changes.mode !== entry.settings.mode) {
            await session.rpc.mode.set({ mode: next.mode });
        }
        if (changes.permissionMode !== undefined && changes.permissionMode !== entry.settings.permissionMode) {
            await session.rpc.permissions.setMode({ mode: next.permissionMode });
        }
        if ((changes.model !== undefined || changes.effort !== undefined) && next.model
            && (next.model !== entry.settings.model || next.effort !== entry.settings.effort)) {
            await session.setModel(next.model, { reasoningSummary, ...(next.effort ? { reasoningEffort: next.effort } : {}) });
        }
        entry.settings = next;
        remember(next);
        return snapshot(entry);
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
            await entry.session.rpc.permissions.handlePendingPermissionRequest({ requestId, result, decisionContext: humanDecision });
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
        agentBrowser?.close(sessionId);
        for (const pending of entry.pending.values()) {
            pending.resolve?.({ answer: 'The user closed this session.', wasFreeform: true, approved: false });
        }
        emit(entry, { type: 'workbench.released', id: randomUUID(), timestamp: new Date().toISOString(), data: {} });
        entry.listeners.clear();
        await entry.session?.disconnect().catch(error => log(`Disconnect failed: ${error.message}`));
    }

    async function remove(sessionId) {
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

    const busyCount = () => [...live.values()].filter(entry => entry.status === 'busy' || entry.pending.size || entry.compacting).length;

    const activity = () => Object.fromEntries([...live.values()].map(entry => [entry.sessionId, {
        status: entry.pending.size ? 'waiting' : entry.status,
        summary: entry.summary ?? null
    }]));

    return { catalog, start, send, configure, respond, subscribe, sessionInfo, mcpInfo, compact, abort, release, remove, stop, busyCount, activity, isLive: sessionId => live.has(sessionId) };
}
