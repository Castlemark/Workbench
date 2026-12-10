const doneStatuses = new Set(['done', 'resolved', 'complete', 'completed']);
export const isDoneStatus = status => doneStatuses.has(status);
const activeStatuses = new Set(['in-progress', 'in progress', 'claimed', 'pending']);
const failedStatuses = new Set(['failed', 'interrupted']);
const droppedStatuses = new Set(["won't do", 'wontfix', 'invalidated', 'out-of-scope', 'out of scope', 'closed']);
const waitingStatuses = new Set(['needs-triage', 'needs-info']);
const wayfinderReadyStatuses = new Set(['open', 'ready', 'ready-for-agent', 'ready-for-human']);

export const isDroppedStatus = status => droppedStatuses.has(status);
export const unresolvedWayfinderDependencies = (ticket, byNumber) => (ticket.blockedBy ?? [])
    .filter(number => byNumber.get(number)?.dependencyError || byNumber.get(number)?.status !== 'resolved');

export const workflowDisplayName = workflow => `${workflow.title}${workflow.experimental ? ' (Experimental)' : ''}`;

export const wayfinderHumanInputRequired = ticket =>
    ['grilling', 'prototype'].includes(ticket.type) || ticket.status === 'ready-for-human';

export function readyWayfinderTickets(tickets = []) {
    const byNumber = new Map();
    for (const ticket of tickets) {
        if (Number.isInteger(ticket.number) && !byNumber.has(ticket.number)) byNumber.set(ticket.number, ticket);
    }
    return tickets.filter(ticket => !ticket.dependencyError && wayfinderReadyStatuses.has(ticket.status)
        && !unresolvedWayfinderDependencies(ticket, byNumber).length)
        .sort((left, right) => (left.number ?? Infinity) - (right.number ?? Infinity));
}

export function wayfinderResearchIncomplete(research = []) {
    if (research.some(entry => entry.status === 'running')) return true;
    const latest = new Map(research.map(entry => [entry.source, entry]));
    return [...latest.values()].some(entry => entry.status !== 'completed');
}

export function wayfinderFinishBlocker(work, project = work.project) {
    if (work.pendingOutcome?.inferred) return 'confirmation';
    if (work.wayfinderClaim || work.wayfinderParallelClaims?.length) return 'claims';
    if (wayfinderResearchIncomplete(work.wayfinderResearch)) return 'research';
    if (work.trackerFolder || project) return project?.wayfinderRouteClear ? null : 'route';
    return work.currentStepId === 'chart' ? null : 'no-map';
}

export function ticketNumber(source) {
    const match = /\/issues\/(\d+)-[^/]+$/.exec(source);
    return match ? Number(match[1]) : null;
}

export function parseBlockers(value, { strict = false } = {}) {
    if (strict && value === undefined) throw new SyntaxError('Missing Blocked by declaration; use None or ticket numbers.');
    if (strict && value !== undefined && !value.trim()) throw new SyntaxError('Dependency list is empty; use None or ticket numbers.');
    if (!value || /^none\b/i.test(value.trim())) {
        if (strict && value && !/^none(?:\s*\([^)]*\))?[.\s]*$/i.test(value.trim()))
            throw new SyntaxError(`Invalid dependency list: ${value}`);
        return [];
    }
    let references = value;
    if (strict) {
        references = references.replace(/(^|[;,])\s*\[[^\]\r\n]+\]\((?:\.\/)?(\d+)-[^/\\()\r\n]+\.md\)/gi, '$1 $2 ');
    }
    references = references.replace(/(^|[;,])\s*\[(#?\d+\b)[^\]\r\n]*\]\([^\r\n)]+\)/g, '$1 $2 ');
    if (strict && references.split(/[;,]/).some(part => !/^\s*#?\d+\b(?:\s*:\s*.+|\s*\.?)\s*$/.test(part)))
        throw new SyntaxError(`Invalid dependency list: ${value}`);
    return [...new Set(references.split(/[;,]/)
        .map(part => /^\s*#?(\d+)\b/.exec(part)?.[1])
        .filter(Boolean)
        .map(Number))];
}

export function ticketLabel(number) {
    return `#${String(number).padStart(2, '0')}`;
}

export function ticketNumberPrefix(title, number) {
    return Number.isInteger(number) ? title.match(new RegExp(`^#?0*${number}(?:\\s*:\\s*|\\s+|$)`))?.[0] ?? '' : '';
}

export function ticketStatuses(tickets) {
    const byNumber = new Map(tickets.filter(ticket => Number.isInteger(ticket.number)).map(ticket => [ticket.number, ticket]));
    return tickets.map(ticket => {
        if (ticket.wayfinder && isDroppedStatus(ticket.status)) return { ticket, status: 'dropped', waitingOn: [] };
        if (ticket.dependencyError) return { ticket, status: 'blocked', waitingOn: [] };
        if (ticket.wayfinder ? ticket.status === 'resolved' : isDoneStatus(ticket.status)) {
            return { ticket, status: 'done', waitingOn: [] };
        }
        if (isDroppedStatus(ticket.status)) {
            return { ticket, status: 'dropped', waitingOn: [] };
        }
        if (activeStatuses.has(ticket.status)) {
            return { ticket, status: 'active', waitingOn: [] };
        }
        if (failedStatuses.has(ticket.status)) {
            return { ticket, status: 'failed', waitingOn: [] };
        }
        const waitingOn = ticket.wayfinder ? unresolvedWayfinderDependencies(ticket, byNumber)
            : (ticket.blockedBy ?? []).filter(number => !isDoneStatus(byNumber.get(number)?.status));
        return { ticket, status: waitingOn.length || waitingStatuses.has(ticket.status)
            || (ticket.wayfinder && !wayfinderReadyStatuses.has(ticket.status))
            ? 'blocked' : 'ready', waitingOn };
    });
}

export function ticketGroups(tickets = []) {
    const groups = { ready: [], active: [], blocked: [], failed: [], done: [], dropped: [] };
    for (const { ticket, status, waitingOn } of ticketStatuses(tickets)) {
        groups[status].push(status === 'blocked' ? { ...ticket, waitingOn } : ticket);
    }
    return groups;
}

function ticketOrder(left, right) {
    const a = Number.isInteger(left.ticket.number) ? left.ticket.number : Infinity;
    const b = Number.isInteger(right.ticket.number) ? right.ticket.number : Infinity;
    return a - b;
}

export function blockerText(ticket) {
    return ticket.dependencyError || (ticket.waitingOn.length
        ? `Blocked by ${ticket.waitingOn.map(ticketLabel).join(', ')}`
        : ticket.status.replace(/-/g, ' '));
}

export function workflowProgress(work, workflow) {
    const history = [...(work.inferredHistory ?? []), ...work.history];
    const canonical = id => id === 'fix' ? 'review' : id;
    const current = canonical(work.currentStepId);
    const awaitingInferredPath = work.pendingOutcome?.inferred === true;
    // Until a branch is chosen, use the shortest remaining route to acceptance.
    const queue = [[work.currentStepId]];
    const visited = new Set();
    let remaining = [];
    while (queue.length) {
        const path = queue.shift();
        const last = path.at(-1);
        if (last === null) {
            remaining = path.slice(0, -1);
            break;
        }
        if (visited.has(last)) {
            continue;
        }
        visited.add(last);
        for (const edge of workflow.edges.filter(edge => edge.from === last)) {
            queue.push([...path, edge.to]);
        }
    }
    const ids = [...new Set([...history.map(entry => canonical(entry.stepId)), ...remaining.map(canonical)])];
    const completed = new Set(history.filter(entry => entry.nextStepId !== entry.stepId
        && !(entry.stepId === 'review' && entry.nextStepId === 'fix'))
        .map(entry => canonical(entry.stepId)));
    completed.delete(current);
    if (awaitingInferredPath) completed.add(current);
    const stages = ids.map(id => {
        const step = workflow.steps.find(step => step.id === id);
        const done = completed.has(id);
        const tickets = ['implement', 'implement-spec'].includes(id) ? work.project?.tickets ?? [] : [];
        const groups = ticketGroups(tickets);
        return {
            id, title: step.title, done, current: id === current && !awaitingInferredPath, groups,
            tickets: ticketStatuses(tickets).sort(ticketOrder),
            fraction: done ? 1 : tickets.length ? groups.done.length / tickets.length : 0
        };
    });
    const percent = stages.length ? Math.round(100 * stages.reduce((sum, stage) => sum + stage.fraction, 0) / stages.length) : 0;
    return { stages, percent };
}

function transition(workflow, stepId, nextStepId) {
    const edge = workflow.edges.find(edge => edge.from === stepId && edge.to === nextStepId);
    return {
        step: workflow.steps.find(step => step.id === stepId),
        pathLabel: edge?.label ?? '',
        target: nextStepId === null ? 'Workflow complete' : workflow.steps.find(step => step.id === nextStepId)?.title ?? nextStepId
    };
}

export function workTimeline(work, workflow) {
    return [
        ...(work.inferredHistory ?? []).map(entry => ({
            kind: 'inferred', ...transition(workflow, entry.stepId, entry.nextStepId),
            confirmedAt: null, notes: '', evidence: null
        })),
        ...work.history.map((entry, historyIndex) => ({
            kind: 'confirmed', historyIndex, ...transition(workflow, entry.stepId, entry.nextStepId),
            confirmedAt: entry.confirmedAt ?? null, notes: entry.notes ?? '', evidence: entry.evidence ?? null
        }))
    ];
}

export const evidenceFields = [
    ['tests', 'Tests run'],
    ['testRuns', 'Test runs and builds'],
    ['screenshots', 'Screenshots']
];

function evidenceLines(evidence) {
    return evidenceFields.filter(([key]) => evidence?.[key]?.trim())
        .map(([key, label]) => `${label}: ${evidence[key].trim().replace(/\s*\n\s*/g, '; ')}`);
}

export function outcomeLines(work, workflow, { collapsed = false } = {}) {
    return workTimeline(work, workflow).filter(entry => entry.kind === 'confirmed').map(entry => {
        const date = entry.confirmedAt ? ` (${entry.confirmedAt.slice(0, 10)})` : '';
        const details = [entry.notes.trim(), ...evidenceLines(entry.evidence)].filter(Boolean).join('\n');
        const heading = `${entry.step?.title ?? 'Step'} -> ${entry.pathLabel ? `${entry.pathLabel}: ` : ''}${entry.target}${date}`;
        if (collapsed && details) return `<details>\n<summary>${heading.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</summary>\n\n${details}\n\n</details>`;
        const indented = details ? `\n${details.split('\n').map(line => `  ${line}`).join('\n')}` : '';
        return `- ${heading}${indented}`;
    });
}

export function handoffPrompt(work, workflow) {
    const current = workflow.steps.find(step => step.id === work.currentStepId);
    const lines = [
        `Resume the Workbench work item "${work.title}" (${workflowDisplayName(workflow)} workflow).`,
        work.closed ? 'Status: this workflow is closed.'
            : current ? `Next step: ${current.title}. Invoke the "${current.skill}" skill. ${current.instruction}`
                : 'Status: workflow complete. Only follow up if asked.'
    ];
    const project = work.project;
    if (project) {
        const groups = ticketGroups(project.tickets);
        const list = tickets => tickets.map(ticket => `${ticketLabel(ticket.number ?? 0)} ${ticket.title} (${ticket.source})`).join('; ');
        lines.push(`Tracker: ${project.source} (status: ${project.status}); ${groups.done.length}/${project.tickets.length} tickets done.`);
        for (const [label, tickets] of [['Ready next', groups.ready], ['In progress', groups.active], ['Waiting', groups.blocked]]) {
            if (tickets.length) {
                lines.push(`${label}: ${label === 'Waiting'
                    ? tickets.map(ticket => `${ticketLabel(ticket.number ?? 0)} ${ticket.title} (${blockerText(ticket)})`).join('; ')
                    : list(tickets)}`);
            }
        }
    }
    const outcomes = outcomeLines(work, workflow, { collapsed: true });
    if (outcomes.length) {
        lines.push(`Confirmed outcomes so far:\n\n${outcomes.join('\n\n')}`);
    }
    lines.push(`Context:\n${work.context.trim() || '(none recorded)'}`);
    lines.push('Read .github/copilot-instructions.md and the tracker files above before acting. Respect blocking dependencies and do not redo done tickets. Do not commit, push, or open a PR without explicit approval.');
    return lines.join('\n\n');
}
