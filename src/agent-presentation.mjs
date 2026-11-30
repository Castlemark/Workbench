import path from 'node:path';

export function clip(value, max) {
    const text = typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value);
    return text.length > max ? `${text.slice(0, max)}\u2026` : text;
}

const argumentKeys = ['command', 'path', 'pattern', 'skill', 'description', 'query', 'url', 'prompt', 'name'];
const toolVerbs = { view: 'Reading', edit: 'Editing', create: 'Creating', bash: 'Running', grep: 'Searching', glob: 'Finding files', skill: 'Loading skill', task: 'Delegating', web_fetch: 'Fetching', web_search: 'Searching the web' };

export function toolSummary(toolName, args) {
    if (!args || typeof args !== 'object' || toolName === 'read_agent' || toolName === 'read_powershell') return '';
    if (toolName === 'write_agent') return typeof args.message === 'string' ? clip(args.message, 240) : '';
    if (toolName === 'task') {
        return clip([args.description, args.prompt].find(value => typeof value === 'string' && value.trim())?.trim(), 240);
    }
    const key = argumentKeys.find(candidate => typeof args[candidate] === 'string' && args[candidate].trim());
    const value = key ? args[key] : Object.values(args).find(candidate => typeof candidate === 'string' && candidate.trim());
    return clip(value, 240);
}

export function permissionSummary(request, maxResultChars) {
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

export function activitySummary(event) {
    const { type, data = {} } = event;
    if (event.agentId || data.parentToolCallId) return null;
    switch (type) {
        case 'assistant.intent':
            return data.intent || null;
        case 'tool.execution_start': {
            const target = data.summary && /[\\/]/.test(data.summary) && !data.summary.includes(' ') ? path.basename(data.summary) : data.summary;
            return clip(`${toolVerbs[data.toolName] ?? data.title}${target ? ` ${target}` : ''}`, 160);
        }
        case 'assistant.message': {
            const line = (data.content ?? '').split('\n').map(text => text.replace(/^[#>*\-\s\d.]+/, '').replace(/[*_`]/g, '').trim()).find(Boolean);
            return line ? clip(line, 160) : null;
        }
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
