const http = require('node:http');
const path = require('node:path');
const { realpath } = require('node:fs/promises');
const { randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { resolveWorkspace, runEditorAction, diffSides } = require('./editor.cjs');

function createListener(secret, dispatch) {
    return http.createServer(async (req, res) => {
        const answer = (status, data) => {
            res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(data));
        };
        const bearer = Buffer.from(req.headers.authorization ?? '');
        if (req.method !== 'POST' || req.url !== '/workbench-editor' || req.headers.origin
            || req.headers.host !== `127.0.0.1:${req.socket.localPort}`
            || bearer.length !== secret.length || !timingSafeEqual(secret, bearer)) {
            return answer(403, { error: 'VS Code pairing was rejected.' });
        }
        try {
            let size = 0;
            const chunks = [];
            for await (const chunk of req) {
                size += chunk.length;
                if (size > 32000) {
                    answer(413, { error: 'VS Code request is too large.' });
                    return;
                }
                chunks.push(chunk);
            }
            const result = await dispatch(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            answer(200, result);
        } catch (error) {
            answer(400, { error: error.message });
        }
    });
}

function registerDiffViewer(vscode, subscriptions) {
    const snapshots = new Map();
    const scheme = 'workbench-capture';
    subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(scheme, {
        provideTextDocumentContent(uri) {
            const snapshot = snapshots.get(uri.query);
            return snapshot?.[uri.authority];
        }
    }));

    return async function showDiff({ name, text, truncated }) {
        const sides = diffSides(text);
        const id = randomUUID();
        snapshots.set(id, sides);
        const file = path.basename(name.replaceAll('\\', '/')).replace(/[\u0000-\u001f]/g, '');
        const uri = side => vscode.Uri.from({ scheme, authority: side, path: `/${file || 'change.txt'}`, query: id });
        try {
            // Materialize the immutable documents before dropping the provider payload.
            const [before, after] = await Promise.all(['before', 'after'].map(side => vscode.workspace.openTextDocument(uri(side))));
            await vscode.commands.executeCommand('vscode.diff', before.uri, after.uri,
                `${file} — Captured change${truncated ? ' (truncated)' : ''}`);
        } finally {
            snapshots.delete(id);
        }
    };
}

function activate(context) {
    const vscode = require('vscode');
    let server;
    let pairing = false;
    let generation = 0;
    const output = vscode.window.createOutputChannel('Workbench Editor Bridge');
    const dispose = () => {
        generation += 1;
        server?.close();
        server?.closeAllConnections();
        server = undefined;
    };
    context.subscriptions.push(output, { dispose });
    const showDiff = registerDiffViewer(vscode, context.subscriptions);

    context.subscriptions.push(vscode.commands.registerCommand('workbenchBridge.pair', async () => {
        if (pairing) return;
        pairing = true;
        const attempt = generation;
        try {
            if (!vscode.workspace.isTrusted || vscode.env.remoteName) throw new Error('Open a trusted local workspace first.');
            const folders = (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file');
            const folder = folders.length === 1 ? folders[0] : (await vscode.window.showQuickPick(
                folders.map(folder => ({ label: folder.name, description: folder.uri.fsPath, folder })),
                { placeHolder: 'Choose the Workbench project folder' }))?.folder;
            if (!folder) return;
            const allow = 'Copy Pairing Code';
            const result = await vscode.window.showWarningMessage('Pair this folder with Workbench?', {
                modal: true,
                detail: 'Workbench may read diagnostics, symbol references, and the active selection within this folder, and open files and diffs. Selection text may be shared with the agent. Revoke pairing from the Command Palette.'
            }, allow);
            if (result !== allow || attempt !== generation) return;
            const root = await realpath(folder.uri.fsPath);
            if (attempt !== generation) return;
            dispose();
            const secret = randomBytes(32).toString('hex');
            const activeGeneration = generation;
            const listener = createListener(Buffer.from(`Bearer ${secret}`), async request => {
                if (activeGeneration !== generation || !vscode.workspace.isTrusted) throw new Error('VS Code pairing was revoked.');
                const workspace = await resolveWorkspace(request, root, folder.uri, vscode);
                if (activeGeneration !== generation) throw new Error('VS Code pairing was revoked.');
                return runEditorAction(request, workspace, vscode, showDiff);
            });
            server = listener;
            await new Promise((resolve, reject) => {
                listener.once('error', reject);
                listener.listen(0, '127.0.0.1', resolve);
            });
            if (activeGeneration !== generation) return;
            listener.on('error', error => output.appendLine(`Editor bridge listener: ${error.message}`));
            await vscode.env.clipboard.writeText(`${listener.address().port}:${secret}`);
            vscode.window.showInformationMessage('Pairing code copied. Paste it into Workbench Home → Set up → VS Code, or Session Info → VS Code.');
        } catch (error) {
            if (attempt === generation || attempt + 1 === generation) dispose();
            vscode.window.showErrorMessage(`Workbench pairing failed: ${error.message}`);
        } finally {
            pairing = false;
        }
    }), vscode.commands.registerCommand('workbenchBridge.disconnect', () => {
        dispose();
        vscode.window.showInformationMessage('Workbench pairing revoked.');
    }), vscode.workspace.onDidChangeWorkspaceFolders(() => dispose()));
}

module.exports = { activate, createListener, registerDiffViewer };
