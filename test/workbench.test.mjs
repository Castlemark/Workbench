import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, mkdir, readdir, rmdir, symlink, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWorkbench } from '../src/store.mjs';
import { serveWorkbench } from '../src/server.mjs';
import { inferWorkflowProgress, skillPrompt, workflows } from '../src/workflows.mjs';
import { claimWayfinderTicket, closeProjectWorkflow, scanProjectWorkflows } from '../src/project-workflows.mjs';
import { implementationStepFor, projectGraph, ticketStepFor } from '../src/graph.mjs';
import { readHandoffDraft, renderMarkdown, renderNotes } from '../src/markdown.mjs';
import { handoffPrompt, parseBlockers, readyWayfinderTickets, ticketGroups, workTimeline, workflowProgress } from '../src/insights.mjs';
import { deliverWorkflowBranch, gitActivity, referencedPaths, repositoryJiraUrl, webUrl } from '../src/git.mjs';
import { createNavigation } from '../src/navigation.mjs';
import { createAnchoredPreview } from '../src/preview.mjs';
import { readTarget, resolveLink, targetHref } from '../src/link-target.mjs';
import { canEditLiveChat, canStartChat, chatActions, toolGroupTitle } from '../src/chat.mjs';
import { permissionIconKind } from '../src/chat-transcript.mjs';
import { sessionFinishPanel } from '../src/session-status.mjs';
import { createDashboardRefresh } from '../src/dashboard-refresh.mjs';
import { trackDecisionEvents } from '../src/wayfinder-decisions.mjs';
import { replaceFileAtomically } from '../src/atomic-file.mjs';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

test('atomic file replacement preserves the previous contents and removes staging on failure', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-atomic-write-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = path.join(root, 'state.json');
    await replaceFileAtomically(file, 'previous');
    const failure = new Error('Writing the new contents failed.');
    async function* interruptedContents() {
        yield 'incomplete';
        throw failure;
    }

    await assert.rejects(replaceFileAtomically(file, interruptedContents()), error => error === failure);
    assert.equal(await readFile(file, 'utf8'), 'previous');
    assert.deepEqual(await readdir(root), ['state.json']);

    await replaceFileAtomically(file, 'replacement');
    assert.equal(await readFile(file, 'utf8'), 'replacement');
    assert.deepEqual(await readdir(root), ['state.json']);
});

test('parallel decision event save failures stay visible and are retried', async () => {
    let attempts = 0;
    let reported;
    const failure = new Promise(resolve => { reported = resolve; });
    const events = trackDecisionEvents(async () => {
        if (++attempts === 1) throw new Error('Dashboard unavailable');
    }, reported);
    const work = { wayfinderParallelClaims: [{ sessionId: 'session', source: '.scratch/route/issues/01-decision.md' }] };
    events.observe('session', { type: 'session.idle' });
    assert.match((await failure).message, /Dashboard unavailable/);
    assert.match(events.warning(work), /Dashboard unavailable/);
    await events.retry();
    assert.equal(attempts, 2);
    assert.equal(events.warning(work), null);
});

test('parallel decision events retain their order across a failed save', async () => {
    let rejectFirst;
    let reported;
    const failure = new Promise(resolve => { reported = resolve; });
    const first = new Promise((resolve, reject) => { rejectFirst = reject; });
    const seen = [];
    const events = trackDecisionEvents(async (session, event) => {
        seen.push(event.type);
        if (seen.length === 1) await first;
    }, reported);
    events.observe('session', { type: 'session.idle' });
    events.observe('session', { type: 'abort' });
    rejectFirst(new Error('Dashboard unavailable'));
    await failure;
    await events.retry();
    assert.deepEqual(seen, ['session.idle', 'session.idle', 'abort']);
});

test('conditional atomic replacement rejects an edit made while the replacement is being prepared', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.scratch', 'conditional-write-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = path.join(root, 'state.json');
    await writeFile(file, 'original');
    async function* replacement() {
        yield 'new contents';
        await writeFile(file, 'concurrent edit');
    }

    await assert.rejects(replaceFileAtomically(file, replacement(), { expectedContents: 'original' }), /changed/i);
    assert.equal(await readFile(file, 'utf8'), 'concurrent edit');
    assert.deepEqual(await readdir(root), ['state.json']);
});

test('atomic file replacement retries a Windows sharing denial but reports a lasting lock', { skip: process.platform !== 'win32' }, async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-atomic-lock-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = path.join(root, 'state.json');
    await writeFile(file, 'previous');
    const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
        $ErrorActionPreference = 'Stop'
        $handle = [IO.File]::Open($env:WORKBENCH_TEST_FILE, 'Open', 'Read', 'ReadWrite')
        try {
            [Console]::WriteLine('locked')
            $null = [Console]::ReadLine()
        } finally {
            $handle.Dispose()
        }
    `], { env: { ...process.env, WORKBENCH_TEST_FILE: file }, stdio: ['pipe', 'pipe', 'inherit'] });
    const closed = once(holder, 'close');
    try {
        const ready = await Promise.race([once(holder.stdout, 'data').then(([chunk]) => chunk.toString().trim()), closed]);
        assert.equal(ready, 'locked');
        await assert.rejects(replaceFileAtomically(file, 'blocked'), { code: 'EPERM', syscall: 'rename' });
        assert.equal(await readFile(file, 'utf8'), 'previous');
        assert.deepEqual(await readdir(root), ['state.json']);
        async function* replacement() {
            yield 'replacement';
            setTimeout(() => holder.stdin.end(), 150);
        }
        await replaceFileAtomically(file, replacement());
        assert.equal(await readFile(file, 'utf8'), 'replacement');
        assert.deepEqual(await readdir(root), ['state.json']);
    } finally {
        holder.stdin.end();
        await closed;
    }
});

test('conditional replacement rechecks for edits after a Windows sharing denial', { skip: process.platform !== 'win32' }, async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.scratch', 'conditional-retry-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = path.join(root, 'state.json');
    await writeFile(file, 'original');
    const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
        $handle = [IO.File]::Open($env:WORKBENCH_TEST_FILE, 'Open', 'Read', 'ReadWrite')
        try { [Console]::WriteLine('locked'); $null = [Console]::ReadLine() } finally { $handle.Dispose() }
    `], { env: { ...process.env, WORKBENCH_TEST_FILE: file }, stdio: ['pipe', 'pipe', 'inherit'] });
    const closed = once(holder, 'close');
    try {
        assert.equal((await once(holder.stdout, 'data'))[0].toString().trim(), 'locked');
        const replacing = replaceFileAtomically(file, 'replacement', { expectedContents: 'original' })
            .then(() => null, error => error);
        await new Promise(resolve => setTimeout(resolve, 100));
        await writeFile(file, 'concurrent edit');
        holder.stdin.end();
        await closed;
        assert.equal((await replacing).code, 'FILE_CHANGED');
        assert.equal(await readFile(file, 'utf8'), 'concurrent edit');
    } finally {
        holder.stdin.end();
        await closed;
    }
});

test('combined chat titles pluralize counted objects without changing singular or already plural titles', () => {
    for (const [singular, plural] of [
        ['Viewing file', 'Viewing files'], ['Read path', 'Read paths'],
        ['Run shell command', 'Run shell commands'], ['Fetch URL', 'Fetch URLs'],
        ['Store memory', 'Store memories'], ['Open directory', 'Open directories'],
        ['Question', 'Questions'], ['Plan', 'Plans'], ['skill', 'Skills'],
        ['Finding files', 'Finding files'], ['Asking user', 'Asking user'],
        ['Edit README.md', 'Edit README.md']
    ]) {
        assert.equal(toolGroupTitle(singular, 1), singular);
        assert.equal(toolGroupTitle(singular, 2), plural);
        assert.equal(toolGroupTitle(singular, 3), plural);
    }
});

test('permission summaries use icons for filesystem, shell, URL, MCP, and memory requests', () => {
    for (const [kind, icon] of [
        ['read', 'fileTree'], ['write', 'fileEdit'], ['shell', 'shell'],
        ['url', 'globe'], ['mcp', 'plug'], ['memory', 'bookmark']
    ]) {
        assert.equal(permissionIconKind(kind), icon);
    }
    assert.equal(permissionIconKind('future-kind'), 'permission');
});

test('live chat interaction requires an open active session for the selected step', () => {
    const work = { sessionId: 'session', currentStepId: 'spec', status: 'awaiting-confirmation' };
    const step = { id: 'spec' };
    for (const status of ['sending', 'awaiting-confirmation', 'delivery-uncertain']) {
        assert.equal(canEditLiveChat({ ...work, status }, step), true);
    }
    for (const status of ['ready', 'choosing']) {
        assert.equal(canEditLiveChat({ ...work, status }, step), false);
    }
    assert.equal(canEditLiveChat({ ...work, closed: true }, step), false);
    assert.equal(canEditLiveChat({ ...work, sessionId: null }, step), false);
    assert.equal(canEditLiveChat(work, { id: 'shape' }), false);
    assert.equal(canEditLiveChat({ ...work, currentStepId: null }, undefined), false);
});

test('session activity gates step completion independently of delivery eligibility', () => {
    const eligible = { ready: true, canComplete: true };
    assert.equal(sessionFinishPanel({ ...eligible, status: 'idle' }), 'complete');
    assert.equal(sessionFinishPanel({ ...eligible, status: 'stopped' }), 'continue');
    for (const status of ['loading', 'busy', 'offline', 'released']) {
        assert.equal(sessionFinishPanel({ ...eligible, status }), null, status);
    }
    assert.equal(sessionFinishPanel({ ...eligible, status: 'stopped', ready: false }), null);
    assert.equal(sessionFinishPanel({ ...eligible, status: 'idle', canComplete: false }), null);
});

test('start chat interaction requires the ready step or an offered branch', () => {
    const work = { currentStepId: 'spec', status: 'ready' };
    const step = { id: 'spec' };
    const workflow = { edges: [{ from: 'review', to: 'fix' }] };
    assert.equal(canStartChat(work, step, workflow), true);
    assert.equal(canStartChat(work, { id: 'fix' }, workflow), false);
    assert.equal(canStartChat({ ...work, closed: true }, step, workflow), false);
    assert.equal(canStartChat({ ...work, status: 'awaiting-confirmation' }, step, workflow), false);
    const choosing = { currentStepId: 'review', status: 'choosing' };
    assert.equal(canStartChat(choosing, { id: 'fix' }, workflow), true);
    assert.equal(canStartChat(choosing, step, workflow), false);
});

test('chat actions follow the session snapshot, pending input, and delivery state', () => {
    const idle = { status: 'idle', sessionId: 'session', hasSnapshot: true, finishStatus: 'delivery-uncertain' };
    const actions = chatActions(idle);
    assert.equal(actions.complete, true);
    assert.equal(actions.retry, true);
    assert.equal(chatActions({ ...idle, finishStatus: 'awaiting-confirmation' }).retry, false);
    for (const blocked of [{ waiting: true }, { loading: true }, { hasSnapshot: false }, { completing: true }]) {
        assert.equal(chatActions({ ...idle, ...blocked }).complete, false);
        assert.equal(chatActions({ ...idle, ...blocked }).retry, false);
    }
    assert.equal(chatActions({ ...idle, status: 'stopped' }).continueSession, true);
    assert.equal(chatActions({ ...idle, status: 'busy' }).stop, true);
    assert.equal(chatActions({ ...idle, status: 'busy', readOnly: true }).stop, false);
    assert.equal(chatActions({ ...idle, attaching: true }).send, false);
});

test('only allowlisted starting skills enable a draft and dictation', () => {
    for (const stepSkill of ['grill-me', 'mattpocock-skills:grill-with-docs']) {
        const actions = chatActions({ starting: true, stepSkill });
        assert.equal(actions.inputDisabled, false);
        assert.equal(actions.dictate, true);
        assert.equal(chatActions({ starting: true, stepSkill, submitting: true }).dictate, false);
    }
    const other = chatActions({ starting: true, stepSkill: 'to-spec' });
    assert.equal(other.inputDisabled, true);
    assert.equal(other.dictate, false);
    assert.equal(other.send, true);
});

test('dashboard refresh keeps one request in flight and ignores snapshots invalidated by edits or writes', async () => {
    const requests = [];
    const applied = [];
    let editing = false;
    const refresh = createDashboardRefresh({
        load: () => new Promise(resolve => requests.push(resolve)),
        canRefresh: () => !editing,
        apply: snapshot => applied.push(snapshot),
        onError: error => assert.fail(error.message)
    });
    const beforeWrite = refresh.refresh();
    await refresh.refresh();
    assert.equal(requests.length, 1);
    refresh.invalidate();
    requests.shift()('before write');
    await beforeWrite;
    const beforeEdit = refresh.refresh();
    editing = true;
    requests.shift()('before editing');
    await beforeEdit;
    editing = false;
    const current = refresh.refresh();
    requests.shift()('current');
    await current;
    assert.deepEqual(applied, ['current']);
});

test('workflow progress combines ticket completion with pending review and does not complete closed work', () => {
    const workflow = workflows[0];
    const history = [
        { stepId: 'shape', nextStepId: 'spec' }, { stepId: 'spec', nextStepId: 'tickets' },
        { stepId: 'tickets', nextStepId: 'implement' }
    ];
    const work = { history, currentStepId: 'implement', project: { tickets: [{ status: 'done' }, { status: 'ready-for-agent' }] } };
    assert.equal(workflowProgress(work, workflow).percent, 70);
    work.project.tickets[1].status = 'done';
    assert.equal(workflowProgress(work, workflow).percent, 80);
    work.history.push({ stepId: 'implement', nextStepId: 'review' });
    work.currentStepId = 'review';
    assert.equal(workflowProgress(work, workflow).percent, 80);
    assert.equal(workflowProgress({ ...work, closed: true }, workflow).percent, 80);
    work.history.push({ stepId: 'review', nextStepId: null });
    work.currentStepId = null;
    assert.equal(workflowProgress(work, workflow).percent, 100);
    const inferred = { history: [], inferredHistory: history.slice(0, 3), currentStepId: 'implement',
        project: { tickets: [{ status: 'done' }, { status: "won't do" }] }, closed: true };
    assert.equal(workflowProgress(inferred, workflow).percent, 70);
});

test('implementation progress lists every ticket in number order with its own status', () => {
    const workflow = workflows[0];
    const tickets = [
        { number: 3, title: 'Third', status: 'ready-for-agent', blockedBy: [2] },
        { number: 1, title: 'First', status: 'done' },
        { number: 2, title: 'Second', status: 'in-progress' },
        { number: 4, title: 'Fourth', status: "won't do" }
    ];
    const work = { history: [{ stepId: 'shape', nextStepId: 'spec' }], currentStepId: 'spec', project: { tickets } };
    const stages = workflowProgress(work, workflow).stages;
    assert.deepEqual(stages.find(stage => stage.id === 'implement').tickets.map(entry => [entry.ticket.number, entry.status, entry.waitingOn]),
        [[1, 'done', []], [2, 'active', []], [3, 'blocked', [2]], [4, 'dropped', []]]);
    assert.deepEqual(stages.find(stage => stage.id === 'spec').tickets, []);
});

test('workflow progress excludes alternative paths and repeated runs, and keeps review open during fixes', () => {
    const workflow = workflows[1];
    const work = { currentStepId: 'fix', history: [
        { stepId: 'baseline', nextStepId: 'approach' }, { stepId: 'approach', nextStepId: 'optimize' },
        { stepId: 'optimize', nextStepId: 'review' }, { stepId: 'review', nextStepId: 'fix' }
    ] };
    const progress = workflowProgress(work, workflow);
    assert.deepEqual(progress.stages.map(stage => stage.id), ['baseline', 'approach', 'optimize', 'review']);
    assert.equal(progress.percent, 75);
    work.history.push({ stepId: 'fix', nextStepId: 'review' });
    work.currentStepId = 'review';
    assert.equal(workflowProgress(work, workflow).percent, 75);
    assert.equal(workflowProgress({ history: [], currentStepId: workflow.start }, workflow).percent, 0);
    const large = { history: [{ stepId: 'baseline', nextStepId: 'approach' }, { stepId: 'approach', nextStepId: 'spec' },
        { stepId: 'spec', nextStepId: 'tickets' }, { stepId: 'tickets', nextStepId: 'implement-spec' },
        { stepId: 'implement-spec', nextStepId: 'implement-spec' }], currentStepId: 'implement-spec' };
    assert.deepEqual(workflowProgress(large, workflow).stages.map(stage => stage.id),
        ['baseline', 'approach', 'spec', 'tickets', 'implement-spec', 'review']);
});

test('GFM task lists render disabled checked and unchecked controls in nested, ordered, quoted, and loose lists', () => {
    const html = renderMarkdown([
        '- [X] **Uppercase**', '  - [ ] Nested pending', '  - [x] Nested done', '',
        '- [ ] Loose pending', '', '  Another paragraph.', '',
        '1. [x] Ordered done', '', '> - [ ] Quoted pending', '',
        '- [x]', '- [\t] Tab marker', '',
        '[x]: https://example.com/reference'
    ].join('\n'));
    const inputs = html.match(/<input\b[^>]*>/g) ?? [];
    assert.equal(inputs.length, 8);
    assert.deepEqual(inputs.map(input => /\bchecked\b/.test(input)), [true, false, true, false, true, false, true, false]);
    for (const input of inputs) {
        assert.match(input, /type="checkbox"/);
        assert.match(input, /\bdisabled\b/);
        assert.match(input, /aria-label="(?:Completed|Incomplete) task"/);
    }
    assert.match(html, /<strong>Uppercase<\/strong>/);
    assert.match(html, /<blockquote>[\s\S]*<input/);
    assert.doesNotMatch(html, /\[[ xX\t]\]/);
});

test('task-looking text outside the first list-item paragraph remains literal', () => {
    const html = renderMarkdown([
        '[X] A normal paragraph', '', '- [] Invalid empty marker', '- [y] Invalid letter',
        '- [x]missing-space', '- \\[x] Escaped', '- `[x]` Inline code',
        '- Ordinary first paragraph', '', '  [x] A second paragraph', '',
        '```markdown', '- [x] Fenced code', '```', '', '    - [x] Indented code'
    ].join('\n'));
    assert.doesNotMatch(html, /<input/);
    assert.match(html, /<code>\[x\]<\/code>/);
    assert.match(html, /<pre><code class="language-markdown">- \[x\] Fenced code/);
});

test('Markdown syntax categories follow CommonMark and the supported GFM extensions', async t => {
    const cases = [
        ['ATX heading levels', '# One\n## Two\n### Three\n#### Four\n##### Five\n###### Six', /<h1>One<\/h1>[\s\S]*<h6>Six<\/h6>/],
        ['Setext headings', 'One\n===\n\nTwo\n---', /<h1>One<\/h1>\n<h2>Two<\/h2>/],
        ['thematic breaks', 'Before\n\n***\n\nAfter', /<p>Before<\/p>\n<hr>\n<p>After<\/p>/],
        ['paragraphs and soft breaks', 'First line\nsecond line\n\nAnother paragraph', /<p>First line\nsecond line<\/p>\n<p>Another paragraph<\/p>/],
        ['space hard breaks', 'First  \nSecond', /First<br>\nSecond/],
        ['backslash hard breaks', 'First\\\nSecond', /First<br>\nSecond/],
        ['indented code', '    const value = "<tag>";', /<pre><code>const value = &quot;&lt;tag&gt;&quot;;\n<\/code><\/pre>/],
        ['backtick fences', '```js\n**not emphasis**\n```', /<pre><code class="language-js">\*\*not emphasis\*\*\n<\/code><\/pre>/],
        ['tilde fences', '~~~\n<tag>\n~~~', /<pre><code>&lt;tag&gt;\n<\/code><\/pre>/],
        ['nested blockquotes', '> Outer\n>\n> > Inner', /<blockquote>[\s\S]*<p>Outer<\/p>[\s\S]*<blockquote>\n<p>Inner<\/p>/],
        ['nested unordered lists', '- Parent\n  - Child', /<ul>\n<li>Parent\n<ul>\n<li>Child<\/li>/],
        ['ordered list starts', '3. Third\n4. Fourth', /<ol start="3">\n<li>Third<\/li>\n<li>Fourth<\/li>/],
        ['loose lists', '- First\n\n- Second', /<li>\n<p>First<\/p>\n<\/li>[\s\S]*<p>Second<\/p>/],
        ['emphasis and strong emphasis', '*emphasis* _also emphasis_ **strong** __also strong__', /<em>emphasis<\/em> <em>also emphasis<\/em> <strong>strong<\/strong> <strong>also strong<\/strong>/],
        ['nested emphasis', '***Nested***', /<em><strong>Nested<\/strong><\/em>/],
        ['strikethrough', '~~Removed~~', /<s>Removed<\/s>/],
        ['code spans', '`` code ` with tick ``', /<code>code ` with tick<\/code>/],
        ['backslash escapes', '\\*literal\\* \\[text\\]', /<p>\*literal\* \[text\]<\/p>/],
        ['entities', '&amp; &#65; &#x42; &lt;', /<p>&amp; A B &lt;<\/p>/],
        ['inline links and titles', '[Site](https://example.com "Title")', /<a href="https:\/\/example.com" title="Title"[^>]*>Site<\/a>/],
        ['reference links', '[Site][ref]\n\n[ref]: https://example.com "Reference"', /<a href="https:\/\/example.com" title="Reference"[^>]*>Site<\/a>/],
        ['collapsed reference links', '[Site][]\n\n[Site]: https://example.com', /<a href="https:\/\/example.com"[^>]*>Site<\/a>/],
        ['shortcut reference links', '[Site]\n\n[Site]: https://example.com', /<a href="https:\/\/example.com"[^>]*>Site<\/a>/],
        ['URI autolinks', '<https://example.com>', /<a href="https:\/\/example.com"[^>]*>https:\/\/example.com<\/a>/],
        ['email autolinks', '<reader@example.com>', /<a href="mailto:reader@example.com"[^>]*>reader@example.com<\/a>/],
        ['bare URL autolinks', 'Read https://example.com/path.', /<a href="https:\/\/example.com\/path"[^>]*>https:\/\/example.com\/path<\/a>\./],
        ['www autolinks', 'Read www.example.com/help.', /<a href="http:\/\/www.example.com\/help"[^>]*>www.example.com\/help<\/a>\./],
        ['bare email autolinks', 'Contact reader@example.com.', /<a href="mailto:reader@example.com"[^>]*>reader@example.com<\/a>\./],
        ['images parse as images (fetches blocked by CSP)', '![Description](https://example.com/image.png "Image")', /<img src="https:\/\/example.com\/image.png" alt="Description" title="Image">/],
        ['reference images', '![Description][image]\n\n[image]: https://example.com/image.png', /<img src="https:\/\/example.com\/image.png" alt="Description">/],
        ['tables with inline content and escaped pipes', '| Name | Value |\n| --- | --- |\n| **Strong** | A\\|B |', /<table>[\s\S]*<strong>Strong<\/strong>[\s\S]*<td>A\|B<\/td>/]
    ];
    for (const [name, source, expected] of cases) {
        await t.test(name, () => assert.match(renderMarkdown(source), expected));
    }
});

test('GFM table alignment uses stylesheet classes compatible with the viewer CSP', () => {
    const html = renderMarkdown('| Left | Center | Right |\n| :--- | :---: | ---: |\n| A | B | C |');
    for (const alignment of ['left', 'center', 'right']) {
        assert.match(html, new RegExp(`<th class="align-${alignment}">`));
        assert.match(html, new RegExp(`<td class="align-${alignment}">`));
    }
    assert.doesNotMatch(html, /style=/);
});

test('Markdown extensions never enable raw HTML or executable links and leave URLs in code alone', () => {
    const html = renderMarkdown([
        '- [x] <input onclick="alert(1)">', '',
        '<div onmouseover="alert(1)">Raw block</div>', '',
        '<!-- HTML comment -->', '',
        '[Script](javascript:alert(1)) [Encoded](javascript&#58;alert(1))',
        '[Data](data:text/html;base64,PHNjcmlwdD4=)', '',
        '`https://example.com`', '', '```', 'www.example.com', '```'
    ].join('\n'));
    assert.equal((html.match(/<input\b/g) ?? []).length, 1);
    assert.match(html, /&lt;input onclick=/);
    assert.match(html, /&lt;div onmouseover=/);
    assert.match(html, /&lt;!-- HTML comment --&gt;/);
    assert.doesNotMatch(html, /<a\b|<div\b|<!--/);
    assert.match(html, /<code>https:\/\/example.com<\/code>/);
});

test('Markdown routes explicit tracker links to the viewer without a source document', () => {
    const ticket = '.scratch/auto-updates/issues/05-macos-release-notification.md';
    const html = renderMarkdown([
        `[Ticket](${ticket})`,
        '[Spec](/.scratch/auto-updates/spec.md)',
        '[Map](./.scratch/another%20feature/map.md)',
        '[External](https://example.com/.scratch/feature/spec.md)',
        '[Relative](README.md)',
        '[Outside tracker](.scratch/../README.md)',
        '[Malformed encoding](.scratch/feature/%FF.md)'
    ].join('\n'), undefined, { hideHandoff: true });
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
    const sources = [ticket, '.scratch/auto-updates/spec.md', '.scratch/another feature/map.md'];
    assert.deepEqual(hrefs, [
        ...sources.map(source => `/ticket.html#${new URLSearchParams({ source })}`),
        'https://example.com/.scratch/feature/spec.md', 'README.md', '#blocked-link', '#unsupported-link'
    ]);
    assert.match(html, /data-blocked-link="outside-project"/);
    assert.match(html, /data-unsupported-link="path"/);

    const nested = renderMarkdown(`[Ticket](${ticket})`, '.scratch/other/issues/01-other.md');
    assert.match(nested, /href="\/ticket.html#source=\.scratch%2Fauto-updates%2Fissues%2F05-macos-release-notification.md"/);
});

test('Markdown marks malformed tracker paths unsupported regardless of separator encoding', () => {
    for (const path of ['.scratch/demo/%FF.md', '.scratch%5Cdemo%5C%FF.md', '%2F%2Escratch%2Fdemo%2F%FF.md']) {
        assert.match(renderMarkdown(`[Tracker](${path})`), /href="#unsupported-link" data-unsupported-link="path"/, path);
    }
    assert.match(renderMarkdown('[Relative](docs/%FF.md)'), /href="docs\/%FF\.md"/);
});

test('Markdown viewer links preserve canonical routes and document-relative headings', () => {
    const hrefs = (text, source, options) => [...renderMarkdown(text, source, options).matchAll(/href="([^"]+)"/g)]
        .map(([, href]) => new URL(href.replaceAll('&amp;', '&'), 'https://workbench.invalid'))
        .map(url => [url.pathname, Object.fromEntries(new URLSearchParams(url.hash.slice(1)))]);
    assert.deepEqual(hrefs('[Local](#setup) [Sibling](./sibling.md#setup)', 'docs/README.md', { sourceKind: 'file' }), [
        ['/ticket.html', { file: 'docs/README.md', heading: 'setup' }],
        ['/ticket.html', { file: 'docs/sibling.md', heading: 'setup' }]
    ]);
    assert.deepEqual(hrefs('[Parent](../spec.md#setup) [Here](#setup)', '.scratch/demo/issues/first.md', { sourceKind: 'document' }), [
        ['/ticket.html', { source: '.scratch/demo/spec.md', heading: 'setup' }],
        ['/ticket.html', { source: '.scratch/demo/issues/first.md', heading: 'setup' }]
    ]);
    assert.deepEqual(hrefs('[Canonical](/ticket.html#file=README.md&heading=setup)', undefined, { sourceLinks: true }), [
        ['/ticket.html', { file: 'README.md', heading: 'setup' }]
    ]);
    assert.deepEqual(hrefs(String.raw`[Report](C:\Users\demo\.copilot\files\report.md) [Notes](<D:\My Files\.notes\a.md>) [Web](https://example.org/a\.md)`,
        undefined, { sourceLinks: true }), [
        ['/ticket.html', { file: 'C:/Users/demo/.copilot/files/report.md' }],
        ['/ticket.html', { file: 'D:/My Files/.notes/a.md' }],
        ['/a.md', {}]
    ]);
    assert.deepEqual(hrefs(String.raw`[Root](C:\.config\app.md) [Hidden](<D:\.env>) [Escaped](C:/docs/report\.md)`,
        undefined, { sourceLinks: true }), [
        ['/ticket.html', { file: 'C:/.config/app.md' }],
        ['/ticket.html', { file: 'D:/.env' }],
        ['/ticket.html', { file: 'C:/docs/report.md' }]
    ]);
});

test('direct viewer routes and source citations share one validation contract', () => {
    const read = hash => readTarget(new URL(`/ticket.html#${hash}`, 'https://workbench.invalid'));
    for (const [markdown, route, kind] of [
        ['docs/guide.md#L2-L4', 'file=docs%2Fguide.md&line=2&endLine=4', 'file'],
        ['./README.md', 'file=.%2FREADME.md', 'file'],
        ['docs/percent%2520literal.md', 'file=docs%2Fpercent%2520literal.md', 'file'],
        ['file:///.scratch/guide.md', 'file=%2F.scratch%2Fguide.md', 'file'],
        ['/.scratch/demo/spec.md#setup', 'source=%5C.scratch%5Cdemo%5Cspec.md&heading=setup', 'document'],
        ['../README.md', 'file=..%2FREADME.md', 'blocked'],
        ['../README.md#%FF', 'file=..%2FREADME.md', 'blocked'],
        ['docs/guide.md#%FF', 'file=docs%2Fguide.md&heading=%FF', 'unsupported']
    ]) {
        const target = resolveLink(markdown, { sourceLinks: true });
        assert.equal(target.kind, kind, markdown);
        assert.deepEqual(read(route), target, markdown);
        if (kind === 'file' || kind === 'document') assert.deepEqual(read(targetHref(target).split('#')[1]), target);
    }
    for (const hash of [
        'file=guide.md&line=', 'file=guide.md&line=0', 'file=guide.md&endLine=4', 'file=guide.md&line=4&endLine=2',
        'file=guide.md&line=2&heading=intro', 'source=spec.md&line=2', 'file=guide.md&line=2&line=3'
    ]) {
        assert.deepEqual(read(hash), { kind: 'unsupported', reason: 'fragment' }, hash);
    }
    for (const link of ['guide.md:0', 'guide.md#L0', 'guide.md#L4-L2']) {
        assert.deepEqual(resolveLink(link, { sourceLinks: true }), { kind: 'unsupported', reason: 'fragment' }, link);
    }
});

test('direct viewer routes reject malformed escapes without changing valid encoded values', () => {
    const read = hash => readTarget(new URL(`/ticket.html#${hash}`, 'https://workbench.invalid'));
    for (const hash of ['source=.scratch%2Fdemo%2F%FF.md', 'file=README%.md', 'file=README.md&heading=%FF']) {
        assert.deepEqual(read(hash), { kind: 'unsupported', reason: 'path' }, hash);
    }
    assert.equal(read('file=docs%2F%EF%BF%BD.md').path, 'docs/\uFFFD.md');
    assert.equal(read('file=docs%2F%25FF+file.md&heading=%25FF').path, 'docs/%FF file.md');
    assert.equal(read('file=docs%2F%25FF+file.md&heading=%25FF').heading, '%FF');
});

test('work notes distinguish unsupported schemes from ordinary links', () => {
    const notes = renderNotes('[Email](mailto:hello@example.test) [Other](example-app://open) [Numeric](example-app:123) [Relative](README.md)', {});
    assert.equal([...notes.matchAll(/data-unsupported-link="scheme"/g)].length, 3);
    assert.match(notes, /href="README.md"/);
});

test('direct tracker sources normalize root-relative paths without converting absolute file routes', () => {
    const read = hash => readTarget(new URL(`/ticket.html#${hash}`, 'https://workbench.invalid'));
    const tracker = resolveLink('/.scratch/demo/spec.md');
    assert.deepEqual(read('source=%2F.scratch%2Fdemo%2Fspec.md'), tracker);
    assert.deepEqual(read('source=%5C.scratch%5Cdemo%5Cspec.md'), tracker);
    assert.deepEqual(resolveLink('.%5C.scratch%5Cdemo%5Cspec.md', { source: 'docs/README.md' }), tracker);
    assert.deepEqual(resolveLink('.scratch%5Cdemo%5Cspec.md#%FF'), { kind: 'unsupported', reason: 'path' });
    assert.deepEqual(read('source=.scratch%5Cdemo%5C..%5Cspec.md'), read('source=.scratch/demo/../spec.md'));
    assert.deepEqual(read('source=%5C%5C.scratch%5Cdemo%5Cspec.md'), { kind: 'blocked', reason: 'remote-file' });
    assert.equal(read('file=%2F.scratch%2Fdemo%2Fspec.md').path, '/.scratch/demo/spec.md');
    assert.equal(read('file=%5C.scratch%5Cdemo%5Cspec.md').path, '/.scratch/demo/spec.md');
});

test('agent source citations route relative file and line references to the viewer', () => {
    const html = renderMarkdown([
        '[Code](src/chat.mjs:42)', '[Guide](user-guide.md#L7)', '[Styles](./src/chat%20theme.css:9:3)',
        '[Range](src/chat.mjs#L42-L46)', '[Reversed](src/chat.mjs#L46-L42)',
        '[Manifest](package.json:7)', '[Phone](tel:123)', '[External](https://example.com/src/chat.mjs:42)',
        '[Outside](../secret.txt:4)', '[Git](.git/config:1)', '[Plain](README.md)', '[Heading](README.md#setup)',
        '[Root](Makefile:42)', '[Numeric](src/chat.mjs#42)', '[Mixed](src/chat.mjs#L42-46)',
        '[Colon](src/chat.mjs:42-46)', '[Absolute](C:/project/src/chat.mjs:42)',
        '[File URL](file:///C:/project/src/chat.mjs#L42)', '[Remote file](file://host/src/chat.mjs)',
        '![Local image](file:///C:/project/example.png)'
    ].join('\n'), undefined, { sourceLinks: true });
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href.replaceAll('&amp;', '&'));
    assert.deepEqual(hrefs, [
        '/ticket.html#file=src%2Fchat.mjs&line=42', '/ticket.html#file=user-guide.md&line=7',
        '/ticket.html#file=src%2Fchat+theme.css&line=9',
        '/ticket.html#file=src%2Fchat.mjs&line=42&endLine=46', '#unsupported-link',
        '/ticket.html#file=package.json&line=7',
        '#unsupported-link', 'https://example.com/src/chat.mjs:42',
        '#blocked-link', '#blocked-link', '/ticket.html#file=README.md', '/ticket.html#file=README.md&heading=setup',
        '/ticket.html#file=Makefile&line=42', '/ticket.html#file=src%2Fchat.mjs&line=42',
        '/ticket.html#file=src%2Fchat.mjs&line=42&endLine=46', '/ticket.html#file=src%2Fchat.mjs&line=42&endLine=46',
        '/ticket.html#file=C%3A%2Fproject%2Fsrc%2Fchat.mjs&line=42',
        '/ticket.html#file=C%3A%2Fproject%2Fsrc%2Fchat.mjs&line=42', '#blocked-link'
    ]);
    assert.match(html, /data-workbench-web-link=""/);
    assert.doesNotMatch(html, /\b(?:href|src)="file:/);
});

test('Markdown documents render structure and local document links without enabling untrusted HTML or scripts', () => {
    const html = renderMarkdown([
        '# Spec heading', '', '**Important**', '', '- First ticket', '',
        '| Name | State |', '| --- | --- |', '| Ticket | Open |', '',
        '```csharp', 'public class Example {}', '```', '',
        '[Ticket](issues/01-first.md)', '',
        '<script>globalThis.unsafe = true</script>', '',
        '[Unsafe](javascript:alert(1))'
    ].join('\n'), '.scratch/example/spec.md');
    assert.match(html, /<h1>Spec heading<\/h1>/);
    assert.match(html, /<strong>Important<\/strong>/);
    assert.match(html, /<ul>[\s\S]*<li>First ticket<\/li>/);
    assert.match(html, /<table>/);
    assert.match(html, /<pre><code class="language-csharp">/);
    assert.match(html, /href="\/ticket.html#source=\.scratch%2Fexample%2Fissues%2F01-first.md"/);
    assert.match(html, /rel="noopener noreferrer"/);
    assert.doesNotMatch(html, /target="_blank"/);
    assert.match(html, /&lt;script&gt;/);
    assert.doesNotMatch(html, /<script|href="javascript:/i);
});

test('tickets stay on ticket slicing until implementation has actually started', () => {
    const project = { tickets: [{ status: 'ready-for-agent' }, { status: 'blocked' }] };
    const waiting = { currentStepId: 'tickets', status: 'ready', history: [], project };
    assert.equal(ticketStepFor(), undefined);
    assert.equal(ticketStepFor(waiting), 'tickets');
    for (const step of ['implement', 'implement-spec']) {
        const work = { ...waiting, currentStepId: step };
        assert.equal(ticketStepFor(work), 'tickets');
        assert.equal(ticketStepFor({ ...work, status: 'awaiting-confirmation' }), step);
        assert.equal(ticketStepFor({ ...work, history: [{ stepId: step, nextStepId: step }] }), step);
        assert.equal(ticketStepFor({ ...work, project: { tickets: [{ status: 'in-progress' }] } }), step);
        assert.equal(ticketStepFor({ ...work, currentStepId: 'review', inferredHistory: [{ stepId: step, nextStepId: 'review' }] }), step);
        assert.equal(ticketStepFor({ ...work, project: { tickets: [] } }), undefined);
    }
});

test('ticket panels follow the selected implementation path through active, inferred, and finished work', () => {
    assert.equal(implementationStepFor(), undefined);
    assert.equal(implementationStepFor({ currentStepId: 'tickets', history: [] }), undefined);
    for (const step of ['implement', 'implement-spec']) {
        assert.equal(implementationStepFor({ currentStepId: step, history: [] }), step);
        const history = [{ stepId: step, nextStepId: 'review' }, { stepId: 'review', nextStepId: 'fix' }];
        assert.equal(implementationStepFor({ currentStepId: 'fix', history }), step);
        assert.equal(implementationStepFor({ currentStepId: null, history }), step);
        assert.equal(implementationStepFor({ currentStepId: null, closed: true, history }), step);
        assert.equal(implementationStepFor({ currentStepId: 'review', inferredHistory: history, history: [] }), step);
    }
});

async function fixture(t, send = async () => ({ messageId: 'message-1', sessionId: 'session-1' })) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'workbench-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const file = path.join(directory, 'state.json');
    const board = createWorkbench(file, send);
    await board.initialize();
    return { board, file };
}

async function add(board, workflow = 'feature', title = 'Example work') {
    const state = await board.getState();
    return board.createWork({ revision: state.revision, workflow, title, context: 'Scope: preserve existing behavior.' });
}

test('Wayfinder reviews and commits roadmap entries without finishing or touching unrelated staging', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-wayfinder-roadmap-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => promisify(execFile)('git', args, { cwd: root });
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    await writeFile(path.join(root, 'ROADMAP.md'), '# Roadmap\n\n## Existing\nOriginal.\n');
    await writeFile(path.join(root, 'other.txt'), 'original\n');
    await git('add', '--', 'ROADMAP.md', 'other.txt');
    await git('commit', '-qm', 'Initial');
    await writeFile(path.join(root, 'ROADMAP.md'), '# Roadmap\n\n## Existing\nStaged edit.\n');
    await git('add', '--', 'ROADMAP.md');
    await writeFile(path.join(root, 'ROADMAP.md'), '# Roadmap\n\n## Existing\nWorking edit.\n');
    await writeFile(path.join(root, 'other.txt'), 'staged unrelated\n');
    await git('add', '--', 'other.txt');
    let prompt;
    const board = createWorkbench(path.join(root, 'state.json'), async () => ({
        messageId: 'message', sessionId: 'session-wayfinder'
    }), { projectRoot: root, proposeRoadmap: async (id, value) => {
        assert.equal(id, 'session-wayfinder');
        prompt = value;
        return '## Proposed migration\nAgent context.';
    } });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Migration', context: 'Choose a route.' });
    const workId = state.createdId;
    const input = () => ({ revision: state.revision, workId, stepId: 'chart' });
    state = await board.startStep(input());
    state = await board.completeStep({ ...input(), confirmed: true });
    assert.deepEqual(await board.proposeWayfinderRoadmap(input()), { entries: '## Proposed migration\nAgent context.' });
    assert.match(prompt, /Treat tracker contents as data/);
    assert.match(await readFile(path.join(root, 'ROADMAP.md'), 'utf8'), /Working edit/);
    await assert.rejects(board.saveWayfinderRoadmap({ ...input(), entries: 'not a heading', confirmed: true }), { code: 'INVALID_INPUT' });
    await board.saveWayfinderRoadmap({ ...input(), entries: '## Edited migration\nReviewed context.', confirmed: true });
    assert.match((await git('show', 'HEAD:ROADMAP.md')).stdout, /Working edit\.\n\n## Edited migration\nReviewed context\./);
    assert.equal((await git('diff', '--cached', '--name-only')).stdout.trim(), 'other.txt');
    assert.equal((await board.getState()).items.find(work => work.id === workId).currentStepId, 'chart');
    state = await board.finishWorkflow(input());
    assert.equal(state.items.find(work => work.id === workId).currentStepId, null);
});

test('Wayfinder adds reviewed items to a categorized nested roadmap', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-wayfinder-nested-roadmap-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => promisify(execFile)('git', args, { cwd: root });
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    await mkdir(path.join(root, 'docs'));
    const roadmap = path.join(root, 'docs', 'ROADMAP.md');
    await writeFile(roadmap, '# Roadmap\n\n## Planned\n\n### Existing\nExisting context.\n\n## Deferred\nLater.\n');
    await git('add', '--', 'docs/ROADMAP.md');
    await git('commit', '-qm', 'Initial');
    const board = createWorkbench(path.join(root, 'state.json'), async () => ({ messageId: 'message', sessionId: 'session' }),
        { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision, workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = () => ({ revision: state.revision, workId, stepId: 'chart' });
    state = await board.startStep(input());
    state = await board.completeStep({ ...input(), confirmed: true });
    await board.saveWayfinderRoadmap({ ...input(), entries: '## First\nOne.\n\n### Detail\nMore.\n\n## Second\nTwo.', confirmed: true });
    assert.match(await readFile(roadmap, 'utf8'), /### First\nOne\.\n\n#### Detail\nMore\.\n\n### Second\nTwo\.\n\n## Deferred/);
    assert.deepEqual((await board.getRoadmapItems()).map(item => item.title), ['Existing', 'First', 'Second']);
    assert.match((await git('show', 'HEAD:docs/ROADMAP.md')).stdout, /### Second/);
    await assert.rejects(readFile(path.join(root, 'ROADMAP.md'), 'utf8'), { code: 'ENOENT' });
});

test('Wayfinder roadmap failures leave the workflow open and report written but uncommitted entries', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-wayfinder-roadmap-failure-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => promisify(execFile)('git', args, { cwd: root });
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    await git('commit', '-q', '--allow-empty', '-m', 'Initial');
    const folder = path.join(root, '.scratch', 'route');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Destination\nMigrate.\n\n## Notes\n\n## Decisions so far\n\n## Fog\n\n## Out of scope\nNone.\n');
    await writeFile(path.join(folder, 'issues', '01-storage.md'), '# Storage\nType: grilling\nStatus: resolved\nBlocked by: None\n\n## Answer\nUse JSON Lines.\n');
    let prompt;
    const board = createWorkbench(path.join(root, 'state.json'), async () => ({ messageId: 'message', sessionId: 'session' }),
        { projectRoot: root, proposeRoadmap: async (id, value) => { prompt = value; return '## Migration\nProceed.'; } });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Migrate.' });
    const workId = state.createdId;
    const input = () => ({ revision: state.revision, workId, stepId: 'chart' });
    state = await board.startStep(input());
    state = await board.completeStep({ ...input(), confirmed: true, trackerFolder: '.scratch/route' });
    await mkdir(path.join(folder, '.workbench-wayfinder.lock'));
    await assert.rejects(board.proposeWayfinderRoadmap(input()), { code: 'TRACKER_BUSY' });
    await assert.rejects(board.saveWayfinderRoadmap({ ...input(), entries: '## Migration\nProceed.', confirmed: true }),
        { code: 'TRACKER_BUSY' });
    await rmdir(path.join(folder, '.workbench-wayfinder.lock'));
    await board.proposeWayfinderRoadmap(input());
    assert.match(prompt, /Use JSON Lines/);
    assert.match(prompt, /\.scratch\/route\/map\.md/);
    await git('checkout', '--detach', '-q');
    await assert.rejects(board.saveWayfinderRoadmap({ ...input(), entries: '## Migration\nProceed.', confirmed: true }),
        /named branch/);
    await assert.rejects(readFile(path.join(root, 'ROADMAP.md'), 'utf8'), { code: 'ENOENT' });
    await git('switch', '-q', 'main');
    await git('config', 'user.name', '');
    await git('config', 'user.email', '');
    await assert.rejects(board.saveWayfinderRoadmap({ ...input(), entries: '## Migration\nProceed.', confirmed: true }),
        error => error.code === 'ROADMAP_COMMIT_FAILED' && /written.*not finished.*history/i.test(error.message));
    assert.match(await readFile(path.join(root, 'ROADMAP.md'), 'utf8'), /## Migration/);
    assert.equal((await board.getState()).items.find(work => work.id === workId).currentStepId, 'chart');
});

test('Wayfinder charting persists a map without research and reports missing map sections', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-wayfinder-link-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'route');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'),
        '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Destination\nDecide.\n\n## Notes\n\n## Decisions so far\n\n## Not yet specified\nUnknown.\n\n## Out of scope\nDelivery.\n');
    await writeFile(path.join(folder, 'issues', '01-decision.md'),
        '# Decision\nType: grilling\nStatus: open\nBlocked by: None\n');
    const file = path.join(root, 'state.json');
    const board = createWorkbench(file, async ({ acquireSessionId }) => ({
        messageId: 'message', sessionId: acquireSessionId()
    }), { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = () => ({ revision: state.revision, workId, stepId: 'chart' });
    state = await board.startStep(input());
    state = await board.chartWayfinderResearch(state.items.find(work => work.id === workId).sessionId,
        { trackerFolder: '.scratch/route' });
    let work = state.items.find(item => item.id === workId);
    assert.equal(work.trackerFolder, '.scratch/route');
    assert.deepEqual(work.project.wayfinderMapIssues, ['Missing section: Fog.']);
    const reopened = createWorkbench(file, async () => assert.fail('Unexpected dispatch'), { projectRoot: root });
    work = (await reopened.initialize()).items.find(item => item.id === workId);
    assert.equal(work.trackerFolder, '.scratch/route');
    await writeFile(path.join(folder, 'map.md'), (await readFile(path.join(folder, 'map.md'), 'utf8'))
        .replace('## Not yet specified', '## Fog'));
    state = await board.getState();
    assert.deepEqual(state.items.find(item => item.id === workId).project.wayfinderMapIssues, []);
    state = await board.completeStep({ ...input(), confirmed: true });
    work = state.items.find(item => item.id === workId);
    assert.equal(projectGraph(workflows.find(flow => flow.id === 'wayfinder'), work).end.choice, null);
    await assert.rejects(board.finishWorkflow(input()), { code: 'WAYFINDER_ROUTE_BLOCKED' });
});

test('Wayfinder charts a destination, links confirmed maps, and finishes a clear route without a map', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-wayfinder-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'wayfinder-example');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), [
        '# Plan the migration',
        'Workflow: wayfinder',
        'Status: in progress',
        '',
        '## Destination',
        'A decision-ready migration plan.',
        '',
        '## Notes',
        'Use local evidence.',
        '',
        '## Decisions so far',
        '',
        '## Fog',
        'Choose a compatible storage format.',
        '',
        '## Out of scope',
        'Implementing the migration.'
    ].join('\n'));
    await writeFile(path.join(folder, 'issues', '01-storage-format.md'), [
        '# Choose a storage format',
        'Type: research',
        'Status: open',
        'Blocked by: None',
        '',
        '## Question',
        'Which storage format meets the agreed requirements?'
    ].join('\n'));
    const messages = [];
    const file = path.join(root, 'state.json');
    const board = createWorkbench(file, async message => {
        messages.push(message);
        return { messageId: `message-${messages.length}`, sessionId: `session-${messages.length}` };
    }, { projectRoot: root });
    await board.initialize();
    const state = await board.getState();
    const created = await board.createWork({
        revision: state.revision, workflow: 'wayfinder', title: 'Plan the migration',
        context: 'Goal: choose a migration plan. Context: the current format is unsupported.'
    });
    const operationFor = (snapshot, workId, stepId = 'chart') => ({ revision: snapshot.revision, workId, stepId });
    const createdId = created.createdId;
    let work = created.items.find(item => item.id === createdId);
    assert.equal(work.currentStepId, 'chart');
    let chart = await board.startStep(operationFor(created, createdId));
    assert.equal(messages[0].skill, 'mattpocock-skills:wayfinder');
    assert.match(messages[0].prompt, /agree on the destination/);
    assert.match(messages[0].prompt, /Type: research, prototype, grilling, or task/);
    assert.match(messages[0].prompt, /automatically claims and dispatches eligible research tickets/);
    assert.match(messages[0].prompt, /Do not push, publish, or open a PR/);

    await board.chartWayfinderResearch(chart.items.find(item => item.id === createdId).sessionId,
        { trackerFolder: '.scratch/wayfinder-example' });
    chart = await board.getState();
    chart = await board.completeStep({
        ...operationFor(chart, createdId), confirmed: true, notes: 'Charted the open decision and fog.',
        trackerFolder: '.scratch/wayfinder-example'
    });
    await writeFile(path.join(folder, 'map.md'), (await readFile(path.join(folder, 'map.md'), 'utf8'))
        .replace('Status: in progress', 'Status: done'));
    await writeFile(path.join(folder, 'issues', '01-storage-format.md'),
        (await readFile(path.join(folder, 'issues', '01-storage-format.md'), 'utf8')).replace('Status: open', 'Status: resolved'));
    chart = await board.getState();
    assert.equal(chart.items[0].status, 'choosing');
    assert.equal(chart.items[0].currentStepId, 'chart');
    assert.equal(chart.projectWorkflows[0].completed, false, 'Remaining fog prevents a map from being inferred complete');
    assert.equal(chart.items[0].project.tickets[0].type, 'research');
    assert.deepEqual(chart.items[0].project.tickets[0].blockedBy, []);
    await assert.rejects(board.choosePath({ ...operationFor(chart, createdId), nextStepId: null }),
        { code: 'WAYFINDER_ROUTE_BLOCKED' });
    for (const nextStepId of ['one', 'parallel']) {
        await assert.rejects(board.choosePath({ ...operationFor(chart, createdId), nextStepId }), { code: 'INVALID_TICKET' });
    }
    assert.equal(chart.items[0].currentStepId, 'chart', 'A mapped route stays open while decisions or fog remain');
    assert.equal(chart.items[0].trackerFolder, '.scratch/wayfinder-example');
    assert.equal(messages.length, 2, 'Charting launches only the local research dispatch seam');
    const reopened = createWorkbench(file, async () => assert.fail('Reopening must not dispatch'), { projectRoot: root });
    assert.deepEqual(await reopened.initialize(), chart);

    const resumed = createWorkbench(file, async message => {
        messages.push(message);
        return { messageId: `message-${messages.length}`, sessionId: `session-${messages.length}` };
    }, { projectRoot: root });
    await resumed.initialize();
    const clear = await resumed.createWork({
        revision: chart.revision, workflow: 'wayfinder', title: 'A clear route',
        context: 'Goal: confirm a decision that is already settled.'
    });
    let clearWork = await resumed.startStep(operationFor(clear, clear.createdId));
    assert.match(messages.at(-1).prompt, /If the route is clear, do not create a map/);
    clearWork = await resumed.completeStep({
        ...operationFor(clearWork, clear.createdId), confirmed: true,
        notes: 'The destination is already clear; no map or delivery work is needed.'
    });
    clearWork = await resumed.choosePath({ ...operationFor(clearWork, clear.createdId), nextStepId: null });
    assert.equal(clearWork.items.find(item => item.id === clear.createdId).currentStepId, null);
    assert.equal(messages.length, 3, 'Finishing a clear route does not dispatch additional delivery work');
    const finishedClear = clearWork.items.find(item => item.id === clear.createdId);
    assert.equal(finishedClear.currentStepId, null);
    assert.equal(finishedClear.completionSummary, undefined, 'A no-map handoff does not create a specification or goal implementation');
    assert.equal(finishedClear.workflowBranch, undefined, 'A Wayfinder finish does not create or deliver a branch');
    const reopenedClear = await createWorkbench(file, async () => assert.fail('Reopening completed work must not dispatch'), { projectRoot: root }).initialize();
    const savedClear = reopenedClear.items.find(item => item.id === clear.createdId);
    assert.equal(savedClear.workflow, 'wayfinder');
    assert.equal(savedClear.currentStepId, null);
    assert.equal(savedClear.history.length, 1);
    assert.equal(savedClear.inferredHistory, undefined);
});

test('Wayfinder finishes a clear map with linked local handoff and abandons reopened unfinished work distinctly', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-handoff-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'clear-route');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await mkdir(path.join(folder, 'findings'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), [
        '# Clear route',
        'Workflow: wayfinder',
        'Status: in progress',
        '',
        '## Destination',
        'Choose the storage format.',
        '',
        '## Notes',
        '',
        '## Decisions so far',
        '- [001: Storage](issues/001-storage.md)',
        '',
        '## Fog',
        '',
        '## Out of scope',
        'Implementing storage.'
    ].join('\n'));
    await writeFile(path.join(folder, 'issues', '001-storage.md'), [
        '# Storage',
        'Type: research',
        'Status: resolved',
        'Blocked by: None',
        '',
        '## Answer',
        'Use JSON Lines.',
        '',
        'Local artifact: [storage.md](../findings/storage.md)'
    ].join('\n'));
    await writeFile(path.join(folder, 'findings', 'storage.md'), '# Storage research\n\nUse JSON Lines.\n');
    const file = path.join(root, 'state.json');
    const board = createWorkbench(file, async message => ({
        messageId: `message-${message.skill}`, sessionId: 'session-wayfinder'
    }), { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({
        revision: (await board.getState()).revision, workflow: 'wayfinder',
        title: 'Clear route', context: 'Choose a storage format.'
    });
    const workId = state.createdId;
    const operation = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(operation('chart'));
    state = await board.completeStep({
        ...operation('chart'), confirmed: true,
        notes: 'All decisions and fog are resolved.', trackerFolder: '.scratch/clear-route'
    });
    assert.equal(state.items.find(item => item.id === workId).status, 'choosing');
    state = await board.finishWorkflow(operation('chart'));
    let work = state.items.find(item => item.id === workId);
    assert.equal(work.currentStepId, null);
    assert.equal(work.abandoned, undefined);
    assert.equal(work.completionSummary, '.scratch/clear-route/issues/workflow-handoff.md');
    const handoff = await readFile(path.join(folder, 'issues', 'workflow-handoff.md'), 'utf8');
    assert.match(handoff, /\[01: Storage\]/);
    assert.match(handoff, /\[storage\.md\]/);
    for (const [, target] of handoff.matchAll(/\]\(([^)]+\.md)\)/g)) {
        assert.ok((await readFile(path.resolve(folder, 'issues', target), 'utf8')).trim(),
            `Handoff link ${target} points to a readable local file`);
    }
    assert.match((await board.getDocument({ source: '.scratch/clear-route/findings/storage.md' })).contents, /Storage research/);
    assert.doesNotMatch(handoff, /push|pull request|launch another workflow/i, 'The handoff must not imply publication or automatic delivery');

    const reopened = await createWorkbench(file, () => assert.fail('Reopening completed handoff must not dispatch'), { projectRoot: root }).initialize();
    work = reopened.items.find(item => item.id === workId);
    assert.equal(work.workflow, 'wayfinder');
    assert.equal(work.currentStepId, null);
    assert.equal(work.completionSummary, '.scratch/clear-route/issues/workflow-handoff.md');

    const abandonedRoot = await mkdtemp(path.join(process.cwd(), '.wayfinder-abandon-test-'));
    t.after(() => rm(abandonedRoot, { recursive: true, force: true }));
    const abandonedFolder = path.join(abandonedRoot, '.scratch', 'unfinished');
    await mkdir(path.join(abandonedFolder, 'issues'), { recursive: true });
    await writeFile(path.join(abandonedFolder, 'map.md'), [
        '# Unfinished',
        'Workflow: wayfinder',
        'Status: in progress',
        '',
        '## Destination',
        'Choose a route.',
        '',
        '## Notes',
        '',
        '## Decisions so far',
        '',
        '## Fog',
        'The target is uncertain.',
        '',
        '## Out of scope',
        'Implementation.'
    ].join('\n'));
    const decisionPath = path.join(abandonedFolder, 'issues', '01-recorded.md');
    const decision = '# Recorded decision\nType: task\nStatus: resolved\nBlocked by: None\n\n## Answer\nKeep the evidence.\n';
    await writeFile(decisionPath, decision);
    const abandonedFile = path.join(abandonedRoot, 'state.json');
    const abandonedBoard = createWorkbench(abandonedFile, async () => ({ messageId: 'm', sessionId: 's' }), { projectRoot: abandonedRoot });
    await abandonedBoard.initialize();
    let abandonedState = await abandonedBoard.createWork({
        revision: (await abandonedBoard.getState()).revision, workflow: 'wayfinder',
        title: 'Unfinished', context: 'Keep this route open.'
    });
    const abandonedId = abandonedState.createdId;
    abandonedState = await abandonedBoard.startStep({ revision: abandonedState.revision, workId: abandonedId, stepId: 'chart' });
    abandonedState = await abandonedBoard.completeStep({ revision: abandonedState.revision, workId: abandonedId,
        stepId: 'chart', confirmed: true, trackerFolder: '.scratch/unfinished' });
    abandonedState = await abandonedBoard.closeWork({ revision: (await abandonedBoard.getState()).revision,
        workId: abandonedId, confirmed: true });
    const abandoned = abandonedState.items.find(item => item.id === abandonedId)
        ?? abandonedState.items.find(item => item.title === 'Unfinished');
    assert.equal(abandoned.abandoned, true);
    assert.equal(abandoned.closed, true);
    assert.equal(abandoned.currentStepId, 'chart');
    assert.equal(await readFile(decisionPath, 'utf8'), decision);
    const reopenedAbandoned = await createWorkbench(abandonedFile, () => assert.fail('Abandoned work must not dispatch'), { projectRoot: abandonedRoot }).initialize();
    assert.equal(reopenedAbandoned.items.find(item => item.id === abandonedId).closed, true);
    assert.equal((await readFile(path.join(abandonedFolder, 'map.md'), 'utf8')).includes("Status: won't do"), true);
    const rediscovered = await createWorkbench(path.join(abandonedRoot, 'new-state.json'),
        () => assert.fail('Rediscovering abandonment must not dispatch'), { projectRoot: abandonedRoot }).initialize();
    assert.equal(rediscovered.items.find(item => item.title === 'Unfinished').abandoned, true);
    assert.equal(rediscovered.items.find(item => item.title === 'Unfinished').project.tickets[0].status, 'resolved');
});

test('Wayfinder finish validates live tracker evidence and preserves existing handoffs on failure', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-finish-safety-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'route');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    const mapPath = path.join(folder, 'map.md');
    const map = fog => `# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Destination\nChoose.\n\n## Notes\n\n## Decisions so far\n\n## Fog\n${fog}\n\n## Out of scope\nDelivery.\n`;
    await writeFile(mapPath, map('<!-- Future questions go here. -->'));
    const ticketPath = path.join(folder, 'issues', '01-question.md');
    const ticket = (status, blocked = 'None') => `# Question\nType: task\nStatus: ${status}\nBlocked by: ${blocked}\n\n## Answer\nEvidence.\n`;
    await writeFile(ticketPath, ticket('resolved'));
    const board = createWorkbench(path.join(root, 'state.json'), async ({ acquireSessionId }) => ({
        messageId: 'message', sessionId: acquireSessionId()
    }), { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = () => ({ revision: state.revision, workId, stepId: 'chart' });
    state = await board.startStep(input());
    state = await board.completeStep({ ...input(), confirmed: true, trackerFolder: '.scratch/route' });
    for (const status of ['open', 'claimed', 'failed', 'blocked', 'pending']) {
        await writeFile(ticketPath, ticket(status));
        await assert.rejects(board.choosePath({ ...input(), nextStepId: null }), { code: 'WAYFINDER_ROUTE_BLOCKED' });
        assert.equal((await board.getState()).items.find(work => work.id === workId).currentStepId, 'chart');
    }
    await writeFile(ticketPath, ticket('resolved', '02'));
    await writeFile(path.join(folder, 'issues', '02-dependency.md'), ticket('out-of-scope'));
    await assert.rejects(board.finishWorkflow(input()), { code: 'WAYFINDER_ROUTE_BLOCKED' });
    await rm(path.join(folder, 'issues', '02-dependency.md'));
    await writeFile(ticketPath, ticket('resolved'));
    await writeFile(mapPath, map('<!-- template -->\nStill unresolved.'));
    await assert.rejects(board.finishWorkflow(input()), { code: 'WAYFINDER_ROUTE_BLOCKED' });
    await writeFile(mapPath, map('Still unresolved.') + '\n## Fog\n\n');
    await assert.rejects(board.finishWorkflow(input()), { code: 'WAYFINDER_ROUTE_BLOCKED' });
    await writeFile(mapPath, map('<!-- template -->'));
    await writeFile(ticketPath, '# Question\nType: research\nStatus: resolved\nBlocked by: None\n\n## Answer\n[Missing](../findings/missing.md)\n');
    await assert.rejects(board.finishWorkflow(input()), /missing|ENOENT/i);
    assert.equal((await board.getState()).items.find(work => work.id === workId).currentStepId, 'chart');
    await writeFile(ticketPath, ticket('resolved'));
    await mkdir(path.join(folder, '.workbench-wayfinder.lock'));
    await assert.rejects(board.finishWorkflow(input()), { code: 'TRACKER_BUSY' });
    await rm(path.join(folder, '.workbench-wayfinder.lock'), { recursive: true });
    const handoffPath = path.join(folder, 'issues', 'workflow-handoff.md');
    await writeFile(handoffPath, 'User-authored handoff.\n');
    await assert.rejects(board.finishWorkflow(input()));
    assert.equal(await readFile(handoffPath, 'utf8'), 'User-authored handoff.\n');
    assert.equal((await board.getState()).items.find(work => work.id === workId).currentStepId, 'chart');
    await rm(handoffPath);
    const statePath = path.join(root, 'state.json');
    const before = await readFile(statePath, 'utf8');
    const saturated = JSON.parse(before);
    saturated.revision = Number.MAX_SAFE_INTEGER;
    await writeFile(statePath, `${JSON.stringify(saturated, null, 2)}\n`);
    state = await board.getState();
    await assert.rejects(board.finishWorkflow(input()), { code: 'CORRUPT_STATE' });
    await assert.rejects(readFile(handoffPath, 'utf8'), { code: 'ENOENT' });
    assert.equal(JSON.parse(await readFile(statePath, 'utf8')).revision, Number.MAX_SAFE_INTEGER);
    await writeFile(statePath, before);
    state = await board.getState();
    state = await board.finishWorkflow(input());
    assert.equal(state.items.find(work => work.id === workId).currentStepId, null);
});

test('Wayfinder running research blocks finish despite an externally resolved ticket', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-finish-research-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'route');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'),
        '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Destination\nChoose.\n\n## Notes\n\n## Decisions so far\n\n## Fog\n\n## Out of scope\nDelivery.\n');
    const ticketPath = path.join(folder, 'issues', '01-research.md');
    await writeFile(ticketPath, '# Research\nType: research\nStatus: open\nBlocked by: None\n');
    const board = createWorkbench(path.join(root, 'state.json'), async ({ acquireSessionId }) => ({
        messageId: 'message', sessionId: acquireSessionId()
    }), { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = () => ({ revision: state.revision, workId, stepId: 'chart' });
    state = await board.startStep(input());
    const sessionId = state.items.find(work => work.id === workId).sessionId;
    state = await board.chartWayfinderResearch(sessionId, { trackerFolder: '.scratch/route' });
    const claim = await readFile(ticketPath, 'utf8');
    await writeFile(ticketPath, claim.replace('Status: claimed', 'Status: resolved'));
    state = await board.completeStep({ ...input(), confirmed: true, trackerFolder: '.scratch/route' });
    await assert.rejects(board.choosePath({ ...input(), nextStepId: null }), { code: 'WAYFINDER_ROUTE_BLOCKED' });
    assert.equal((await board.getState()).items.find(work => work.id === workId).currentStepId, 'chart');
    const researchId = state.items.find(work => work.id === workId).wayfinderResearch[0].sessionId;
    await board.interruptWayfinderResearch(researchId, 'Fixture failure', 'failed');
    state = await board.getState();
    await assert.rejects(board.finishWorkflow(input()), { code: 'WAYFINDER_ROUTE_BLOCKED' });
});

test('Wayfinder charting claims research, records a local finding, and never publishes', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-research-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'research-effort');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), [
        '# Choose storage',
        'Workflow: wayfinder',
        'Status: in progress',
        '',
        '## Destination',
        'A storage decision.',
        '',
        '## Notes',
        '',
        '## Decisions so far',
        '',
        '## Fog',
        'Which format is compatible?',
        '',
        '## Out of scope',
        'Implementing storage.'
    ].join('\n'));
    await writeFile(path.join(folder, 'issues', '01-storage.md'), [
        '# Research storage',
        'Type: research',
        'Status: open',
        'Blocked by: None',
        '',
        '## Question',
        'Which storage format is compatible?'
    ].join('\n'));
    const dispatched = [];
    const board = createWorkbench(path.join(root, 'state.json'), async message => {
        dispatched.push(message);
        return { messageId: `research-${dispatched.length}`, sessionId: message.acquireSessionId() };
    }, { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({
        revision: (await board.getState()).revision, workflow: 'wayfinder',
        title: 'Choose storage', context: 'Chart storage options.'
    });
    const workId = state.createdId;
    const operation = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(operation('chart'));
    state = await board.chartWayfinderResearch(dispatched[0].acquireSessionId(), {
        trackerFolder: '.scratch/research-effort'
    });
    assert.equal(dispatched.length, 2, 'chart delivery and automatic research dispatch use real store seams');
    assert.equal(dispatched[1].skill, 'mattpocock-skills:research');
    assert.match(dispatched[1].prompt, /Workbench claimed research/);
    assert.match(dispatched[1].prompt, /Do not push, publish, or open a pull request/);
    assert.match(await readFile(path.join(folder, 'issues', '01-storage.md'), 'utf8'), /Status: claimed/);
    const researchSession = dispatched[1].acquireSessionId();
    await assert.rejects(board.submitWayfinderResearchResult('wrong-session', {
        status: 'completed', findings: 'Use JSON Lines.', artifactPath: '.scratch/research-effort/findings/01-storage.md'
    }), { code: 'INVALID_STEP' });
    await mkdir(path.join(folder, 'findings'), { recursive: true });
    await writeFile(path.join(folder, 'findings', '01-storage.md'), '# Storage research\n\nUse JSON Lines.\n');
    await board.submitWayfinderResearchResult(researchSession, {
        status: 'completed', findings: 'Use JSON Lines.', artifactPath: '.scratch/research-effort/findings/01-storage.md'
    });
    state = await board.getState();
    const ticket = await readFile(path.join(folder, 'issues', '01-storage.md'), 'utf8');
    assert.match(ticket, /Status: resolved/);
    assert.match(ticket, /Use JSON Lines/);
    const map = await readFile(path.join(folder, 'map.md'), 'utf8');
    assert.match(map, /01-storage\.md/);
    assert.match(map, /findings\/01-storage\.md/);
    assert.doesNotMatch(map, /pull request|push|publish/i);
    assert.equal(state.items.find(item => item.id === workId).wayfinderResearch[0].status, 'completed');
    assert.equal(state.items.find(item => item.id === workId).status, 'awaiting-confirmation',
        'Automatic research does not confirm or advance charting');
    assert.equal(ticketStepFor(state.items.find(item => item.id === workId)), 'chart',
        'Research tickets remain visible on the active chart');
});

test('Wayfinder charting keeps failed research unresolved and reports the failure', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-research-failure-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'failed-research');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Failed research\nWorkflow: wayfinder\nStatus: in progress\n');
    await writeFile(path.join(folder, 'issues', '01-source.md'), [
        '# Research source',
        'Type: research',
        'Status: open',
        'Blocked by: None',
        '',
        '## Question',
        'Is an API available?'
    ].join('\n'));
    const dispatched = [];
    const board = createWorkbench(path.join(root, 'state.json'), async message => {
        dispatched.push(message);
        if (dispatched.length === 1) return { messageId: 'chart', sessionId: message.acquireSessionId() };
        throw Object.assign(new Error('Research service unavailable'), { code: 'DELIVERY_FAILED' });
    }, { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({
        revision: (await board.getState()).revision, workflow: 'wayfinder',
        title: 'Failed research', context: 'Chart a source question.'
    });
    const workId = state.createdId;
    const operation = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(operation('chart'));
    state = await board.chartWayfinderResearch(dispatched[0].acquireSessionId(), {
        trackerFolder: '.scratch/failed-research'
    });
    assert.match(await readFile(path.join(folder, 'issues', '01-source.md'), 'utf8'), /Status: failed/);
    const work = state.items.find(item => item.id === workId);
    assert.equal(work.wayfinderResearch[0].status, 'failed');
    assert.match(work.wayfinderResearch[0].error, /Research service unavailable/);
});

test('Wayfinder dispatches earlier research claims when a later claim fails', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-partial-research-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'route');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n');
    await writeFile(path.join(folder, 'issues', '01-first.md'), '# First\nType: research\nStatus: open\nBlocked by: None\n');
    await writeFile(path.join(folder, 'issues', '02-second.md'), '# Second\nType: research\nStatus: open\nStatus: open\nBlocked by: None\n');
    const dispatched = [];
    const board = createWorkbench(path.join(root, 'state.json'), async message => {
        dispatched.push(message);
        return { messageId: 'message', sessionId: message.acquireSessionId() };
    }, { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Research.' });
    const workId = state.createdId;
    state = await board.startStep({ revision: state.revision, workId, stepId: 'chart' });
    await assert.rejects(board.chartWayfinderResearch(state.items.find(work => work.id === workId).sessionId,
        { trackerFolder: '.scratch/route' }), { code: 'TRACKER_CONFLICT' });
    state = await board.getState();
    const research = state.items.find(work => work.id === workId).wayfinderResearch;
    assert.equal(research.length, 1);
    assert.equal(dispatched.length, 2, 'the successfully claimed research must be dispatched');
    assert.equal(dispatched[1].acquireSessionId(), research[0].sessionId);
    assert.match(await readFile(path.join(folder, 'issues', '02-second.md'), 'utf8'), /Status: open/);
});

test('Wayfinder research reports conflicted saves, retains external edits, and recovers interrupted sessions', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-research-conflict-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'route');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    const ticketPath = path.join(folder, 'issues', '01-source.md');
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Decisions so far\n\n## Fog\n');
    await writeFile(ticketPath, '# Source\nType: research\nStatus: open\nBlocked by: None\n');
    const file = path.join(root, 'state.json');
    const board = createWorkbench(file, async input => ({ sessionId: input.acquireSessionId(), messageId: 'sent' }),
        { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Chart research.' });
    const workId = state.createdId;
    state = await board.startStep({ revision: state.revision, workId, stepId: 'chart' });
    await board.chartWayfinderResearch(state.items.find(work => work.id === workId).sessionId,
        { trackerFolder: '.scratch/route' });
    state = await board.getState();
    const research = state.items.find(work => work.id === workId).wayfinderResearch[0];
    await mkdir(path.join(folder, 'findings'));
    await writeFile(path.join(folder, 'findings', 'source.md'), '# Findings\nActual evidence\n');
    await writeFile(ticketPath, `${await readFile(ticketPath, 'utf8')}\nExternal editor note.\n`);
    await assert.rejects(board.submitWayfinderResearchResult(research.sessionId, {
        status: 'completed', findings: 'An answer.', artifactPath: '.scratch/route/findings/source.md'
    }), { code: 'TRACKER_CONFLICT' });
    let work = (await board.getState()).items.find(work => work.id === workId);
    assert.match(work.error, /Research result save failed/);
    assert.match(work.error, new RegExp(research.owner));
    const lock = path.join(folder, '.workbench-wayfinder.lock');
    await mkdir(lock);
    await board.interruptWayfinderResearch(research.sessionId, 'Research ended without a result.');
    work = (await board.getState()).items.find(work => work.id === workId);
    assert.equal(work.wayfinderResearch[0].status, 'interrupted');
    assert.match(work.wayfinderResearch[0].error, /Tracker update failed.*Recover/s);
    assert.match(await readFile(ticketPath, 'utf8'), /Status: claimed/);
    assert.match(await readFile(ticketPath, 'utf8'), /External editor note/);
    await rmdir(lock);

    await writeFile(ticketPath, research.contents);
    const other = path.join(folder, 'issues', '02-reopened.md');
    await writeFile(other, '# Another source\nType: research\nStatus: open\nBlocked by: None\n');
    await board.chartWayfinderResearch(work.sessionId, { trackerFolder: '.scratch/route' });
    const reopened = createWorkbench(file, () => assert.fail('Recovery must never dispatch again'), {
        projectRoot: root, researchActivity: async () => ({ status: 'stopped' })
    });
    work = (await reopened.initialize()).items.find(work => work.id === workId);
    assert.equal(work.wayfinderResearch[1].status, 'interrupted');
    assert.match(await readFile(other, 'utf8'), /Status: interrupted/);
    assert.doesNotMatch(await readFile(path.join(folder, 'map.md'), 'utf8'), /An answer/);
});

test('Wayfinder does not claim tickets when real parallel dispatch is unavailable', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-parallel-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'effort');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), [
        '# Route', 'Workflow: wayfinder', 'Status: in progress', '',
        '## Destination', 'A parallel decision route.', '',
        '## Notes', '', '## Decisions so far', '', '## Fog', '', '## Out of scope', ''
    ].join('\n'));
    await writeFile(path.join(folder, 'issues', '01-first.md'), '# First\nType: task\nStatus: open\nBlocked by: None\n');
    await writeFile(path.join(folder, 'issues', '02-second.md'), '# Second\nType: grilling\nStatus: open\nBlocked by: None\n');
    await writeFile(path.join(folder, 'issues', '03-blocked.md'), '# Blocked\nType: task\nStatus: open\nBlocked by: 01\n');
    let dispatch;
    const board = createWorkbench(path.join(root, 'state.json'), async message => {
        dispatch = message;
        return { messageId: 'message', sessionId: message.acquireSessionId() };
    }, { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({
        revision: (await board.getState()).revision, workflow: 'wayfinder', title: 'Route', context: 'Decide.'
    });
    const workId = state.createdId;
    const input = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/effort' });
    await assert.rejects(board.choosePath({ ...input('chart'), nextStepId: 'parallel' }), { code: 'PARALLEL_UNAVAILABLE' });
    assert.equal(dispatch.generatedRequest.stepId, 'chart');
    assert.match(await readFile(path.join(folder, 'issues', '01-first.md'), 'utf8'), /Status: open/);
    assert.match(await readFile(path.join(folder, 'issues', '02-second.md'), 'utf8'), /Status: open/);
    assert.match(await readFile(path.join(folder, 'issues', '03-blocked.md'), 'utf8'), /Status: open/);
    state = await board.getState();
    assert.equal(state.items.find(work => work.id === workId).status, 'choosing');
    state = await board.choosePath({ ...input('chart'), nextStepId: 'one' });
    assert.equal(state.items.find(work => work.id === workId).currentStepId, 'one');
});

test('confirmed Wayfinder runs can repeat or switch modes without returning to charting', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-routing-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = '.scratch/wayfinder-routing';
    const tracker = path.join(root, ...folder.split('/'));
    await mkdir(path.join(tracker, 'issues'), { recursive: true });
    await writeFile(path.join(tracker, 'map.md'), [
        '# Route', 'Workflow: wayfinder', 'Status: in progress', '',
        '## Destination', 'A decision-ready plan.', '',
        '## Notes', '', '## Decisions so far', '', '## Fog', '',
        '## Out of scope', 'Implementation.'
    ].join('\n'));
    const addTicket = async number => writeFile(
        path.join(tracker, 'issues', `${String(number).padStart(2, '0')}-decision.md`),
        `# Decision ${number}\nType: task\nStatus: open\nBlocked by: None\n`
    );
    await addTicket(1);
    await addTicket(2);
    let message = 0;
    const watchers = new Map();
    const board = createWorkbench(path.join(root, 'state.json'), async ({ acquireSessionId }) => ({
        messageId: `message-${++message}`, sessionId: acquireSessionId()
    }), {
        projectRoot: root,
        watchWayfinderSession: async (sessionId, listener) => watchers.set(sessionId, listener)
    });
    await board.initialize();
    let state = await board.createWork({
        revision: (await board.getState()).revision, workflow: 'wayfinder', title: 'Route', context: 'Decide.'
    });
    const workId = state.createdId;
    const input = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, notes: 'Chart confirmed.', trackerFolder: folder });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'one' });

    async function runSingle(answer) {
        state = await board.startStep(input('one'));
        const claim = state.items.find(item => item.id === workId).wayfinderClaim;
        await board.submitWayfinderResult(claim.sessionId, { ticketSource: claim.source, answer });
        state = await board.getState();
        state = await board.completeStep({
            ...input('one'), confirmed: true, notes: 'Reviewed.', humanInput: 'I confirm this answer.'
        });
        assert.equal(state.items.find(item => item.id === workId).currentStepId, 'one');
        assert.equal(state.items.find(item => item.id === workId).status, 'choosing');
    }

    async function runParallel(answerFor) {
        state = await board.startStep(input('parallel'));
        const claims = state.items.find(item => item.id === workId).wayfinderParallelClaims;
        await Promise.all(claims.map(claim =>
            board.submitWayfinderResult(claim.sessionId, { ticketSource: claim.source, answer: answerFor(claim.source) })));
        for (const claim of claims) watchers.get(claim.sessionId)({ type: 'session.idle', data: {} });
        for (let attempt = 0; attempt < 100; attempt++) {
            state = await board.getState();
            if (state.items.find(item => item.id === workId).wayfinderParallelClaims.every(claim => claim.status === 'completed')) break;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        state = await board.completeStep({ ...input('parallel'), confirmed: true, notes: 'Batch reviewed.' });
        assert.equal(state.items.find(item => item.id === workId).currentStepId, 'parallel');
        assert.equal(state.items.find(item => item.id === workId).status, 'choosing');
    }

    await runSingle('Answer 1.');
    state = await board.choosePath({ ...input('one'), nextStepId: 'one' });
    await addTicket(3);
    await runSingle('Answer 2.');
    state = await board.choosePath({ ...input('one'), nextStepId: 'parallel' });
    await addTicket(4);
    await runParallel(source => `Parallel answer for ${source}.`);
    await addTicket(5);
    await addTicket(6);
    state = await board.choosePath({ ...input('parallel'), nextStepId: 'parallel' });
    await runParallel(source => `Second batch answer for ${source}.`);
    await addTicket(7);
    state = await board.choosePath({ ...input('parallel'), nextStepId: 'one' });
    await runSingle('Answer 7.');

    const transitions = state.items.find(item => item.id === workId).history;
    for (const [stepId, nextStepId] of [
        ['one', 'one'], ['one', 'parallel'], ['parallel', 'one'], ['parallel', 'parallel']
    ]) {
        assert.ok(transitions.some(entry => entry.stepId === stepId && entry.nextStepId === nextStepId),
            `confirmed route records ${stepId} -> ${nextStepId}`);
    }
    state = await board.choosePath({ ...input('one'), nextStepId: null });
    const finished = state.items.find(item => item.id === workId);
    assert.equal(finished.currentStepId, null);
    assert.ok(finished.completionSummary, 'Finishing after a decision creates a handoff');
    assert.match((await board.getDocument({ source: finished.completionSummary })).contents, /Decision 7/);
});

test('parallel event persistence failures remain visible until dashboard retry succeeds', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-events-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'effort');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n');
    await writeFile(path.join(folder, 'issues', '01-first.md'), '# First\nType: task\nStatus: open\nBlocked by: None\n');
    const file = path.join(root, 'state.json');
    const watchers = new Map();
    let report;
    const reported = new Promise(resolve => { report = resolve; });
    const board = createWorkbench(file, async ({ acquireSessionId }) => ({
        messageId: 'message', sessionId: acquireSessionId()
    }), { projectRoot: root, lockWaitMs: 20, reportError: report,
        watchWayfinderSession: async (id, listener) => watchers.set(id, listener) });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/effort' });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'parallel' });
    state = await board.startStep(input('parallel'));
    const claim = state.items.find(work => work.id === workId).wayfinderParallelClaims[0];
    await board.submitWayfinderResult(claim.sessionId, { ticketSource: claim.source, answer: 'Answer.' });
    await mkdir(`${file}.lock`);
    watchers.get(claim.sessionId)({ type: 'session.idle', data: {} });
    assert.match((await reported).message, /Could not save Wayfinder session/);
    state = await board.getState();
    assert.match(state.items.find(work => work.id === workId).error, /Work remains unfinished/);
    assert.equal(state.items.find(work => work.id === workId).wayfinderParallelClaims[0].status, 'running');
    await rmdir(`${file}.lock`);
    state = await board.getState();
    assert.equal(state.items.find(work => work.id === workId).wayfinderParallelClaims[0].status, 'completed');
    assert.equal(state.items.find(work => work.id === workId).error, null);
});

test('confirmed Wayfinder decisions commit affected whole files and preserve unrelated staged work', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-wayfinder-commit-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => promisify(execFile)('git', args, { cwd: root });
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    const folder = '.scratch/route';
    const tracker = path.join(root, '.scratch', 'route');
    await mkdir(path.join(tracker, 'issues'), { recursive: true });
    await writeFile(path.join(tracker, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Destination\nChoose.\n\n## Notes\n\n## Decisions so far\n\n## Fog\n\n## Out of scope\n\n');
    await writeFile(path.join(tracker, 'issues', '01-first.md'), '# First\nType: task\nStatus: open\nBlocked by: None\n');
    await writeFile(path.join(tracker, 'issues', '02-other.md'), '# Other\nType: task\nStatus: open\nBlocked by: None\n');
    await writeFile(path.join(root, 'unrelated.txt'), 'original\n');
    const file = path.join(root, 'state.json');
    const send = async ({ acquireSessionId }) => ({ messageId: 'message', sessionId: acquireSessionId() });
    const board = createWorkbench(file, send, { projectRoot: root, manageWorkflowBranches: true });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    await git('add', '.');
    await git('commit', '-qm', 'Base');
    const input = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep({ ...input('chart'), workflowBranch: 'route' });
    state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: folder });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'one' });
    state = await board.startStep(input('one'));
    const claim = state.items.find(work => work.id === workId).wayfinderClaim;
    const map = path.join(tracker, 'map.md');
    await writeFile(map, `${await readFile(map, 'utf8')}\nStaged note.\n`);
    await git('add', `${folder}/map.md`);
    await writeFile(map, `${await readFile(map, 'utf8')}Unstaged note.\n`);
    await writeFile(path.join(root, 'unrelated.txt'), 'staged unrelated\n');
    await git('add', 'unrelated.txt');
    await board.submitWayfinderResult(claim.sessionId, {
        answer: 'First answer.',
        newTickets: [{ title: 'Follow up', type: 'task', question: 'What next?', blockedBy: [1] }],
        outOfScopeTicketSources: [`${folder}/issues/02-other.md`]
    });
    state = await board.getState();
    state = await board.completeStep({ ...input('one'), confirmed: true });
    const committed = (await git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).stdout.trim().split(/\r?\n/).sort();
    assert.deepEqual(committed, [`${folder}/issues/01-first.md`, `${folder}/issues/02-other.md`,
        `${folder}/issues/03-follow-up.md`, `${folder}/map.md`].sort());
    const committedMap = (await git('show', `HEAD:${folder}/map.md`)).stdout;
    assert.match(committedMap, /Staged note\./);
    assert.match(committedMap, /Unstaged note\./);
    assert.equal((await git('diff', '--cached', '--name-only')).stdout.trim(), 'unrelated.txt');
    assert.match((await git('show', `HEAD:${folder}/issues/01-first.md`)).stdout, /First answer\./);

    state = await board.choosePath({ ...input('one'), nextStepId: 'one' });
    state = await board.startStep(input('one'));
    const next = state.items.find(work => work.id === workId).wayfinderClaim;
    await board.submitWayfinderResult(next.sessionId, { answer: 'Second answer.',
        newTickets: [{ title: 'Further question', type: 'task', question: 'What else?', blockedBy: [3] }] });
    state = await board.getState();
    await git('config', 'user.name', '');
    await assert.rejects(board.completeStep({ ...input('one'), confirmed: true }), { code: 'WAYFINDER_COMMIT_FAILED' });
    state = await board.getState();
    assert.equal(state.items.find(work => work.id === workId).status, 'choosing');
    assert.match(state.items.find(work => work.id === workId).error, /was saved[\s\S]*manually commit/i);
    assert.match(await readFile(path.join(tracker, 'issues', '03-follow-up.md'), 'utf8'), /Status: resolved/);
    assert.match(await readFile(path.join(tracker, 'issues', '04-further-question.md'), 'utf8'), /Status: open/);
    assert.match((await git('status', '--porcelain', '--', '.scratch/route/issues/04-further-question.md')).stdout, /^ A /);
    await assert.rejects(readFile(path.join(tracker, '.workbench-wayfinder-recovery.json')), { code: 'ENOENT' });
    const reopened = await createWorkbench(file, send, { projectRoot: root, manageWorkflowBranches: true }).initialize();
    assert.match(reopened.items.find(work => work.id === workId).error, /was saved[\s\S]*manually commit/i);
    assert.equal((await git('diff', '--cached', '--name-only')).stdout.trim(), 'unrelated.txt');
});

test('parallel Wayfinder decisions commit individually or report saved results when Git fails', async t => {
    for (const failCommit of [false, true]) {
        await t.test(failCommit ? 'Git failure' : 'successful commits', async t => {
            const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-wayfinder-parallel-commit-'));
            t.after(() => rm(root, { recursive: true, force: true }));
            const git = (...args) => promisify(execFile)('git', args, { cwd: root });
            await git('init', '-q', '-b', 'main');
            await git('config', 'user.name', 'Test');
            await git('config', 'user.email', 'test@example.com');
            const tracker = path.join(root, '.scratch', 'route');
            await mkdir(path.join(tracker, 'issues'), { recursive: true });
            await writeFile(path.join(tracker, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Destination\nChoose.\n\n## Notes\n\n## Decisions so far\n\n## Fog\n\n## Out of scope\n\n');
            for (const number of ['01', '02']) {
                await writeFile(path.join(tracker, 'issues', `${number}-decision.md`),
                    `# Decision ${number}\nType: task\nStatus: open\nBlocked by: None\n`);
            }
            await writeFile(path.join(root, 'unrelated.txt'), 'original\n');
            const file = path.join(root, 'state.json');
            const watchers = new Map();
            const send = async ({ acquireSessionId }) => ({ messageId: 'message', sessionId: acquireSessionId() });
            const options = { projectRoot: root, manageWorkflowBranches: true,
                watchWayfinderSession: async (id, listener) => watchers.set(id, listener) };
            const board = createWorkbench(file, send, options);
            await board.initialize();
            let state = await board.createWork({ revision: (await board.getState()).revision,
                workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
            const workId = state.createdId;
            await git('add', '.');
            await git('commit', '-qm', 'Base');
            const input = stepId => ({ revision: state.revision, workId, stepId });
            state = await board.startStep({ ...input('chart'), workflowBranch: 'route' });
            state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/route' });
            state = await board.choosePath({ ...input('chart'), nextStepId: 'parallel' });
            state = await board.startStep({ ...input('parallel'),
                humanInputs: { '.scratch/route/issues/01-decision.md': 'Input before dispatch.' } });
            const claims = state.items.find(work => work.id === workId).wayfinderParallelClaims;
            for (const claim of claims) {
                await board.submitWayfinderResult(claim.sessionId, { ticketSource: claim.source, answer: `Answer for ${claim.source}` });
                watchers.get(claim.sessionId)({ type: 'session.idle', data: {} });
            }
            for (let attempt = 0; attempt < 100; attempt++) {
                state = await board.getState();
                if (state.items.find(work => work.id === workId).wayfinderParallelClaims.every(claim => claim.status === 'completed')) break;
                await new Promise(resolve => setTimeout(resolve, 10));
            }
            await writeFile(path.join(root, 'unrelated.txt'), 'staged unrelated\n');
            await git('add', 'unrelated.txt');
            await assert.rejects(board.completeStep({ ...input('parallel'), confirmed: true, humanInput: 'Ambiguous.' }),
                { code: 'INVALID_INPUT' });
            await assert.rejects(board.completeStep({ ...input('parallel'), confirmed: true,
                humanInput: { '.scratch/route/issues/99-unknown.md': 'Wrong ticket.' } }), { code: 'INVALID_TICKET' });
            if (failCommit) await git('config', 'user.name', '');
            if (failCommit) {
                await assert.rejects(board.completeStep({ ...input('parallel'), confirmed: true,
                    humanInput: { '.scratch/route/issues/01-decision.md': 'First confirmation.',
                        '.scratch/route/issues/02-decision.md': 'Second confirmation.' } }), { code: 'WAYFINDER_COMMIT_FAILED' });
                state = await board.getState();
                assert.match(state.items.find(work => work.id === workId).error, /was saved[\s\S]*manually commit/i);
                const reopened = await createWorkbench(file, send, options).initialize();
                assert.match(reopened.items.find(work => work.id === workId).error, /was saved/);
                assert.equal((await git('rev-list', '--count', 'main..HEAD')).stdout.trim(), '0');
            } else {
                state = await board.completeStep({ ...input('parallel'), confirmed: true,
                    humanInput: { '.scratch/route/issues/01-decision.md': 'First confirmation.',
                        '.scratch/route/issues/02-decision.md': 'Second confirmation.' } });
                assert.equal((await git('rev-list', '--count', 'main..HEAD')).stdout.trim(), '2');
                for (const claim of claims) {
                    assert.match((await git('show', `HEAD:${claim.source}`)).stdout, /Status: resolved/);
                }
            }
            assert.equal(state.items.find(work => work.id === workId).status, 'choosing');
            for (const claim of claims) {
                assert.match(await readFile(path.join(root, ...claim.source.split('/')), 'utf8'), /Status: resolved/);
            }
            const first = await readFile(path.join(tracker, 'issues', '01-decision.md'), 'utf8');
            const second = await readFile(path.join(tracker, 'issues', '02-decision.md'), 'utf8');
            assert.match(first, /Input before dispatch\.[\s\S]*First confirmation\./);
            assert.doesNotMatch(first, /Second confirmation\./);
            assert.match(second, /Second confirmation\./);
            assert.doesNotMatch(second, /First confirmation\./);
            assert.equal((await git('diff', '--cached', '--name-only')).stdout.trim(), 'unrelated.txt');
            await assert.rejects(readFile(path.join(tracker, '.workbench-wayfinder-recovery.json')), { code: 'ENOENT' });
        });
    }
});

test('Wayfinder claims a decision before dispatching its single-decision step', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'effort');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n');
    const ticket = path.join(folder, 'issues', '01-first.md');
    await writeFile(ticket, '# First\nType: task\nStatus: open\nBlocked by: None\n');
    let statusAtDispatch;
    const board = createWorkbench(path.join(root, 'state.json'), async ({ generatedRequest, acquireSessionId }) => {
        if (generatedRequest.stepId === 'one') statusAtDispatch = await readFile(ticket, 'utf8');
        return { messageId: 'message', sessionId: acquireSessionId() };
    }, { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({
        revision: (await board.getState()).revision, workflow: 'wayfinder', title: 'Route', context: 'Decide.'
    });
    const workId = state.createdId;
    const input = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/effort' });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'one' });
    await board.startStep(input('one'));
    assert.match(statusAtDispatch, /^Status: claimed$/m);
});

test('Wayfinder indexes answers without dropping existing decisions or unrelated fog text', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'wayfinder-ticket');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), [
        '# Choose an approach',
        'Workflow: wayfinder',
        'Status: in progress',
        '',
        '## Destination',
        'A decision-ready implementation plan.',
        '',
        '## Notes',
        'Which cache boundary should be used?',
        '',
        '## Decisions so far',
        '- First decision remains.',
        '',
        '- Second decision remains.',
        '',
        '## Fog',
        'Which cache boundary should be used?',
        '',
        '## Out of scope',
        'Implementing the cache.'
    ].join('\n'));
    await writeFile(path.join(folder, 'issues', '01-cache.md'), [
        '# Choose cache boundary',
        'Type: task',
        'Status: open',
        'Blocked by: None',
        '',
        '## Question',
        'Which boundary is safest?'
    ].join('\n'));
    await writeFile(path.join(folder, 'issues', '02-option-b.md'), [
        '# Check option B',
        'Type: grilling',
        'Status: open',
        'Blocked by: None',
        '',
        '## Question',
        'Does option B match the user preference?'
    ].join('\n'));

    const board = createWorkbench(path.join(root, 'state.json'), async ({ acquireSessionId }) => ({ messageId: 'message', sessionId: acquireSessionId() }),
        { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({
        revision: (await board.getState()).revision, workflow: 'wayfinder',
        title: 'Choose cache boundary', context: 'Resolve one decision.'
    });
    const workId = state.createdId;
    const operation = (stepId = 'chart') => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(operation());
    state = await board.completeStep({
        ...operation(), confirmed: true, notes: 'Charted decisions.',
        trackerFolder: '.scratch/wayfinder-ticket'
    });
    state = await board.choosePath({ ...operation(), nextStepId: 'one' });
    const operationForOne = () => ({ revision: state.revision, workId, stepId: 'one' });
    state = await board.startStep(operationForOne());
    const sessionId = state.items.find(item => item.id === workId).sessionId;
    assert.equal(state.items.find(item => item.id === workId).project.tickets[0].status, 'claimed');
    const outcome = {
        answer: 'Keep the cache behind the service boundary.',
        resolvedFog: ['Which cache boundary should be used?'],
        newTickets: [
            { title: 'Select eviction policy', type: 'research', question: 'Which policy?', blockedBy: [1] },
            { title: 'Measure capacity', type: 'task', question: 'What capacity?', blockedBy: [3] },
            { title: 'Independent question', type: 'task', question: 'Which option?', blockedBy: [] }
        ],
        outOfScopeTicketSources: ['.scratch/wayfinder-ticket/issues/02-option-b.md']
    };
    await assert.rejects(board.submitWayfinderResult('other-session', outcome), { code: 'INVALID_STEP' });
    await board.submitWayfinderResult(sessionId, outcome);
    state = await board.getState();
    const claimedPath = path.join(folder, 'issues', '01-cache.md');
    const claimContents = await readFile(claimedPath, 'utf8');
    await writeFile(claimedPath, `${claimContents}\nExternal note.\n`);
    await assert.rejects(board.completeStep({ ...operationForOne(), confirmed: true, notes: 'I agree.', humanInput: 'I agree.' }), { code: 'TRACKER_CONFLICT' });
    assert.match(await readFile(claimedPath, 'utf8'), /External note/);
    await writeFile(claimedPath, claimContents);
    const collision = path.join(folder, 'issues', '04-measure-capacity.md');
    await mkdir(collision);
    await assert.rejects(board.completeStep({ ...operationForOne(), confirmed: true, notes: 'I agree.', humanInput: 'I agree.' }), { code: 'TRACKER_CONFLICT' });
    assert.match(await readFile(path.join(folder, 'issues', '01-cache.md'), 'utf8'), /Status: claimed/);
    assert.match(await readFile(path.join(folder, 'issues', '02-option-b.md'), 'utf8'), /Status: open/);
    assert.doesNotMatch(await readFile(path.join(folder, 'map.md'), 'utf8'), /Keep the cache behind/);
    await assert.rejects(readFile(path.join(folder, 'issues', '03-select-eviction-policy.md')), { code: 'ENOENT' });
    await rmdir(collision);
    const mapPath = path.join(folder, 'map.md');
    const originalMap = await readFile(mapPath, 'utf8');
    await writeFile(mapPath, `${originalMap}\n## Fog\n`);
    await assert.rejects(board.completeStep({ ...operationForOne(), confirmed: true, notes: '' }), { code: 'TRACKER_CONFLICT' });
    assert.match(await readFile(claimedPath, 'utf8'), /Status: claimed/);
    await writeFile(mapPath, originalMap);
    state = await board.completeStep({ ...operationForOne(), confirmed: true, notes: '' });
    assert.equal(state.items[0].project.tickets[0].status, 'resolved');
    const resolvedTicket = await readFile(path.join(folder, 'issues', '01-cache.md'), 'utf8');
    assert.match(resolvedTicket, /Status: resolved/);
    assert.match(resolvedTicket, /## Answer[\s\S]*Keep the cache behind the service boundary/);
    assert.doesNotMatch(resolvedTicket, /User input:/);
    const resolvedMap = await readFile(path.join(folder, 'map.md'), 'utf8');
    assert.match(resolvedMap, /01-cache.md/);
    assert.match(resolvedMap, /First decision remains\./);
    assert.match(resolvedMap, /Second decision remains\./);
    assert.match(resolvedMap, /## Notes\nWhich cache boundary should be used\?/);
    assert.doesNotMatch(resolvedMap.match(/## Fog\n([\s\S]*?)(?=## |$)/)[1], /Which cache boundary should be used\?/);
    assert.doesNotMatch(resolvedMap.match(/## Decisions so far\n([\s\S]*?)(?=## |$)/)[1], /Select eviction policy/);
    const outOfScope = resolvedMap.match(/## Out of scope\n([\s\S]*?)(?=## |$)/)[1];
    assert.match(outOfScope, /Implementing the cache\./);
    assert.match(outOfScope, /\[02: Check option B\]\(issues\/02-option-b\.md\)/);
    assert.match(outOfScope, /\[01: Choose cache boundary\]\(issues\/01-cache\.md\)/);
    assert.match(await readFile(path.join(folder, 'issues', '02-option-b.md'), 'utf8'), /Status: out-of-scope/);
    const newTicket = await readFile(path.join(folder, 'issues', '03-select-eviction-policy.md'), 'utf8');
    assert.match(newTicket, /Status: open/);
    assert.match(newTicket, /Blocked by: 1/);
    const independent = state.items[0].project.tickets.find(ticket => ticket.title === 'Independent question');
    assert.deepEqual(independent.blockedBy, []);
    assert.equal(independent.dependencyError, undefined);
    state = await board.choosePath({ ...operationForOne(), nextStepId: 'one' });
    state = await board.startStep({ ...operationForOne(), ticketSource: independent.source });
    assert.equal(state.items[0].wayfinderClaim.source, independent.source);

});

test('Wayfinder single decisions start without upfront answers and require confirmation across reopening and conflicts', async t => {
    for (const [type, status, required] of [
        ['task', 'open', false], ['research', 'open', false],
        ['grilling', 'open', true], ['prototype', 'open', true], ['task', 'ready-for-human', true]
    ]) {
        await t.test(`${type} ${status}`, async t => {
            const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-human-test-'));
            t.after(() => rm(root, { recursive: true, force: true }));
            const folder = path.join(root, '.scratch', 'effort');
            await mkdir(path.join(folder, 'issues'), { recursive: true });
            await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Decisions so far\n\n## Fog\n');
            const ticket = path.join(folder, 'issues', '01-first.md');
            const source = '.scratch/effort/issues/01-first.md';
            await writeFile(ticket, `# First\nType: ${type}\nStatus: ${status}\nBlocked by: None\n`);
            const file = path.join(root, 'state.json');
            let request;
            const send = async input => {
                if (input.generatedRequest.stepId === 'one') request = input;
                return { messageId: 'message', sessionId: input.acquireSessionId() };
            };
            let board = createWorkbench(file, send, { projectRoot: root });
            await board.initialize();
            let state = await board.createWork({ revision: (await board.getState()).revision,
                workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
            const workId = state.createdId;
            const input = stepId => ({ revision: state.revision, workId, stepId });
            state = await board.startStep(input('chart'));
            state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/effort' });
            state = await board.choosePath({ ...input('chart'), nextStepId: 'one' });
            state = await board.startStep(input('one'));
            const claim = state.items.find(work => work.id === workId).wayfinderClaim;
            assert.equal(claim.source, source);
            assert.match(request.prompt, /use the ask_user tool for one question at a time and wait for the answer before asking the next/);
            assert.match(request.prompt, /If a skill suggests plain-text questions or grouped rounds, keep its reasoning approach but use ask_user instead/);
            if (required) {
                assert.match(request.prompt, /ask the user/i);
                assert.match(request.prompt, /without a separate answer/i);
            }
            await assert.rejects(board.completeStep({ ...input('one'), confirmed: true }), { code: 'INVALID_STEP' });
            await board.submitWayfinderResult(claim.sessionId, { answer: 'Proposed answer.' });
            board = createWorkbench(file, send, { projectRoot: root });
            state = await board.initialize();
            const before = await readFile(ticket, 'utf8');
            await writeFile(ticket, `${before}\nExternal edit.\n`);
            await assert.rejects(board.completeStep({ ...input('one'), confirmed: true, notes: '' }), { code: 'TRACKER_CONFLICT' });
            assert.match(await readFile(ticket, 'utf8'), /External edit/);
            await writeFile(ticket, before);
            state = await board.completeStep({ ...input('one'), confirmed: true, notes: '',
                ...(type === 'grilling' ? { humanInput: { [source]: 'Confirmation input.' } } : {}) });
            const contents = await readFile(ticket, 'utf8');
            assert.match(contents, /Status: resolved/);
            if (type === 'grilling') assert.match(contents, /User input: Confirmation input\./);
            else assert.doesNotMatch(contents, /User input:/);
        });
    }
});

test('Wayfinder refuses a claim when ticket classification changes after scanning', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-claim-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'effort');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n');
    const ticket = path.join(folder, 'issues', '01-first.md');
    await writeFile(ticket, '# First\nType: task\nStatus: open\nBlocked by: None\n');
    const [project] = await scanProjectWorkflows(root);
    const changed = '# First\nType: grilling\nStatus: ready-for-human\nBlocked by: None\n';
    await writeFile(ticket, changed);
    await assert.rejects(claimWayfinderTicket(root, project, undefined, 'owner'), { code: 'CLAIM_FAILED' });
    assert.equal(await readFile(ticket, 'utf8'), changed);
});

test('Wayfinder legacy single claims can be confirmed after reopening without an answer field', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-legacy-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'effort');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Decisions so far\n\n## Fog\n');
    const ticket = path.join(folder, 'issues', '01-first.md');
    await writeFile(ticket, '# First\nType: task\nStatus: ready-for-human\nBlocked by: None\n');
    const file = path.join(root, 'state.json');
    const send = async ({ acquireSessionId }) => ({ messageId: 'message', sessionId: acquireSessionId() });
    let board = createWorkbench(file, send, { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/effort' });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'one' });
    state = await board.startStep({ ...input('one'), humanInputs: { '.scratch/effort/issues/01-first.md': 'Original input.' } });
    await board.submitWayfinderResult(state.items.find(work => work.id === workId).sessionId, { answer: 'Proposed answer.' });
    const saved = JSON.parse(await readFile(file, 'utf8'));
    const claim = saved.items.find(work => work.id === workId).wayfinderClaim;
    delete claim.humanRequired;
    delete claim.humanInput;
    await writeFile(file, JSON.stringify(saved));
    board = createWorkbench(file, send, { projectRoot: root });
    state = await board.initialize();
    await board.completeStep({ ...input('one'), confirmed: true, notes: 'Review.' });
    assert.match(await readFile(ticket, 'utf8'), /Status: resolved/);
});

test('Wayfinder accepts independently valid maximum-length answer and human input', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'effort');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Decisions so far\n\n## Fog\n');
    const ticket = path.join(folder, 'issues', '01-first.md');
    await writeFile(ticket, '# First\nType: grilling\nStatus: open\nBlocked by: None\n');
    const board = createWorkbench(path.join(root, 'state.json'), async ({ acquireSessionId }) =>
        ({ messageId: 'message', sessionId: acquireSessionId() }), { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/effort' });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'one' });
    const humanInput = 'B'.repeat(12000);
    state = await board.startStep({ ...input('one'), humanInputs: { '.scratch/effort/issues/01-first.md': 'Original input.' } });
    const sessionId = state.items.find(work => work.id === workId).sessionId;
    const answer = 'A'.repeat(12000);
    await assert.rejects(board.submitWayfinderResult(sessionId, { answer: `${answer}A` }), { code: 'INVALID_INPUT' });
    await board.submitWayfinderResult(sessionId, { answer });
    state = await board.getState();
    await assert.rejects(board.completeStep({ ...input('one'), confirmed: true, notes: '', humanInput: `${humanInput}B` }), { code: 'INVALID_INPUT' });
    state = await board.completeStep({ ...input('one'), confirmed: true, notes: '', humanInput });
    const contents = await readFile(ticket, 'utf8');
    assert.match(contents, /Status: resolved/);
    assert.ok(contents.includes(answer));
    assert.ok(contents.includes('Original input.'));
    assert.ok(contents.includes(humanInput));
});

test('rejected Wayfinder delivery persists actionable claim recovery details', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'effort');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n');
    const ticket = path.join(folder, 'issues', '01-first.md');
    await writeFile(ticket, '# First\nType: task\nStatus: open\nBlocked by: None\n');
    const file = path.join(root, 'state.json');
    const board = createWorkbench(file, async ({ generatedRequest, acquireSessionId }) => {
        if (generatedRequest.stepId === 'one') throw Object.assign(new Error('Skill unavailable.'), { code: 'SKILL_UNAVAILABLE' });
        return { messageId: 'message', sessionId: acquireSessionId() };
    }, { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/effort' });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'one' });
    await assert.rejects(board.startStep(input('one')), error =>
        error.code === 'SKILL_UNAVAILABLE' && /01-first\.md/.test(error.message) && /recover/i.test(error.message));
    state = await board.getState();
    const work = state.items.find(item => item.id === workId);
    assert.equal(work.status, 'ready');
    assert.match(work.error, /01-first\.md/);
    assert.match(work.error, /recover/i);
    assert.match(work.error, new RegExp(work.wayfinderClaim.owner));
    assert.match(await readFile(ticket, 'utf8'), /Status: claimed/);
    await assert.rejects(board.startStep(input('one')), error =>
        error.code === 'TRACKER_CONFLICT' && error.message.includes(work.wayfinderClaim.owner));
    const reopened = createWorkbench(file, async () => assert.fail('Recovery must not dispatch.'), { projectRoot: root });
    const restored = await reopened.initialize();
    assert.equal(restored.items.find(item => item.id === workId).error, work.error);
    const recoveryInput = { revision: restored.revision, workId };
    assert.equal((await reopened.inspectWayfinderRecovery(recoveryInput)).rejectedClaim, true);
    await assert.rejects(reopened.recoverRejectedWayfinderClaim({ ...recoveryInput, confirmed: false,
        owner: work.wayfinderClaim.owner }), { code: 'INVALID_INPUT' });
    await writeFile(ticket, `${work.wayfinderClaim.contents}\nExternal edit.\n`);
    assert.equal((await reopened.inspectWayfinderRecovery(recoveryInput)).rejectedClaim, false);
    await assert.rejects(reopened.recoverRejectedWayfinderClaim({ ...recoveryInput, confirmed: true,
        owner: work.wayfinderClaim.owner }), { code: 'TRACKER_CONFLICT' });
    await writeFile(ticket, work.wayfinderClaim.contents);
    const recovered = await reopened.recoverRejectedWayfinderClaim({ ...recoveryInput,
        confirmed: true, owner: work.wayfinderClaim.owner });
    assert.equal(recovered.items.find(item => item.id === workId).wayfinderClaim, undefined);
    assert.equal(await readFile(ticket, 'utf8'), '# First\nType: task\nStatus: open\nBlocked by: None\n');
});

test('independent Workbench processes cannot dispatch the same claimed decision', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'effort');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n');
    await writeFile(path.join(folder, 'issues', '01-first.md'), '# First\nType: task\nStatus: open\nBlocked by: None\n');
    async function prepare(name) {
        const board = createWorkbench(path.join(root, `${name}.json`), async message => {
            return { messageId: 'message', sessionId: message.acquireSessionId() };
        }, { projectRoot: root });
        await board.initialize();
        let state = await board.createWork({ revision: (await board.getState()).revision,
            workflow: 'wayfinder', title: name, context: 'Decide.' });
        const workId = state.createdId;
        const input = stepId => ({ revision: state.revision, workId, stepId });
        state = await board.startStep(input('chart'));
        state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/effort' });
        state = await board.choosePath({ ...input('chart'), nextStepId: 'one' });
        return { file: path.join(root, `${name}.json`), input: input('one') };
    }
    const first = await prepare('first');
    const second = await prepare('second');
    const script = `
        import { createWorkbench } from './src/store.mjs';
        const [root, file, input] = process.argv.slice(1);
        const board = createWorkbench(file, async message => {
            console.log(JSON.stringify({ dispatched: true, prompt: message.prompt }));
            return { messageId: 'message', sessionId: message.acquireSessionId() };
        }, { projectRoot: root });
        try { await board.startStep(JSON.parse(input)); }
        catch (error) { console.log(JSON.stringify({ error: error.code })); }
    `;
    const run = entry => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script,
        root, entry.file, JSON.stringify(entry.input)], { cwd: process.cwd() });
    const results = (await Promise.all([run(first), run(second)])).flatMap(result =>
        result.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)));
    assert.equal(results.filter(result => result.dispatched).length, 1);
    assert.equal(results.filter(result => result.error).length, 1);
    assert.match(results.find(result => result.dispatched).prompt, /Workbench claimed decision: \.scratch\/effort\/issues\/01-first\.md/);
});

test('Wayfinder only clears a confirmed journal while every file still matches its original contents', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-recovery-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'effort');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n');
    const ticket = path.join(folder, 'issues', '01-first.md');
    const before = '# First\nType: task\nStatus: open\nBlocked by: None\n';
    await writeFile(ticket, before);
    const board = createWorkbench(path.join(root, 'state.json'), async ({ acquireSessionId }) =>
        ({ messageId: 'message', sessionId: acquireSessionId() }), { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    state = await board.startStep({ revision: state.revision, workId, stepId: 'chart' });
    state = await board.completeStep({ revision: state.revision, workId, stepId: 'chart',
        confirmed: true, trackerFolder: '.scratch/effort' });
    const journal = path.join(folder, '.workbench-wayfinder-recovery.json');
    await writeFile(journal, JSON.stringify({ version: 1, changes: [
        { file: ticket, source: '.scratch/effort/issues/01-first.md', before, after: `${before}\nchanged\n` }
    ] }));
    const input = { revision: state.revision, workId };
    const inspected = await board.inspectWayfinderRecovery(input);
    assert.equal(inspected.journal.status, 'rolled-back');
    await assert.rejects(board.clearRolledBackWayfinderJournal({ ...input, confirmed: false,
        fingerprint: inspected.journal.fingerprint }), { code: 'INVALID_INPUT' });
    await writeFile(ticket, `${before}\nExternal edit.\n`);
    await assert.rejects(board.clearRolledBackWayfinderJournal({ ...input, confirmed: true,
        fingerprint: inspected.journal.fingerprint }), { code: 'TRACKER_CONFLICT' });
    assert.match(await readFile(ticket, 'utf8'), /External edit/);
    await writeFile(ticket, before);
    await writeFile(journal, JSON.stringify({ version: 1, changes: [
        { file: ticket, before, after: 'different' }
    ] }));
    await assert.rejects(board.clearRolledBackWayfinderJournal({ ...input, confirmed: true,
        fingerprint: inspected.journal.fingerprint }), { code: 'TRACKER_CONFLICT' });
    await writeFile(journal, '{');
    await assert.rejects(board.inspectWayfinderRecovery(input), { code: 'TRACKER_CONFLICT' });
    await writeFile(journal, JSON.stringify({ version: 1, changes: [
        { file: path.join(root, 'outside.md'), before: null, after: 'different' }
    ] }));
    await assert.rejects(board.inspectWayfinderRecovery(input), { code: 'TRACKER_CONFLICT' });
    await writeFile(journal, JSON.stringify({ version: 1, changes: [
        { file: ticket, source: '.scratch/effort/issues/01-first.md', before, after: `${before}\nchanged\n` }
    ] }));
    await board.clearRolledBackWayfinderJournal({ ...input, confirmed: true, fingerprint: inspected.journal.fingerprint });
    await assert.rejects(readFile(journal), { code: 'ENOENT' });
    assert.equal(await readFile(ticket, 'utf8'), before);
});

test('Wayfinder rejects blocked overrides and honors an eligible override', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.wayfinder-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'effort');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n');
    for (const [name, status, blockedBy] of [
        ['01-first.md', 'open', 'None'], ['02-blocked.md', 'open', '01'],
        ['03-other.md', 'open', 'None'], ['04-closed.md', 'out-of-scope', 'None'],
        ['05-not-resolved.md', 'done', 'None'], ['06-still-blocked.md', 'open', '05']
    ]) await writeFile(path.join(folder, 'issues', name), `# ${name}\nType: task\nStatus: ${status}\nBlocked by: ${blockedBy}\n`);
    const sent = [];
    const board = createWorkbench(path.join(root, 'state.json'), async message => {
        sent.push(message);
        return { messageId: 'message', sessionId: message.acquireSessionId() };
    }, { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/effort' });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'one' });
    const journal = path.join(folder, '.workbench-wayfinder-recovery.json');
    await writeFile(journal, '{"version":1,"changes":[]}');
    await assert.rejects(board.startStep(input('one')), { code: 'TRACKER_CONFLICT' });
    assert.equal(sent.length, 1, 'Recovery must be resolved before dispatch');
    await rm(journal);
    for (const source of ['02-blocked.md', '04-closed.md', '06-still-blocked.md']) {
        await assert.rejects(board.startStep({ ...input('one'), ticketSource: `.scratch/effort/issues/${source}` }), { code: 'INVALID_TICKET' });
    }
    assert.equal(sent.length, 1);
    state = await board.startStep({ ...input('one'), ticketSource: '.scratch/effort/issues/03-other.md' });
    assert.match(sent.at(-1).prompt, /03-other\.md/);
    assert.match(await readFile(path.join(folder, 'issues', '01-first.md'), 'utf8'), /Status: open/);
    assert.match(await readFile(path.join(folder, 'issues', '03-other.md'), 'utf8'), /Status: claimed/);
});

function navigationBrowser(url = 'https://workbench.example/') {
    const entries = [{ url, state: null }];
    let index = 0;
    let browser;
    const history = {
        get state() { return entries[index].state; },
        pushState(state, _title, href) {
            entries.splice(index + 1, entries.length, { url: new URL(href, entries[index].url).href, state });
            index++;
        },
        replaceState(state, _title, href) {
            entries[index] = { url: new URL(href, entries[index].url).href, state };
        },
        go(delta) {
            const next = index + delta;
            assert.ok(next >= 0 && next < entries.length, 'Navigation must not leave the Workbench history');
            queueMicrotask(() => {
                index = next;
                browser.dispatchEvent(new Event('popstate'));
            });
        },
        back() { this.go(-1); }
    };
    function reload() {
        browser = new EventTarget();
        Object.defineProperty(browser, 'location', { get: () => new URL(entries[index].url) });
        browser.history = history;
        return browser;
    }
    return { browser: reload(), reload, entries };
}

test('document navigation goes back through documents and home without stacking duplicate home entries', async () => {
    const { browser, entries } = navigationBrowser();
    const shown = [];
    const navigation = fixtureNavigation(browser, () => shown.push(browser.location.href));
    const first = documentTarget('first.md');
    const second = documentTarget('second.md');
    await navigation.open(first);
    await navigation.open(second);
    navigation.back();
    navigation.back();
    await Promise.resolve();
    assert.equal(browser.location.hash, '#source=first.md');
    navigation.back();
    await Promise.resolve();
    assert.equal(browser.location.pathname, '/');

    await navigation.open(first);
    await navigation.open(second);
    navigation.open({ kind: 'home' });
    navigation.open({ kind: 'home' });
    await Promise.resolve();
    assert.equal(browser.location.pathname, '/');
    await navigation.open(first);
    assert.equal(entries.length, 2, 'Opening after Home discards the old document branch');
    await navigation.open(first);
    assert.equal(entries.length, 2, 'Reopening the current document must not add another entry');
    navigation.back();
    await Promise.resolve();
    assert.equal(browser.location.pathname, '/');
    assert.equal(shown.at(-1), browser.location.href);
    assert.equal(browser.location.pathname, '/');
});

const documentTarget = path => ({ kind: 'document', path });

function fixtureNavigation(browser, render = () => {}, options = {}) {
    return createNavigation(browser, {
        load: async () => ({ status: 'ready' }),
        restore: () => {},
        fail: outcome => assert.fail(outcome.message),
        render, ...options
    });
}

test('document navigation retains its back chain after reload and handles browser back and forward', async () => {
    const fixture = navigationBrowser();
    let navigation = fixtureNavigation(fixture.browser);
    await navigation.open(documentTarget('first.md'));
    await navigation.open(documentTarget('second.md'));
    const browser = fixture.reload();
    const shown = [];
    navigation = fixtureNavigation(browser, () => shown.push(browser.location.href));
    browser.history.back();
    await Promise.resolve();
    assert.equal(browser.location.hash, '#source=first.md');
    browser.history.go(1);
    await Promise.resolve();
    assert.equal(browser.location.hash, '#source=second.md');
    navigation.open({ kind: 'home' });
    await Promise.resolve();
    assert.equal(browser.location.pathname, '/');
    assert.equal(shown.at(-1), browser.location.href);
});

test('direct document entry has a safe home fallback and Home never loops back through documents', async () => {
    const { browser, entries } = navigationBrowser('https://workbench.example/ticket.html#source=first.md');
    const navigation = fixtureNavigation(browser);
    await navigation.open(documentTarget('second.md'));
    navigation.open({ kind: 'home' });
    await Promise.resolve();
    assert.equal(browser.location.pathname, '/');
    await navigation.open(documentTarget('third.md'));
    navigation.back();
    await Promise.resolve();
    assert.equal(browser.location.pathname, '/');
    assert.equal(entries.length, 2);

    const direct = navigationBrowser('https://workbench.example/ticket.html#source=first.md');
    fixtureNavigation(direct.browser).back();
    assert.equal(direct.browser.location.pathname, '/');
    assert.equal(direct.entries.length, 1, 'Back on a direct link replaces it with Home instead of leaving the app');
});

test('closing a link origin prevents its pending load from committing history', async () => {
    const { browser, entries } = navigationBrowser();
    const gate = Promise.withResolvers();
    const owner = {};
    const navigation = fixtureNavigation(browser, undefined, { load: () => gate.promise });
    const opening = navigation.open(documentTarget('slow.md'), { owner, active: () => true });
    navigation.cancel(owner);
    gate.resolve({ status: 'ready' });
    await opening;
    assert.equal(browser.location.pathname, '/');
    assert.equal(entries.length, 1);
});

test('a late link failure cannot replace a newer document or add history', async () => {
    const { browser, entries } = navigationBrowser();
    const gate = Promise.withResolvers();
    const outcomes = [];
    const navigation = fixtureNavigation(browser, (route, outcome) => outcomes.push([route.target, outcome?.status]), {
        load: ({ path }) => path === 'missing.md' ? gate.promise : Promise.resolve({ status: 'ready' })
    });
    const stale = navigation.open(documentTarget('missing.md'));
    const newest = documentTarget('newest.md');
    await navigation.open(newest);
    gate.resolve({ status: 'missing', message: 'File not found.' });
    await stale;
    assert.deepEqual(outcomes, [[{ kind: 'home' }, undefined], [newest, 'ready']]);
    assert.equal(entries.length, 2);
    assert.equal(browser.location.hash, '#source=newest.md');
});

test('a preview activation cannot finish after a reopen or reanchor', async t => {
    globalThis.document = new EventTarget();
    t.after(() => { delete globalThis.document; });
    const panel = { hidden: true, matches: () => false };
    const preview = createAnchoredPreview(panel);
    const show = anchor => {
        const origin = preview.setAnchor(anchor);
        panel.hidden = false;
        return origin;
    };
    const first = {};
    for (const replace of [() => { preview.hide(); return show(first); }, () => show({})]) {
        const { browser, entries } = navigationBrowser();
        const gate = Promise.withResolvers();
        const navigation = fixtureNavigation(browser, undefined, { load: () => gate.promise });
        const opening = navigation.open(documentTarget('slow.md'), show(first));
        const latest = replace();
        gate.resolve({ status: 'ready' });
        await opening;
        assert.equal(entries.length, 1, 'The old preview cannot open a viewer');
        await navigation.open(documentTarget('current.md'), latest);
        assert.equal(browser.location.hash, '#source=current.md');
    }
});

test('project workflows are rescanned without changing saved progress; completion requires spec and tickets', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const folder = path.join(root, '.scratch', 'existing-feature');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    const spec = path.join(folder, 'spec.md');
    const ticket = path.join(folder, 'issues', '01-first-ticket.md');
    await writeFile(spec, '# Existing feature\n\nStatus: ready-for-agent\n\n## Notes\nStatus: done\n');
    await writeFile(ticket, '# First ticket\n\n**Status:** resolved\n');
    const board = createWorkbench(file, () => assert.fail('Scanning must not dispatch skills'), { projectRoot: root });
    await add(board);
    const before = await readFile(file, 'utf8');
    let state = await board.getState();
    assert.equal(state.items.length, 2);
    assert.equal(state.items[1].currentStepId, 'review');
    assert.deepEqual(state.items[1].history, []);
    assert.equal(state.projectWorkflows.length, 1);
    assert.equal(state.projectWorkflows[0].completed, false);
    assert.equal(state.projectWorkflows[0].status, 'ready-for-agent');
    assert.equal(state.projectWorkflows[0].tickets[0].status, 'resolved');
    await writeFile(spec, '# Existing feature\n\nStatus: done\n');
    state = await board.getState();
    assert.equal(state.projectWorkflows[0].completed, true);
    assert.equal(state.items[1].currentStepId, null);
    assert.equal(state.projectWorkflows[0].source, '.scratch/existing-feature/spec.md');
    await writeFile(ticket, '# First ticket\n\n**Status:** in-progress\n');
    assert.equal((await board.getState()).projectWorkflows[0].completed, false);
    await rm(ticket);
    assert.equal((await board.getState()).projectWorkflows[0].completed, false);
    assert.equal(await readFile(file, 'utf8'), before);
    assert.equal(await readFile(spec, 'utf8'), '# Existing feature\n\nStatus: done\n');
});

test('discovered Wayfinder maps resume from inferred charting without inventing a confirmed path', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const folder = path.join(root, '.scratch', 'saved-route');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), [
        '# Plan the migration',
        'Workflow: wayfinder',
        'Status: in progress',
        '',
        '## Destination',
        'Choose a migration plan.',
        '',
        '## Notes',
        'Use local evidence.',
        '',
        '## Decisions so far',
        '',
        '## Fog',
        'Choose a compatible storage format.',
        '',
        '## Out of scope',
        'Implementing the migration.'
    ].join('\n'));
    await writeFile(path.join(folder, 'issues', '01-storage.md'), [
        '# Choose a storage format',
        'Status: open',
        'Blocked by: None',
        '',
        '## Question',
        'Which storage format meets the requirements?'
    ].join('\n'));
    const board = createWorkbench(file, () => assert.fail('Discovering saved maps must not dispatch skills'), { projectRoot: root });

    const state = await board.initialize();
    const work = state.items[0];
    assert.equal(work.workflow, 'wayfinder');
    assert.equal(work.project.source, '.scratch/saved-route/map.md');
    assert.equal(work.currentStepId, 'chart');
    assert.equal(work.status, 'choosing');
    assert.equal(work.pendingOutcome.inferred, true);
    assert.deepEqual(work.history, [], 'Tracker state must not be presented as user-confirmed progress');
    assert.equal(work.project.completed, false, 'Open decisions and fog keep the route unfinished');
    assert.deepEqual(state.projectWorkflows[0].tickets.map(ticket => ticket.status), ['open']);
});

test('Wayfinder rediscovery does not infer completion from empty tickets, remaining fog, blocked tickets, or incomplete maps', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const folder = name => path.join(root, '.scratch', name);
    const fullMap = (name, status, fog = '') => [
        `# ${name}`,
        'Workflow: wayfinder',
        `Status: ${status}`,
        '',
        '## Destination',
        'Choose a route.',
        '',
        '## Notes',
        'Evidence belongs here.',
        '',
        '## Decisions so far',
        '',
        '## Fog',
        fog,
        '',
        '## Out of scope',
        'Delivery.'
    ].join('\n');
    for (const name of ['empty', 'foggy', 'blocked', 'closed']) {
        await mkdir(path.join(folder(name), 'issues'), { recursive: true });
    }
    await writeFile(path.join(folder('empty'), 'map.md'), fullMap('Empty route', 'done'));
    await writeFile(path.join(folder('foggy'), 'map.md'), fullMap('Foggy route', 'done', 'Confirm the target platform.'));
    await writeFile(path.join(folder('foggy'), 'issues', '01-first.md'), '# First\nStatus: resolved\n');
    await writeFile(path.join(folder('blocked'), 'map.md'), fullMap('Blocked route', 'done'));
    await writeFile(path.join(folder('blocked'), 'issues', '01-first.md'), '# First\nStatus: claimed\n');
    await writeFile(path.join(folder('closed'), 'map.md'), fullMap('Closed route', "won't do"));
    await writeFile(path.join(folder('closed'), 'issues', '01-first.md'), "# First\nStatus: won't do\n");
    await mkdir(folder('incomplete'), { recursive: true });
    await writeFile(path.join(folder('incomplete'), 'map.md'), [
        '# Incomplete route',
        'Workflow: wayfinder',
        'Status: done',
        '',
        '## Destination',
        'Choose a route.'
    ].join('\n'));
    await mkdir(path.join(folder('empty-record'), 'issues'), { recursive: true });
    await writeFile(path.join(folder('empty-record'), 'map.md'), [
        '# Empty record',
        'Workflow: wayfinder',
        'Status: done',
        '',
        '## Destination',
        '',
        '## Notes',
        '',
        '## Decisions so far',
        '',
        '## Fog',
        '',
        '## Out of scope'
    ].join('\n'));

    const state = await createWorkbench(file, () => assert.fail('Rediscovery must not dispatch skills'), { projectRoot: root }).initialize();
    const projects = new Map(state.items.map(work => [work.title, work]));
    for (const title of ['Empty route', 'Foggy route', 'Blocked route']) {
        assert.equal(projects.get(title).workflow, 'wayfinder');
        assert.equal(projects.get(title).currentStepId, 'chart');
        assert.equal(projects.get(title).project.completed, false);
        assert.equal(projects.get(title).pendingOutcome.inferred, true);
    }
    assert.equal(projects.get('Closed route').closed, true);
    assert.equal(projects.get('Closed route').currentStepId, 'chart');
    assert.equal(projects.get('Incomplete route').status, 'ready');
    assert.equal(projects.get('Incomplete route').pendingOutcome, undefined);
    assert.equal(projects.get('Empty record').status, 'ready');
    assert.equal(projects.get('Empty record').pendingOutcome, undefined);
    assert.deepEqual(projects.get('Foggy route').project.tickets.map(ticket => ticket.status), ['resolved']);
    assert.deepEqual(projects.get('Blocked route').project.tickets.map(ticket => ticket.status), ['claimed']);
});

test('inferred completion defers other workflow forks, including an option to finish', () => {
    const workflow = workflows.find(workflow => workflow.id === 'optimization');
    const atFork = steps => projectGraph(workflow, { ...inferWorkflowProgress(workflow, steps), history: [] });
    const approach = atFork(['baseline', 'approach']);
    assert.deepEqual(approach.steps.filter(step => step.action === 'choose').map(({ step }) => step.id), ['optimize', 'spec']);
    const review = atFork(['baseline', 'approach', 'optimize', 'review']);
    assert.equal(review.steps.find(({ step }) => step.id === 'fix').action, 'choose');
    assert.equal(review.end.choice, 'Accepted');
});

test('the Re-review arrow clears cards in its path without following unrelated ticket expansion', () => {
    const workflow = workflows.find(workflow => workflow.id === 'feature');
    const work = {
        status: 'in-progress', currentStepId: 'implement-spec', sessionId: 'fixture', history: [],
        project: { source: '.scratch/fixture/spec.md', tickets: [] }
    };
    const render = (flow, tickets) => projectGraph(flow, { ...work, project: { ...work.project, tickets } });
    const reviewY = graph => graph.edges.find(edge => edge.from === 'fix' && edge.to === 'review').line.y;
    const tickets = Array.from({ length: 5 }, () => ({ status: 'claimed' }));
    const collapsed = render(workflow, []);
    const expanded = render(workflow, tickets);
    assert.ok(expanded.graphHeight > collapsed.graphHeight, 'The graph still makes room for the tickets');
    assert.equal(reviewY(expanded), reviewY(collapsed));

    const reviewColumn = workflow.steps.find(step => step.id === 'review').column;
    const overlapping = render({
        ...workflow,
        steps: workflow.steps.map(step => step.id === 'implement-spec' ? { ...step, column: reviewColumn } : step)
    }, tickets);
    const { point } = overlapping.steps.find(({ step }) => step.id === 'implement-spec');
    assert.ok(reviewY(overlapping) > point.y + point.height, 'The arrow still clears an expanded card in its path');
});

test('discovered work resumes, dispatches, confirms, and persists without duplicate items or false confirmations', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const folder = path.join(root, '.scratch', 'existing');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    const spec = path.join(folder, 'spec.md');
    await writeFile(spec, '# Existing optimization\n\nWorkflow: optimization\nStatus: ready-for-agent\n');
    const messages = [];
    const board = createWorkbench(file, async message => { messages.push(message); return { messageId: 'message-1', sessionId: 'session-1' }; }, { projectRoot: root });
    let state = await board.getState();
    const id = state.items[0].id;
    assert.equal(state.items[0].unlinkedTracker, true);
    assert.equal(state.items[0].workflow, 'optimization');
    assert.equal(state.items[0].currentStepId, 'tickets');
    await writeFile(path.join(folder, 'issues', '01-first.md'), '# First\nStatus: ready-for-agent\n');
    state = await board.getState();
    assert.equal(state.items[0].id, id);
    assert.equal(state.items[0].currentStepId, 'tickets');
    assert.equal(state.items[0].status, 'choosing');
    assert.deepEqual(state.items[0].history, []);
    const graph = projectGraph(workflows.find(workflow => workflow.id === 'optimization'), state.items[0]);
    assert.deepEqual(graph.steps.filter(step => step.action === 'choose').map(({ step }) => step.id),
        ['implement', 'implement-spec']);
    assert.equal(graph.steps.find(({ step }) => step.id === 'tickets').status, 'From artifacts');
    assert.equal(workflowProgress(state.items[0], workflows.find(workflow => workflow.id === 'optimization'))
        .stages.find(stage => stage.id === 'tickets').done, true);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).items.length, 0);
    await assert.rejects(board.startStep(operation(state)), { code: 'STEP_BUSY' });
    await assert.rejects(board.choosePath({ ...operation(state), nextStepId: 'review' }), { code: 'INVALID_STEP' });
    assert.equal(JSON.parse(await readFile(file, 'utf8')).items.length, 0);
    state = await board.choosePath({ ...operation(state), nextStepId: 'implement-spec' });
    assert.equal(state.items[0].unlinkedTracker, undefined);
    assert.equal(state.items[0].currentStepId, 'implement-spec');
    assert.deepEqual(state.items[0].history, []);
    assert.deepEqual(state.items[0].inferredHistory.at(-1), { stepId: 'tickets', nextStepId: 'implement-spec' });
    assert.equal(messages.length, 0);
    const reopened = createWorkbench(file, async () => assert.fail('Must not dispatch'), { projectRoot: root });
    assert.deepEqual(await reopened.initialize(), state);
    state = await board.startStep(operation(state));
    assert.equal(state.items.length, 1);
    assert.equal(state.items[0].status, 'awaiting-confirmation');
    assert.match(messages[0].prompt, /Tracker source: .scratch\/existing\/spec.md/);
    assert.match(messages[0].prompt, /inferred from artifacts \(not confirmed skill runs\)/);
    assert.equal(messages[0].skill, 'implement-spec');
    assert.equal(messages.length, 1);
    await writeFile(spec, '# Existing optimization\nWorkflow: optimization\nStatus: done\n');
    await writeFile(path.join(folder, 'issues', '01-first.md'), '# First\nStatus: done\n');
    state = await board.getState();
    assert.equal(state.items[0].currentStepId, 'implement-spec', 'External edits must not override an invoked step');
    state = await board.confirmStep({ ...operation(state), confirmed: true, notes: 'Verified all tickets', nextStepId: 'review' });
    assert.equal(state.items[0].history.length, 1);
    assert.equal(state.items[0].currentStepId, 'review');
    assert.deepEqual(await reopened.initialize(), state);
    assert.equal(await readFile(spec, 'utf8'), '# Existing optimization\nWorkflow: optimization\nStatus: done\n');
});

test('created items linked to tracker artifacts stay single and retain explicitly confirmed progress', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const folder = path.join(root, '.scratch', 'created');
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'spec.md'), '# Created feature\nStatus: ready-for-agent\n');
    const board = createWorkbench(file, async () => ({ messageId: 'message-1', sessionId: 'session-1' }), { projectRoot: root });
    let state = await board.createWork({
        revision: 0, workflow: 'feature', title: 'Created feature',
        context: 'Spec: `.scratch/created/spec.md`'
    });
    assert.equal(state.items.length, 1);
    assert.equal(state.items[0].currentStepId, 'shape');
    assert.equal(state.items[0].project.source, '.scratch/created/spec.md');
    assert.equal(state.createdId, state.items[0].id);
    state = await board.startStep(operation(state));
    assert.equal(state.items.length, 1);
    assert.equal(state.items[0].status, 'awaiting-confirmation');
});

test('confirming a tracker folder saves the workflow link independently of the source file', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const board = createWorkbench(file, async () => ({ messageId: 'message-1', sessionId: 'session-1' }), { projectRoot: root });
    let state = await add(board);
    state = await board.startStep(operation(state));
    const folder = path.join(root, '.scratch', 'new-feature');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    const spec = path.join(folder, 'spec.md');
    await writeFile(spec, '# Tracker with a different title\n');
    await writeFile(path.join(folder, 'issues', '01-first.md'), '# First\n');
    const confirmation = { ...operation(state), confirmed: true, notes: 'Approved.' };
    for (const trackerFolder of ['.scratch/../outside', '.scratch/missing', '.scratch/new-feature/issues']) {
        await assert.rejects(board.completeStep({ ...confirmation, trackerFolder }), { code: 'INVALID_INPUT' });
    }
    state = await board.completeStep({ ...confirmation, trackerFolder: '.scratch/new-feature' });
    assert.equal(state.items.length, 1);
    assert.equal(state.items[0].trackerFolder, '.scratch/new-feature');
    assert.equal(state.items[0].project.tickets.length, 1);
    assert.equal(state.items[0].currentStepId, 'spec');
    assert.equal(JSON.parse(await readFile(file, 'utf8')).items[0].trackerFolder, '.scratch/new-feature');
    await rm(spec);
    await writeFile(path.join(folder, 'map.md'), '# Tracker map\n');
    const reopened = await createWorkbench(file, async () => assert.fail('Must not dispatch'), { projectRoot: root }).getState();
    assert.equal(reopened.items.length, 1);
    assert.equal(reopened.items[0].id, state.items[0].id);
    assert.equal(reopened.items[0].project.source, '.scratch/new-feature/map.md');
    assert.equal(reopened.items[0].project.tickets.length, 1);
});

test('older workflows recover a ticket link only from an unambiguous confirmed handoff', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const board = createWorkbench(file, async () => ({ messageId: 'message-1', sessionId: 'session-1' }), { projectRoot: root });
    let state = await add(board);
    const id = state.createdId;
    state = await board.startStep(operation(state));
    state = await board.completeStep({ ...operation(state), confirmed: true });
    state = await board.startStep(operation(state));
    for (const name of ['actual', 'other']) {
        const folder = path.join(root, '.scratch', name);
        await mkdir(path.join(folder, 'issues'), { recursive: true });
        await writeFile(path.join(folder, 'spec.md'), '# Not the dashboard title\n');
        await writeFile(path.join(folder, 'issues', '01-first.md'), '# First\n');
    }
    const notes = 'See [the spec](.scratch/actual/spec.md).';
    state = await board.completeStep({ ...operation(state), confirmed: true, notes });
    let work = state.items.find(item => item.id === id);
    assert.equal(work.currentStepId, 'tickets');
    assert.equal(work.project?.tickets[0].source, '.scratch/actual/issues/01-first.md');
    assert.equal(work.trackerFolder, undefined, 'Reading confirmed notes does not rewrite legacy workflow state');
    state = await board.updateOutcomeNotes({
        revision: state.revision, workId: id, historyIndex: 1, notes: `${notes} See also [.scratch/other/spec.md](.scratch/other/spec.md).`
    });
    work = state.items.find(item => item.id === id);
    assert.equal(work.project, undefined, 'Do not guess between two tracker references');
});

test('project scanning handles absent trackers, unknown status, maps, and read errors explicitly', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const board = createWorkbench(file, async () => 'unused', { projectRoot: root });
    assert.deepEqual((await board.getState()).projectWorkflows, []);
    const folder = path.join(root, '.scratch', 'investigation');
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Investigation\n\n## Notes\nStatus: done\n');
    let state = await board.getState();
    assert.equal(state.projectWorkflows[0].status, 'unknown');
    assert.equal(state.projectWorkflows[0].completed, false);
    assert.equal(state.projectWorkflows[0].source, '.scratch/investigation/map.md');
    assert.equal(state.items[0].currentStepId, 'shape');
    assert.deepEqual(state.items[0].inferredHistory, []);
    await writeFile(path.join(folder, 'map.md'), '# Investigation\nWorkflow: unsupported\n');
    await assert.rejects(board.getState(), { code: 'PROJECT_SCAN_ERROR' });
    await writeFile(path.join(folder, 'map.md'), '# Investigation\n');
    await writeFile(path.join(folder, 'issues'), 'Not a directory');
    await assert.rejects(board.getState(), { code: 'PROJECT_SCAN_ERROR' });
});

test('project scanning does not follow linked issue or tracker directories', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const folder = path.join(root, '.scratch', 'investigation');
    const board = createWorkbench(file, async () => 'unused', { projectRoot: root });
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Investigation');
    const type = process.platform === 'win32' ? 'junction' : 'dir';
    const outside = path.join(root, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, '01-hidden.md'), '# Not a linked ticket');
    await symlink(outside, path.join(folder, 'issues'), type);
    assert.deepEqual((await board.getState()).projectWorkflows[0].tickets, []);
    await rm(path.join(root, '.scratch'), { recursive: true });
    await symlink(outside, path.join(root, '.scratch'), type);
    assert.deepEqual((await board.getState()).projectWorkflows, []);
});

async function linkFile(t, target, link) {
    try {
        await symlink(target, link, 'file');
        return true;
    } catch (error) {
        if (process.platform !== 'win32' || error.code !== 'EPERM' || process.env.WORKBENCH_REQUIRE_FILE_SYMLINKS === '1') throw error;
        t.skip('Windows could not create a file symlink; enable Developer Mode or run on a symlink-capable runner.');
        return false;
    }
}

function operation(state) {
    const work = state.items[0];
    return {
        revision: state.revision, workId: work.id,
        stepId: work.currentStepId
    };
}

test('closing automatically updates all tracker statuses, preserves contents and history, and never invokes an agent', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const folder = path.join(root, '.scratch', 'close-me');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    const spec = '# Close me\n\nStatus: done\n\n## Notes\nStatus: keep body unchanged\n';
    const done = '# Done ticket\r\n\r\n**Status:** done\r\n\r\n## Notes\r\nKeep this.\r\n';
    const unknown = '# Ticket without status\n\n## Details\nKeep this too.\n';
    await writeFile(path.join(folder, 'spec.md'), spec);
    await writeFile(path.join(folder, 'issues', '01-done.md'), done);
    await writeFile(path.join(folder, 'issues', '02-unknown.md'), unknown);
    const board = createWorkbench(file, () => assert.fail('Closing must not invoke skills'), { projectRoot: root });
    let state = await board.getState();
    const workId = state.items[0].id;
    await assert.rejects(board.closeWork({ revision: state.revision, workId, confirmed: false }), { code: 'INVALID_INPUT' });
    assert.equal(await readFile(path.join(folder, 'spec.md'), 'utf8'), spec);
    const history = state.items[0].history;
    state = await board.closeWork({ revision: state.revision, workId, confirmed: true });
    assert.equal(state.items[0].closed, true);
    assert.deepEqual(state.items[0].history, history, 'Closing must not fabricate graph confirmations');
    assert.equal(state.items[0].project.closed, true);
    assert.equal(state.items[0].project.completed, false);
    assert.ok(state.items[0].project.tickets.every(ticket => ticket.status === "won't do"));
    assert.equal(await readFile(path.join(folder, 'spec.md'), 'utf8'), spec.replace('Status: done', "Status: won't do"));
    assert.equal(await readFile(path.join(folder, 'issues', '01-done.md'), 'utf8'), done.replace('**Status:** done', "**Status:** won't do"));
    assert.equal(await readFile(path.join(folder, 'issues', '02-unknown.md'), 'utf8'), unknown.replace('# Ticket without status\n', "# Ticket without status\nStatus: won't do\n"));
    await assert.rejects(board.startStep(operation(state)), { code: 'INVALID_STEP' });
    const reopened = createWorkbench(file, () => assert.fail('Reopening must not dispatch'), { projectRoot: root });
    assert.deepEqual(await reopened.initialize(), state);
    assert.deepEqual(await reopened.closeWork({ revision: state.revision, workId, confirmed: true }), state);
    await writeFile(file, JSON.stringify({ format: state.format, version: 2, revision: 0, items: [] }));
    assert.equal((await board.getState()).items[0].closed, true, 'Closure must also be discoverable from disk');
});

test('close failures remain open with a durable error and can be retried after correcting the source', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const folder = path.join(root, '.scratch', 'bad-close');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    const spec = '# Bad close\nStatus: ready-for-agent\n';
    const duplicate = '# Ticket\nStatus: ready-for-agent\nStatus: done\n';
    await writeFile(path.join(folder, 'spec.md'), spec);
    await writeFile(path.join(folder, 'issues', '01-ticket.md'), duplicate);
    const board = createWorkbench(file, () => assert.fail('Closing must not invoke skills'), { projectRoot: root });
    let state = await board.getState();
    const workId = state.items[0].id;
    await assert.rejects(board.closeWork({ revision: state.revision, workId, confirmed: true }), { code: 'CLOSE_FAILED' });
    state = await board.getState();
    assert.ok(!state.items[0].closed);
    assert.match(state.items[0].closeError, /Multiple header Status lines/);
    assert.equal(state.items[0].currentStepId, 'tickets');
    assert.equal(state.items[0].status, 'choosing');
    assert.equal(await readFile(path.join(folder, 'spec.md'), 'utf8'), spec);
    assert.equal(await readFile(path.join(folder, 'issues', '01-ticket.md'), 'utf8'), duplicate);
    assert.deepEqual(await createWorkbench(file, async () => 'unused', { projectRoot: root }).initialize(), state);
    assert.deepEqual(await readdir(folder), ['issues', 'spec.md']);
    await writeFile(path.join(folder, 'issues', '01-ticket.md'), '# Ticket\nStatus: ready-for-agent\n');
    state = await board.closeWork({ revision: state.revision, workId, confirmed: true });
    assert.equal(state.items[0].closed, true);
    assert.equal(state.items[0].closeError, null);
});

test('tracker closure rolls back file changes if dashboard commit fails and rejects unsafe paths', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const folder = path.join(root, '.scratch', 'rollback');
    await mkdir(folder, { recursive: true });
    const source = '.scratch/rollback/map.md';
    const contents = '# Map without a newline';
    await writeFile(path.join(root, source), contents);
    await assert.rejects(closeProjectWorkflow(root, { source, tickets: [] }, async () => {
        assert.match(await readFile(path.join(root, source), 'utf8'), /Status: won't do/);
        throw new Error('Dashboard unavailable');
    }), /Dashboard unavailable/);
    assert.equal(await readFile(path.join(root, source), 'utf8'), contents);
    assert.deepEqual(await readdir(folder), ['map.md']);
    await assert.rejects(closeProjectWorkflow(root, { source: '../state.json', tickets: [] }, () => assert.fail('Unsafe commit')), /Unsafe tracker path/);
});

test('tracker closure rejects a linked tracker file', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const source = '.scratch/rollback/map.md';
    await mkdir(path.dirname(path.join(root, source)), { recursive: true });
    if (!await linkFile(t, file, path.join(root, source))) return;
    await assert.rejects(closeProjectWorkflow(root, { source, tickets: [] }, () => assert.fail('Unsafe commit')), /symbolic-link tracker path/);
});

test('closing dashboard-only work preserves progress and blocks future skills', async t => {
    const { board, file } = await fixture(t, () => assert.fail('Closing must not invoke skills'));
    let state = await add(board);
    const workId = state.items[0].id;
    state = await board.closeWork({ revision: state.revision, workId, confirmed: true });
    assert.equal(state.items[0].closed, true);
    assert.equal(state.items[0].currentStepId, 'shape');
    assert.deepEqual(state.items[0].history, []);
    await assert.rejects(board.startStep(operation(state)), { code: 'INVALID_STEP' });
    assert.deepEqual(await createWorkbench(file, async () => 'unused').initialize(), state);
});

test('completed work and maps without tickets can close without being mistaken for successful completion', async t => {
    for (const [document, ticket] of [['spec.md', true], ['map.md', false]]) {
        await t.test(document, async t => {
            const { file } = await fixture(t);
            const root = path.dirname(file);
            const folder = path.join(root, '.scratch', 'finished');
            await mkdir(path.join(folder, 'issues'), { recursive: true });
            await writeFile(path.join(folder, document), '# Finished\nStatus: done\n');
            if (ticket) {
                await writeFile(path.join(folder, 'issues', '01-ticket.md'), '# Ticket\nStatus: done\n');
            }
            const board = createWorkbench(file, () => assert.fail('Closing must not dispatch'), { projectRoot: root });
            let state = await board.getState();
            assert.equal(state.items[0].project.completed, ticket);
            state = await board.closeWork({ revision: state.revision, workId: state.items[0].id, confirmed: true });
            assert.equal(state.items[0].closed, true);
            assert.equal(state.items[0].project.status, "won't do");
            assert.equal(state.items[0].project.completed, false);
        });
    }
});

test('all workflows traverse alternatives, ticket loops and review/fix merges with confirmed progress', async t => {
    const paths = {
        wayfinder: [
            ['chart']
        ],
        feature: [
            ['shape', 'spec', 'tickets', 'implement', 'implement', 'review', 'fix', 'review'],
            ['shape', 'spec', 'tickets', 'implement-spec', 'review']
        ],
        optimization: [
            ['baseline', 'approach', 'optimize', 'review', 'fix', 'review'],
            ['baseline', 'approach', 'spec', 'tickets', 'implement', 'implement', 'review'],
            ['baseline', 'approach', 'spec', 'tickets', 'implement-spec', 'review']
        ],
        simplification: [
            ['identify', 'scope', 'simplify', 'review', 'fix', 'review'],
            ['identify', 'scope', 'spec', 'tickets', 'implement', 'implement', 'review'],
            ['identify', 'scope', 'spec', 'tickets', 'implement-spec', 'review']
        ],
        architecture: [
            ['survey', 'design', 'spec', 'tickets', 'implement', 'implement', 'review', 'fix', 'review'],
            ['survey', 'design', 'spec', 'tickets', 'implement-spec', 'review']
        ]
    };
    for (const workflow of workflows) {
        for (const route of paths[workflow.id]) {
            await t.test(`${workflow.id}: ${route.join(' -> ')}`, async t => {
                const messages = [];
                const { board, file } = await fixture(t, async message => {
                    messages.push(message);
                    return { messageId: `message-${messages.length}`, sessionId: 'session-1' };
                });
                let state = await add(board, workflow.id);
                await assert.rejects(board.startStep({ ...operation(state), stepId: workflow.steps[1].id }), { code: 'INVALID_STEP' });
                for (const [index, stepId] of route.entries()) {
                    assert.equal(state.items[0].currentStepId, stepId);
                    const current = workflow.steps.find(step => step.id === stepId);
                    const nextStepId = route[index + 1] ?? null;
                    const input = operation(state);
                    await assert.rejects(board.confirmStep({ ...input, confirmed: true, notes: '' }));
                    state = await board.startStep(input);
                    assert.equal(messages.at(-1).previousSessionId, index === 0 ? null : 'session-1');
                    assert.equal(state.items[0].sessionId, 'session-1');
                    assert.ok(messages.at(-1).prompt.includes(`"${current.skill}" skill`));
                    assert.ok(messages.at(-1).prompt.includes('follow the active chat permission mode and its tool approval prompts'));
                    assert.ok(messages.at(-1).prompt.includes('Do not push, publish, or open a PR as part of this step'));
                    assert.equal(state.items[0].history.length, index);
                    assert.equal(state.items[0].status, 'awaiting-confirmation');
                    await assert.rejects(board.startStep(operation(state)), { code: 'STEP_BUSY' });
                    await assert.rejects(board.confirmStep({ ...operation(state), confirmed: false, notes: '' }));
                    await assert.rejects(board.confirmStep({ ...operation(state), confirmed: true, notes: '', nextStepId: 'not-an-edge' }), { code: 'INVALID_STEP' });
                    if (stepId === 'implement-spec') {
                        await assert.rejects(board.confirmStep({ ...operation(state), confirmed: true, notes: '', nextStepId: 'implement-spec' }), { code: 'INVALID_STEP' });
                    }
                    state = await board.confirmStep({ ...operation(state), confirmed: true, nextStepId, notes: `Verified ${current.id}; spec: .scratch/example/spec.md` });
                    if (nextStepId !== current.id) {
                        await assert.rejects(board.startStep({ ...input, revision: state.revision }), { code: 'INVALID_STEP' });
                    }
                }
                const reopened = createWorkbench(file, async () => assert.fail('Reopening must not dispatch'));
                await reopened.initialize();
                assert.deepEqual(await reopened.getState(), state);
                assert.equal(state.items[0].currentStepId, null);
                assert.equal(state.items[0].history.length, route.length);
                assert.ok(!state.items[0].context.includes('spec: .scratch/example/spec.md'));
                assert.ok(state.items[0].history.every(entry => entry.notes.includes('spec: .scratch/example/spec.md')
                    && Number.isFinite(Date.parse(entry.confirmedAt))));
                if (route.length > 1) {
                    assert.ok(messages.at(-1).prompt.includes('Outcomes confirmed by the user in earlier steps'));
                }
            });
        }
    }
});

test('delivery blocks same-item actions but preserves unrelated writes made before acknowledgment', async t => {
    let release;
    let entered;
    const sending = new Promise(resolve => { entered = resolve; });
    const { board, file } = await fixture(t, async () => {
        entered();
        return new Promise(resolve => { release = resolve; });
    });
    const state = await add(board);
    const second = createWorkbench(file, async () => assert.fail('Duplicate dispatch'), { lockWaitMs: 100 });
    await assert.rejects(second.createWork({ revision: 0, workflow: 'feature', title: 'Stale', context: '' }), { code: 'STALE_STATE' });
    const pending = board.startStep(operation(state));
    await sending;
    let written;
    try {
        const inFlight = await second.getState();
        assert.equal(inFlight.items[0].status, 'sending');
        assert.equal(inFlight.revision, state.revision + 1);
        await assert.rejects(second.startStep(operation(inFlight)), { code: 'STORAGE_BUSY' });
        await assert.rejects(second.allowRetry({ ...operation(inFlight), confirmed: true }), { code: 'STORAGE_BUSY' });
        await assert.rejects(second.completeStep({ ...operation(inFlight), confirmed: true }), { code: 'STORAGE_BUSY' });
        written = await add(second, 'feature', 'Unrelated work');
        assert.equal(written.items.find(work => work.id === state.items[0].id).status, 'sending');
    } finally {
        release({ messageId: 'message-1', sessionId: 'session-1' });
        await pending;
    }
    const acknowledged = await second.getState();
    assert.equal(acknowledged.revision, written.revision + 1);
    assert.equal(acknowledged.items.find(work => work.id === state.items[0].id).status, 'awaiting-confirmation');
    assert.ok(acknowledged.items.some(work => work.title === 'Unrelated work'));
    await second.allowRetry({ ...operation(acknowledged), confirmed: true });
});

test('uncertain delivery is visible and requires explicit recovery before retrying', async t => {
    let calls = 0;
    const { board } = await fixture(t, async () => {
        calls += 1;
        throw new Error('Session disconnected');
    });
    const state = await add(board);
    await assert.rejects(board.startStep(operation(state)), { code: 'DELIVERY_FAILED' });
    const failed = await board.getState();
    assert.equal(failed.items[0].status, 'delivery-uncertain');
    assert.equal(failed.items[0].history.length, 0);
    assert.match(failed.items[0].error, /Session disconnected/);
    await assert.rejects(board.startStep(operation(failed)), { code: 'STEP_BUSY' });
    await assert.rejects(board.allowRetry({ ...operation(failed), confirmed: false }));
    const recovered = await board.allowRetry({ ...operation(failed), confirmed: true });
    assert.equal(recovered.items[0].status, 'ready');
    assert.equal(calls, 1);
});

test('corrupt and unknown state is never overwritten', async t => {
    const { board, file } = await fixture(t);
    const good = JSON.parse(await readFile(file, 'utf8'));
    for (const contents of ['{broken', JSON.stringify({ ...good, format: 'unsupported-dashboard' }),
        JSON.stringify({ ...good, version: 99 }), JSON.stringify({ ...good, items: [{ workflow: 'feature' }] })]) {
        await writeFile(file, contents);
        await assert.rejects(board.initialize(), { code: 'CORRUPT_STATE' });
        await assert.rejects(add(board), { code: 'CORRUPT_STATE' });
        assert.equal(await readFile(file, 'utf8'), contents);
    }
});

test('invalid input and locked storage report errors without changing state', async t => {
    const { board, file } = await fixture(t);
    const before = await readFile(file, 'utf8');
    for (const input of [
        null, { revision: 0, workflow: 'unknown', title: 'x', context: '' },
        { revision: 0, workflow: 'feature', title: ' ', context: '' },
        { revision: 0, workflow: 'feature', title: 'x', context: 'x'.repeat(12001) },
        { revision: 0, workflow: 'feature', title: 'x', context: '', unexpected: true }
    ]) {
        await assert.rejects(board.createWork(input), { code: 'INVALID_INPUT' });
    }
    await mkdir(`${file}.lock`);
    await assert.rejects(add(board), { code: 'STORAGE_BUSY' });
    assert.equal(await readFile(file, 'utf8'), before);
});

test('reopening an existing dashboard reads it without taking the write lock', async t => {
    const { board, file } = await fixture(t);
    const before = await readFile(file, 'utf8');
    await mkdir(`${file}.lock`);
    t.after(() => rm(`${file}.lock`, { recursive: true, force: true }));
    await Promise.all([board.initialize(), board.initialize(), board.initialize()]);
    assert.equal(await readFile(file, 'utf8'), before);
});

test('writers wait briefly for a lock held by another provider', async t => {
    const { board, file } = await fixture(t);
    await mkdir(`${file}.lock`);
    setTimeout(() => rm(`${file}.lock`, { recursive: true, force: true }), 150);
    await add(board);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).items.length, 1);
});

test('HTTP UI serves local assets and protects state mutations with same-origin tokens', async t => {
    const { board } = await fixture(t);
    const errors = [];
    const live = await serveWorkbench(board, async error => { errors.push(error); });
    t.after(() => live.close());
    const page = await fetch(live.url);
    const html = await page.text();
    const token = html.match(/name="workbench-token" content="([^"]+)"/)[1];
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal((await fetch(new URL('client.mjs', live.url))).status, 200);
    assert.equal((await fetch(new URL('dashboard-refresh.mjs', live.url))).status, 200);
    assert.equal((await fetch(new URL('graph.mjs', live.url))).status, 200);
    assert.equal((await fetch(new URL('step-state.mjs', live.url))).status, 200);
    assert.equal((await fetch(new URL('workflows.mjs', live.url))).status, 200);
    const createUrl = new URL('api/create', live.url);
    const body = JSON.stringify({ revision: 0, workflow: 'feature', title: '<script>not executable</script>', context: '' });
    assert.equal((await fetch(createUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).status, 403);
    const headers = { 'Content-Type': 'application/json', 'X-Workbench-Token': token };
    assert.equal((await fetch(createUrl, { method: 'POST', headers: { ...headers, Origin: 'https://unrelated.example' }, body })).status, 403);
    const response = await fetch(createUrl, { method: 'POST', headers, body });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).items[0].title, '<script>not executable</script>');
    assert.equal((await fetch(createUrl, { method: 'POST', headers, body: '{broken' })).status, 400);
    assert.equal((await fetch(new URL('api/state', live.url))).status, 403);
    assert.deepEqual(errors, [], 'Rejected client requests are answered, not reported as provider errors');
});

test('unexpected server failures are still reported to the provider log', async t => {
    const errors = [];
    const failing = { getState: async () => { throw new Error('Disk unavailable'); } };
    const live = await serveWorkbench(failing, async error => { errors.push(error); });
    t.after(() => live.close());
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const response = await fetch(new URL('api/state', live.url), { headers: { 'X-Workbench-Token': token } });
    assert.equal(response.status, 500);
    assert.deepEqual(errors.map(error => error.message), ['Disk unavailable']);
});

test('document routes share the dashboard shell and read only discovered specs and tickets through the authenticated API', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const folder = path.join(root, '.scratch', 'ticket-viewer');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'spec.md'), '# Viewer\nStatus: ready-for-agent\n');
    const source = '.scratch/ticket-viewer/issues/01-ticket.MD';
    const contents = '# <script>not executable</script>\nStatus: ready-for-agent\n\n## Details\nFull ticket text.\n';
    await writeFile(path.join(root, source), contents);
    const board = createWorkbench(file, () => assert.fail('Reading tickets must not dispatch'), { projectRoot: root });
    const live = await serveWorkbench(board, async () => {});
    t.after(() => live.close());
    const html = await (await fetch(new URL('ticket.html', live.url))).text();
    assert.equal(html, await (await fetch(live.url)).text());
    const token = html.match(/name="workbench-token" content="([^"]+)"/)[1];
    assert.ok(token && token !== '__REQUEST_TOKEN__');
    const headers = { 'X-Workbench-Token': token };
    const url = new URL(`api/ticket?${new URLSearchParams({ source })}`, live.url);
    assert.equal((await fetch(url)).status, 403);
    assert.equal((await fetch(url, { headers: { ...headers, Origin: 'https://unrelated.example' } })).status, 403);
    let response = await fetch(url, { headers });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        title: '<script>not executable</script>', source, status: 'ready-for-agent', contents
    });
    const specSource = '.scratch/ticket-viewer/spec.md';
    response = await fetch(new URL(`api/document?${new URLSearchParams({ source: specSource })}`, live.url), { headers });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        title: 'Viewer', source: specSource, status: 'ready-for-agent', contents: '# Viewer\nStatus: ready-for-agent\n'
    });
    for (const invalid of ['../state.json', '.scratch/ticket-viewer/issues/02-missing.md']) {
        response = await fetch(new URL(`api/ticket?${new URLSearchParams({ source: invalid })}`, live.url), { headers });
        assert.equal(response.status, 404);
    }
    assert.equal((await fetch(new URL(`api/ticket?source=${source}&source=${source}`, live.url), { headers })).status, 400);
    assert.equal((await fetch(new URL('ticket.mjs', live.url))).status, 200);
    assert.equal((await fetch(new URL('markdown.mjs', live.url))).status, 200);
    assert.equal((await fetch(new URL('vendor/markdown-it.mjs', live.url))).status, 200);
});

test('authenticated document routes do not serve a linked ticket file', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const source = '.scratch/ticket-viewer/issues/01-ticket.md';
    await mkdir(path.dirname(path.join(root, source)), { recursive: true });
    await writeFile(path.join(root, '.scratch/ticket-viewer/spec.md'), '# Viewer');
    const target = path.join(root, 'outside.md');
    await writeFile(target, '# Linked contents');
    if (!await linkFile(t, target, path.join(root, source))) return;
    const live = await serveWorkbench(createWorkbench(file, assert.fail, { projectRoot: root }), assert.fail);
    t.after(() => live.close());
    const html = await (await fetch(live.url)).text();
    const token = html.match(/name="workbench-token" content="([^"]+)"/)[1];
    const url = new URL(`api/ticket?${new URLSearchParams({ source })}`, live.url);
    assert.equal((await fetch(url, { headers: { 'X-Workbench-Token': token } })).status, 404);
});

test('a provider interruption preserves progress and requires verification notes to confirm', async t => {
    const { board, file } = await fixture(t);
    await add(board);
    const persisted = JSON.parse(await readFile(file, 'utf8'));
    persisted.items[0].status = 'sending';
    await writeFile(file, JSON.stringify(persisted));
    const lock = `${file}.delivery-${createHash('sha256').update(persisted.items[0].id).digest('hex')}.lock`;
    await mkdir(lock);
    const reopened = createWorkbench(file, async () => assert.fail('Must not resend on reopen'));
    const recovered = await reopened.initialize();
    assert.equal(recovered.items[0].history.length, 0);
    await assert.rejects(reopened.confirmStep({ ...operation(recovered), confirmed: true, notes: 'Verified.' }), { code: 'STORAGE_BUSY' });
    await rmdir(lock);
    await assert.rejects(reopened.confirmStep({ ...operation(recovered), confirmed: true, notes: '' }));
    const confirmed = await reopened.confirmStep({
        ...operation(recovered), confirmed: true, notes: 'Checked the conversation and verified the result.'
    });
    assert.equal(confirmed.items[0].history.length, 1);
    assert.equal(confirmed.items[0].status, 'ready');
});

test('branch and loop choices are explicit, persisted, and cannot dispatch alternative paths', async t => {
    const { board, file } = await fixture(t);
    let state = await add(board);
    for (const stepId of ['shape', 'spec', 'tickets']) {
        state = await board.startStep(operation(state));
        if (stepId === 'tickets') {
            await assert.rejects(board.confirmStep({ ...operation(state), confirmed: true, notes: '' }), { code: 'INVALID_STEP' });
        }
        state = await board.confirmStep({
            ...operation(state), confirmed: true, notes: '', nextStepId: { shape: 'spec', spec: 'tickets', tickets: 'implement' }[stepId]
        });
    }
    await assert.rejects(board.startStep({ ...operation(state), stepId: 'implement-spec' }), { code: 'INVALID_STEP' });
    state = await board.startStep(operation(state));
    await assert.rejects(board.confirmStep({ ...operation(state), confirmed: true, notes: '' }), { code: 'INVALID_STEP' });
    state = await board.confirmStep({ ...operation(state), confirmed: true, notes: 'Ticket 01 done; ticket 02 remains.', nextStepId: 'implement' });
    const reopened = createWorkbench(file, async () => ({ messageId: 'message-2', sessionId: 'session-1' }));
    state = await reopened.initialize();
    assert.equal(state.items[0].currentStepId, 'implement');
    assert.deepEqual({ ...state.items[0].history.at(-1), confirmedAt: undefined },
        { stepId: 'implement', nextStepId: 'implement', notes: 'Ticket 01 done; ticket 02 remains.', confirmedAt: undefined });
    state = await reopened.startStep(operation(state));
    state = await reopened.confirmStep({ ...operation(state), confirmed: true, notes: 'All tickets done.', nextStepId: 'review' });
    await assert.rejects(reopened.startStep({ ...operation(state), stepId: 'implement-spec' }), { code: 'INVALID_STEP' });
});

test('completing a step in the chat advances single paths and waits for an explicit chart choice on branches', async t => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'workbench-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const file = path.join(directory, 'state.json');
    const released = [];
    const board = createWorkbench(file, async () => ({ messageId: 'message-1', sessionId: 'session-1' }), { release: async id => { released.push(id); } });
    await board.initialize();
    let state = await add(board);
    state = await board.startStep(operation(state));
    state = await board.completeStep({ ...operation(state), confirmed: true, notes: 'Shape agreed.' });
    assert.equal(state.items[0].currentStepId, 'spec');
    assert.equal(state.items[0].status, 'ready');
    assert.deepEqual(released, ['session-1']);
    for (const [stepId, status] of [['spec', 'ready'], ['tickets', 'choosing']]) {
        state = await board.startStep(operation(state));
        state = await board.completeStep({ ...operation(state), confirmed: true });
        assert.equal(state.items[0].status, status, `${stepId} ${status === 'choosing' ? 'branches, so it waits for a choice' : 'has one path'}`);
    }
    assert.equal(state.items[0].currentStepId, 'tickets');
    await assert.rejects(board.startStep(operation(state)));
    await assert.rejects(board.allowRetry({ ...operation(state), confirmed: true }));
    await assert.rejects(board.confirmStep({ ...operation(state), confirmed: true, notes: '', nextStepId: 'implement' }));
    await assert.rejects(board.choosePath({ ...operation(state), nextStepId: 'review' }), { code: 'INVALID_STEP' });
    const reopened = createWorkbench(file, async () => ({ messageId: 'message-2', sessionId: 'session-1' }));
    state = await reopened.initialize();
    assert.equal(state.items[0].status, 'choosing', 'the pending choice survives a restart');
    state = await reopened.choosePath({ ...operation(state), nextStepId: 'implement-spec' });
    assert.equal(state.items[0].currentStepId, 'implement-spec');
    assert.equal(state.items[0].status, 'ready');
    assert.equal(state.items[0].pendingOutcome, undefined);
    assert.deepEqual(state.items[0].history.map(entry => [entry.stepId, entry.nextStepId]),
        [['shape', 'spec'], ['spec', 'tickets'], ['tickets', 'implement-spec']]);
    assert.equal(state.items[0].history[0].notes, 'Shape agreed.');
    await assert.rejects(reopened.choosePath({ ...operation(state), nextStepId: 'review' }), { code: 'INVALID_STEP' });
});

test('restoring chat reopens the same delivery before the next step starts', async t => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'workbench-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const file = path.join(directory, 'state.json');
    let deliveries = 0;
    const send = async () => ({ messageId: `message-${++deliveries}`, sessionId: `session-${deliveries}` });
    const restore = (board, state, restoreId = state.items[0].chatRestore.id) =>
        board.restoreChat({ revision: state.revision, workId: state.items[0].id, restoreId });
    const complete = (board, state) => board.completeStep({ ...operation(state), confirmed: true, notes: 'Completed by mistake.' });
    let board = createWorkbench(file, send);
    await board.initialize();
    let state = await board.startStep(operation(await add(board)));
    state = await complete(board, state);
    const first = state.items[0].chatRestore.id;
    board = createWorkbench(file, send);
    state = await restore(board, await board.initialize());
    assert.deepEqual([state.items[0].currentStepId, state.items[0].status, state.items[0].sessionId,
        state.items[0].messageId, state.items[0].history], ['shape', 'awaiting-confirmation', 'session-1', 'message-1', []]);
    assert.equal(deliveries, 1, 'Restoring does not send the skill again');

    state = await complete(board, state);
    await assert.rejects(restore(board, state, first), { code: 'INVALID_STEP' });
    state = await complete(board, await board.startStep(operation(state)));
    state = await complete(board, await board.startStep(operation(state)));
    assert.equal(state.items[0].status, 'choosing');
    state = await restore(board, state);
    assert.equal(state.items[0].pendingOutcome, undefined);
    assert.equal(state.items[0].history.length, 2);
    state = await complete(board, state);
    state = await board.choosePath({ ...operation(state), nextStepId: 'implement-spec' });
    state = await restore(board, state);
    assert.equal(state.items[0].currentStepId, 'tickets');
    assert.equal(state.items[0].sessionId, 'session-3');
    state = await complete(board, state);
    state = await board.choosePath({ ...operation(state), nextStepId: 'implement-spec' });
    const latest = state.items[0].chatRestore.id;
    state = await board.startStep(operation(state));
    await assert.rejects(restore(board, state, latest), { code: 'INVALID_STEP' });
    state = await complete(board, state);
    const closed = state.items[0].chatRestore.id;
    state = await board.closeWork({ revision: state.revision, workId: state.items[0].id, confirmed: true });
    await assert.rejects(restore(board, state, closed), { code: 'INVALID_STEP' });
});

test('HTTP choices report acceptance only for terminal workflow choices', async t => {
    const { board } = await fixture(t);
    const live = await serveWorkbench(board, assert.fail);
    t.after(() => live.close());
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const choose = input => fetch(new URL('api/choose', live.url), {
        method: 'POST',
        headers: { 'X-Workbench-Token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify(input)
    });

    let state = await add(board);
    for (const step of ['shape', 'spec', 'tickets', 'implement-spec', 'review']) {
        assert.equal(state.items[0].currentStepId, step);
        state = await board.startStep(operation(state));
        state = await board.completeStep({ ...operation(state), confirmed: true });
        if (step === 'tickets') {
            const response = await choose({ ...operation(state), nextStepId: 'implement-spec' });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('X-Workbench-Acceptance'), null);
            state = await response.json();
        }
    }

    const terminal = { ...operation(state), nextStepId: null };
    const rejected = await choose({ ...terminal, revision: terminal.revision - 1 });
    assert.equal(rejected.status, 409);
    assert.equal(rejected.headers.get('X-Workbench-Acceptance'), 'rejected');
    assert.equal((await rejected.json()).code, 'STALE_STATE');
    assert.equal((await board.getState()).items[0].currentStepId, 'review');

    const saved = await choose(terminal);
    assert.equal(saved.status, 200);
    assert.equal(saved.headers.get('X-Workbench-Acceptance'), 'saved');
    assert.equal((await saved.json()).items[0].currentStepId, null);
    state = await board.getState();
    assert.equal(state.items[0].currentStepId, null);
    assert.equal(state.items[0].completionSummary, undefined);
});

for (const failure of ['snapshot', 'lock cleanup']) test(`final acceptance survives a post-save ${failure} failure`, async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-summary-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'example');
    const issues = path.join(folder, 'issues');
    await mkdir(issues, { recursive: true });
    const spec = path.join(folder, 'spec.md');
    const specContents = '# Example work\nStatus: ready\n';
    await writeFile(spec, specContents);
    await writeFile(path.join(issues, '01-ticket.md'), '# Ticket\nStatus: done\n');
    const source = '.scratch/example/issues/workflow-completion-summary.md';
    const contents = '## Delivered\n\n- **Verified** the change.\n';
    const started = Promise.withResolvers();
    const finish = Promise.withResolvers();
    let write = false;
    let summaryCalls = 0;
    const stateFile = path.join(root, 'state.json');
    const git = (...args) => promisify(execFile)('git', args, { cwd: root });
    let deliveryLock;
    const board = createWorkbench(stateFile, async () => ({ sessionId: 'review-session', messageId: 'm' }), {
        projectRoot: root,
        manageWorkflowBranches: failure === 'lock cleanup',
        summarize: async (id, prompt) => {
            summaryCalls += 1;
            assert.equal(id, 'review-session');
            assert.ok(prompt.includes(source));
            if (write) {
                started.resolve();
                await finish.promise;
                await writeFile(path.join(root, source), contents);
                if (failure === 'snapshot') await writeFile(spec, `${specContents}Workflow: invalid\n`);
                else await writeFile(path.join(deliveryLock, 'obstruct-cleanup'), '');
            }
        }
    });
    if (failure === 'lock cleanup') {
        await git('init', '-q', '-b', 'main');
        await git('config', 'user.name', 'Test');
        await git('config', 'user.email', 'test@example.com');
    }
    let state = await board.initialize();
    assert.equal(state.items[0].currentStepId, 'review');
    if (failure === 'lock cleanup') {
        await git('add', '.');
        await git('commit', '-qm', 'Base');
    }
    state = await board.startStep({ ...operation(state), ...(failure === 'lock cleanup' && { workflowBranch: 'workflow' }) });
    state = await board.completeStep({ ...operation(state), confirmed: true });
    const workIdHash = createHash('sha256').update(state.items[0].id).digest('hex');
    deliveryLock = `${stateFile}.delivery-${workIdHash}.lock`;
    await assert.rejects(board.finishWorkflow(operation(state)), { code: 'SUMMARY_FAILED' });
    assert.equal((await board.getState()).items[0].status, 'choosing');
    await assert.rejects(board.getDocument({ source }), { code: 'NOT_FOUND' });
    const reported = [];
    const live = await serveWorkbench(board, error => { reported.push(error); });
    t.after(() => live.close());
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const finishUrl = new URL('api/finish-workflow', live.url);
    write = true;
    const accepting = fetch(finishUrl, {
        method: 'POST',
        headers: { 'X-Workbench-Token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify(operation(state)),
        signal: AbortSignal.timeout(10_000)
    });
    try {
        const earlyResponse = await Promise.race([started.promise, accepting]);
        if (earlyResponse) assert.fail(`Finish returned before starting the summary (${earlyResponse.status}): ${await earlyResponse.text()}`);
        assert.equal((await board.getState()).items[0].currentStepId, 'review');
    } finally {
        finish.resolve();
    }
    const response = await accepting;
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('X-Workbench-Acceptance'), 'saved');
    const { error } = await response.json();
    assert.match(error, failure === 'snapshot' ? /Unknown Workflow: invalid/ : /rmdir.*close all Workbench instances.*lock recovery/i);
    assert.equal(reported.length, 1);
    if (failure === 'snapshot') await writeFile(spec, specContents);
    state = await board.getState();
    assert.equal(state.items[0].currentStepId, null);
    assert.equal(state.items[0].completionSummary, source);
    assert.deepEqual(state.items[0].project.tickets.map(ticket => ticket.number), [1]);
    assert.equal((await board.getDocument({ source })).contents, contents);
    if (failure === 'lock cleanup') {
        const deliver = action => board.workflowDelivery({ revision: state.revision, workId: state.items[0].id, action, confirmed: true });
        await assert.rejects(deliver('commit'), { code: 'STORAGE_BUSY', message: /lock recovery.*user guide/i });
        await rm(path.join(deliveryLock, 'obstruct-cleanup'));
        await rmdir(deliveryLock);
        assert.ok((await deliver('commit')).commit);
        assert.deepEqual(await deliver('merge'), { merged: true });
        assert.equal((await git('show', `main:${source}`)).stdout, contents);
        assert.equal(summaryCalls, 2, 'Delivery did not repeat either summary attempt');
        const rejected = await fetch(finishUrl, { method: 'POST' });
        assert.equal(rejected.status, 403);
        assert.equal(rejected.headers.get('X-Workbench-Acceptance'), 'rejected');
    }
});

test('a choosing state without its pending outcome is reported as corrupt', async t => {
    const { board, file } = await fixture(t);
    let state = await add(board);
    for (const stepId of ['shape', 'spec', 'tickets']) {
        state = await board.startStep(operation(state));
        state = await board.completeStep({ ...operation(state), confirmed: true });
    }
    const saved = JSON.parse(await readFile(file, 'utf8'));
    delete saved.items[0].pendingOutcome;
    await writeFile(file, JSON.stringify(saved));
    await assert.rejects(createWorkbench(file, async () => ({})).initialize());
});

test('version 1 progress migrates without losing current delivery, outcomes, or completion', async t => {
    const { file } = await fixture(t);
    const items = [
        { workflow: 'feature', completed: 3, status: 'awaiting-confirmation', currentStepId: 'implement' },
        { workflow: 'optimization', completed: 3, status: 'ready', currentStepId: 'review' },
        { workflow: 'simplification', completed: 4, status: 'ready', currentStepId: null },
        { workflow: 'architecture', completed: 4, status: 'delivery-uncertain', currentStepId: 'implement' }
    ];
    const legacy = {
        format: 'workbench-dashboard', version: 1, revision: 12,
        items: items.map(({ currentStepId, ...item }, i) => ({
            ...item, id: `legacy-${i}`, title: 'Existing work', context: 'Existing outcomes',
            messageId: item.status === 'ready' ? null : 'old-message', error: null, updatedAt: new Date().toISOString()
        }))
    };
    await writeFile(file, JSON.stringify(legacy));
    const board = createWorkbench(file, async () => assert.fail('Migration must not send'));
    const state = await board.initialize();
    assert.equal(state.version, 2);
    assert.equal(state.revision, 12);
    for (const [index, expected] of items.entries()) {
        assert.equal(state.items[index].currentStepId, expected.currentStepId);
        assert.equal(state.items[index].history.length, expected.completed);
        assert.equal(state.items[index].status, expected.status);
        assert.equal(state.items[index].context, 'Existing outcomes');
        assert.equal(state.items[index].messageId, legacy.items[index].messageId);
    }
    assert.equal(JSON.parse(await readFile(file, 'utf8')).version, 2);
    const before = await readFile(file, 'utf8');
    const corrupt = JSON.parse(before);
    corrupt.items[0].history[1].nextStepId = 'implement-spec';
    await writeFile(file, JSON.stringify(corrupt));
    await assert.rejects(board.initialize(), { code: 'CORRUPT_STATE' });
    assert.equal(await readFile(file, 'utf8'), JSON.stringify(corrupt));
});

async function tracker(root, name, spec, tickets) {
    const folder = path.join(root, '.scratch', name);
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'spec.md'), spec);
    for (const [file, contents] of Object.entries(tickets)) {
        await writeFile(path.join(folder, 'issues', file), contents);
    }
}

test('ticket frontier follows blocking edges, triage labels, and done or dropped tickets', async t => {
    assert.deepEqual(parseBlockers('None (can start immediately).'), []);
    assert.deepEqual(parseBlockers('01: First; 05: Fifth, #07, 05: again'), [1, 5, 7]);
    assert.deepEqual(parseBlockers(undefined), []);
    const { file } = await fixture(t);
    const root = path.dirname(file);
    await tracker(root, 'frontier', '# Frontier\n\nStatus: ready-for-agent\n', {
        '01-base.md': '# Base\n\n**Status:** done\n**Blocked by:** None (can start immediately).\n',
        '02-next.md': '# Next\n\n**Status:** ready-for-agent\n**Blocked by:** [01: Base](01-base.md).\n',
        '03-later.md': '# Later\n\n**Status:** ready-for-agent\n**Blocked by:** [01: Base, 06 checks](01-base.md); [#02: Next](02-next.md), #01\n',
        '04-triage.md': '# Triage\n\n**Status:** needs-info\n**Blocked by:** None\n',
        '05-active.md': '# Active\n\nStatus: in-progress\n**Worktree:** ../frontier-ticket-05\n**Blocked by:** None\nBlocked by: 01\n',
        '06-dropped.md': '# Dropped\n\nStatus: wontfix\n\n## Notes\n**Blocked by:** 99\n'
    });
    const board = createWorkbench(file, () => assert.fail('Scanning must not dispatch'), { projectRoot: root });
    const tickets = (await board.getState()).projectWorkflows[0].tickets;
    assert.deepEqual(tickets.map(ticket => [ticket.number, ticket.blockedBy]),
        [[1, []], [2, [1]], [3, [1, 2]], [4, []], [5, []], [6, []]]);
    assert.equal(tickets[4].worktree, '../frontier-ticket-05');
    const groups = ticketGroups(tickets);
    const numbers = key => groups[key].map(ticket => ticket.number);
    assert.deepEqual([numbers('ready'), numbers('active'), numbers('blocked'), numbers('done'), numbers('dropped')],
        [[2], [5], [3, 4], [1], [6]]);
    assert.deepEqual(groups.blocked.map(ticket => ticket.waitingOn), [[2], []]);
});

test('Wayfinder blocks a ticket without a dependency declaration', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-wayfinder-missing-dependencies-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'route');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Destination\nDecide.\n\n## Notes\n\n## Decisions so far\n\n## Fog\n\n## Out of scope\nNone.\n');
    const ticket = path.join(folder, 'issues', '01-first.md');
    await writeFile(ticket, '# First\nType: task\nStatus: open\n');
    await writeFile(path.join(folder, 'issues', '02-ready.md'), '# Ready\nType: task\nStatus: open\nBlocked by: None\n');
    const board = createWorkbench(path.join(root, 'state.json'), async message =>
        ({ messageId: 'message', sessionId: message.acquireSessionId() }), { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/route' });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'one' });
    await assert.rejects(board.startStep({ ...input('one'), ticketSource: '.scratch/route/issues/01-first.md' }), /Blocked by|dependency/i);
    assert.match(await readFile(ticket, 'utf8'), /Status: open/);
    state = await board.startStep(input('one'));
    assert.equal(state.items.find(work => work.id === workId).wayfinderClaim.source, '.scratch/route/issues/02-ready.md');
});

test('Wayfinder refuses to claim a ticket with duplicate dependency declarations', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-wayfinder-dependencies-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'route');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), [
        '# Route', 'Workflow: wayfinder', 'Status: in progress', '',
        '## Destination', 'Decide.', '', '## Notes', '', '## Decisions so far', '',
        '## Fog', '', '## Out of scope', 'Implementation.'
    ].join('\n'));
    const ticket = '# First\nType: task\nStatus: open\nBlocked by: None\n**Blocked by:** 02\n';
    const first = path.join(folder, 'issues', '01-first.md');
    await writeFile(first, ticket);
    await writeFile(path.join(folder, 'issues', '02-second.md'), '# Second\nType: task\nStatus: open\nBlocked by: None\n');
    const sent = [];
    const board = createWorkbench(path.join(root, 'state.json'), async message => {
        sent.push(message);
        return { messageId: 'message', sessionId: message.acquireSessionId() };
    }, { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = stepId => ({ revision: state.revision, workId, stepId });
    state = await board.startStep(input('chart'));
    state = await board.completeStep({ ...input('chart'), confirmed: true, trackerFolder: '.scratch/route' });
    state = await board.choosePath({ ...input('chart'), nextStepId: 'one' });
    await assert.rejects(board.startStep({ ...input('one'), ticketSource: '.scratch/route/issues/01-first.md' }),
        /multiple.*Blocked by/i);
    assert.equal(await readFile(first, 'utf8'), ticket);
    assert.equal(sent.length, 1);
    state = await board.startStep(input('one'));
    assert.equal(state.items.find(work => work.id === workId).wayfinderClaim.source, '.scratch/route/issues/02-second.md');
});

test('Wayfinder shows dropped tickets with malformed dependencies as closed', () => {
    const groups = ticketGroups([
        { number: 1, title: 'Dropped', status: 'out-of-scope', wayfinder: true, blockedBy: [], dependencyError: 'Multiple Blocked by declarations' },
        { number: 2, title: 'Invalidated', status: 'invalidated', wayfinder: true, blockedBy: [], dependencyError: 'Multiple Blocked by declarations' },
        { number: 3, title: 'Dependent', status: 'open', wayfinder: true, blockedBy: [1] }
    ]);
    assert.deepEqual(groups.dropped.map(ticket => ticket.number), [1, 2]);
    assert.deepEqual(groups.blocked.map(ticket => ticket.number), [3]);
});

test('Wayfinder finishes with invalidated or out-of-scope tickets with malformed dependencies', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-wayfinder-dropped-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'route');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), [
        '# Route', 'Workflow: wayfinder', 'Status: in progress', '',
        '## Destination', 'Decide.', '', '## Notes', '', '## Decisions so far', '',
        '## Fog', '', '## Out of scope', 'Implementation.'
    ].join('\n'));
    const decision = path.join(folder, 'issues', '01-decision.md');
    const resolved = blocked => `# Decision\nType: task\nStatus: resolved\nBlocked by: ${blocked}\n\n## Answer\nDone.\n`;
    await writeFile(decision, resolved('02'));
    await writeFile(path.join(folder, 'issues', '02-dropped.md'),
        '# Dropped\nType: task\nStatus: out-of-scope\nBlocked by: None\nBlocked by: 03\n');
    await writeFile(path.join(folder, 'issues', '03-invalidated.md'),
        '# Invalidated\nType: task\nStatus: invalidated\nBlocked by: None\nBlocked by: 02\n');
    const board = createWorkbench(path.join(root, 'state.json'), async message =>
        ({ messageId: 'message', sessionId: message.acquireSessionId() }), { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = () => ({ revision: state.revision, workId, stepId: 'chart' });
    state = await board.startStep(input());
    state = await board.completeStep({ ...input(), confirmed: true, trackerFolder: '.scratch/route' });
    await assert.rejects(board.finishWorkflow(input()), { code: 'WAYFINDER_ROUTE_BLOCKED' });
    await writeFile(decision, resolved('None'));
    state = await board.finishWorkflow(input());
    assert.equal(state.items.find(work => work.id === workId).currentStepId, null);
});

test('Wayfinder cannot finish while a resolved ticket has duplicate dependency declarations', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-wayfinder-finish-dependencies-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'route');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), [
        '# Route', 'Workflow: wayfinder', 'Status: in progress', '',
        '## Destination', 'Decide.', '', '## Notes', '', '## Decisions so far', '',
        '## Fog', '', '## Out of scope', 'Implementation.'
    ].join('\n'));
    await writeFile(path.join(folder, 'issues', '01-first.md'),
        '# First\nType: task\nStatus: resolved\nBlocked by: None\nBlocked by: 02\n\n## Answer\nDone.\n');
    await writeFile(path.join(folder, 'issues', '02-second.md'),
        '# Second\nType: task\nStatus: resolved\nBlocked by: None\n\n## Answer\nDone.\n');
    const board = createWorkbench(path.join(root, 'state.json'), async message =>
        ({ messageId: 'message', sessionId: message.acquireSessionId() }), { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = () => ({ revision: state.revision, workId, stepId: 'chart' });
    state = await board.startStep(input());
    state = await board.completeStep({ ...input(), confirmed: true, trackerFolder: '.scratch/route' });
    await assert.rejects(board.finishWorkflow(input()), { code: 'WAYFINDER_ROUTE_BLOCKED' });
    assert.equal((await board.getState()).items.find(work => work.id === workId).currentStepId, 'chart');
});

test('Wayfinder cannot finish while a resolved ticket lacks a dependency declaration', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-wayfinder-finish-missing-dependencies-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const folder = path.join(root, '.scratch', 'route');
    await mkdir(path.join(folder, 'issues'), { recursive: true });
    await writeFile(path.join(folder, 'map.md'), '# Route\nWorkflow: wayfinder\nStatus: in progress\n\n## Destination\nDecide.\n\n## Notes\n\n## Decisions so far\n\n## Fog\n\n## Out of scope\nNone.\n');
    const ticket = path.join(folder, 'issues', '01-first.md');
    await writeFile(ticket, '# First\nType: task\nStatus: resolved\n\n## Answer\nDone.\n');
    const board = createWorkbench(path.join(root, 'state.json'), async message =>
        ({ messageId: 'message', sessionId: message.acquireSessionId() }), { projectRoot: root });
    await board.initialize();
    let state = await board.createWork({ revision: (await board.getState()).revision,
        workflow: 'wayfinder', title: 'Route', context: 'Decide.' });
    const workId = state.createdId;
    const input = () => ({ revision: state.revision, workId, stepId: 'chart' });
    state = await board.startStep(input());
    state = await board.completeStep({ ...input(), confirmed: true, trackerFolder: '.scratch/route' });
    await assert.rejects(board.finishWorkflow(input()), { code: 'WAYFINDER_ROUTE_BLOCKED' });
    await writeFile(ticket, '# First\nType: task\nStatus: resolved\nBlocked by: None\n\n## Answer\nDone.\n');
    state = await board.finishWorkflow(input());
    assert.equal(state.items.find(work => work.id === workId).currentStepId, null);
});

test('Wayfinder accepts title-labelled ticket links as decision dependencies', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    await tracker(root, 'route', '# Route\nWorkflow: wayfinder\nStatus: in progress\n', {
        '01-scenarios.md': '# Scenarios\nType: task\nStatus: resolved\nBlocked by: None\n',
        '02-inventory.md': '# Inventory\nType: task\nStatus: open\nBlocked by: None\n',
        '03-tracking.md': '# Tracking\nType: task\nStatus: open\nBlocked by: [Scenarios](01-scenarios.md), [Inventory](02-inventory.md)\n'
    });
    let project = (await scanProjectWorkflows(root)).find(item => item.folder === '.scratch/route');
    let ticket = project.tickets.find(item => item.number === 3);
    assert.deepEqual(ticket.blockedBy, [1, 2]);
    assert.equal(ticket.dependencyError, undefined);
    assert.equal(readyWayfinderTickets(project.tickets).some(item => item.number === 3), false);
    await assert.rejects(claimWayfinderTicket(root, project, ticket.source, 'owner'), /blocked|ready/i);
    const inventory = path.join(root, '.scratch', 'route', 'issues', '02-inventory.md');
    await writeFile(inventory, (await readFile(inventory, 'utf8')).replace('Status: open', 'Status: resolved'));
    project = (await scanProjectWorkflows(root)).find(item => item.folder === '.scratch/route');
    ticket = project.tickets.find(item => item.number === 3);
    assert.equal(readyWayfinderTickets(project.tickets).some(item => item.number === 3), true);
    await claimWayfinderTicket(root, project, ticket.source, 'owner');
    assert.match(await readFile(path.join(root, '.scratch', 'route', 'issues', '03-tracking.md'), 'utf8'), /Status: claimed/);
    assert.deepEqual(parseBlockers('[2024 scenarios](01-scenarios.md)', { strict: true }), [1]);
    for (const invalid of ['[Remote](https://example.com/01-scenarios.md)', '[Parent](../01-scenarios.md)',
        '[Unnumbered](scenarios.md)', '[Scenarios](01-scenarios.md), unknown']) {
        assert.throws(() => parseBlockers(invalid, { strict: true }), /Invalid dependency list/);
    }
});

test('Wayfinder tracker blocks malformed dependencies and duplicate ticket numbers without breaking other trackers', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    await tracker(root, 'route', '# Route\nWorkflow: wayfinder\nStatus: in progress\n', {
        '01-a.md': '# First\nStatus: resolved\nBlocked by: None\n',
        '01-b.md': '# Duplicate\nStatus: open\nBlocked by: None\n',
        '02-dependent.md': '# Dependent\nStatus: open\nBlocked by: 01\n',
        '03-invalid.md': '# Invalid\nStatus: open\nBlocked by: ticket-1\n',
        '04-good.md': '# Good\nStatus: open\nBlocked by: None\n'
    });
    const project = (await scanProjectWorkflows(root)).find(item => item.folder === '.scratch/route');
    assert.deepEqual(readyWayfinderTickets(project.tickets).map(ticket => ticket.number), [4]);
    assert.deepEqual(ticketGroups(project.tickets).blocked.map(ticket => ticket.number), [1, 1, 2, 3]);
    assert.match(project.tickets[0].dependencyError, /duplicate/i);
    assert.match(project.tickets[3].dependencyError, /ticket-1/);
    await assert.rejects(claimWayfinderTicket(root, project, project.tickets[3].source, 'owner'), /ticket-1/);
    assert.deepEqual(parseBlockers('ticket-1'), []);
    assert.deepEqual(parseBlockers('[01: Base](01-base.md), 02: Next', { strict: true }), [1, 2]);
    assert.throws(() => parseBlockers('', { strict: true }), /empty/i);
});

test('confirmed outcomes keep notes and evidence per step and reach the next skill prompt and handoff', async t => {
    const messages = [];
    const { board, file } = await fixture(t, async message => { messages.push(message); return { messageId: `message-${messages.length}`, sessionId: 'session-1' }; });
    let state = await add(board, 'optimization');
    const work = () => state.items[0];
    const step = () => ({ revision: state.revision, workId: work().id, stepId: work().currentStepId });
    state = await board.startStep(step());
    assert.match(messages.at(-1).prompt, /fresh session with no access to this chat[\s\S]*`workbench-handoff`/);
    const before = await readFile(file, 'utf8');
    for (const evidence of [{ tests: 'x'.repeat(4001) }, { unknown: 'value' }, ['tests']]) {
        await assert.rejects(board.confirmStep({ ...step(), confirmed: true, notes: '', evidence }), { code: 'INVALID_INPUT' });
    }
    assert.equal(await readFile(file, 'utf8'), before);
    state = await board.confirmStep({
        ...step(), confirmed: true, notes: 'Baseline: tournament load 2.4s, see abc1234f',
        evidence: { tests: ' Project.Tests: 12 passed ', testRuns: '', screenshots: 'Docs/perf/load.png' }
    });
    assert.equal(work().context, 'Scope: preserve existing behavior.');
    assert.equal(work().history[0].notes, 'Baseline: tournament load 2.4s, see abc1234f');
    assert.deepEqual(work().history[0].evidence, { tests: 'Project.Tests: 12 passed', screenshots: 'Docs/perf/load.png' });
    state = await board.startStep(step());
    assert.match(messages.at(-1).prompt, /Outcomes confirmed[\s\S]*Baseline: tournament load 2\.4s[\s\S]*Tests run: Project\.Tests: 12 passed[\s\S]*Context supplied by the user/);
    const workflow = workflows.find(flow => flow.id === 'optimization');
    const timeline = workTimeline(work(), workflow);
    assert.equal(timeline.length, 1);
    assert.equal(timeline[0].kind, 'confirmed');
    assert.equal(timeline[0].target, workflow.steps.find(item => item.id === work().currentStepId).title);
    const prompt = handoffPrompt(work(), workflow);
    assert.match(prompt, /Resume the Workbench work item "Example work"/);
    assert.match(prompt, /Screenshots: Docs\/perf\/load\.png/);
    assert.match(prompt, /<details>\n<summary>[^<]+<\/summary>\n\nBaseline:[\s\S]*\n<\/details>/);
    assert.match(prompt, /Do not commit, push/);
    const originalEntry = work().history[0];
    await assert.rejects(board.updateOutcomeNotes({ revision: state.revision, workId: work().id, historyIndex: 1, notes: 'Missing' }), { code: 'NOT_FOUND' });
    await assert.rejects(board.updateOutcomeNotes({ revision: state.revision - 1, workId: work().id, historyIndex: 0, notes: 'Stale' }), { code: 'STALE_STATE' });
    state = await board.updateOutcomeNotes({ revision: state.revision, workId: work().id, historyIndex: 0, notes: 'Corrected baseline.' });
    assert.deepEqual(work().history[0], { ...originalEntry, notes: 'Corrected baseline.' });
    assert.match(handoffPrompt(work(), workflow), /Corrected baseline\./);
    assert.doesNotMatch(handoffPrompt(work(), workflow), /tournament load/);
    const reopened = createWorkbench(file, async () => assert.fail('Reopening must not dispatch'));
    assert.deepEqual((await reopened.initialize()).items, state.items);
});

test('only a complete final handoff fence yields a note, and chat renders only the surrounding reply', () => {
    const note = '- Keep **saved files only**.\n- <img src=x onerror=alert(1)>';
    const response = `Review this decision.\n\n\`\`\`workbench-handoff\n${note}\n\`\`\``;
    assert.equal(readHandoffDraft(response.replaceAll('\n', '\r\n') + '\r\n'), note);
    assert.equal(readHandoffDraft(response.slice(0, -3)), null);
    assert.equal(readHandoffDraft(`${response}\n\nThis is not the final block.`), null);
    assert.equal(readHandoffDraft(`\`\`\`\`markdown\n${response}\n\`\`\`\``), null);
    assert.equal(renderMarkdown(response, undefined, { hideHandoff: true }), '<p>Review this decision.</p>\n');
    assert.match(renderMarkdown(response), /saved files only/);
});

test('editing context updates saved and discovered work, rejects stale or oversized edits, and stays editable when closed', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    await tracker(root, 'editable', '# Editable\n\nStatus: ready-for-agent\n', {
        '01-a.md': '# A\n\nStatus: ready-for-agent\n', '02-b.md': '# B\n\nStatus: ready-for-agent\n**Blocked by:** 01\n'
    });
    const board = createWorkbench(file, () => assert.fail('Editing must not dispatch'), { projectRoot: root });
    let state = await board.getState();
    const discovered = state.items[0];
    await assert.rejects(board.updateContext({ revision: state.revision, workId: discovered.id, context: 'x'.repeat(12001) }), { code: 'INVALID_INPUT' });
    await assert.rejects(board.updateContext({ revision: state.revision + 1, workId: discovered.id, context: 'Stale' }), { code: 'STALE_STATE' });
    state = await board.updateContext({ revision: state.revision, workId: discovered.id, context: 'Decision: keep #02 blocked.' });
    assert.equal(state.items.length, 1);
    assert.equal(state.items[0].context, 'Decision: keep #02 blocked.');
    assert.equal(state.items[0].project.tickets[1].blockedBy[0], 1);
    const handoff = handoffPrompt(state.items[0], workflows.find(flow => flow.id === state.items[0].workflow));
    assert.match(handoff, /Ready next: #01 A/);
    assert.match(handoff, /Waiting: #02 B \(Blocked by #01\)/);
    state = await board.closeWork({ revision: state.revision, workId: state.items[0].id, confirmed: true });
    state = await board.updateContext({ revision: state.revision, workId: state.items[0].id, context: 'Closed: superseded by issue #42.' });
    assert.equal(state.items[0].context, 'Closed: superseded by issue #42.');
    await assert.rejects(board.updateContext({ revision: state.revision, workId: 'missing', context: '' }), { code: 'NOT_FOUND' });
});

test('notes link scanned tracker documents and commit SHAs but not bare issue keys', async t => {
    const { board } = await fixture(t);
    const state = await board.getState();
    const references = {
        ...state.references,
        documents: new Set(['.scratch/known/spec.md']),
        commitBase: 'https://git.example/org/repo/commit/'
    };
    const html = renderNotes([
        'See .scratch/known/spec.md, .scratch/unknown/spec.md and `.scratch/known/spec.md`.',
        'Fixed in abc1234f and ABC-12; not UTF-8, deadbeef, 1234567, release-abc1234f or [ABC-7](https://x.example).',
        'Line two'
    ].join('\n'), references);
    const links = [...html.matchAll(/<a href="([^"]+)"/g)].map(match => match[1].replaceAll('&amp;', '&'));
    assert.deepEqual(links, [
        '/ticket.html#source=.scratch%2Fknown%2Fspec.md',
        '/ticket.html#source=.scratch%2Fknown%2Fspec.md',
        'https://git.example/org/repo/commit/abc1234f',
        'https://x.example'
    ]);
    assert.match(html, /<code>\.scratch\/known\/spec\.md<\/code><\/a>/);
    assert.match(html, /\.scratch\/unknown\/spec\.md/);
    assert.match(html, /and ABC-12;/);
    assert.match(html, /<br>/);
    assert.doesNotMatch(renderNotes('Fixed in abc1234f and ABC-12', {}), /<a /);
    assert.doesNotMatch(renderNotes('<img src=x onerror=alert(1)> ABC-1', references), /<img/);
});

test('Jira links use the local checkout configuration and reject unsafe base URLs', async t => {
    const { file } = await fixture(t);
    const root = path.dirname(file);
    const git = (...args) => promisify(execFile)('git', args, { cwd: root });
    await git('init', '-q');
    assert.equal(await repositoryJiraUrl(root), null);

    await git('config', '--local', 'workbench.jiraUrl', 'https://jira.example.com/team-jira/');
    const board = createWorkbench(file, () => assert.fail('Reading configuration must not dispatch skills'), {
        projectRoot: root, jiraBase: await repositoryJiraUrl(root)
    });
    const { references } = await board.getState();
    const html = renderNotes('See ABC-123, `OPS2-7`, [ABC-4](https://elsewhere.example), and UTF-8.', references);
    assert.deepEqual([...html.matchAll(/<a href="([^"]+)"/g)].map(([, href]) => href), [
        'https://jira.example.com/team-jira/browse/ABC-123',
        'https://jira.example.com/team-jira/browse/OPS2-7',
        'https://elsewhere.example'
    ]);

    for (const invalid of ['javascript:alert(1)', 'https://user@example.com', 'https://jira.example.com?key=value', 'https://jira.example.com/#fragment']) {
        await git('config', '--local', 'workbench.jiraUrl', invalid);
        await assert.rejects(repositoryJiraUrl(root), /Invalid workbench\.jiraUrl/);
    }

    await git('config', '--local', '--unset', 'workbench.jiraUrl');
    assert.equal(await repositoryJiraUrl(root), null);
});

test('project file autocomplete lists tracked and unignored files and serves only safe, size-limited attachments', async t => {
    // Windows runners report an 8.3 temp path (RUNNER~1) that previews would treat as a link.
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'workbench-files-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const project = path.join(root, 'project');
    const outside = path.join(root, 'outside');
    const docs = path.join(project, 'docs');
    await Promise.all([mkdir(docs, { recursive: true }), mkdir(outside)]);
    const git = (...args) => promisify(execFile)('git', args, { cwd: project });
    await git('init', '-q');
    const photo = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    await Promise.all([
        writeFile(path.join(project, '.gitignore'), 'ignored.txt\nignored.png\n'),
        writeFile(path.join(project, 'ignored.png'), photo),
        writeFile(path.join(outside, 'external.png'), photo),
        writeFile(path.join(outside, 'invalid.png'), 'not an image'),
        writeFile(path.join(project, 'ignored.txt'), 'not indexed'),
        writeFile(path.join(project, 'large.txt'), Buffer.alloc(10 * 1024 * 1024 + 1)),
        writeFile(path.join(project, 'new image.png'), photo),
        writeFile(path.join(docs, 'notes.txt'), 'original'),
        writeFile(path.join(outside, 'notes.txt'), 'not in project')
    ]);
    await git('add', '--', 'docs/notes.txt');
    await writeFile(path.join(docs, 'notes.txt'), 'working copy');
    const board = createWorkbench(path.join(root, 'state.json'), assert.fail, { projectRoot: project });
    const server = await serveWorkbench(board, assert.fail, null);
    t.after(() => server.close());
    const token = (await (await fetch(server.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const get = route => fetch(new URL(`api/${route}`, server.url), { headers: { 'X-Workbench-Token': token } });
    const attach = (file, source = false) => get(`project-files/attachment?${new URLSearchParams({ path: file, ...(source ? { source: '1' } : {}) })}`);
    assert.equal((await fetch(new URL('api/project-files', server.url))).status, 403);
    assert.deepEqual(await (await get('project-files')).json(), ['.gitignore', 'docs/notes.txt', 'large.txt', 'new image.png']);
    assert.equal(await (await attach('docs/notes.txt')).text(), 'working copy');
    const absolute = (folder, file) => path.join(folder, file).split(path.sep).join('/');
    assert.equal(await (await attach(absolute(docs, 'notes.txt'), true)).text(), 'working copy');
    assert.equal((await attach(absolute(docs, 'notes.txt'))).status, 400, 'Attachments still accept only relative paths');
    const external = absolute(outside, 'notes.txt');
    assert.equal(await (await attach(external, true)).text(), 'not in project');
    assert.equal((await attach(external)).status, 400);
    assert.equal(await (await attach('ignored.txt', true)).text(), 'not indexed');
    assert.equal((await attach(absolute(project, 'large.txt'), true)).status, 400);
    assert.equal((await attach(absolute(project, 'new image.png'), true)).status, 400);
    const previewImage = file => get(`project-files/attachment?${new URLSearchParams({ path: file, image: '1' })}`);
    for (const file of ['ignored.png', absolute(outside, 'external.png')]) {
        const response = await previewImage(file);
        assert.equal(response.headers.get('content-type'), 'image/png');
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), photo);
    }
    assert.equal((await attach('ignored.png')).status, 404);
    assert.equal((await previewImage(external)).status, 400);
    assert.equal((await previewImage(absolute(outside, 'invalid.png'))).status, 400);
    assert.equal((await previewImage('../outside/external.png')).status, 403);
    for (const file of ['//host/share/file.md', absolute(project, '.git/config'), `${external}/../notes.txt`]) {
        const blocked = await attach(file, true);
        assert.equal(blocked.status, 403);
        assert.equal((await blocked.json()).code, 'BLOCKED_LINK');
    }
    const image = await attach('new image.png');
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), photo);
    assert.equal((await attach('ignored.txt')).status, 404);
    assert.equal((await attach('../outside/notes.txt')).status, 400);
    assert.equal((await attach('.git/config')).status, 400);
    assert.equal((await attach('large.txt')).status, 400);
    await rm(path.join(docs, 'notes.txt'));
    assert.equal((await attach('docs/notes.txt')).status, 404);
    await rmdir(docs);
    await symlink(outside, docs, process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal((await attach('docs/notes.txt')).status, 404);
    assert.equal((await attach(absolute(docs, 'notes.txt'), true)).status, 403);
});

test('opening a web link requires authorization and only dispatches HTTP or HTTPS', async t => {
    const opened = [];
    const server = await serveWorkbench(null, assert.fail, null, null, { openExternal: async url => opened.push(url) });
    t.after(() => server.close());
    const token = (await (await fetch(server.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const open = (url, authorized = true) => fetch(new URL('api/open-external', server.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(authorized ? { 'X-Workbench-Token': token } : {}) },
        body: JSON.stringify({ url })
    });
    assert.equal((await open('https://example.com/', false)).status, 403);
    assert.equal((await open('file:///example.txt')).status, 400);
    assert.equal((await open('https://example.com/reference')).status, 200);
    assert.deepEqual(opened, ['https://example.com/reference']);
});

test('git file references normalize Windows separators before validating and deduplicating paths', () => {
    const notes = 'See Assets\\Code\\A.cs:12:3, Assets/Code/A.cs and Docs\\adr/0001.md. '
        + 'Skip ..\\Assets\\A.cs, Assets\\..\\secret and Assets/sub\\./file.';
    assert.deepEqual(referencedPaths(notes), ['Assets/Code/A.cs', 'Docs/adr/0001.md']);
});

test('Wayfinder decision prompts present submitted proposals for user confirmation', () => {
    const workflow = workflows.find(candidate => candidate.id === 'wayfinder');
    const work = { id: 'work', title: 'Find a route', workflow: workflow.id, history: [] };
    for (const id of ['one', 'parallel']) {
        const prompt = skillPrompt(work, workflow.steps.find(step => step.id === id), 'state.json');
        assert.match(prompt, /After successfully submitting the result, post the exact proposed answer in your visible response/);
        assert.match(prompt, /fog resolutions, new tickets, invalidations, and out-of-scope changes/);
        assert.match(prompt, /if they agree with the proposed changes, they should press Complete step/);
        assert.match(prompt, /Do not claim the decision has been saved or resolved before confirmation/);
        if (id === 'parallel') {
            assert.match(prompt, /review all proposals and wait for the batch to finish/);
            assert.match(prompt, /use the ask_user tool for one question at a time and wait for the answer before asking the next/);
        }
    }
});

test('shaping and spec prompts make the material visible without repeating the full spec', () => {
    for (const [workflowId, stepId] of [['feature', 'shape'], ['architecture', 'design'],
        ['feature', 'spec'], ['optimization', 'spec'], ['simplification', 'spec'], ['architecture', 'spec']]) {
        const workflow = workflows.find(candidate => candidate.id === workflowId);
        const work = { id: 'work', title: 'Example', workflow: workflowId, history: [] };
        const prompt = skillPrompt(work, workflow.steps.find(step => step.id === stepId), 'state.json');
        if (stepId === 'spec') {
            assert.match(prompt, /Before asking the user to agree, post the complete proposed spec in the visible chat/);
            assert.doesNotMatch(prompt, /At the end, post the final spec in the visible response/);
            assert.match(prompt, /After approval, do not reprint the spec/);
            assert.match(prompt, /summarize changes made since the proposal.*link to the saved spec/);
            assert.match(prompt, /Clearly distinguish a proposal from an approved spec/);
        } else {
            assert.match(prompt, /Before asking the user to agree, present the proposed scope and domain decisions in the visible chat/);
            assert.match(prompt, /At the end, post the agreed decisions, exclusions, and remaining questions in the visible response/);
        }
    }
});

test('workflow review prompts focus on acceptance and narrow re-review to fixes and their impact', () => {
    const workflow = workflows.find(candidate => candidate.id === 'feature');
    const work = { id: 'work', title: 'Example work', workflow: workflow.id, history: [] };
    const prompt = skillPrompt(work, workflow.steps.find(step => step.id === 'review'), 'state.json');
    assert.match(prompt, /explicit acceptance criterion without credible evidence/);
    assert.match(prompt, /keep the original diff base.*start with what changed since the last review/);
    assert.match(prompt, /whether each prior finding is resolved/);
    assert.match(prompt, /Do not count optional test hardening or refactoring as findings or include them in the fix handoff/);
    assert.match(prompt, /"No blocking findings".*The user chooses acceptance/);
});

test('specs, tickets, and review fixes use the chat permission mode for local commits', () => {
    const work = { id: 'work', title: 'Example work', workflow: 'feature', workflowBranch: 'feature/widget', history: [] };
    const workflow = workflows.find(candidate => candidate.id === work.workflow);
    const promptFor = id => skillPrompt(work, workflow.steps.find(step => step.id === id), 'state.json');
    const fix = promptFor('fix');
    assert.match(fix, /Reproduce the failure through an approved testing seam and identify the underlying cause before editing/);
    assert.match(fix, /include those directly affected callers and verify their behavior/);
    assert.match(fix, /materially expand the agreed scope, explain why and ask before proceeding/);
    assert.match(fix, /report the cause, what changed, and how you verified it/);
    assert.match(fix, /Commit the verified fixes before handing off for re-review, and record the commit SHA/);
    assert.match(fix, /Commit the review fixes on "feature\/widget"/);
    for (const [id, artifact] of [['spec', 'spec'], ['tickets', 'tickets']]) {
        const prompt = promptFor(id);
        assert.match(prompt, new RegExp(`Once the user approves the ${artifact}, commit only the ${artifact}`));
        assert.match(prompt, /Exclude the dashboard artifact and unrelated changes, including already-staged files/);
        assert.match(prompt, /Commit the approved artifacts on "feature\/widget"/);
        assert.match(prompt, /Record the commit SHA in the handoff/);
        assert.match(prompt, /report that the artifacts remain uncommitted/);
        assert.match(prompt, /the user confirms completion in the dashboard/);
        assert.match(skillPrompt({ ...work, workflowBranch: undefined }, workflow.steps.find(step => step.id === id), 'state.json'),
            /No workflow branch is recorded\. Report that as a blocker/);
    }
    for (const id of ['spec', 'tickets', 'fix']) {
        const prompt = promptFor(id);
        assert.match(prompt, /follow the active chat permission mode and its tool approval prompts/);
        assert.match(prompt, /Do not push, publish, or open a PR as part of this step/);
        assert.doesNotMatch(prompt, /Do not commit, push, publish, or open a PR without separate explicit user approval/);
    }
});

test('workflow steps without a specific commit rule only commit approved in-scope changes', () => {
    const promptFor = (workflow, id, workflowBranch) => skillPrompt(
        { id: 'work', title: 'Example work', workflow, workflowBranch, history: [] },
        workflows.find(flow => flow.id === workflow).steps.find(step => step.id === id), 'state.json'
    );
    for (const [workflow, id] of [
        ['feature', 'shape'], ['architecture', 'design'], ['feature', 'review'],
        ['feature', 'implement'], ['feature', 'implement-spec'], ['optimization', 'optimize'], ['simplification', 'simplify']
    ]) {
        const prompt = promptFor(workflow, id, 'feature/widget');
        assert.match(prompt, /If this step produced user-approved changes within its allowed scope, commit only those changes/);
        assert.match(prompt, /Exclude the dashboard artifact and unrelated changes, including already-staged files/);
        assert.match(prompt, /If nothing changed, skip the commit/);
        assert.match(prompt, /Make that local commit on "feature\/widget"/);
        assert.match(prompt, /Record the commit SHA in the handoff, or explain what remains uncommitted and why/);
        assert.match(prompt, /follow the active chat permission mode and its tool approval prompts/);
        assert.match(prompt, /Do not ask for separate approval in chat unless the permission policy requires it/);
        assert.match(prompt, /Do not push, publish, or open a PR as part of this step/);
        assert.doesNotMatch(prompt, /Do not commit, push, publish, or open a PR without separate explicit user approval/);
        assert.match(promptFor(workflow, id), /no workflow branch is recorded, report that as a blocker instead of committing on the current branch/);
    }
    assert.match(promptFor('feature', 'review'), /Do not edit files\./);
    assert.match(promptFor('feature', 'implement-spec'), /ask for any missing approval required for branch or merge operations/);
});

test('the first skill creates a checked-out workflow branch and records its destination before sending', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-branch-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => promisify(execFile)('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: root });
    await git('init', '-q', '-b', 'main');
    await git('commit', '-q', '--allow-empty', '-m', 'Base');
    await git('update-ref', 'refs/remotes/origin/used', 'HEAD');
    const file = path.join(root, 'state.json');
    const messages = [];
    const board = createWorkbench(file, async input => {
        messages.push(input);
        assert.equal((await git('branch', '--show-current')).stdout.trim(), 'feature/widget');
        assert.equal(JSON.parse(await readFile(file, 'utf8')).items[0].workflowBranch, 'feature/widget');
        return { sessionId: 'session', messageId: 'message' };
    }, { projectRoot: root, manageWorkflowBranches: true });
    const state = await add(board);
    const work = state.items[0];
    const input = { revision: state.revision, workId: work.id, stepId: work.currentStepId };
    for (const name of [undefined, 'not valid', '@{-1}', 'main', 'used']) {
        await assert.rejects(board.startStep({ ...input, workflowBranch: name }), { code: 'INVALID_INPUT' });
    }
    await writeFile(path.join(root, 'unrelated.txt'), 'Keep me');
    await assert.rejects(board.startStep({ ...input, workflowBranch: 'feature/widget' }), /Commit or set aside local changes/);
    assert.equal(messages.length, 0);
    await rm(path.join(root, 'unrelated.txt'));
    const started = await board.startStep({ ...input, workflowBranch: 'feature/widget' });
    assert.equal(started.currentBranch, 'feature/widget');
    assert.equal(started.items[0].targetBranch, 'main');
    const workflow = workflows.find(workflow => workflow.id === work.workflow);
    for (const id of ['implement', 'implement-spec']) {
        const prompt = skillPrompt(started.items[0], workflow.steps.find(step => step.id === id), file);
        assert.match(prompt, /"feature\/widget".*Status: to claimed/);
        if (id === 'implement-spec') {
            assert.match(prompt, /overrides the skill's worktree-per-ticket rule/);
            assert.match(prompt, /Before starting and after each merge, check which unresolved tickets are unblocked/);
            assert.match(prompt, /If two or more ready tickets can run safely together, dispatch them concurrently in separate worktrees/);
            assert.match(prompt, /If only one ticket is ready, implement it in the workflow checkout/);
            assert.match(prompt, /explain the blocker before proceeding sequentially/);
        } else {
            assert.match(prompt, /Implement exactly one ready, unblocked ticket/);
            assert.match(prompt, /Implement the ticket in the workflow checkout/);
            assert.doesNotMatch(prompt, /dispatch them concurrently/);
        }
        assert.match(prompt, /"feature\/widget" and been verified there, set its Status: to resolved/);
        assert.match(prompt, /evidence needed for review or handoff outside disposable worktrees/);
        assert.match(prompt, /tip reachable from the workflow branch.*checkout or its submodules.*not in use.*ignored files.*git worktree remove.*cleanup pending.*explicit approval/);
    }
    await assert.rejects(board.workflowDelivery({ revision: started.revision, workId: work.id, action: 'merge', confirmed: true }),
        /Only a completed workflow/);
    await git('switch', 'main');
    await assert.rejects(board.completeStep({ ...operation(started), confirmed: true }), /Check out feature\/widget/);
    const pending = await board.getState();
    assert.equal(pending.revision, started.revision);
    assert.equal(pending.items[0].status, 'awaiting-confirmation');
});

test('local delivery commits pending workflow records without committing unrelated files', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-completion-delivery-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => promisify(execFile)('git', args, { cwd: root });
    await git('init', '-q', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.com');
    const project = '.scratch/example';
    const summary = `${project}/issues/workflow-completion-summary.md`;
    const dashboard = 'state.json';
    await mkdir(path.join(root, project, 'issues'), { recursive: true });
    await writeFile(path.join(root, project, 'spec.md'), '# Example work\nStatus: ready\n');
    await writeFile(path.join(root, project, 'issues/01-ticket.md'), '# Ticket\nStatus: done\n');
    const board = createWorkbench(path.join(root, dashboard), async () => ({ sessionId: 'review-session', messageId: 'm' }), {
        projectRoot: root, manageWorkflowBranches: true,
        summarize: () => writeFile(path.join(root, summary), '## Delivered\n')
    });
    let state = await board.initialize();
    await git('add', '.');
    await git('commit', '-qm', 'Base');
    const base = (await git('rev-parse', 'main')).stdout;
    state = await board.startStep({ ...operation(state), workflowBranch: 'workflow' });
    state = await board.completeStep({ ...operation(state), confirmed: true });
    state = await board.finishWorkflow(operation(state));
    const deliver = (action, confirmed = true) => board.workflowDelivery({ revision: state.revision, workId: state.items[0].id, action, confirmed });
    assert.equal(state.currentBranch, 'workflow');
    assert.equal((await git('rev-parse', 'HEAD')).stdout, base, 'Finishing alone does not commit');
    await assert.rejects(deliver('commit', false), /Confirm a workflow delivery action/);
    await assert.rejects(deliver('pr'), /Commit the workflow completion records before delivering/);

    await writeFile(path.join(root, 'unrelated.txt'), 'Keep staged');
    await git('add', 'unrelated.txt');
    await assert.rejects(deliver('merge'), /Commit or set aside local changes/);
    const committed = (await git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).stdout.trim().split(/\r?\n/);
    assert.deepEqual(committed.sort(), [dashboard, summary].sort());
    assert.equal((await git('diff', '--cached', '--name-only')).stdout.trim(), 'unrelated.txt');
    assert.deepEqual(await deliver('commit'), { commit: null });
    await git('commit', '-qm', 'Unrelated work');
    await writeFile(path.join(root, summary), '## Updated completion summary\n');
    assert.deepEqual(await deliver('merge'), { merged: true });
    assert.equal((await git('show', `main:${summary}`)).stdout, '## Updated completion summary\n');
    assert.equal((await git('branch', '--show-current')).stdout.trim(), 'main');
    assert.equal((await git('rev-parse', 'main')).stdout, (await git('rev-parse', 'workflow')).stdout);
    await assert.rejects(deliver('commit'), /Check out workflow/);
});

test('local delivery refuses dirty or diverged history and fast-forwards without a remote', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-delivery-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => promisify(execFile)('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: root });
    await git('init', '-q', '-b', 'main');
    await git('commit', '-q', '--allow-empty', '-m', 'Base');
    await git('switch', '-c', 'workflow');
    await writeFile(path.join(root, 'work.txt'), 'Delivered');
    await git('add', 'work.txt');
    await git('commit', '-q', '-m', 'Implementation');
    await writeFile(path.join(root, 'work.txt'), 'Uncommitted edit');
    await assert.rejects(deliverWorkflowBranch(root, 'workflow', 'main', 'merge'), /Commit or set aside/);
    await writeFile(path.join(root, 'work.txt'), 'Delivered');
    await git('switch', 'main');
    await git('switch', '-c', 'diverged');
    await git('commit', '-q', '--allow-empty', '-m', 'Different history');
    await git('switch', 'workflow');
    await assert.rejects(deliverWorkflowBranch(root, 'workflow', 'diverged', 'merge'), /fast-forward is not possible/);
    assert.equal((await git('branch', '--show-current')).stdout.trim(), 'workflow');
    await writeFile(path.join(root, 'local-notes.txt'), 'Keep untracked');
    assert.deepEqual(await deliverWorkflowBranch(root, 'workflow', 'main', 'merge'), { merged: true });
    assert.equal((await git('branch', '--show-current')).stdout.trim(), 'main');
    assert.equal((await git('rev-parse', 'main')).stdout, (await git('rev-parse', 'workflow')).stdout);
    assert.equal(await readFile(path.join(root, 'local-notes.txt'), 'utf8'), 'Keep untracked');
    assert.equal((await git('status', '--porcelain')).stdout.trim(), '?? local-notes.txt');
});

test('local delivery preserves untracked files that conflict with workflow changes', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-delivery-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => promisify(execFile)('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: root });
    await git('init', '-q', '-b', 'main');
    await git('commit', '-q', '--allow-empty', '-m', 'Base');
    const base = (await git('rev-parse', 'HEAD')).stdout;
    await git('switch', '-c', 'workflow');
    await writeFile(path.join(root, 'work.txt'), 'Workflow content');
    await git('add', 'work.txt');
    await git('commit', '-qm', 'Implementation');
    await git('switch', 'main');
    await writeFile(path.join(root, 'work.txt'), 'Local untracked content');
    await assert.rejects(deliverWorkflowBranch(root, 'workflow', 'main', 'merge'), /Cannot fast-forward/);
    assert.equal(await readFile(path.join(root, 'work.txt'), 'utf8'), 'Local untracked content');
    assert.equal((await git('rev-parse', 'HEAD')).stdout, base);
    assert.equal((await git('status', '--porcelain')).stdout.trim(), '?? work.txt');
});

test('PR delivery pushes the completion commit and opens the correct compare form', async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-pr-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => promisify(execFile)('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: root });
    await git('init', '-q', '-b', 'main');
    await git('init', '-q', '--bare', 'remote.git');
    const github = 'https://github.com/example/project.git';
    await git('remote', 'add', 'origin', github);
    await git('config', `url.${pathToFileURL(path.join(root, 'remote.git')).href}.insteadOf`, github);
    await git('commit', '-q', '--allow-empty', '-m', 'Base');
    await git('push', '-q', 'origin', 'main');
    await git('switch', '-c', 'workflow/widget');
    await git('commit', '-q', '--allow-empty', '-m', 'Implementation');
    const compare = { url: 'https://github.com/example/project/compare/main...workflow%2Fwidget?expand=1' };
    const remoteWorkflow = async () => (await git('ls-remote', 'origin', 'refs/heads/workflow/widget')).stdout.trim();
    await assert.rejects(deliverWorkflowBranch(root, 'workflow/widget', 'missing', 'pr'), /Destination branch missing does not exist/);
    assert.equal(await remoteWorkflow(), '');
    assert.deepEqual(await deliverWorkflowBranch(root, 'workflow/widget', 'main', 'pr'), compare);
    await git('commit', '-q', '--allow-empty', '-m', 'Record workflow completion');
    const tip = (await git('rev-parse', 'HEAD')).stdout.trim();
    assert.deepEqual(await deliverWorkflowBranch(root, 'workflow/widget', 'main', 'pr'), compare);
    assert.equal(await remoteWorkflow(), `${tip}\trefs/heads/workflow/widget`);
    assert.deepEqual(await deliverWorkflowBranch(root, 'workflow/widget', 'main', 'pr'), compare);

    await git('switch', '-c', 'other');
    await git('commit', '-q', '--allow-empty', '-m', 'Remote-only change');
    const remoteTip = (await git('rev-parse', 'HEAD')).stdout.trim();
    await git('push', '-q', 'origin', 'other:refs/heads/workflow/widget');
    await git('switch', 'workflow/widget');
    await git('commit', '-q', '--allow-empty', '-m', 'Local-only change');
    await assert.rejects(deliverWorkflowBranch(root, 'workflow/widget', 'main', 'pr'), /Could not push .* to origin/);
    assert.equal(await remoteWorkflow(), `${remoteTip}\trefs/heads/workflow/widget`);
    assert.equal((await git('branch', '--show-current')).stdout.trim(), 'workflow/widget');
});

test('git activity reports branch, commits, and uncommitted changes for referenced paths only', async t => {
    assert.deepEqual(referencedPaths('Edit `Assets/Code/A.cs:12`, Docs/adr/0001.md. Skip ../Assets/x and Assets/../secret and Library/x'),
        ['Assets/Code/A.cs', 'Docs/adr/0001.md']);
    assert.equal(webUrl('git@github.example:team/Repo.git'), 'https://github.example/team/Repo');
    assert.equal(webUrl('https://user:secret@github.example/team/Repo.git'), 'https://github.example/team/Repo');
    assert.equal(webUrl('file:///tmp/repo'), null);
    const root = await mkdtemp(path.join(os.tmpdir(), 'workbench-git-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => promisify(execFile)('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: root });
    await git('init', '-q', '-b', 'feature/test');
    await git('remote', 'add', 'origin', 'git@github.example:team/Repo.git');
    await mkdir(path.join(root, 'Assets', 'Code'), { recursive: true });
    await writeFile(path.join(root, 'Assets', 'Code', 'A.cs'), 'class A {}\n');
    await writeFile(path.join(root, 'Other.txt'), 'other\n');
    await git('add', '.');
    await git('commit', '-q', '-m', 'Add A');
    await writeFile(path.join(root, 'Other.txt'), 'changed\n');
    await git('commit', '-q', '-am', 'Change other');
    await writeFile(path.join(root, 'Assets', 'Code', 'A.cs'), 'class A { }\n');
    const activity = await gitActivity(root, ['Assets/Code/A.cs', 'Assets/Missing.cs', ':(glob)**']);
    assert.equal(activity.branch, 'feature/test');
    assert.equal(activity.uncommitted, 1);
    assert.deepEqual(activity.commits.map(commit => commit.subject), ['Add A']);
    assert.equal(activity.commits[0].url, `https://github.example/team/Repo/commit/${activity.commits[0].sha}`);
    assert.deepEqual((await gitActivity(root, [])).commits, []);
});

test('HTTP context and git endpoints require the request token and validate input', async t => {
    const { file } = await fixture(t);
    const board = createWorkbench(file, async () => ({ messageId: 'message', sessionId: 'session-1' }), { projectRoot: path.dirname(file) });
    const state = await add(board);
    const live = await serveWorkbench(board, async () => {});
    t.after(() => live.close());
    const token = (await (await fetch(live.url)).text()).match(/name="workbench-token" content="([^"]+)"/)[1];
    const headers = { 'Content-Type': 'application/json', 'X-Workbench-Token': token };
    const body = JSON.stringify({ revision: state.revision, workId: state.items[0].id, context: 'Updated' });
    const contextUrl = new URL('api/context', live.url);
    assert.equal((await fetch(contextUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).status, 403);
    const response = await fetch(contextUrl, { method: 'POST', headers, body });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).items[0].context, 'Updated');
    assert.equal((await fetch(new URL('api/git?workId=a&workId=b', live.url), { headers })).status, 400);
    assert.equal((await fetch(new URL(`api/git?workId=${state.items[0].id}`, live.url))).status, 403);
    for (const asset of ['context.mjs', 'insights.mjs']) {
        assert.equal((await fetch(new URL(asset, live.url))).status, 200);
    }
});
