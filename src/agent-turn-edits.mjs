import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { formatPatch, structuredPatch } from 'diff';

const editTools = new Set(['apply_patch', 'str_replace_editor', 'edit', 'create']);
const maxFileBytes = 128 * 1024;
const maxFiles = 32;
const maxCalls = 16;
const maxPreviewChars = 4000;
const key = file => process.platform === 'win32' ? file.toLowerCase() : file;

function targets(toolName, args) {
    if (typeof args === 'string' && /^\s*[{"]/.test(args)) {
        try {
            args = JSON.parse(args);
        } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            return [];
        }
    }
    if (toolName === 'apply_patch') {
        const patch = typeof args === 'string' ? args : args?.input ?? args?.patch;
        if (typeof patch !== 'string') return [];
        return Array.from(patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): ([^\r\n]+)\r?$/gm),
            match => match[1].trim());
    }
    return typeof args?.path === 'string' ? [args.path] : [];
}

function projectFile(root, file) {
    const relative = path.relative(root, file);
    if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)
        || relative.split(path.sep).some(part => part.toLowerCase() === '.git')) return null;
    return relative.split(path.sep).join('/');
}

async function snapshot(canonicalRoot, name, log) {
    const file = path.join(canonicalRoot, name);
    try {
        const resolved = await realpath(file);
        if (key(resolved) !== key(file)) return undefined;
        if (!(await lstat(file)).isFile()) return undefined;
        const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
        try {
            const info = await handle.stat();
            if (!info.isFile() || info.size > maxFileBytes) return undefined;
            const buffer = Buffer.alloc(info.size + 1);
            let size = 0;
            while (size < buffer.length) {
                const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
                if (!bytesRead) break;
                size += bytesRead;
            }
            if (size !== info.size || buffer.subarray(0, size).includes(0)) return undefined;
            try {
                return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, size));
            } catch (error) {
                if (error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error;
                return undefined;
            }
        } finally {
            await handle.close();
        }
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        if (!['EACCES', 'EPERM', 'ELOOP', 'ENOTDIR'].includes(error.code)) {
            log(`Could not capture an edit snapshot (${error.code ?? 'unknown error'}).`);
        }
        return undefined;
    }
}

function patchFor(name, before, after, timeout) {
    const unixLines = text => text?.replaceAll('\r\n', '\n') ?? '';
    const patch = structuredPatch(name, name, unixLines(before), unixLines(after), undefined, undefined, { context: 2, timeout });
    if (!patch) return undefined;
    let added = 0;
    let removed = 0;
    for (const hunk of patch.hunks) {
        for (const line of hunk.lines) {
            if (line.startsWith('+')) added++;
            if (line.startsWith('-')) removed++;
        }
    }
    const formatted = patch.hunks.length ? formatPatch(patch) : '';
    const text = formatted ? formatted.slice(formatted.indexOf('\n@@ ') + 1, -1) : '';
    return { name, added, removed, text: text.slice(0, maxPreviewChars), truncated: text.length > maxPreviewChars };
}

export function createTurnEdits(root, log) {
    const calls = new Map();
    const files = new Map();
    let active = false;
    let unavailable = false;

    function reset(started) {
        calls.clear();
        files.clear();
        active = started;
        unavailable = false;
    }

    return {
        async before({ toolCallId, toolName, toolArgs, workingDirectory }) {
            if (!active || unavailable || !toolCallId || !editTools.has(toolName) || calls.size >= maxCalls) return;
            const names = new Map();
            for (const file of targets(toolName, toolArgs)) {
                const name = projectFile(root, path.resolve(workingDirectory || root, file));
                if (name) names.set(key(name), name);
            }
            const pendingFiles = [...calls.values()].reduce((count, call) => count + call.edits.size, 0);
            if (!names.size || names.size + pendingFiles > maxFiles) return;
            const edits = new Map();
            for (const [id, name] of names) {
                const edit = { name };
                for (const other of calls.values()) {
                    if (other.edits.has(id)) other.edits.get(id).overlap = edit.overlap = true;
                }
                edits.set(id, edit);
            }
            const call = { edits };
            calls.set(toolCallId, call);
            try {
                call.root = await realpath(root);
                for (const edit of edits.values()) edit.before = await snapshot(call.root, edit.name, log);
            } catch (error) {
                calls.delete(toolCallId);
                log(`Could not resolve the workspace for edit snapshots (${error.code ?? 'unknown error'}).`);
            }
        },
        async after({ toolCallId }) {
            const call = calls.get(toolCallId);
            if (!call?.root) return;
            for (const edit of call.edits.values()) {
                if (edit.before !== undefined && !edit.overlap) edit.after = await snapshot(call.root, edit.name, log);
            }
        },
        complete(event) {
            const { type, data } = event;
            if (event.agentId || data?.parentToolCallId) return;
            // Copilot emits a new assistant turn for each model round, including after a tool call.
            if (type === 'user.message' || (type === 'assistant.turn_start' && !active)) reset(true);
            if (['session.idle', 'session.shutdown', 'abort'].includes(type)) reset(false);
            if (!active || type !== 'tool.execution_complete' || unavailable) return;
            const call = calls.get(data.toolCallId);
            calls.delete(data.toolCallId);
            if (!data.fileEdits?.length) return;
            const deadline = performance.now() + 50;
            for (const { path: file } of data.fileEdits) {
                const name = typeof file === 'string' && projectFile(root, file);
                const id = name && key(name);
                const edit = id && call?.edits.get(id);
                const previous = files.get(id);
                if (!data.success || !edit || edit.overlap || edit.before === undefined || edit.after === undefined
                    || (previous ? previous.after !== edit.before : files.size >= maxFiles)) {
                    unavailable = true;
                    break;
                }
                const before = previous ? previous.before : edit.before;
                const patch = patchFor(edit.name, before, edit.after, Math.max(0, deadline - performance.now()));
                if (!patch) {
                    unavailable = true;
                    break;
                }
                files.set(id, { before, after: edit.after, patch });
            }
            if (unavailable) {
                calls.clear();
                files.clear();
                return { unavailable: true };
            }
            let remaining = maxPreviewChars;
            const patches = [...files.values()].map(({ patch }) => patch).filter(patch => patch.added || patch.removed)
                .map(patch => {
                    const text = patch.text.slice(0, remaining);
                    remaining -= text.length;
                    return { ...patch, text, truncated: patch.truncated || text.length < patch.text.length };
                });
            return {
                added: patches.reduce((sum, patch) => sum + patch.added, 0),
                removed: patches.reduce((sum, patch) => sum + patch.removed, 0),
                patches
            };
        }
    };
}
