const noteMarker = '\n\nMessage from the user for this step:\n\n';

export function isDelegated(event) {
    return Boolean(event.agentId || event.data?.parentToolCallId);
}

export function interpretUserMessage({ content, request, attachments }, resumePrompt) {
    if (request?.kind === 'wayfinder-research') return { text: '' };
    if (resumePrompt !== undefined && (request?.kind === 'resume'
        || (!request && content === resumePrompt && !attachments?.length))) return { resumed: true };
    if (['summary', 'roadmap'].includes(request?.kind)
        || (!request && content.startsWith('Write a short Markdown completion summary for the Workbench workflow "'))) {
        return { summary: request?.label ?? 'Workflow summary request' };
    }
    const [, stepTitle, skill] = request ? [null, request.title, request.skill]
        : /^The user clicked "([^"\n]+)" in (?:[^\n,]+ )?Workbench, which invoked(?: the "([^"\n]+)" skill)?/.exec(content) ?? [];
    if (!stepTitle) return { text: request ? '' : content };

    const split = request ? request.promptLength : content.indexOf(noteMarker);
    if (request ? !request.noteLength : split === -1) return { stepTitle, skill, prompt: content, text: '' };
    const noteStart = request ? -request.noteLength : split + noteMarker.length;
    return { stepTitle, skill, prompt: content.slice(0, split), text: content.slice(noteStart).trim() };
}

function sameMessage(a, b) {
    return a && b && a.text === b.text && a.files.length === b.files.length
        && a.files.every((id, index) => id === b.files[index]);
}

function collect(messages, event, resumePrompt) {
    if (event.type !== 'user.message' || isDelegated(event)) return;
    const { text } = interpretUserMessage(event.data, resumePrompt);
    if (!text) return;
    const files = (event.data.attachments ?? []).map(item => typeof item === 'string' ? item : item.id ?? item.name);
    const fallbackId = () => event.timestamp ? JSON.stringify([event.timestamp, text, files]) : Symbol();
    const id = event.id ?? event.data.clientTurnId ?? fallbackId();
    const message = { id, text, files };
    if (!sameMessage(messages.at(-1), message)) messages.push(message);
}

export function createInputHistory(resumePrompt) {
    let messages = [];
    let cursor;
    let draft = '';
    const edits = new Map();

    function reset() {
        cursor = undefined;
        draft = '';
        edits.clear();
    }

    function load(events, prepend) {
        const entries = [];
        for (const event of events) collect(entries, event, resumePrompt);
        if (prepend && sameMessage(entries.at(-1), messages[0])) entries.pop();
        messages = prepend ? entries.concat(messages) : entries;
        if (cursor) cursor.index = messages.findIndex(entry => entry.id === cursor.entry.id);
    }

    return {
        reset,
        append(event) {
            collect(messages, event, resumePrompt);
        },
        replace(events) {
            load(events, false);
        },
        prepend(events) {
            load(events, true);
        },
        move(older, value) {
            if (!cursor && !older) return;
            // A reconnect can temporarily omit the active entry from the latest page.
            const index = cursor?.index ?? messages.length;
            let next = index + (older ? -1 : 1);
            if (index < 0) next = older ? messages.length - 1 : messages.length;
            if (next < 0) return;
            const current = cursor?.entry;
            if (!current) draft = value;
            else if (value === current.text) edits.delete(current.id);
            else if (value) edits.set(current.id, value);
            const entry = messages[next];
            cursor = entry && { entry, index: next };
            return entry ? edits.get(entry.id) ?? entry.text : draft;
        }
    };
}
