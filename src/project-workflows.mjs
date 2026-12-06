import { lstat, mkdir, open, readdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { inferWorkflowProgress, workflowFor } from './workflows.mjs';
import { isDoneStatus, parseBlockers, ticketNumber } from './insights.mjs';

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
