import { lstat, mkdir, open, readdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { inferWorkflowProgress, workflowFor } from './workflows.mjs';
import { isDoneStatus, parseBlockers, ticketNumber, ticketStatuses } from './insights.mjs';
import { replaceFileAtomically } from './atomic-file.mjs';
import { WorkbenchError } from './errors.mjs';

async function entries(directory, optional = false) {
    try {
        if ((await lstat(directory)).isSymbolicLink()) {
            return [];
        }
        return await readdir(directory, { withFileTypes: true });
    } catch (error) {
        if (optional && error.code === 'ENOENT') {
            return [];
        }
        throw error;
    }
}

function metadata(contents, fallback) {
    const header = contents.split(/^## /m, 1)[0];
    return {
        title: header.match(/^#\s+(.+?)\s*$/m)?.[1] ?? fallback,
        status: header.match(/^(?:\*\*)?Status:(?:\*\*)?\s*(.+?)\s*$/mi)?.[1].trim().toLowerCase() ?? 'unknown'
    };
}

function ticketMetadata(contents, fallback, source) {
    const header = contents.split(/^## /m, 1)[0];
    const worktree = header.match(/^(?:\*\*)?Worktree:(?:\*\*)?[ \t]*(.+?)[ \t]*$/mi)?.[1].trim();
    const type = header.match(/^(?:\*\*)?Type:(?:\*\*)?\s*(.+?)\s*$/mi)?.[1].trim().toLowerCase();
    return {
        ...metadata(contents, fallback),
        number: ticketNumber(source),
        blockedBy: parseBlockers(header.match(/^(?:\*\*)?Blocked by:(?:\*\*)?\s*(.+?)\s*$/mi)?.[1]),
        ...(type ? { type } : {}),
        ...(worktree ? { worktree } : {})
    };
}

function wayfinderSections(contents) {
    const headings = [...contents.matchAll(/^##[ \t]+(.+?)[ \t]*#*[ \t]*$/gm)];
    return new Map(headings.map((heading, index) => [
        heading[1].trim().toLowerCase().replace(/[-_]+/g, ' '),
        contents.slice(heading.index + heading[0].length, headings[index + 1]?.index ?? contents.length).trim()
    ]));
}

export function projectWorkItem(project) {
    const workflow = workflowFor(project.workflow);
    if (workflow.id === 'wayfinder') {
        const progress = project.wayfinderCharted ? inferWorkflowProgress(workflow, ['chart'], undefined)
            : inferWorkflowProgress(workflow, [], undefined);
        return {
            id: `project-${createHash('sha256').update(project.source).digest('hex').slice(0, 32)}`,
            workflow: workflow.id, title: project.title.slice(0, 160),
            context: `Map: ${project.source}\nRead its destination, fog, and decision tickets before acting.`,
            source: project.source, trackerFolder: project.folder, ...progress,
            history: [], messageId: null, error: null,
            ...(project.closed ? { closed: true } : {}),
            updatedAt: new Date(0).toISOString()
        };
    }
    const route = workflow.legacySteps.includes('tickets') ? workflow.legacySteps
        : [...workflow.legacySteps.slice(0, 2), 'spec', 'tickets', 'implement', 'review'];
    const allTicketsDone = project.tickets.length > 0 && project.tickets.every(ticket => isDoneStatus(ticket.status));
    const completedSteps = project.completed ? route : allTicketsDone ? route.slice(0, -1)
        : project.tickets.length ? route.slice(0, route.indexOf('tickets') + 1)
            : project.source.endsWith('/spec.md') ? route.slice(0, route.indexOf('spec') + 1) : [];
    const knownNext = project.completed ? null : allTicketsDone ? 'review' : undefined;
    return {
        id: `project-${createHash('sha256').update(project.source).digest('hex').slice(0, 32)}`,
        workflow: workflow.id, title: project.title.slice(0, 160),
        context: `Spec/map: ${project.source}\nRead the current tracker and ticket dependencies before acting.`,
        source: project.source, trackerFolder: project.folder,
        ...inferWorkflowProgress(workflow, completedSteps, knownNext),
        history: [], messageId: null, error: null,
        ...(project.closed ? { closed: true } : {}),
        updatedAt: new Date(0).toISOString()
    };
}

export async function scanProjectWorkflows(root) {
    const tracker = path.join(root, '.scratch');
    const directories = (await entries(tracker, true)).filter(directory => directory.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name));
    async function readWorkflow(directory) {
        const folder = path.join(tracker, directory.name);
        const files = await entries(folder);
        const document = ['spec.md', 'map.md'].find(name => files.some(file => file.name === name && file.isFile()));
        if (!document) {
            return null;
        }
        const source = `.scratch/${directory.name}/${document}`;
        const contents = await readFile(path.join(folder, document), 'utf8');
        const summary = metadata(contents, directory.name);
        const workflow = contents.split(/^## /m, 1)[0].match(/^(?:\*\*)?Workflow:(?:\*\*)?\s*(.+?)\s*$/mi)?.[1].trim().toLowerCase() ?? 'feature';
        if (!workflowFor(workflow)) {
            throw new Error(`Unknown Workflow: ${workflow} in ${source}. Use wayfinder, feature, optimization, simplification, or architecture.`);
        }
        const tickets = [];
        for (const issue of (await entries(path.join(folder, 'issues'), true)).sort((a, b) => a.name.localeCompare(b.name))) {
            if (!issue.isFile() || !/^\d+-.+\.md$/i.test(issue.name)) {
                continue;
            }
            const ticketSource = `.scratch/${directory.name}/issues/${issue.name}`;
            tickets.push({
                ...ticketMetadata(await readFile(path.join(folder, 'issues', issue.name), 'utf8'), issue.name, ticketSource),
                source: ticketSource
            });
        }
        const sections = workflow === 'wayfinder' && document === 'map.md' ? wayfinderSections(contents) : null;
        const wayfinderSectionsPresent = sections && ['destination', 'notes', 'decisions so far', 'fog', 'out of scope']
            .every(section => sections.has(section));
        const wayfinderCharted = Boolean(wayfinderSectionsPresent
            && ['destination', 'out of scope'].every(section => sections.get(section).trim()));
        return {
            id: source, ...summary, workflow, source, folder: `.scratch/${directory.name}`, tickets,
            ...(workflow === 'wayfinder' ? { wayfinderCharted: Boolean(wayfinderCharted) } : {}),
            closed: summary.status === "won't do" && tickets.every(ticket => ticket.status === "won't do"),
            completed: workflow !== 'wayfinder' && isDoneStatus(summary.status)
                && tickets.length > 0 && tickets.every(ticket => isDoneStatus(ticket.status))
        };
    }
    const workflows = [];
    // Bound the file work while letting independent tracker folders overlap.
    for (let index = 0; index < directories.length; index += 8) {
        const batch = await Promise.all(directories.slice(index, index + 8).map(readWorkflow));
        workflows.push(...batch.filter(Boolean));
    }
    return workflows;
}

function closedContents(contents, source) {
    const header = contents.split(/^## /m, 1)[0];
    const statuses = [...header.matchAll(/^((?:\*\*)?Status:(?:\*\*)?[ \t]*)([^\r\n]*)/gmi)];
    if (statuses.length > 1) {
        throw new Error(`Multiple header Status lines in ${source}; keep one before closing.`);
    }
    if (statuses.length) {
        const status = statuses[0];
        return contents.slice(0, status.index) + `${status[1]}won't do` + contents.slice(status.index + status[0].length);
    }
    const newline = contents.includes('\r\n') ? '\r\n' : '\n';
    const title = header.match(/^# .*(?:\r?\n|$)/m);
    const index = title ? title.index + title[0].length : 0;
    return contents.slice(0, index) + `${index && !contents.slice(0, index).endsWith('\n') ? newline : ''}Status: won't do${newline}` + contents.slice(index);
}

async function trackerFile(root, source) {
    if (!/^\.scratch\/[^/]+\/(?:spec\.md|map\.md|issues\/(?:\d+-[^/]+\.md|workflow-completion-summary\.md))$/i.test(source)
        || /[\\:\x00-\x1f]/.test(source) || source.split('/').some(part => part === '.' || part === '..')) {
        throw new Error(`Unsafe tracker path: ${source}`);
    }
    let file = root;
    for (const part of source.split('/')) {
        file = path.join(file, part);
        if ((await lstat(file)).isSymbolicLink()) {
            throw new Error(`Cannot access a symbolic-link tracker path: ${source}`);
        }
    }
    const stat = await lstat(file);
    if (!stat.isFile()) {
        throw new Error(`Tracker source is not a regular file: ${source}`);
    }
    return { file, stat };
}

export async function readProjectDocument(root, source) {
    const { file } = await trackerFile(root, source);
    return readFile(file, 'utf8');
}

export function eligibleWayfinderTickets(project) {
    return ticketStatuses(project?.tickets ?? [])
        .filter(({ status }) => status === 'ready')
        .sort((left, right) => (left.ticket.number ?? Infinity) - (right.ticket.number ?? Infinity));
}

export function selectWayfinderTicket(project, ticketSource) {
    const eligible = eligibleWayfinderTickets(project);
    if (ticketSource) {
        const match = eligible.find(({ ticket }) => ticket.source === ticketSource);
        if (!match) throw new WorkbenchError('INVALID_TICKET',
            'The requested ticket is not ready, unblocked, unclaimed, open, and in scope.');
        return match.ticket;
    }
    if (!eligible.length) throw new WorkbenchError('INVALID_TICKET',
        'There is no ready, unblocked, unclaimed Wayfinder ticket.');
    return eligible[0].ticket;
}

function replaceHeaderStatus(contents, status, source) {
    const header = contents.split(/^## /m, 1)[0];
    const matches = [...header.matchAll(/^((?:\*\*)?Status:(?:\*\*)?[ \t]*)([^\r\n]*)/gmi)];
    if (matches.length !== 1) throw new WorkbenchError('TRACKER_CONFLICT',
        `Expected one header Status line in ${source}; the ticket was not changed.`);
    const match = matches[0];
    return contents.slice(0, match.index) + `${match[1]}${status}` + contents.slice(match.index + match[0].length);
}

function answerSection(contents, answer) {
    const answerIndex = contents.search(/^## Answer\s*$/mi);
    if (answerIndex >= 0) {
        const before = contents.slice(0, answerIndex);
        const remainder = contents.slice(answerIndex);
        const next = remainder.search(/^## (?!Answer\b)/mi);
        const tail = next >= 0 ? remainder.slice(next) : '';
        return `${before}## Answer\n${answer.trim()}\n${tail ? `\n${tail}` : ''}`;
    }
    const newline = contents.includes('\r\n') ? '\r\n' : '\n';
    return `${contents.trimEnd()}${newline}${newline}## Answer${newline}${answer.trim()}${newline}`;
}

function sectionReplace(contents, heading, replacement) {
    const pattern = new RegExp(`^## ${heading}\\s*$`, 'mi');
    const start = contents.search(pattern);
    if (start < 0) return contents;
    const tail = contents.slice(start);
    const endMatch = tail.slice(tail.search(/\r?\n|$/)).search(/^## /m);
    const bodyStart = tail.indexOf('\n');
    if (bodyStart < 0) return contents;
    const sectionStart = start;
    const sectionEnd = endMatch >= 0 ? start + tail.indexOf('\n') + 1 + endMatch : contents.length;
    return `${contents.slice(0, sectionStart)}## ${heading}\n${replacement}${replacement ? '\n' : ''}${contents.slice(sectionEnd)}`;
}

export async function claimWayfinderTicket(root, project, ticketSource, sessionId) {
    const ticket = selectWayfinderTicket(project, ticketSource);
    const { file } = await trackerFile(root, ticket.source);
    const before = await readFile(file, 'utf8');
    if (!/(^|\r?\n)(?:\*\*)?Status:(?:\*\*)?[ \t]*open\s*(?:\r?\n|$)/mi.test(before)
        && !/(^|\r?\n)(?:\*\*)?Status:(?:\*\*)?[ \t]*(?:ready|ready-for-agent)\s*(?:\r?\n|$)/mi.test(before)) {
        throw new WorkbenchError('CLAIM_FAILED',
            `Ticket ${ticket.source} could not be claimed because it changed or is already claimed, resolved, blocked, or closed.`);
    }
    let after = replaceHeaderStatus(before, 'claimed', ticket.source);
    if (sessionId && !/^Claimed by:/mi.test(after.split(/^## /m, 1)[0])) {
        after = after.replace(/^(Status:[^\r\n]*)(\r?\n)/mi, `$1\r\nClaimed by: ${sessionId}${'\n'}`);
    }
    try {
        await replaceFileAtomically(file, after, { expectedContents: before });
    } catch (error) {
        if (error.code === 'FILE_CHANGED') throw new WorkbenchError('CLAIM_FAILED',
            `Ticket ${ticket.source} changed externally before the claim could be saved.`);
        throw new WorkbenchError('CLAIM_FAILED',
            `Ticket ${ticket.source} could not be claimed safely: ${error.message}`);
    }
    const contents = await readFile(file, 'utf8');
    return { ...ticket, status: 'claimed', contents };
}

export async function resolveWayfinderTicket(root, project, ticketSource, answer, options = {}) {
    const original = project.tickets.find(ticket => ticket.source === ticketSource);
    if (!original) throw new WorkbenchError('INVALID_TICKET', 'The ticket is not in the linked Wayfinder tracker.');
    if (original.status !== 'claimed') throw new WorkbenchError('INVALID_TICKET',
        'Only a ticket claimed by the current decision run can be resolved.');
    if (original.type === 'grilling' && options.humanConfirmed !== true) {
        throw new WorkbenchError('HUMAN_INPUT_REQUIRED',
            'Grilling tickets require actual confirmed user input; an agent answer is not sufficient.');
    }
    if (typeof answer !== 'string' || !answer.trim() || answer.length > 12000) {
        throw new WorkbenchError('INVALID_INPUT', 'A non-empty answer of at most 12000 characters is required.');
    }
    const invalidatedChanges = [];
    for (const source of [...new Set([...(options.invalidatedTicketSources ?? []), ...(options.outOfScopeTicketSources ?? [])])]) {
        const ticket = project.tickets.find(candidate => candidate.source === source);
        if (!ticket) throw new WorkbenchError('INVALID_TICKET', `Ticket ${source} is not in the linked tracker.`);
        const target = await trackerFile(root, source);
        const before = await readFile(target.file, 'utf8');
        const status = (options.outOfScopeTicketSources ?? []).includes(source) ? 'out-of-scope' : 'invalidated';
        invalidatedChanges.push({ target, before, after: replaceHeaderStatus(before, status, source) });
    }
    for (const change of invalidatedChanges) {
        try {
            await replaceFileAtomically(change.target.file, change.after, { expectedContents: change.before });
        } catch (error) {
            throw new WorkbenchError('TRACKER_CONFLICT',
                `Ticket status changed externally or could not be updated safely: ${error.message}`);
        }
    }
    const rollbackInvalidated = async () => {
        for (const change of [...invalidatedChanges].reverse()) {
            try {
                await replaceFileAtomically(change.target.file, change.before, { expectedContents: change.after });
            } catch {
                // Leave the conflict visible; do not claim that an integration was safe.
            }
        }
    };
    const ticketTarget = await trackerFile(root, ticketSource);
    const ticketBefore = await readFile(ticketTarget.file, 'utf8');
    if (!/(^|\r?\n)(?:\*\*)?Status:(?:\*\*)?[ \t]*claimed\s*(?:\r?\n|$)/mi.test(ticketBefore)) {
        throw new WorkbenchError('TRACKER_CONFLICT',
            `Ticket ${ticketSource} changed externally; recheck it before resolving.`);
    }
    let ticketAfter = replaceHeaderStatus(ticketBefore, 'resolved', ticketSource);
    ticketAfter = answerSection(ticketAfter, answer);

    const mapSource = project.source;
    const mapTarget = await trackerFile(root, mapSource);
    const mapBefore = await readFile(mapTarget.file, 'utf8');
    let mapAfter = mapBefore;
    const resolvedFog = Array.isArray(options.resolvedFog) ? options.resolvedFog
        : options.resolvedFog ? [options.resolvedFog] : [];
    for (const fog of resolvedFog) {
        const escaped = fog.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        mapAfter = mapAfter.replace(new RegExp(`^\\s*(?:[-*]\\s*)?${escaped}\\s*$`, 'gm'), '');
    }
    const decision = `- [${String(original.number ?? 0).padStart(2, '0')}: ${original.title}](${ticketSource.replace(/^\.scratch\/[^/]+\//, '')}) — ${answer.trim()}`;
    mapAfter = sectionReplace(mapAfter, 'Decisions so far', (() => {
        const pattern = /^## Decisions so far\s*\n([\s\S]*?)(?=^## |\s*$)/mi;
        const existing = mapAfter.match(pattern)?.[1].trim() ?? '';
        return existing ? `${existing}\n${decision}` : decision;
    })());
    const newTickets = options.newTickets ?? options.newQuestions ?? [];
    const newLinks = [];
    if (Array.isArray(newTickets) && newTickets.length) {
        let nextNumber = Math.max(0, ...project.tickets.map(ticket => ticket.number ?? 0)) + 1;
        for (const [index, entry] of newTickets.entries()) {
            if (!entry || typeof entry.question !== 'string' && typeof entry.title !== 'string') continue;
            const title = String(entry.title ?? entry.question).trim().slice(0, 160);
            const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || `decision-${index + 1}`;
            const number = nextNumber++;
            const source = `.scratch/${project.folder.split('/').pop()}/issues/${String(number).padStart(2, '0')}-${slug}.md`;
            newLinks.push({ source: source.replace(/^\.scratch\/[^/]+\//, ''), title, number, sourceAbsolute: source,
                type: ['research', 'prototype', 'grilling', 'task'].includes(String(entry.type).toLowerCase())
                    ? String(entry.type).toLowerCase() : 'task',
                blockers: Array.isArray(entry.blockedBy) ? entry.blockedBy.join(', ') : 'None',
                question: String(entry.question ?? entry.title).trim() });
        }
        const existingPattern = /^## Decisions so far\s*\n([\s\S]*?)(?=^## |\s*$)/mi;
        const existing = mapAfter.match(existingPattern)?.[1].trim() ?? '';
        const additions = newLinks.map(link => `- [${String(link.number).padStart(2, '0')}: ${link.title}](${link.source})`);
        mapAfter = sectionReplace(mapAfter, 'Decisions so far', [existing, ...additions].filter(Boolean).join('\n'));
    }

    try {
        await replaceFileAtomically(ticketTarget.file, ticketAfter, { expectedContents: ticketBefore });
        try {
            await replaceFileAtomically(mapTarget.file, mapAfter, { expectedContents: mapBefore });
        } catch (error) {
            await replaceFileAtomically(ticketTarget.file, ticketBefore, { expectedContents: ticketAfter });
            await rollbackInvalidated();
            if (error.code === 'FILE_CHANGED') throw new WorkbenchError('TRACKER_CONFLICT',
                `Map ${mapSource} changed externally during resolution. The ticket was restored unresolved.`);
            throw new WorkbenchError('TRACKER_CONFLICT',
                `Could not safely update map ${mapSource}: ${error.message}`);
        }
    } catch (error) {
        if (error instanceof WorkbenchError) throw error;
        await rollbackInvalidated();
        if (error.code === 'FILE_CHANGED') throw new WorkbenchError('TRACKER_CONFLICT',
            `Ticket ${ticketSource} changed externally during resolution.`);
        throw new WorkbenchError('TRACKER_CONFLICT',
            `Could not update tracker safely: ${error.message}`);
    }
    for (const link of newLinks) {
        const contents = [
            `# ${link.title}`, `Type: ${link.type}`, 'Status: open',
            `Blocked by: ${link.blockers}`, '', '## Question', link.question
        ].join('\n');
        const target = path.join(root, ...link.sourceAbsolute.split('/'));
        try {
            await writeFile(target, contents, { flag: 'wx' });
        } catch (error) {
            throw new WorkbenchError('TRACKER_CONFLICT', `Could not create new decision ticket safely: ${error.message}`);
        }
    }
    return { ticketSource, answer: answer.trim() };
}

export async function completionSummaryTarget(root, source) {
    const { file } = await trackerFile(root, source);
    const directory = path.join(path.dirname(file), 'issues');
    await mkdir(directory).catch(error => {
        if (error.code !== 'EEXIST') throw error;
    });
    if (!(await lstat(directory)).isDirectory()) throw new Error('The ticket directory must be a regular directory.');
    return `${path.posix.dirname(source)}/issues/workflow-completion-summary.md`;
}

export async function readCompletionSummary(root, source) {
    const target = await trackerFile(root, source).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
    });
    if (!target) return null;
    const handle = await open(target.file, 'r');
    try {
        const stat = await handle.stat({ bigint: true });
        const buffer = Buffer.alloc(32769);
        let length = 0;
        while (length < buffer.length) {
            const { bytesRead } = await handle.read(buffer, length, buffer.length - length);
            if (!bytesRead) break;
            length += bytesRead;
        }
        if (length === buffer.length) throw new Error('The workflow summary exceeds 32 KiB.');
        return { contents: buffer.toString('utf8', 0, length), stamp: `${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}` };
    } finally {
        await handle.close();
    }
}

export async function closeProjectWorkflow(root, project, commit) {
    const files = [];
    try {
        for (const source of [project.source, ...project.tickets.map(ticket => ticket.source)]) {
            const { file, stat } = await trackerFile(root, source);
            const before = await readFile(file, 'utf8');
            files.push({
                file, source, before, after: closedContents(before, source),
                mode: stat.mode, temporary: `${file}.close-${randomUUID()}.tmp`, written: false
            });
        }
        for (const entry of files) {
            await writeFile(entry.temporary, entry.after, { flag: 'wx', mode: entry.mode });
        }
        for (const entry of files) {
            if (await readFile(entry.file, 'utf8') !== entry.before) {
                throw new Error(`Tracker changed while closing: ${entry.source}. Refresh and retry.`);
            }
            await rename(entry.temporary, entry.file);
            entry.written = true;
        }
        const closed = (await scanProjectWorkflows(root)).find(workflow => workflow.source === project.source);
        if (!closed?.closed || closed.tickets.length !== project.tickets.length
            || closed.tickets.some(ticket => !project.tickets.some(original => original.source === ticket.source))) {
            throw new Error('Tracker changed during closing; not every current file is marked won\'t do. Refresh and retry.');
        }
        await commit();
    } catch (error) {
        const rollbackErrors = [];
        for (const entry of files.filter(entry => entry.written).reverse()) {
            try {
                if (await readFile(entry.file, 'utf8') !== entry.after) {
                    throw new Error('Changed externally; not overwritten');
                }
                await writeFile(entry.temporary, entry.before, { flag: 'wx', mode: entry.mode });
                await rename(entry.temporary, entry.file);
            } catch (rollbackError) {
                rollbackErrors.push(`${entry.source}: ${rollbackError.message}`);
            }
        }
        throw new Error(`${error.message}${rollbackErrors.length ? ` Rollback needs attention: ${rollbackErrors.join('; ')}` : ''}`);
    } finally {
        const cleanupErrors = [];
        for (const entry of files) {
            try {
                await unlink(entry.temporary);
            } catch (error) {
                if (error.code !== 'ENOENT') {
                    cleanupErrors.push(`${entry.source}: ${error.message}`);
                }
            }
        }
        if (cleanupErrors.length) {
            throw new Error(`Could not clean up tracker staging files: ${cleanupErrors.join('; ')}`);
        }
    }
}
