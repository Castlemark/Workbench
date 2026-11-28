const path = require('node:path');
const { realpath, stat } = require('node:fs/promises');

function within(root, file) {
    const relative = path.relative(root, file);
    return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function localFile(root, uri) {
    if (uri.scheme !== 'file' || !within(root, uri.fsPath)) return null;
    try {
        const file = await realpath(uri.fsPath);
        return within(root, file) ? path.relative(root, file).split(path.sep).join('/') : null;
    } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
        throw error;
    }
}

async function resolveWorkspace(request, root, folderUri, vscode) {
    if (!vscode.workspace.workspaceFolders?.some(folder => folder.uri.toString() === folderUri.toString())
        || (request?.action !== 'pair-info' && (typeof request?.project !== 'string' || !path.isAbsolute(request.project)
            || path.relative(root, await realpath(request.project)) !== ''))) {
        throw new Error('This VS Code window is not paired with the current Workbench project.');
    }
    return root;
}

const position = (line, column = 1) => {
    if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1) {
        throw new Error('Provide positive one-based line and column numbers.');
    }
    return { line: line - 1, column: column - 1 };
};
const rangeData = range => ({
    line: range.start.line + 1, column: range.start.character + 1,
    endLine: range.end.line + 1, endColumn: range.end.character + 1
});

async function runEditorAction(request, root, vscode, showDiff) {
    const { action, file, line, column } = request;
    if (action === 'pair-info') return { project: root };
    if (action === 'status') return { paired: true };
    if (action === 'open-diff') {
        if (typeof request.name !== 'string' || request.name.length > 1024
            || typeof request.text !== 'string' || request.text.length > 4000) {
            throw new Error('Invalid captured diff.');
        }
        await showDiff(request);
        return { opened: true };
    }
    if (action === 'active-editor') {
        const editor = vscode.window.activeTextEditor;
        const name = editor && await localFile(root, editor.document.uri);
        if (!name) throw new Error('There is no active file inside the paired project.');
        const selection = editor.selection;
        const start = editor.document.offsetAt(selection.start);
        const end = editor.document.offsetAt(selection.end);
        const text = start === end ? '' : editor.document.getText(new vscode.Range(selection.start,
            editor.document.positionAt(Math.min(end, start + 4000))));
        return { file: name, language: editor.document.languageId, selection: rangeData(selection), text, truncated: end - start > 4000 };
    }
    if (action === 'diagnostics') {
        const diagnostics = [];
        for (const [uri, entries] of vscode.languages.getDiagnostics()) {
            if (!entries.length) continue;
            const name = await localFile(root, uri);
            if (!name) continue;
            for (const entry of entries) {
                if (diagnostics.length === 100) return { diagnostics, truncated: true };
                diagnostics.push({ file: name, ...rangeData(entry.range),
                    severity: vscode.DiagnosticSeverity[entry.severity], message: entry.message.slice(0, 1000) });
            }
        }
        return { diagnostics, truncated: false };
    }
    if (!['references', 'open-file'].includes(action)) throw new Error('Unsupported VS Code action.');
    if (typeof file !== 'string' || !file || file.length > 1024 || path.isAbsolute(file)
        || /[:\u0000-\u001f]/.test(file)) throw new Error('Provide a project-relative file path.');
    const uri = vscode.Uri.file(path.resolve(root, file));
    const name = await localFile(root, uri);
    if (!name || !(await stat(path.join(root, name))).isFile()) {
        throw new Error('The file must exist inside the paired project.');
    }
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, name)));
    const target = position(line, column);
    if (target.line >= document.lineCount || target.column > document.lineAt(target.line).text.length) {
        throw new Error('The requested position is outside the file.');
    }
    const at = new vscode.Position(target.line, target.column);
    if (action === 'open-file') {
        await vscode.window.showTextDocument(document, { selection: new vscode.Range(at, at) });
        return { opened: name, line, column: target.column + 1 };
    }
    const locations = await vscode.commands.executeCommand('vscode.executeReferenceProvider', document.uri, at);
    const references = [];
    for (const location of locations ?? []) {
        const referenced = await localFile(root, location.uri);
        if (!referenced) continue;
        if (references.length === 100) return { references, truncated: true };
        references.push({ file: referenced, ...rangeData(location.range) });
    }
    return { references, truncated: false };
}

function diffSides(text) {
    const before = [];
    const after = [];
    let hunk = false;
    let changed = false;
    for (const line of text.split('\n')) {
        if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line)) {
            hunk = true;
            before.push(line);
            after.push(line);
        } else if (hunk && line.startsWith(' ')) {
            before.push(line.slice(1));
            after.push(line.slice(1));
        } else if (hunk && line.startsWith('-')) {
            changed = true;
            before.push(line.slice(1));
        } else if (hunk && line.startsWith('+')) {
            changed = true;
            after.push(line.slice(1));
        }
    }
    if (!changed) throw new Error('This preview has no captured changed lines to open.');
    return { before: before.join('\n'), after: after.join('\n') };
}

module.exports = { diffSides, resolveWorkspace, runEditorAction };
