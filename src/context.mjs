import { documentLink } from './graph.mjs';
import { renderNotes } from './markdown.mjs';
import { blockerText, evidenceFields, handoffPrompt, ticketGroups, ticketLabel, ticketNumberPrefix, workTimeline, workflowProgress } from './insights.mjs';
import { hideTip, showTip } from './tooltip.mjs';

const panelStates = new Map();
const drafts = new Map();
const gitCache = new Map();

function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) {
        node.textContent = text;
    }
    if (className) {
        node.className = className;
    }
    return node;
}

export function persistentDetails(key, summary, className, initiallyOpen = false) {
    const details = element('details', undefined, className);
    details.dataset.panel = key;
    details.open = panelStates.get(key) ?? initiallyOpen;
    details.addEventListener('toggle', () => {
        if (details.open === initiallyOpen) panelStates.delete(key);
        else panelStates.set(key, details.open);
    });
    details.append(element('summary', summary));
    return details;
}

export function referenceContext(state) {
    const documents = new Set(state.projectWorkflows.flatMap(project => [project.source, ...project.tickets.map(ticket => ticket.source)]));
    return { ...state.references, documents };
}

function ticketReference(ticket) {
    const wrapper = element('span', undefined, 'ticket-ref');
    if (Number.isInteger(ticket.number)) {
        wrapper.append(element('span', ticketLabel(ticket.number), 'ticket-number'));
    }
    wrapper.append(documentLink(ticket));
    return wrapper;
}

const segments = [
    ['done', 'done'], ['active', 'in progress'], ['ready', 'ready'], ['blocked', 'waiting'], ['dropped', 'won\'t do']
];
const segmentLabels = Object.fromEntries(segments);
function progressSegment(status, tip) {
    const segment = element('span', undefined, `segment ${status}`);
    segment.dataset.tip = tip;
    segment.addEventListener('pointerenter', () => showTip(segment));
    segment.addEventListener('pointerleave', () => hideTip(segment));
    return segment;
}

function ticketTip(stage, { ticket, status, waitingOn }) {
    const title = ticket.title ?? 'Untitled ticket';
    const numbered = !Number.isInteger(ticket.number) || ticketNumberPrefix(title, ticket.number);
    const label = numbered ? '' : `${ticketLabel(ticket.number)} `;
    const state = waitingOn.length ? `waiting on ${waitingOn.map(ticketLabel).join(', ')}` : segmentLabels[status];
    return `${stage.title} · ${label}${title}: ${state}`;
}

export function renderSummary(work, workflow, onHandoff) {
    hideTip();
    const summary = element('div', undefined, 'work-summary');
    summary.setAttribute('aria-label', 'Work item summary');
    const facts = element('div', undefined, 'summary-facts');
    const project = work.project;
    const progress = workflowProgress(work, workflow);
    const bar = element('div', undefined, 'progress-bar');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-label', 'Workflow progress');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', String(progress.percent));
    bar.setAttribute('aria-valuetext', `${progress.percent}% of workflow stages; ${work.closed ? 'closed' : 'implementation includes ticket progress'}`);
    for (const stage of progress.stages) {
        const section = element('span', undefined, `workflow-progress-stage${stage.tickets.length ? ' tickets' : ''}`);
        const status = stage.done ? 'complete' : stage.current ? work.closed ? 'closed here' : 'current' : 'pending';
        if (stage.tickets.length) {
            for (const entry of stage.tickets) {
                section.append(progressSegment(entry.status, ticketTip(stage, entry)));
            }
        } else {
            section.append(progressSegment(stage.done ? 'done' : stage.current && !work.closed ? 'active' : 'pending', `${stage.title}: ${status}`));
        }
        bar.append(section);
    }
    bar.addEventListener('pointerleave', () => hideTip());
    const current = workflow.steps.find(step => step.id === work.currentStepId);
    const progressLine = element('p', undefined, 'summary-counts');
    const progressText = element('span', `${progress.percent}% workflow progress · ${work.closed ? 'Closed' : current ? `Current: ${current.title}` : 'Workflow complete'}`);
    progressLine.append(progressText);
    facts.append(progressLine);
    if (project?.tickets.length) {
        const groups = ticketGroups(project.tickets);
        progressText.append(` · ${groups.done.length}/${project.tickets.length} tickets done`);
        for (const [key, label] of segments.slice(1)) {
            if (groups[key].length) {
                progressLine.append(element('span', `${groups[key].length} ${label}`, `count ${key}`));
            }
        }
        const next = [...groups.active, ...groups.ready].slice(0, 3);
        if (!work.closed && next.length) {
            const line = element('p', undefined, 'summary-next');
            line.append(element('span', groups.active.length ? 'Now: ' : 'Next ready: ', 'summary-label'));
            next.forEach((ticket, index) => {
                line.append(...(index ? [document.createTextNode(' · ')] : []), ticketReference(ticket));
            });
            facts.append(line);
        } else if (!work.closed && groups.blocked.length) {
            facts.append(element('p', 'Every open ticket is waiting on a blocker or triage.', 'summary-next'));
        }
    }

    if (project) {
        const source = element('p', undefined, 'summary-source');
        source.append(element('span', project.source.endsWith('/map.md') ? 'Map: ' : 'Spec: ', 'summary-label'),
            documentLink({ title: project.title, source: project.source }), element('span', ` / ${project.status}`, 'hint'));
        facts.append(source);
    }
    summary.append(bar, facts);
    if (!work.closed && current) {
        const handoff = element('button', 'Copy handoff prompt', 'quiet handoff');
        handoff.type = 'button';
        handoff.title = 'Copy a resume prompt for a new conversation or teammate.';
        handoff.onclick = () => onHandoff(handoffPrompt(work, workflow), handoff);
        summary.append(handoff);
    }
    return summary;
}

export async function copyHandoff(prompt, button) {
    try {
        await navigator.clipboard.writeText(prompt);
        button.textContent = 'Copied ✓';
        setTimeout(() => { button.textContent = 'Copy handoff prompt'; }, 1800);
    } catch {
        const dialog = document.querySelector('#handoff-dialog');
        const text = document.querySelector('#handoff-text');
        text.value = prompt;
        dialog.showModal();
        text.select();
    }
}

function notesSection(work, references, actions) {
    const section = element('section', undefined, 'context-section');
    const heading = element('div', undefined, 'context-heading');
    heading.append(element('h4', 'Notes & decisions'));
    section.append(heading);
    if (!drafts.has(work.id)) {
        const notes = element('div', undefined, 'context markdown-body markdown-card notes');
        if (work.context.trim()) {
            notes.innerHTML = renderNotes(work.context, references);
        } else {
            notes.append(element('p', 'No notes yet. Record goals, decisions, and artifact references here.', 'hint'));
        }
        const edit = element('button', 'Edit notes', 'quiet');
        edit.type = 'button';
        edit.onclick = () => {
            drafts.set(work.id, work.context);
            section.replaceWith(notesSection(work, references, actions));
            document.querySelector('#context-editor')?.focus();
        };
        heading.append(edit);
        section.append(notes);
        return section;
    }
    appendNotesEditor(section, {
        id: 'context-editor', key: work.id, references, saveNotes: actions.onSave,
        restore: () => section.replaceWith(notesSection(work, references, actions)), rerender: actions.rerender
    });
    return section;
}

function appendNotesEditor(section, { id, key, references, saveNotes, restore, rerender }) {
    const label = element('label', references.jiraBase
        ? 'Notes (Markdown; recognized .scratch paths, commit SHAs, and Jira keys become links)'
        : 'Notes (Markdown; recognized .scratch paths and commit SHAs become links)');
    label.htmlFor = id;
    const editor = element('textarea');
    editor.id = id;
    editor.rows = 8;
    editor.maxLength = 12000;
    editor.value = drafts.get(key);
    editor.oninput = () => drafts.set(key, editor.value);
    const buttons = element('div', undefined, 'actions');
    const save = element('button', 'Save notes', 'primary');
    save.type = 'button';
    save.onclick = async () => {
        const value = editor.value;
        drafts.delete(key);
        if (!await saveNotes(value)) {
            drafts.set(key, value);
            rerender();
        }
    };
    const cancel = element('button', 'Cancel', 'quiet');
    cancel.type = 'button';
    cancel.onclick = () => {
        drafts.delete(key);
        restore();
    };
    editor.onkeydown = event => {
        if (event.key === 'Escape') {
            event.stopPropagation();
            cancel.click();
        }
    };
    buttons.append(save, cancel);
    section.append(label, editor, buttons);
}

function frontierSection(project) {
    const section = element('section', undefined, 'context-section');
    section.append(element('h4', 'Ticket frontier'));
    const groups = ticketGroups(project.tickets);
    const order = [
        ['active', 'In progress'], ['ready', 'Ready — /implement picks the first'], ['blocked', 'Waiting'],
        ['done', 'Done'], ['dropped', 'Won\'t do']
    ];
    for (const [key, title] of order) {
        if (!groups[key].length) {
            continue;
        }
        const group = element('div', undefined, `frontier-group ${key}`);
        group.append(element('h5', `${title} (${groups[key].length})`));
        const list = element('ul', undefined, 'frontier-list');
        for (const ticket of [...groups[key]].sort((a, b) => (a.number ?? 0) - (b.number ?? 0))) {
            const item = element('li');
            item.append(ticketReference(ticket));
            if (key === 'blocked') {
                item.append(element('span', blockerText(ticket), 'frontier-note'));
            }
            list.append(item);
        }
        group.append(list);
        section.append(group);
    }
    return section;
}

function outcomeNotes(work, entry, references, actions) {
    const key = `${work.id}:outcome-notes:${entry.historyIndex}`;
    const id = `outcome-editor-${entry.historyIndex}`;
    const section = element('div', undefined, 'outcome-notes');
    const restore = () => {
        const replacement = outcomeNotes(work, entry, references, actions);
        section.replaceWith(replacement);
        return replacement;
    };
    if (drafts.has(key)) {
        appendNotesEditor(section, {
            id, key, references, saveNotes: notes => actions.onSaveOutcomeNotes(entry.historyIndex, notes),
            restore: () => restore().querySelector('button').focus(), rerender: actions.rerender
        });
    } else {
        if (entry.notes) {
            const notes = element('div', undefined, 'markdown-body markdown-card timeline-notes');
            notes.innerHTML = renderNotes(entry.notes, references);
            section.append(notes);
        }
        const edit = element('button', entry.notes ? 'Edit notes' : 'Add notes', 'quiet');
        edit.type = 'button';
        edit.onclick = () => {
            drafts.set(key, entry.notes);
            restore().querySelector('textarea').focus();
        };
        section.append(edit);
    }
    return section;
}

function timelineSection(work, workflow, references, actions) {
    const section = element('section', undefined, 'context-section');
    section.append(element('h4', 'Outcome timeline'));
    const entries = workTimeline(work, workflow);
    if (!entries.length) {
        section.append(element('p', 'No steps confirmed yet. Outcomes you record when confirming a step appear here.', 'hint'));
        return section;
    }
    const list = element('ol', undefined, 'timeline');
    for (const [index, entry] of entries.entries()) {
        const item = element('li', undefined, entry.kind);
        const evidence = evidenceFields.filter(([key]) => entry.evidence?.[key]);
        const hasDetails = entry.kind === 'confirmed';
        const detail = hasDetails ? persistentDetails(`${work.id}:outcome:${index}`) : item;
        const heading = hasDetails ? detail.firstElementChild : element('p');
        heading.className = 'timeline-heading';
        heading.append(element('strong', entry.step?.title ?? 'Step'),
            document.createTextNode(` → ${entry.pathLabel ? `${entry.pathLabel}: ` : ''}${entry.target}`),
            element('span', entry.kind === 'inferred' ? 'from artifacts'
                : entry.confirmedAt ? new Date(entry.confirmedAt).toLocaleString() : 'confirmed', 'timeline-meta'));
        if (!hasDetails) item.append(heading);
        if (hasDetails) detail.append(outcomeNotes(work, entry, references, actions));
        if (evidence.length) {
            const list = element('dl', undefined, 'evidence');
            for (const [key, label] of evidence) {
                const value = element('dd', undefined, 'markdown-body markdown-card');
                value.innerHTML = renderNotes(entry.evidence[key], references);
                list.append(element('dt', label), value);
            }
            detail.append(list);
        }
        if (hasDetails) item.append(detail);
        list.append(item);
    }
    section.append(list);
    return section;
}

function gitSection(work, loadGit) {
    const details = persistentDetails(`${work.id}:git`, 'Git activity', 'git-activity');
    const body = element('div', undefined, 'git-body');
    details.append(body);
    const show = () => {
        const cached = gitCache.get(work.id);
        body.replaceChildren();
        if (!cached || cached.loading) {
            body.append(element('p', 'Loading git activity…', 'hint'));
            return;
        }
        if (cached.error) {
            body.append(element('p', cached.error, 'git-error'));
        } else {
            const { branch, paths, commits, uncommitted } = cached.data;
            body.append(element('p', `Branch ${branch} · ${uncommitted} uncommitted change${uncommitted === 1 ? '' : 's'} in tracked paths`, 'hint'));
            if (!paths.length) {
                body.append(element('p', 'No tracker folder or repository paths referenced yet. Mention paths such as Assets/Code/… in notes to track them.', 'hint'));
            } else {
                const list = element('ul', undefined, 'commit-list');
                for (const commit of commits) {
                    const item = element('li');
                    const sha = element(commit.url ? 'a' : 'code', commit.shortSha, 'commit-sha');
                    if (commit.url) {
                        sha.href = commit.url;
                        sha.rel = 'noopener noreferrer';
                    }
                    item.append(sha, element('span', commit.subject, 'commit-subject'),
                        element('small', `${commit.author} · ${commit.date.slice(0, 10)}`));
                    list.append(item);
                }
                if (!commits.length) {
                    list.append(element('li', 'No commits touch these paths yet.', 'hint'));
                }
                const watched = element('details', undefined, 'watched-paths');
                watched.append(element('summary', `${paths.length} watched path${paths.length === 1 ? '' : 's'}`),
                    element('p', paths.join('\n'), 'context'));
                body.append(list, watched);
            }
        }
        const reload = element('button', 'Reload', 'quiet');
        reload.type = 'button';
        reload.onclick = () => { gitCache.delete(work.id); void load(); };
        body.append(reload);
    };
    const load = async () => {
        if (gitCache.has(work.id)) {
            show();
            return;
        }
        gitCache.set(work.id, { loading: true });
        show();
        try {
            gitCache.set(work.id, { data: await loadGit(work.id) });
        } catch (error) {
            gitCache.set(work.id, { error: error.message });
        }
        if (details.isConnected) {
            show();
        }
    };
    details.addEventListener('toggle', () => {
        if (details.open) {
            void load();
        }
    });
    if (details.open) {
        void load();
    }
    return details;
}

export function renderContext(work, workflow, references, actions) {
    const context = persistentDetails(`${work.id}:context`, 'Work item context & outcomes', 'work-context');
    context.append(notesSection(work, references, actions));
    if (work.project?.tickets.length) {
        context.append(frontierSection(work.project));
    }
    context.append(timelineSection(work, workflow, references, actions), gitSection(work, actions.loadGit));
    return context;
}

export function evidenceInputs() {
    const details = element('details', undefined, 'evidence-inputs');
    details.append(element('summary', 'Verification evidence (optional)'));
    const fields = {};
    const placeholders = {
        tests: 'e.g. Project.Tests: 412 passed',
        testRuns: 'Test run IDs or build links',
        screenshots: 'Screenshot paths or URLs'
    };
    for (const [key, label] of evidenceFields) {
        const fieldLabel = element('label', label);
        fieldLabel.htmlFor = `evidence-${key}`;
        const input = element('textarea');
        input.id = `evidence-${key}`;
        input.rows = 2;
        input.maxLength = 4000;
        input.placeholder = placeholders[key];
        fields[key] = input;
        details.append(fieldLabel, input);
    }
    return {
        element: details,
        value: () => Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.value]).filter(([, value]) => value.trim()))
    };
}

export function hasDraft(workId) {
    return drafts.has(workId);
}
