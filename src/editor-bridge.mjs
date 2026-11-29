import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { WorkbenchError } from './errors.mjs';

const editorActions = ['diagnostics', 'references', 'active-editor', 'open-file'];
const unpaired = 'Pair this workspace on the Workbench home screen or in Session Info → VS Code first.';

function parseCode(input) {
    const { code } = input ?? {};
    const match = typeof code === 'string' && /^([1-9]\d{0,4}):([a-f0-9]{64})$/.exec(code.trim());
    if (!match || Number(match[1]) > 65535) throw new WorkbenchError('INVALID_INPUT', 'Enter a pairing code copied from VS Code.');
    return { port: Number(match[1]), secret: match[2] };
}

async function requestEditor(connection, action, project, args = {}) {
    if (!connection) throw new WorkbenchError('INVALID_INPUT', unpaired);
    let response;
    try {
        response = await fetch(`http://127.0.0.1:${connection.port}/workbench-editor`, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
            headers: { Authorization: `Bearer ${connection.secret}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...args, project, action })
        });
    } catch {
        throw new WorkbenchError('INVALID_INPUT', 'Could not reach VS Code. Keep the paired window open and copy a fresh pairing code if needed.');
    }
    if (!response.headers.get('content-type')?.startsWith('application/json')) {
        throw new WorkbenchError('INVALID_INPUT', 'The VS Code bridge returned an invalid response.');
    }
    const result = await response.json();
    if (!response.ok) throw new WorkbenchError('INVALID_INPUT', result.error ?? 'VS Code rejected the request.');
    return result;
}

export function createEditorPairingSetup() {
    let pending;
    let revision = 0;
    return {
        async pair(input) {
            const connection = parseCode(input);
            const attempt = ++revision;
            const { project } = await requestEditor(connection, 'pair-info');
            if (typeof project !== 'string' || !path.isAbsolute(project)) {
                throw new WorkbenchError('INVALID_INPUT', 'VS Code did not report a local folder.');
            }
            if (attempt !== revision) throw new WorkbenchError('INVALID_INPUT', 'This pairing attempt was superseded.');
            pending = { connection, project };
            return { paired: true, project };
        },
        async status() {
            const current = pending;
            if (!current) return { paired: false };
            await requestEditor(current.connection, 'status', current.project);
            return pending === current ? { paired: true, project: current.project } : { paired: false };
        },
        disconnect() {
            revision += 1;
            pending = undefined;
            return { paired: false };
        },
        async forProject(project) {
            const current = pending;
            if (current && path.relative(current.project, await realpath(project)) === '' && pending === current) {
                return createEditorBridge(project, current.connection);
            }
            return createEditorBridge(project);
        }
    };
}

export function createEditorBridge(project, initialPairing) {
    let pairing = initialPairing;
    let revision = 0;
    const send = (connection, action, args) => requestEditor(connection, action, project, args);

    return {
        async pair(input) {
            const connection = parseCode(input);
            const attempt = ++revision;
            const result = await send(connection, 'status');
            if (result?.paired !== true) throw new WorkbenchError('INVALID_INPUT', 'VS Code did not confirm the pairing.');
            if (attempt !== revision) throw new WorkbenchError('INVALID_INPUT', 'This pairing attempt was superseded.');
            pairing = connection;
            return { paired: true };
        },
        status: () => pairing ? send(pairing, 'status') : { paired: false },
        disconnect() {
            revision += 1;
            pairing = undefined;
            return { paired: false };
        },
        openDiff(input) {
            const { name, text, truncated } = input ?? {};
            if (typeof name !== 'string' || !name || name.length > 1024
                || typeof text !== 'string' || !text || text.length > 4000) {
                throw new WorkbenchError('INVALID_INPUT', 'No captured diff is available to open.');
            }
            return send(pairing, 'open-diff', { name, text, truncated: truncated === true });
        },
        tool: {
            name: 'control_vscode',
            description: 'Use the explicitly paired local VS Code project to read Problems diagnostics, resolve symbol references, read the active file path and selected text, or open a file at a position. Positions are one-based. No terminal or arbitrary commands.',
            parameters: {
                type: 'object', additionalProperties: false, required: ['action'],
                properties: {
                    action: { enum: editorActions }, file: { type: 'string', description: 'Project-relative file for references or open-file.' },
                    line: { type: 'integer', minimum: 1 }, column: { type: 'integer', minimum: 1 }
                }
            },
            async handler(args) {
                if (!editorActions.includes(args?.action)) return { resultType: 'failure', textResultForLlm: 'Unsupported VS Code action.' };
                try {
                    const { action, file, line, column } = args;
                    return JSON.stringify(await send(pairing, action, { file, line, column }));
                } catch (error) {
                    return { resultType: 'failure', textResultForLlm: error.message };
                }
            }
        }
    };
}
