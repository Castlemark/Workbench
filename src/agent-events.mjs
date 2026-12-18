import path from 'node:path';
import { attachmentPrompt, readGeneratedTurn } from './generated-request.mjs';
import { clip, permissionSummary, toolSummary } from './agent-presentation.mjs';

const maxResultChars = 4000;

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

export function pickerModelId(id, autoTier, fusionRoutingIds) {
    // The runtime reports Fusion sessions as Auto with a Fusion routing tier.
    return id === 'auto' && fusionRoutingIds?.has(autoTier) ? 'fusion' : id;
}

function userMessage(data, { parent, delegated }) {
    const generated = !delegated && readGeneratedTurn(data.clientTurnId);
    const request = generated?.request ?? (!delegated && data.attachments?.length && data.content === attachmentPrompt
        ? { kind: 'attachments' } : undefined);
    return {
        ...parent, content: delegated ? clip(data.content, maxResultChars) : data.content ?? '', source: data.source,
        ...(data.clientTurnId ? { clientTurnId: generated ? generated.turnId : data.clientTurnId } : {}),
        ...(request && request.kind !== 'message' ? { request } : {}),
        attachments: (data.attachments ?? []).map(item => item.displayName ?? (item.path ? path.basename(item.path) : item.type))
    };
}

function assistantMessage(data, { parent, delegated }) {
    return (!data.content && !data.reasoningText) ? null : {
        ...parent, messageId: data.messageId, content: delegated ? clip(data.content, maxResultChars) : data.content ?? '',
        ...(data.reasoningText ? { reasoningText: delegated ? clip(data.reasoningText, maxResultChars) : data.reasoningText, apiCallId: data.apiCallId } : {})
    };
}

function toolStarted(data) {
    const agentAction = data.toolName === 'write_agent' ? 'Writing to subagent'
        : data.toolName === 'read_agent' ? 'Reading from subagent' : null;
    const targetAgentId = agentAction && data.arguments?.agent_id;
    const prompt = data.arguments?.prompt;
    const ticketSource = data.toolName === 'task' && typeof prompt === 'string'
        ? /^Ticket:[ \t]*(\.scratch\/[^/\r\n]+\/issues\/\d+-[^/\r\n]+\.md)[ \t]*$/m.exec(prompt)?.[1]
        : undefined;
    return {
        toolCallId: data.toolCallId, toolName: data.toolName, parentToolCallId: data.parentToolCallId ?? null,
        title: agentAction ?? data.toolTitle ?? data.mcpToolName ?? data.toolName,
        summary: toolSummary(data.toolName, data.arguments),
        ...(ticketSource ? { ticketSource } : {}),
        ...(typeof targetAgentId === 'string' && targetAgentId ? { targetAgentId } : {})
    };
}

function toolCompleted(data, { parent }) {
    const editPaths = data.success ? (data.fileEdits ?? [])
        .map(edit => edit.path).filter(value => typeof value === 'string' && value) : [];
    const modifiedFiles = [...new Set(editPaths.map(value => path.basename(value)).filter(Boolean))];
    const diffStats = fileDiffStats(data.result?.detailedContent ?? data.result?.content, editPaths);
    return {
        ...parent, toolCallId: data.toolCallId, success: data.success,
        result: modifiedFiles.length ? '' : clip(data.result?.detailedContent ?? data.result?.content ?? '', maxResultChars),
        error: data.error?.message ?? null,
        ...(modifiedFiles.length ? { modifiedFiles } : {}),
        ...(diffStats ? { diffStats } : {})
    };
}

function permissionRequested(data, { delegated }) {
    return {
        requestId: data.requestId, kind: data.permissionRequest?.kind,
        ...(delegated ? { delegated: true } : {}),
        ...(data.permissionRequest?.toolCallId ? { toolCallId: data.permissionRequest.toolCallId } : {}),
        canOfferSessionApproval: Boolean(data.permissionRequest?.canOfferSessionApproval),
        intention: data.permissionRequest?.intention ?? '', ...permissionSummary(data.permissionRequest, maxResultChars),
        assisted: data.permissionRequest?.assistedApproval
            ? { recommendation: data.permissionRequest.assistedApproval.recommendation, reason: clip(data.permissionRequest.assistedApproval.reason ?? '', 500) }
            : null
    };
}

const rule = (payload, { agent = false, replay = true, mainOnly = false } = {}) => ({ payload, agent, replay, mainOnly });
const empty = () => ({});
const statusMessage = data => ({ message: data.message ?? '' });
const subagentEnded = data => ({
    toolCallId: data.toolCallId, displayName: data.agentDisplayName, durationMs: data.durationMs ?? null,
    cancelled: Boolean(data.cancelled), error: data.error ?? null
});

const eventPolicy = new Map([
    ['user.message', rule(userMessage, { agent: true })],
    ['assistant.message', rule(assistantMessage, { agent: true })],
    ['assistant.message_delta', rule((data, { parent, delegated }) => ({
        ...parent, messageId: data.messageId, delta: delegated ? clip(data.deltaContent, maxResultChars) : data.deltaContent
    }), { agent: true, replay: false })],
    ['assistant.reasoning', rule((data, { parent }) => data.content ? {
        ...parent, reasoningId: data.reasoningId, content: data.content,
        ...(data.apiCallId ? { apiCallId: data.apiCallId } : {})
    } : null, { agent: true })],
    ['assistant.reasoning_delta', rule((data, { parent }) => data.deltaContent
        ? { ...parent, reasoningId: data.reasoningId, delta: data.deltaContent } : null, { agent: true, replay: false })],
    ['assistant.intent', rule((data, { parent }) => ({ ...parent, intent: clip(data.intent, 300) }), { agent: true, replay: false })],
    ['tool.execution_start', rule(toolStarted, { agent: true })],
    ['tool.execution_complete', rule(toolCompleted, { agent: true })],
    ['subagent.started', rule(data => ({
        toolCallId: data.toolCallId, name: data.agentName, displayName: data.agentDisplayName,
        description: clip(data.agentDescription, 300), model: data.model ?? null
    }), { agent: true })],
    ['subagent.completed', rule(subagentEnded, { agent: true })],
    ['subagent.failed', rule(subagentEnded, { agent: true })],
    ['system.notification', rule(data => {
        const { type, agentId, status } = data.kind ?? {};
        if (typeof agentId !== 'string' || !agentId) return null;
        if (type === 'agent_idle') return { kind: type, agentId };
        if (type === 'agent_completed' && ['completed', 'failed'].includes(status)) return { kind: type, agentId, status };
        return null;
    })],
    ['subagent.selected', rule(data => ({ agent: data.agentName ?? null }), { agent: true })],
    ['subagent.deselected', rule(() => ({ agent: null }), { agent: true })],
    ['permission.requested', rule(permissionRequested, { agent: true, replay: data => !data.delegated })],
    ['permission.completed', rule(data => ({
        requestId: data.requestId, result: data.result?.kind ?? null, ...(data.toolCallId ? { toolCallId: data.toolCallId } : {})
    }), { agent: true })],
    ['user_input.requested', rule((data, { delegated }) => data.requestId && data.toolCallId
        ? { requestId: data.requestId, toolCallId: data.toolCallId, ...(delegated ? { delegated: true } : {}) }
        : null, { agent: true })],
    ['session.error', rule(data => ({ message: data.message }))],
    ['session.warning', rule(statusMessage)],
    ['session.info', rule(statusMessage)],
    ['session.model_change', rule((data, { fusionRoutingIds }) => ({
        model: pickerModelId(data.newModel, data.autoTier, fusionRoutingIds), effort: data.reasoningEffort ?? null,
        ...(data.contextTier !== undefined ? { contextTier: data.contextTier } : {})
    }))],
    ['session.mode_changed', rule(data => ({ mode: data.newMode }))],
    ['session.permissions_changed', rule(data => data.mode ? { permissionMode: data.mode } : null)],
    ['session.resume', rule(data => ({
        interrupted: data.sessionWasActive !== true && data.continuePendingWork !== true
    }))],
    ['session.title_changed', rule(data => ({ title: data.title }))],
    ['assistant.turn_end', rule(empty, { mainOnly: true })],
    ['assistant.turn_start', rule(empty)],
    ['session.usage_info', rule(empty, { replay: false })],
    ['session.compaction_complete', rule(empty, { replay: false })],
    ['session.truncation', rule(empty, { replay: false })],
    ['session.idle', rule(empty)],
    ['abort', rule(empty)]
]);

// Reduces runtime events to the stable, size-bounded subset the chat renders.
export function normalizeEvent(event, fusionRoutingIds) {
    const { type, data = {}, agentId } = event;
    const policy = eventPolicy.get(type);
    const delegated = Boolean(agentId || data.parentToolCallId);
    if (!policy || (agentId && !policy.agent) || (delegated && policy.mainOnly)) return null;
    const parent = data.parentToolCallId ? { parentToolCallId: data.parentToolCallId } : {};
    const payload = policy.payload(data, { parent, delegated, fusionRoutingIds });
    return payload && { type, id: event.id, timestamp: event.timestamp, ...(agentId ? { agentId } : {}), data: payload };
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
    const replay = eventPolicy.get(type)?.replay;
    // Workbench's own events also pass through this filter without SDK normalization.
    return typeof replay === 'function' ? replay(data) : replay ?? !type.endsWith('_delta');
}

export function eventNormalizer(fusionRoutingIds, media) {
    const commands = new Map();
    const calls = new Map();
    const agentReads = new Map();
    let commandOrder = 0;
    const claimShell = (key, command) => {
        if (key && (commands.get(key)?.order ?? -1) < command.order) commands.set(key, command);
    };
    return event => {
        const normalized = normalizeEvent(event, fusionRoutingIds);
        const { type, data } = event;
        const shellKey = shellId => typeof shellId === 'string' && shellId && shellId.length <= 240
            ? JSON.stringify([event.agentId ?? data.parentToolCallId ?? '', shellId]) : null;
        if (type === 'tool.execution_start') {
            const { toolName, toolCallId, arguments: args } = data;
            if (toolName === 'powershell' && typeof args?.command === 'string') {
                const summary = clip(args.command.trimStart().split(/\r?\n/, 1)[0].trimEnd(), 240);
                const key = shellKey(args.shellId);
                const command = { toolCallId, summary, key, order: commandOrder++ };
                calls.set(toolCallId, command);
                claimShell(key, command);
            } else if (normalized && toolName === 'read_powershell') {
                const command = commands.get(shellKey(args?.shellId));
                normalized.data.summary = command?.summary ?? '';
                if (command) normalized.data.shellCommandCallId = command.toolCallId;
            } else if (!event.agentId && !data.parentToolCallId && toolName === 'read_agent'
                && typeof args?.agent_id === 'string' && Number.isFinite(Date.parse(event.timestamp))) {
                agentReads.set(toolCallId, { agentId: args.agent_id, requestedAt: event.timestamp });
            }
        } else if (type === 'tool.execution_complete') {
            const command = calls.get(data.toolCallId);
            if (command) {
                const key = shellKey(data.result?.structuredContent?.shellId);
                claimShell(key, command);
                if (normalized && (key || command.key)) normalized.data.shellCommand = true;
                calls.delete(data.toolCallId);
            }
            const read = !event.agentId && !data.parentToolCallId && agentReads.get(data.toolCallId);
            if (read) {
                agentReads.delete(data.toolCallId);
                const status = /^<agent (\S+) (idle|completed|failed)>$/.exec(data.result?.detailedContent ?? '');
                if (normalized && data.success && status?.[1] === read.agentId) {
                    normalized.data.agentStatus = { ...read, status: status[2] };
                }
            }
        }
        if (media && type === 'session.binary_asset' && data.type === 'image' && typeof data.assetId === 'string') {
            media.attachment(data);
        } else if (media && normalized && type === 'tool.execution_complete' && data.success) {
            const contents = data.result?.contents?.filter(item => item.type === 'image');
            const binary = data.result?.binaryResultsForLlm?.filter(item => item.type === 'image');
            if (contents?.length || binary?.length) {
                const resolve = images => images?.slice(0, 4).map(item => media.attachment(item)).filter(Boolean) ?? [];
                const primary = resolve(contents);
                normalized.data.media = primary.length ? primary : resolve(binary);
                if (!normalized.data.media.length) normalized.data.mediaUnavailable = true;
            }
        } else if (media && normalized && type === 'user.message' && !event.agentId && !data.parentToolCallId) {
            normalized.data.attachments = normalized.data.attachments.map((name, index) =>
                media.attachment(data.attachments[index], name) ?? name);
        }
        return normalized;
    };
}

export function replayNormalizer(fusionRoutingIds, normalize = eventNormalizer(fusionRoutingIds)) {
    const questions = new Map();
    return event => historicalInput(event, questions) ?? normalize(event);
}
