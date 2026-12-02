import path from 'node:path';
import { readGeneratedTurn } from './generated-request.mjs';
import { clip, permissionSummary, toolSummary } from './agent-presentation.mjs';

const maxResultChars = 4000;
const contextChanges = new Set(['session.usage_info', 'session.compaction_complete', 'session.truncation']);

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

export function pickerModelId(id, autoTier, fusionRoutingIds) {
    // The runtime reports Fusion sessions as Auto with a Fusion routing tier.
    return id === 'auto' && fusionRoutingIds?.has(autoTier) ? 'fusion' : id;
}

// Reduces runtime events to the stable, size-bounded subset the chat renders.
export function normalizeEvent(event, fusionRoutingIds) {
    const { type, data = {}, agentId } = event;
    const base = { type, id: event.id, timestamp: event.timestamp, ...(agentId ? { agentId } : {}) };
    const parent = data.parentToolCallId ? { parentToolCallId: data.parentToolCallId } : {};
    const delegated = Boolean(agentId || data.parentToolCallId);
    if (agentId && !subagentEvents.has(type) && !type.startsWith('subagent.')) {
        return null;
    }
    switch (type) {
        case 'user.message': {
            const generated = !delegated && readGeneratedTurn(data.clientTurnId);
            return { ...base, data: {
                ...parent, content: delegated ? clip(data.content, maxResultChars) : data.content ?? '', source: data.source,
                ...(data.clientTurnId ? { clientTurnId: generated ? generated.turnId : data.clientTurnId } : {}),
                ...(generated ? { request: generated.request } : {}),
                attachments: (data.attachments ?? []).map(item => item.displayName ?? (item.path ? path.basename(item.path) : item.type))
            } };
        }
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
            const prompt = data.arguments?.prompt;
            const ticketSource = data.toolName === 'task' && typeof prompt === 'string'
                ? /^Ticket:[ \t]*(\.scratch\/[^/\r\n]+\/issues\/\d+-[^/\r\n]+\.md)[ \t]*$/m.exec(prompt)?.[1]
                : undefined;
            return { ...base, data: {
                toolCallId: data.toolCallId, toolName: data.toolName, parentToolCallId: data.parentToolCallId ?? null,
                title: agentAction ?? data.toolTitle ?? data.mcpToolName ?? data.toolName,
                summary: toolSummary(data.toolName, data.arguments),
                ...(ticketSource ? { ticketSource } : {}),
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
                intention: data.permissionRequest?.intention ?? '', ...permissionSummary(data.permissionRequest, maxResultChars),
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
    const { type, data = {} } = event;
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

export function replayable({ type, data }) {
    return type !== 'assistant.intent' && !type.endsWith('_delta') && !contextChanges.has(type)
        && !(type === 'permission.requested' && data.delegated);
}

export function eventNormalizer(fusionRoutingIds, media) {
    const commands = new Map();
    const calls = new Map();
    const assets = new Map();
    return event => {
        const normalized = normalizeEvent(event, fusionRoutingIds);
        const { type, data } = event;
        if (type === 'tool.execution_start') {
            const { toolName, toolCallId, arguments: args } = data;
            if (toolName === 'powershell' && typeof args?.command === 'string') {
                const command = clip(args.command.trimStart().split(/\r?\n/, 1)[0].trimEnd(), 240);
                calls.set(toolCallId, command);
                if (typeof args.shellId === 'string') commands.set(args.shellId, command);
            } else if (normalized && toolName === 'read_powershell') {
                normalized.data.summary = commands.get(args?.shellId) ?? '';
            }
        } else if (type === 'tool.execution_complete' && calls.has(data.toolCallId)) {
            const shellId = data.result?.structuredContent?.shellId;
            if (typeof shellId === 'string') commands.set(shellId, calls.get(data.toolCallId));
            calls.delete(data.toolCallId);
        }
        if (media && type === 'session.binary_asset' && data.type === 'image' && typeof data.assetId === 'string') {
            const image = media.image(data.mimeType, data.data);
            if (image) assets.set(data.assetId, image);
            if (assets.size > 256) assets.delete(assets.keys().next().value);
        } else if (media && normalized && type === 'tool.execution_complete' && data.success) {
            const contents = data.result?.contents?.filter(item => item.type === 'image');
            const images = contents?.some(item => item.data) ? contents
                : data.result?.binaryResultsForLlm?.filter(item => item.type === 'image') ?? contents;
            if (images?.length) {
                normalized.data.media = images.slice(0, 4)
                    .map(item => assets.get(item.assetId) ?? media.image(item.mimeType, item.data)).filter(Boolean);
                if (!normalized.data.media.length) normalized.data.mediaUnavailable = true;
            }
        } else if (media && normalized && type === 'user.message' && !event.agentId && !data.parentToolCallId) {
            normalized.data.attachments = normalized.data.attachments.map((name, index) => {
                const item = data.attachments[index];
                const image = item.type === 'blob' && assets.get(item.assetId);
                return image ? { ...image, name } : media.attachment(item, name) ?? name;
            });
        }
        return normalized;
    };
}

export function replayNormalizer(fusionRoutingIds, normalize = eventNormalizer(fusionRoutingIds)) {
    const questions = new Map();
    return event => historicalInput(event, questions) ?? normalize(event);
}
