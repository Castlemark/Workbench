import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createEditorBridge, createEditorPairingSetup } from '../src/editor-bridge.mjs';
import { serveWorkbench } from '../src/server.mjs';
import { createListener } from '../vscode-extension/extension.cjs';
import { diffSides, resolveWorkspace, runEditorAction } from '../vscode-extension/editor.cjs';

test('only a paired project can read editor state, open a file, or send a captured diff', async t => {
    const temp = await mkdtemp(path.join(os.tmpdir(), 'workbench-editor-test-'));
    t.after(() => rm(temp, { recursive: true, force: true }));
    const project = path.join(await realpath(temp), 'project');
    await mkdir(project);
    const source = path.join(project, 'example.js');
    const outside = path.join(temp, 'other.js');
    await Promise.all([writeFile(source, 'const one = 1;'), writeFile(outside, 'private')]);
    const point = { line: 0, character: 0 };
    const end = { line: 0, character: 3 };
    const range = { start: point, end };
    const file = fsPath => ({ fsPath, scheme: 'file', toString: () => fsPath });
    const calls = [];
    const document = {
        uri: file(source), languageId: 'javascript', offsetAt: position => position.character,
        positionAt: character => ({ line: 0, character }), getText: selection => 'const one = 1;'.slice(selection.start.character, selection.end.character),
        lineCount: 1, lineAt: () => ({ text: 'const one = 1;' })
    };
    const vscode = {
        Uri: { file },
        Position: class { constructor(line, character) { Object.assign(this, { line, character }); } },
        Range: class { constructor(start, end) { Object.assign(this, { start, end }); } },
        workspace: { workspaceFolders: [{ uri: file(project) }], openTextDocument: async () => document },
        window: { activeTextEditor: { document, selection: range }, showTextDocument: async (_doc, options) => calls.push(options) },
        DiagnosticSeverity: ['Error'],
        languages: { getDiagnostics: () => [[file(source), [{ range, message: 'problem', severity: 0 }]], [file(outside), [{ range, message: 'private' }]]] },
        commands: { executeCommand: async command => {
            assert.equal(command, 'vscode.executeReferenceProvider');
            return [{ range, uri: file(source) }, { range, uri: file(outside) }];
        } }
    };
    const secret = 'a'.repeat(64);
    const listener = createListener(Buffer.from(`Bearer ${secret}`), async request => {
        const root = await resolveWorkspace(request, project, file(project), vscode);
        return runEditorAction(request, root, vscode, async patch => calls.push(diffSides(patch.text)));
    });
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    t.after(() => new Promise(resolve => listener.close(resolve)));
    const { port } = listener.address();
    const bridge = createEditorBridge(project);
    const code = `${port}:${secret}`;

    await assert.rejects(bridge.pair({ code: `${port}:${'b'.repeat(64)}` }), /rejected/);
    await assert.rejects(createEditorBridge(temp).pair({ code }), /not paired with the current/);
    assert.equal((await bridge.tool.handler({ action: 'active-editor' })).resultType, 'failure');
    assert.deepEqual(await bridge.pair({ code }), { paired: true });
    const inspect = async args => JSON.parse(await bridge.tool.handler(args));
    assert.equal((await inspect({ action: 'active-editor' })).text, 'con');
    assert.deepEqual((await inspect({ action: 'diagnostics' })).diagnostics.map(item => item.message), ['problem']);
    assert.deepEqual((await inspect({ action: 'references', file: 'example.js', line: 1 })).references.map(item => item.file), ['example.js']);
    assert.equal((await bridge.tool.handler({ action: 'open-file', file: '../other.js', line: 1 })).resultType, 'failure');
    assert.equal((await bridge.tool.handler({ action: 'open-file', file: 'example.js', line: 2 })).resultType, 'failure');
    assert.equal((await inspect({ action: 'open-file', file: 'example.js', line: 1, column: 3 })).opened, 'example.js');
    assert.equal(calls[0].selection.start.character, 2);
    assert.equal((await bridge.tool.handler({ action: 'open-diff' })).resultType, 'failure');
    const text = '@@ -1 +1 @@\n-old\n+new';
    assert.deepEqual(await bridge.openDiff({ name: 'example.js', text }), { opened: true });
    assert.deepEqual(calls[1], { before: '@@ -1 +1 @@\nold', after: '@@ -1 +1 @@\nnew' });
    assert.equal((await fetch(`http://127.0.0.1:${port}/workbench-editor`, {
        method: 'POST', headers: { Authorization: `Bearer ${secret}`, Origin: 'https://other.invalid' }
    })).status, 403);
    bridge.disconnect();
    await assert.rejects(bridge.openDiff({ name: 'example.js', text }), /Pair this workspace/);

    const setup = createEditorPairingSetup();
    const app = await serveWorkbench(null, assert.fail, null, null, { editorSetup: setup });
    t.after(() => app.close());
    const page = async () => (await fetch(app.url)).text();
    const readToken = html => html.match(/name="workbench-token" content="([^"]+)"/)[1];
    const home = await page();
    assert.match(home, /Pair VS Code/);
    let token = readToken(home);
    const post = (route, body, authorized = true) => fetch(new URL(`api/editor/${route}`, app.url), {
        method: 'POST', body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', ...(authorized ? { 'X-Workbench-Token': token } : {}) }
    });
    assert.equal((await post('pair', { code }, false)).status, 403);
    assert.equal((await post('diff', { name: 'example.js', text })).status, 404);
    assert.deepEqual(await (await post('pair', { code })).json(), { paired: true, project });
    const status = () => fetch(new URL('api/editor/status', app.url), { headers: { 'X-Workbench-Token': token } }).then(response => response.json());
    assert.deepEqual(await status(), { paired: true, project });
    assert.deepEqual(await (await setup.forProject(temp)).status(), { paired: false });
    const paired = await setup.forProject(project);
    app.setProject({}, {}, paired);
    assert.deepEqual(await setup.status(), { paired: false });
    assert.equal((await post('diff', { name: 'example.js', text })).status, 403);
    token = readToken(await page());
    assert.deepEqual(await status(), { paired: true });
    assert.equal((await post('pair', { code })).status, 200);
    assert.equal((await post('diff', { name: 'example.js', text })).status, 200);
    assert.equal((await post('diff', null)).status, 400);
    app.setProject(null, null);
    assert.deepEqual(await paired.status(), { paired: false });
});
