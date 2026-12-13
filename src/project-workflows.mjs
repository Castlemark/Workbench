import { lstat, mkdir, open, readdir, readFile, writeFile, rename, unlink, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { inferWorkflowProgress, workflowFor } from './workflows.mjs';
import { isDoneStatus, isDroppedStatus, parseBlockers, ticketNumber, readyWayfinderTickets, unresolvedWayfinderDependencies } from './insights.mjs';
import { replaceFileAtomically } from './atomic-file.mjs';
import { WorkbenchError } from './errors.mjs';
import { fileStamp } from './file-stamp.mjs';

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

function ticketMetadata(contents, fallback, source, { strict = false } = {}) {
    const header = contents.split(/^## /m, 1)[0];
    const worktree = header.match(/^(?:\*\*)?Worktree:(?:\*\*)?[ \t]*(.+?)[ \t]*$/mi)?.[1].trim();
    const type = header.match(/^(?:\*\*)?Type:(?:\*\*)?\s*(.+?)\s*$/mi)?.[1].trim().toLowerCase();
    let blockedBy;
    let dependencyError;
    try {
        const dependencies = [...header.matchAll(/^(?:\*\*)?Blocked by:(?:\*\*)?[ \t]*([^\r\n]*)$/gmi)];
        if (strict && dependencies.length > 1) throw new SyntaxError('Multiple Blocked by declarations; use one dependency list.');
        blockedBy = parseBlockers(dependencies[0]?.[1], { strict });
    } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        dependencyError = `${source}: ${error.message}`;
        blockedBy = [];
    }
    return {
        ...metadata(contents, fallback),
        number: ticketNumber(source),
        blockedBy,
        ...(dependencyError ? { dependencyError } : {}),
        ...(type ? { type } : {}),
        ...(worktree ? { worktree } : {})
    };
}

function wayfinderSections(contents) {
    const headings = [...contents.matchAll(/^##[ \t]+([^\r\n]+?)[ \t]*#*[ \t]*\r?$/gm)];
    const sections = new Map();
    for (const [index, heading] of headings.entries()) {
        const name = heading[1].trim().toLowerCase().replace(/[-_]+/g, ' ');
        let start = heading.index + heading[0].length;
        if (contents[start] === '\n') start++;
        const end = headings[index + 1]?.index ?? contents.length;
        const matches = sections.get(name) ?? [];
        matches.push({ start, end, body: contents.slice(start, end) });
        sections.set(name, matches);
    }
    return sections;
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
            ...(project.closed ? { closed: true, abandoned: true } : {}),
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

const readTrackerFile = async (file, parse) => parse(await readFile(file, 'utf8'));

export function scanProjectWorkflows(root) {
    return scanWorkflows(root, readTrackerFile);
}

export function createProjectWorkflowScanner(root) {
    let files = new Map();
    let checkedAt = -Infinity;
    return async () => {
        const now = performance.now();
        const reconcile = now - checkedAt >= 30_000;
        const next = new Map();
        const workflows = await scanWorkflows(root, async (file, parse, context) => {
            const info = await lstat(file, { bigint: true });
            if (!info.isFile()) throw new Error(`Tracker entry is not a regular file: ${path.relative(root, file)}`);
            const stamp = fileStamp(info);
            const cached = reconcile ? undefined : files.get(file);
            const entry = cached?.stamp === stamp && cached.context === context
                ? cached : { stamp, context, value: await readTrackerFile(file, parse) };
            next.set(file, entry);
            return entry.value;
        });
        files = next;
        if (reconcile) checkedAt = now;
        return workflows;
    };
}

async function scanWorkflows(root, readTracker) {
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
        const { summary, workflow, wayfinderMapIssues, wayfinderFog } = await readTracker(path.join(folder, document), contents => {
            const summary = metadata(contents, directory.name);
            const workflow = contents.split(/^## /m, 1)[0].match(/^(?:\*\*)?Workflow:(?:\*\*)?\s*(.+?)\s*$/mi)?.[1].trim().toLowerCase() ?? 'feature';
            if (!workflowFor(workflow)) {
                throw new Error(`Unknown Workflow: ${workflow} in ${source}. Use wayfinder, feature, optimization, simplification, or architecture.`);
            }
            const sections = workflow === 'wayfinder' && document === 'map.md' ? wayfinderSections(contents) : null;
            const requiredSections = ['Destination', 'Notes', 'Decisions so far', 'Fog', 'Out of scope'];
            const wayfinderMapIssues = !sections ? ['A Wayfinder map.md is required.'] : [
                ...[...sections].filter(([, matches]) => matches.length > 1)
                    .map(([name]) => `Duplicate section: ${name}.`),
                ...requiredSections.filter(section => !sections.has(section.toLowerCase()))
                    .map(section => `Missing section: ${section}.`),
                ...['Destination', 'Out of scope'].filter(section => sections.has(section.toLowerCase())
                    && !sections.get(section.toLowerCase())[0].body.trim()).map(section => `Empty section: ${section}.`)
            ];
            return { summary, workflow, wayfinderMapIssues, wayfinderFog: sections?.get('fog')?.[0].body.trim() ?? '' };
        });
        const tickets = [];
        const strict = workflow === 'wayfinder';
        for (const issue of (await entries(path.join(folder, 'issues'), true)).sort((a, b) => a.name.localeCompare(b.name))) {
            if (!issue.isFile() || !/^\d+-.+\.md$/i.test(issue.name)) {
                continue;
            }
            const ticketSource = `.scratch/${directory.name}/issues/${issue.name}`;
            tickets.push({
                ...await readTracker(path.join(folder, 'issues', issue.name),
                    contents => ticketMetadata(contents, issue.name, ticketSource, { strict }), strict),
                ...(strict ? { wayfinder: true } : {}),
                source: ticketSource
            });
        }
        if (workflow === 'wayfinder') {
            const counts = new Map();
            for (const ticket of tickets) counts.set(ticket.number, (counts.get(ticket.number) ?? 0) + 1);
            for (const ticket of tickets) {
                if (counts.get(ticket.number) > 1) ticket.dependencyError = `Duplicate ticket number ${ticket.number}; rename the conflicting tickets.`;
            }
        }
        const wayfinderCharted = wayfinderMapIssues.length === 0;
        const route = { workflow, wayfinderCharted, wayfinderFog, tickets };
        return {
            id: source, ...summary, workflow, source, folder: `.scratch/${directory.name}`, tickets,
            ...(workflow === 'wayfinder' ? {
                wayfinderCharted: Boolean(wayfinderCharted),
                wayfinderMapIssues,
                wayfinderFog,
                wayfinderRouteClear: wayfinderRouteClear(route)
            } : {}),
            closed: workflow === 'wayfinder' ? summary.status === "won't do"
                : summary.status === "won't do" && tickets.every(ticket => ticket.status === "won't do"),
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
    if (!/^\.scratch\/[^/]+\/(?:spec\.md|map\.md|findings\/[^/]+\.md|issues\/(?:\d+-[^/]+\.md|workflow-completion-summary\.md|workflow-handoff\.md))$/i.test(source)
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

const markdownPath = value => value.split('/').map(part => encodeURIComponent(part).replace(/[!'()*]/g,
    character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');

export function wayfinderRouteClear(project) {
    if (!project || project.workflow !== 'wayfinder' || !project.wayfinderCharted) return false;
    if (typeof project.wayfinderFog !== 'string'
        || project.wayfinderFog.replace(/<!--[\s\S]*?-->/g, '').trim()) return false;
    const byNumber = new Map((project.tickets ?? []).filter(ticket => Number.isInteger(ticket.number)).map(ticket => [ticket.number, ticket]));
    return (project.tickets ?? []).every(ticket => {
        if (isDroppedStatus(ticket.status)) return true;
        if (ticket.dependencyError) return false;
        if (ticket.status !== 'resolved') return false;
        return !unresolvedWayfinderDependencies(ticket, byNumber).length;
    });
}

export function eligibleWayfinderTickets(project) {
    return readyWayfinderTickets(project?.tickets).map(ticket => ({ ticket }));
}

const wayfinderJournalPath = (root, folder) =>
    path.join(root, ...folder.split('/'), '.workbench-wayfinder-recovery.json');

export async function withWayfinderLock(root, folder, operation, { allowRecovery = false } = {}) {
    if (typeof folder !== 'string' || !/^\.scratch\/[^/\\:\x00-\x1f]+$/.test(folder)
        || ['.', '..', '.git'].includes(folder.slice('.scratch/'.length).toLowerCase()))
        throw new WorkbenchError('TRACKER_CONFLICT', 'Invalid Wayfinder tracker folder.');
    const directory = path.join(root, ...folder.split('/'));
    if ((await lstat(directory)).isSymbolicLink()) throw new WorkbenchError('TRACKER_CONFLICT', 'Tracker folder is a symbolic link.');
    const lock = path.join(directory, '.workbench-wayfinder.lock');
    try {
        await mkdir(lock);
    } catch (error) {
        if (error.code === 'EEXIST') throw new WorkbenchError('TRACKER_BUSY',
            'Another Workbench operation is saving this tracker. Retry; if it crashed, close all Workbench instances before removing .workbench-wayfinder.lock.');
        throw error;
    }
    try {
        try {
            await lstat(wayfinderJournalPath(root, folder));
            if (!allowRecovery) throw new WorkbenchError('TRACKER_CONFLICT', 'An interrupted tracker update needs manual recovery; inspect .workbench-wayfinder-recovery.json before retrying.');
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
        const project = (await scanProjectWorkflows(root)).find(item => item.folder === folder && item.workflow === 'wayfinder');
        if (!project || project.closed) throw new WorkbenchError('TRACKER_CONFLICT', 'The Wayfinder tracker is missing or closed.');
        return await operation(project);
    } finally {
        try {
            await rmdir(lock);
        } catch (error) {
            throw new WorkbenchError('TRACKER_CONFLICT', `Could not release tracker lock; inspect ${lock}: ${error.message}`);
        }
    }
}

export async function inspectWayfinderJournal(root, folder) {
    const journal = wayfinderJournalPath(root, folder);
    let contents;
    try {
        if ((await lstat(journal)).isSymbolicLink()) throw new WorkbenchError('TRACKER_CONFLICT', 'The recovery journal is a symbolic link.');
        contents = await readFile(journal, 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT') return { status: 'none' };
        throw error;
    }
    let record;
    try { record = JSON.parse(contents); }
    catch { throw new WorkbenchError('TRACKER_CONFLICT', 'The recovery journal is not valid JSON; preserve it for manual recovery.'); }
    if (record?.version !== 1 || !Array.isArray(record.changes) || !record.changes.length || record.changes.length > 200)
        throw new WorkbenchError('TRACKER_CONFLICT', 'The recovery journal has an unsupported format; preserve it for manual recovery.');
    const changes = [];
    const seen = new Set();
    for (const change of record.changes) {
        if (!change || typeof change.file !== 'string' || (change.before !== null && typeof change.before !== 'string')
            || typeof change.after !== 'string')
            throw new WorkbenchError('TRACKER_CONFLICT', 'The recovery journal has invalid entries; preserve it for manual recovery.');
        const relative = path.relative(root, change.file).split(path.sep).join('/');
        if (!path.isAbsolute(change.file) || !relative.startsWith(`${folder}/`)
            || !/^\.scratch\/[^/]+\/(?:map\.md|issues\/\d+-[^/]+\.md)$/i.test(relative)
            || relative.split('/').some(part => part === '.' || part === '..') || seen.has(relative.toLowerCase())) {
            throw new WorkbenchError('TRACKER_CONFLICT', 'The recovery journal references an unsafe path; preserve it for manual recovery.');
        }
        seen.add(relative.toLowerCase());
        let current;
        try {
            const target = await trackerFile(root, relative);
            current = await readFile(target.file, 'utf8');
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            current = null;
        }
        changes.push({ source: relative, state: current === change.before ? 'before'
            : current === change.after ? 'after' : 'changed' });
    }
    return {
        status: changes.every(change => change.state === 'before') ? 'rolled-back' : 'manual',
        changes,
        fingerprint: createHash('sha256').update(contents).digest('hex')
    };
}

export function selectWayfinderTicket(project, ticketSource) {
    const eligible = eligibleWayfinderTickets(project);
    if (ticketSource) {
        const invalid = project.tickets.find(ticket => ticket.source === ticketSource)?.dependencyError;
        if (invalid) throw new WorkbenchError('TRACKER_CONFLICT', invalid);
        const match = eligible.find(({ ticket }) => ticket.source === ticketSource);
        if (!match) throw new WorkbenchError('INVALID_TICKET',
            'The requested ticket is not ready, unblocked, unclaimed, open, and in scope.');
        return match.ticket;
    }
    if (!eligible.length) throw new WorkbenchError('INVALID_TICKET',
        project.tickets.find(ticket => ticket.dependencyError)?.dependencyError
            ?? 'There is no ready, unblocked, unclaimed Wayfinder ticket.');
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

function releaseTicketClaim(contents, status, source) {
    return replaceHeaderStatus(contents, status, source)
        .replace(/^Claimed by:[^\r\n]*(?:\r?\n|$)/mi, '');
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

function updateSection(contents, heading, update) {
    const sections = wayfinderSections(contents);
    const duplicate = [...sections].find(([, entries]) => entries.length > 1);
    if (duplicate) throw new WorkbenchError('TRACKER_CONFLICT', `Duplicate ${duplicate[0]} sections in the map.`);
    const matches = sections.get(heading.toLowerCase().replace(/[-_]+/g, ' ')) ?? [];
    if (matches.length !== 1) throw new WorkbenchError('TRACKER_CONFLICT',
        `Expected exactly one ${heading} section in the map.`);
    const { start, end, body } = matches[0];
    const newline = start === contents.length && !contents.endsWith('\n')
        ? (contents.includes('\r\n') ? '\r\n' : '\n') : '';
    return contents.slice(0, start) + newline + update(body) + contents.slice(end);
}

function appendMapEntries(contents, heading, entries) {
    return updateSection(contents, heading, body =>
        `${body.trimEnd()}${body.trim() ? '\n' : ''}${entries.join('\n')}\n\n`);
}

function decisionLink(ticket, folder) {
    const relative = ticket.source.slice(folder.length + 1);
    return `[${String(ticket.number ?? 0).padStart(2, '0')}: ${ticket.title}](${markdownPath(relative)})`;
}

async function writeWayfinderChanges(root, folder, changes, { deferJournalCleanup = false, failure } = {}) {
    const journal = wayfinderJournalPath(root, folder);
    await writeFile(journal, JSON.stringify({ version: 1, changes }), { flag: 'wx' });
    const written = [];
    try {
        for (const change of changes) {
            if (change.before === null) await writeFile(change.file, change.after, { flag: 'wx' });
            else await replaceFileAtomically(change.file, change.after, { expectedContents: change.before });
            written.push(change);
        }
    } catch (error) {
        const rollbackErrors = [];
        for (const change of written.reverse()) {
            try {
                if (change.before === null) {
                    if (await readFile(change.file, 'utf8') !== change.after) throw new Error('Changed externally; not removed');
                    await unlink(change.file);
                } else await replaceFileAtomically(change.file, change.before, { expectedContents: change.after });
            } catch (rollbackError) {
                rollbackErrors.push(`${change.source}: ${rollbackError.message}`);
            }
        }
        if (!rollbackErrors.length) await unlink(journal);
        throw new WorkbenchError('TRACKER_CONFLICT',
            `${failure}: ${error.message}.${rollbackErrors.length
                ? ` Inspect ${journal}; rollback needs attention: ${rollbackErrors.join('; ')}` : ' Written changes were rolled back.'}`);
    }
    if (!deferJournalCleanup) await clearWayfinderJournal(root, folder);
}

export async function claimWayfinderTicket(root, project, ticketSource, owner, validateTicket = () => {}) {
    const ticket = selectWayfinderTicket(project, ticketSource);
    const { file } = await trackerFile(root, ticket.source);
    const before = await readFile(file, 'utf8');
    const observed = ticketMetadata(before, ticket.title, ticket.source, { strict: true });
    if (observed.dependencyError) throw new WorkbenchError('TRACKER_CONFLICT', observed.dependencyError);
    if (observed.status !== ticket.status || observed.type !== ticket.type
        || JSON.stringify(observed.blockedBy) !== JSON.stringify(ticket.blockedBy)) {
        throw new WorkbenchError('CLAIM_FAILED', `Ticket ${ticket.source} changed before it could be claimed.`);
    }
    validateTicket({ ...observed, source: ticket.source });
    if (!/(^|\r?\n)(?:\*\*)?Status:(?:\*\*)?[ \t]*open\s*(?:\r?\n|$)/mi.test(before)
        && !/(^|\r?\n)(?:\*\*)?Status:(?:\*\*)?[ \t]*(?:ready|ready-for-agent|ready-for-human)\s*(?:\r?\n|$)/mi.test(before)) {
        throw new WorkbenchError('CLAIM_FAILED',
            `Ticket ${ticket.source} could not be claimed because it changed or is already claimed, resolved, blocked, or closed.`);
    }
    let after = replaceHeaderStatus(before, 'claimed', ticket.source);
    if (!owner || /^Claimed by:/mi.test(after.split(/^## /m, 1)[0]))
        throw new WorkbenchError('CLAIM_FAILED', 'The ticket has an existing or invalid claim owner.');
    after = after.replace(/^((?:\*\*)?Status:(?:\*\*)?[^\r\n]*)(\r?\n)/mi, `$1$2Claimed by: ${owner}$2`);
    try {
        await replaceFileAtomically(file, after, { expectedContents: before });
    } catch (error) {
        if (error.code === 'FILE_CHANGED') throw new WorkbenchError('CLAIM_FAILED',
            `Ticket ${ticket.source} changed externally before the claim could be saved.`);
        throw new WorkbenchError('CLAIM_FAILED',
            `Ticket ${ticket.source} could not be claimed safely: ${error.message}`);
    }
    return { ...ticket, status: 'claimed', contents: after, originalContents: before };
}

export async function rejectedWayfinderClaimTarget(root, project, claim) {
    if (!claim?.deliveryRejected || !claim.newSession || typeof claim.originalContents !== 'string'
        || !claim.owner || typeof claim.contents !== 'string') return null;
    const ticket = project.tickets.find(candidate => candidate.source === claim.source);
    if (!ticket || ticket.status !== 'claimed') return null;
    const target = await trackerFile(root, claim.source);
    const current = await readFile(target.file, 'utf8');
    const previous = ticketMetadata(claim.originalContents, ticket.title, claim.source);
    if (!['open', 'ready', 'ready-for-agent', 'ready-for-human'].includes(previous.status)
        || /^Claimed by:/mi.test(claim.originalContents.split(/^## /m, 1)[0])) return null;
    let expected = replaceHeaderStatus(claim.originalContents, 'claimed', claim.source);
    expected = expected.replace(/^((?:\*\*)?Status:(?:\*\*)?[^\r\n]*)(\r?\n)/mi, `$1$2Claimed by: ${claim.owner}$2`);
    if (expected !== claim.contents || current !== claim.contents) return null;
    return { file: target.file, source: claim.source, before: current, after: claim.originalContents };
}

export async function restoreRejectedWayfinderClaim(root, project, claim, saveDashboard) {
    const change = await rejectedWayfinderClaimTarget(root, project, claim);
    if (!change) throw new WorkbenchError('TRACKER_CONFLICT', 'The rejected claim cannot be verified; leave it for manual recovery.');
    await writeWayfinderChanges(root, project.folder, [change], {
        deferJournalCleanup: true, failure: 'Rejected claim could not be restored safely'
    });
    let saved = false;
    try {
        await saveDashboard(() => { saved = true; });
    } catch (error) {
        if (!saved) {
            try {
                await replaceFileAtomically(change.file, change.before, { expectedContents: change.after });
                await clearWayfinderJournal(root, project.folder);
            } catch (rollback) {
                throw new AggregateError([error, rollback], `${error.message} Claim recovery rollback failed: ${rollback.message}`);
            }
        }
        throw error;
    }
    await clearWayfinderJournal(root, project.folder);
}

export async function claimWayfinderResearchTicket(root, project, ticketSource, owner) {
    const ticket = project.tickets.find(candidate => candidate.source === ticketSource);
    if (!ticket || ticket.type !== 'research') {
        throw new WorkbenchError('INVALID_TICKET', 'The requested Wayfinder ticket is not a research ticket.');
    }
    return claimWayfinderTicket(root, project, ticketSource, owner);
}

function researchOutcomeSection(contents, status, detail) {
    const newline = contents.includes('\r\n') ? '\r\n' : '\n';
    const heading = '## Research Outcome';
    const section = `${heading}${newline}Status: ${status}${newline}${detail.trim()}${newline}`;
    if (/^## Research Outcome\s*$/mi.test(contents)) {
        return contents.replace(/^## Research Outcome\s*\r?\n[\s\S]*?(?=^##[ \t]+|\s*$)/mi, section);
    }
    return `${contents.trimEnd()}${newline}${newline}${section}`;
}

export async function failWayfinderResearch(root, folder, ticketSource, owner, status, error) {
    return withWayfinderLock(root, folder, async project => {
        const original = project.tickets.find(ticket => ticket.source === ticketSource);
        if (!original) throw new WorkbenchError('INVALID_TICKET', 'The Wayfinder research ticket is missing.');
        const target = await trackerFile(root, ticketSource);
        const before = await readFile(target.file, 'utf8');
        if (original.status !== 'claimed'
            || !before.split(/^## /m, 1)[0].split(/\r?\n/).includes(`Claimed by: ${owner}`)) {
            throw new WorkbenchError('TRACKER_CONFLICT', 'The research ticket belongs to another run.');
        }
        const after = researchOutcomeSection(releaseTicketClaim(before, status, ticketSource), status,
            `Research did not complete safely.\n\nError: ${String(error || 'Unknown research failure').slice(0, 4000)}`);
        await replaceFileAtomically(target.file, after, { expectedContents: before });
        return { ticketSource, status };
    });
}

export async function recordWayfinderResearchResult(root, folder, ticketSource, owner, expectedContents,
    { status, findings, artifactPath, error } = {}) {
    return withWayfinderLock(root, folder, async project => {
        const original = project.tickets.find(ticket => ticket.source === ticketSource);
        if (!original) throw new WorkbenchError('INVALID_TICKET', 'The Wayfinder research ticket is missing.');
        const target = await trackerFile(root, ticketSource);
        const before = await readFile(target.file, 'utf8');
        if (original.type !== 'research' || original.status !== 'claimed' || !owner
            || !before.split(/^## /m, 1)[0].split(/\r?\n/).includes(`Claimed by: ${owner}`)
            || expectedContents !== before) {
            throw new WorkbenchError('TRACKER_CONFLICT', 'The research ticket changed or belongs to another run.');
        }
        if (status === 'failed' || status === 'interrupted') {
            const ticketAfter = researchOutcomeSection(releaseTicketClaim(before, status, ticketSource), status,
                `Research did not complete safely.\n\nError: ${String(error || (status === 'interrupted'
                    ? 'Research was interrupted.' : 'Research failed.')).slice(0, 4000)}`);
            await replaceFileAtomically(target.file, ticketAfter, { expectedContents: before });
            return { ticketSource, status };
        }
        if (status !== 'completed')
            throw new WorkbenchError('INVALID_INPUT', 'Research status must be completed, failed, or interrupted.');
        if (typeof findings !== 'string' || !findings.trim() || findings.length > 12000)
            throw new WorkbenchError('INVALID_INPUT', 'Completed research requires findings of at most 12000 characters.');
        if (typeof artifactPath !== 'string'
            || !/^\.scratch\/[^/]+\/findings\/[^/\\:\x00-\x1f]+\.md$/i.test(artifactPath)
            || artifactPath !== `${project.folder}/findings/${path.posix.basename(artifactPath)}`) {
            throw new WorkbenchError('INVALID_INPUT',
                'Completed research requires a local Markdown artifact under the tracker findings directory.');
        }
        const artifactTarget = await trackerFile(root, artifactPath);
        if (artifactTarget.stat.size > 1000000 || !(await readFile(artifactTarget.file, 'utf8')).trim())
            throw new WorkbenchError('INVALID_INPUT', 'The research artifact must be nonempty and at most 1 MB.');
        if (original.dependencyError || unresolvedWayfinderDependencies(original,
            new Map(project.tickets.map(ticket => [ticket.number, ticket]))).length)
            throw new WorkbenchError('TRACKER_CONFLICT', 'A research prerequisite is no longer resolved.');

        let ticketAfter = releaseTicketClaim(before, 'resolved', ticketSource);
        ticketAfter = answerSection(ticketAfter,
            `${findings.trim()}\n\nLocal artifact: [${path.posix.basename(artifactPath)}](../findings/${markdownPath(path.posix.basename(artifactPath))})`);

        const mapTarget = await trackerFile(root, project.source);
        const mapBefore = await readFile(mapTarget.file, 'utf8');
        const ticketLink = decisionLink(original, project.folder);
        const artifactLink = `[${path.posix.basename(artifactPath)}](findings/${markdownPath(path.posix.basename(artifactPath))})`;
        const mapAfter = appendMapEntries(mapBefore, 'Decisions so far', [`- ${ticketLink} — ${findings.trim()} (${artifactLink})`]);

        const changes = [
            { file: mapTarget.file, source: project.source, before: mapBefore, after: mapAfter },
            { file: target.file, source: ticketSource, before, after: ticketAfter }
        ];
        await writeWayfinderChanges(root, folder, changes, { failure: 'Research result could not be indexed safely' });
        return { ticketSource, status: 'completed', artifactPath };
    });
}

export async function resolveWayfinderTicket(root, project, ticketSource, answer, options = {}) {
    const original = project.tickets.find(ticket => ticket.source === ticketSource);
    if (!original) throw new WorkbenchError('INVALID_TICKET', 'The ticket is not in the linked Wayfinder tracker.');
    if (original.status !== 'claimed') throw new WorkbenchError('INVALID_TICKET',
        'Only a ticket claimed by the current decision run can be resolved.');
    const humanInputs = options.humanInputs ?? (options.humanInput === undefined ? [] : [options.humanInput]);
    if (!Array.isArray(humanInputs) || humanInputs.some(input =>
        typeof input !== 'string' || !input.trim() || input.length > 12000)) {
        throw new WorkbenchError('HUMAN_INPUT_REQUIRED',
            'Human input is required and must be at most 12000 characters.');
    }
    if (typeof answer !== 'string' || !answer.trim() || answer.length > 12000) {
        throw new WorkbenchError('INVALID_INPUT', 'A non-empty answer of at most 12000 characters is required.');
    }
    const invalidatedChanges = [];
    if ((options.invalidatedTicketSources ?? []).some(source => (options.outOfScopeTicketSources ?? []).includes(source)))
        throw new WorkbenchError('INVALID_TICKET', 'A ticket cannot be both invalidated and out of scope.');
    for (const source of [...new Set([...(options.invalidatedTicketSources ?? []), ...(options.outOfScopeTicketSources ?? [])])]) {
        const ticket = project.tickets.find(candidate => candidate.source === source);
        if (!ticket) throw new WorkbenchError('INVALID_TICKET', `Ticket ${source} is not in the linked tracker.`);
        if (source === ticketSource || ['claimed', 'in-progress', 'in progress', 'resolved'].includes(ticket.status))
            throw new WorkbenchError('INVALID_TICKET', `Ticket ${source} is active or resolved and cannot be changed by this decision.`);
        const target = await trackerFile(root, source);
        const before = await readFile(target.file, 'utf8');
        const status = (options.outOfScopeTicketSources ?? []).includes(source) ? 'out-of-scope' : 'invalidated';
        invalidatedChanges.push({ target, source, before, after: replaceHeaderStatus(before, status, source) });
    }
    const ticketTarget = await trackerFile(root, ticketSource);
    const ticketBefore = await readFile(ticketTarget.file, 'utf8');
    if (!options.owner || !ticketBefore.split(/^## /m, 1)[0].split(/\r?\n/).includes(`Claimed by: ${options.owner}`)
        || options.expectedContents !== ticketBefore)
        throw new WorkbenchError('TRACKER_CONFLICT', `Ticket ${ticketSource} changed or belongs to another decision run.`);
    const byNumber = new Map(project.tickets.map(ticket => [ticket.number, ticket]));
    if (original.dependencyError || unresolvedWayfinderDependencies(original, byNumber).length)
        throw new WorkbenchError('TRACKER_CONFLICT', 'A prerequisite is no longer resolved.');
    if (!/(^|\r?\n)(?:\*\*)?Status:(?:\*\*)?[ \t]*claimed\s*(?:\r?\n|$)/mi.test(ticketBefore)) {
        throw new WorkbenchError('TRACKER_CONFLICT',
            `Ticket ${ticketSource} changed externally; recheck it before resolving.`);
    }
    let ticketAfter = releaseTicketClaim(ticketBefore, 'resolved', ticketSource);
    ticketAfter = answerSection(ticketAfter, `${answer.trim()}${humanInputs.map(input => `\n\nUser input: ${input.trim()}`).join('')}`);

    const mapSource = project.source;
    const mapTarget = await trackerFile(root, mapSource);
    const mapBefore = await readFile(mapTarget.file, 'utf8');
    let mapAfter = mapBefore;
    const resolvedFog = Array.isArray(options.resolvedFog) ? options.resolvedFog
        : options.resolvedFog ? [options.resolvedFog] : [];
    if (resolvedFog.length) mapAfter = updateSection(mapAfter, 'Fog', body => {
        for (const fog of resolvedFog) {
            const escaped = fog.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            body = body.replace(new RegExp(`^[ \\t]*(?:[-*][ \\t]*)?${escaped}[ \\t]*(?:\\r?\\n|$)`, 'gm'), '');
        }
        return body;
    });
    const decision = `- ${decisionLink(original, project.folder)} — ${answer.trim()}`;
    mapAfter = appendMapEntries(mapAfter, 'Decisions so far', [decision]);
    const scopeTickets = [...new Set(options.outOfScopeTicketSources ?? [])].map(source =>
        project.tickets.find(ticket => ticket.source === source));
    if (scopeTickets.length) {
        const entries = scopeTickets.map(ticket =>
            `- ${decisionLink(ticket, project.folder)} — Out of scope; see ${decisionLink(original, project.folder)}.`);
        mapAfter = appendMapEntries(mapAfter, 'Out of scope', entries);
    }
    const newTickets = options.newTickets ?? options.newQuestions ?? [];
    const newLinks = [];
    if (Array.isArray(newTickets) && newTickets.length) {
        let nextNumber = Math.max(0, ...project.tickets.map(ticket => ticket.number ?? 0)) + 1;
        const validNumbers = new Set([...project.tickets.map(ticket => ticket.number),
            ...newTickets.map((_, index) => nextNumber + index)]);
        for (const [index, entry] of newTickets.entries()) {
            if (!entry || typeof entry.question !== 'string' || typeof entry.title !== 'string')
                throw new WorkbenchError('INVALID_INPUT', 'Each new decision needs a title and question.');
            const title = String(entry.title ?? entry.question).trim().slice(0, 160);
            const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || `decision-${index + 1}`;
            const number = nextNumber++;
            if (entry.blockedBy.some(blocker => !validNumbers.has(blocker) || blocker === number))
                throw new WorkbenchError('INVALID_INPUT', `Invalid dependency for new ticket ${number}.`);
            const source = `.scratch/${project.folder.split('/').pop()}/issues/${String(number).padStart(2, '0')}-${slug}.md`;
            newLinks.push({ source: source.replace(/^\.scratch\/[^/]+\//, ''), title, number, sourceAbsolute: source,
                type: ['research', 'prototype', 'grilling', 'task'].includes(String(entry.type).toLowerCase())
                    ? String(entry.type).toLowerCase() : 'task',
                blockers: entry.blockedBy.length ? entry.blockedBy.join(', ') : 'None',
                question: String(entry.question ?? entry.title).trim() });
        }
    }

    const changes = [
        ...newLinks.map(link => ({
            file: path.join(root, ...link.sourceAbsolute.split('/')), source: link.sourceAbsolute, before: null,
            after: [`# ${link.title}`, `Type: ${link.type}`, 'Status: open',
                `Blocked by: ${link.blockers}`, '', '## Question', link.question].join('\n')
        })),
        ...invalidatedChanges.map(change => ({ file: change.target.file, source: change.source, before: change.before, after: change.after })),
        { file: mapTarget.file, source: mapSource, before: mapBefore, after: mapAfter },
        { file: ticketTarget.file, source: ticketSource, before: ticketBefore, after: ticketAfter }
    ];
    await writeWayfinderChanges(root, project.folder, changes, {
        deferJournalCleanup: options.deferJournalCleanup, failure: 'Tracker update failed'
    });
    return { ticketSource, answer: answer.trim(), files: changes.map(change => change.source) };
}

export async function createWayfinderHandoff(root, project, title) {
    const source = `${project.folder}/issues/workflow-handoff.md`;
    const mapTarget = await trackerFile(root, project.source);
    const directory = path.join(path.dirname(mapTarget.file), 'issues');
    await mkdir(directory).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new WorkbenchError('TRACKER_CONFLICT', 'Unsafe handoff directory.');
    const file = path.join(directory, 'workflow-handoff.md');
    const map = await readProjectDocument(root, project.source);
    const sections = wayfinderSections(map);
    const destination = sections.get('destination')?.[0].body.trim();
    const decisions = (project.tickets ?? [])
        .filter(ticket => ticket.status === 'resolved')
        .map(ticket => `- [${String(ticket.number ?? 0).padStart(2, '0')}: ${ticket.title}](${markdownPath(path.posix.basename(ticket.source))})`);
    const researchLinks = [];
    for (const ticket of (project.tickets ?? []).filter(ticket => ticket.status === 'resolved' && ticket.type === 'research')) {
        const contents = await readProjectDocument(root, ticket.source);
        for (const match of contents.matchAll(/\[([^\]]+)\]\(([^)]+\.md)\)/g)) {
            if (/^(?:https?:)?\/\//i.test(match[2])) continue;
            let link;
            try { link = decodeURIComponent(match[2]); }
            catch { throw new WorkbenchError('TRACKER_CONFLICT', `Invalid research link in ${ticket.source}: ${match[2]}`); }
            const target = path.posix.normalize(path.posix.join(path.posix.dirname(ticket.source), link));
            if (!target.startsWith(`${project.folder}/findings/`)) continue;
            await trackerFile(root, target);
            if (!researchLinks.includes(target)) researchLinks.push(target);
        }
    }
    const lines = [
        `# Wayfinder handoff: ${title}`,
        'Status: done',
        '',
        '## Route',
        destination ? destination : 'A clear route.',
        '',
        `Map: [${project.source}](${markdownPath(path.posix.relative(path.posix.dirname(source), project.source))})`,
        '',
        '## Decisions',
        ...(decisions.length ? decisions : ['- No decision tickets remained unresolved.']),
        '',
        '## Research',
        ...(researchLinks.length
            ? researchLinks.map(link => `- [${path.posix.basename(link)}](${markdownPath(path.posix.relative(path.posix.dirname(source), link))})`)
            : ['- No local research artifacts are linked.']),
        '',
        '## Next step',
        'Continue in a later workflow only if the user chooses; this handoff does not implement the destination or open another workflow.'
    ];
    const contents = `${lines.join('\n').trimEnd()}\n`;
    let handle;
    try { handle = await open(file, 'wx'); }
    catch (error) {
        if (error.code === 'EEXIST') throw new WorkbenchError('TRACKER_CONFLICT',
            `Handoff already exists at ${source}. Preserve or move it before retrying.`);
        throw error;
    }
    try {
        await handle.writeFile(contents);
        await handle.close();
    } catch (error) {
        await handle.close().catch(() => {});
        try {
            const partial = await readFile(file, 'utf8');
            if (!contents.startsWith(partial)) throw new Error('The partial handoff was changed externally and was preserved.');
            await unlink(file);
        }
        catch (cleanup) {
            throw new AggregateError([error, cleanup], `${error.message} Partial handoff cleanup failed: ${cleanup.message}`);
        }
        throw error;
    }
    return {
        source,
        async rollback() {
            if (await readFile(file, 'utf8') !== contents)
                throw new Error(`Handoff changed externally; preserve ${source} and recover manually.`);
            await unlink(file);
        }
    };
}

export async function clearWayfinderJournal(root, folder) {
    const journal = wayfinderJournalPath(root, folder);
    try {
        await unlink(journal);
    } catch (error) {
        throw new WorkbenchError('TRACKER_CONFLICT', `Update was written but recovery journal could not be removed: ${error.message}. Inspect ${journal} before retrying.`);
    }
}

export async function finishWayfinderWrite(root, folder, persistOutcome) {
    const outcome = await persistOutcome();
    await clearWayfinderJournal(root, folder);
    return outcome;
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

export async function closeProjectWorkflow(root, project, commit, { preserveTickets = false } = {}) {
    const files = [];
    try {
        for (const source of [project.source, ...(preserveTickets ? [] : project.tickets.map(ticket => ticket.source))]) {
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
