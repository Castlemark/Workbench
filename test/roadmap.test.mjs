import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, mkdir, chmod } from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { createWorkbench } from '../src/store.mjs';
import { serveWorkbench } from '../src/server.mjs';

test('roadmap discovery returns level-two sections in file order without changing project state', async t => {
    const roadmap = '# Roadmap\n\nIntroductory notes.\n\n## First item\n\nFirst context.\n\n### Nested heading\n\nNested context.\n\n```md\n## Not an item\n```\n\n## Repeat\nSecond context.\n\n## Repeat\nThird context.\n';
    const { board, file, roadmapFile } = await roadmapRepository(t, roadmap);
    const before = await readFile(file, 'utf8');
    const items = await board.getRoadmapItems();
    assert.deepEqual(items.map(({ title, context }) => ({ title, context })), [
        { title: 'First item', context: '\nFirst context.\n\n### Nested heading\n\nNested context.\n\n```md\n## Not an item\n```\n\n' },
        { title: 'Repeat', context: 'Second context.\n\n' },
        { title: 'Repeat', context: 'Third context.\n' }
    ]);
    assert.equal(new Set(items.map(item => item.id)).size, 3);
    assert.equal(await readFile(file, 'utf8'), before);
    assert.equal((await board.getState()).items.length, 0);
    assert.equal(await readFile(roadmapFile, 'utf8'), roadmap);
});

test('roadmap discovery leaves manual creation available when ROADMAP.md is missing or empty', async t => {
    const { board, roadmapFile } = await roadmapRepository(t);
    await rm(roadmapFile);
    assert.deepEqual(await board.getRoadmapItems(), []);
    await writeFile(roadmapFile, '');
    assert.deepEqual(await board.getRoadmapItems(), []);
    const created = await board.createWork({ revision: 0, workflow: 'feature', title: 'Example work', context: '' });
    assert.equal(created.items[0].title, 'Example work');
});

test('roadmap discovery selects the nearest nonignored path and breaks ties alphabetically', async t => {
    const { board, root, roadmapFile } = await roadmapRepository(t, '## Root item\n');
    for (const folder of ['alpha', 'docs', 'deeper/nested', 'ignored']) {
        await mkdir(path.join(root, ...folder.split('/')), { recursive: true });
        await writeFile(path.join(root, ...folder.split('/'), 'ROADMAP.md'), `## ${folder} item\n`);
    }
    await writeFile(path.join(root, '.gitignore'), 'ignored/\n');
    assert.equal((await board.getRoadmapItems())[0].source, 'ROADMAP.md');
    await rm(roadmapFile);
    let items = await board.getRoadmapItems();
    assert.deepEqual(items.map(item => [item.title, item.source]), [['alpha item', 'alpha/ROADMAP.md']]);
    await rm(path.join(root, 'alpha', 'ROADMAP.md'));
    items = await board.getRoadmapItems();
    assert.deepEqual(items.map(item => [item.title, item.source]), [['docs item', 'docs/ROADMAP.md']]);
});

test('a gitignored root roadmap does not hide a tracked project roadmap', async t => {
    const { board, root, roadmapFile, git } = await roadmapRepository(t, '## Root item\n');
    await git('rm', '--cached', '--', 'ROADMAP.md');
    await writeFile(path.join(root, '.gitignore'), '/ROADMAP.md\n');
    await mkdir(path.join(root, 'docs'));
    await writeFile(path.join(root, 'docs', 'ROADMAP.md'), '## Project item\n');
    assert.equal((await board.getRoadmapItems())[0].source, 'docs/ROADMAP.md');
    assert.equal(await readFile(roadmapFile, 'utf8'), '## Root item\n');
});

test('categorized roadmaps expose and remove only individual Planned items', async t => {
    const { board, root, git, roadmapFile } = await roadmapRepository(t);
    await rm(roadmapFile);
    await mkdir(path.join(root, 'docs'));
    const nested = path.join(root, 'docs', 'ROADMAP.md');
    const contents = '# Roadmap\n\n## Done\n\nCompleted.\n\n## Planned\n\nIntro.\n\n### First\n\nFirst context.\n\n### Second\n\nSecond context.\n\n## Deferred\n\nLater.\n';
    await writeFile(nested, contents);
    await git('add', '-A');
    await git('commit', '-qm', 'Move roadmap');
    const items = await board.getRoadmapItems();
    assert.deepEqual(items.map(item => item.title), ['First', 'Second']);
    await board.createWork({ revision: (await board.getState()).revision, workflow: 'feature',
        title: items[1].title, context: items[1].context, roadmapItemId: items[1].id });
    assert.equal(await readFile(nested, 'utf8'), contents.replace('### Second\n\nSecond context.\n\n', ''));
    assert.deepEqual((await git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).stdout.trim().split(/\r?\n/).sort(),
        ['.github/workbench-dashboard/state.json', 'docs/ROADMAP.md'].sort());
});

test('switching to a nearer roadmap invalidates an earlier selection even when contents match', async t => {
    const { board, root, roadmapFile } = await roadmapRepository(t);
    const contents = await readFile(roadmapFile, 'utf8');
    await rm(roadmapFile);
    await mkdir(path.join(root, 'docs'));
    await writeFile(path.join(root, 'docs', 'ROADMAP.md'), contents);
    const selection = (await board.getRoadmapItems())[0];
    await writeFile(roadmapFile, contents);
    await assert.rejects(board.createWork({ revision: (await board.getState()).revision, workflow: 'feature',
        title: selection.title, context: selection.context, roadmapItemId: selection.id }), { code: 'STALE_ROADMAP' });
    assert.equal(await readFile(roadmapFile, 'utf8'), contents);
});

test('creating guided work from a roadmap item removes it and commits only both target files', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.scratch', 'roadmap-create-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => promisify(execFile)('git', args, { cwd: root });
    const file = path.join(root, '.github', 'workbench-dashboard', 'state.json');
    const roadmapFile = path.join(root, 'ROADMAP.md');
    const roadmap = '# Project\n\nIntro stays.\n\n## Selected idea\n\nKeep the first duplicate.\n\n## Selected idea\n\nRemove only this duplicate.\n\n## Keep this idea\n\nKeep this context.\n';
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(roadmapFile, roadmap);
    await writeFile(path.join(root, 'unrelated-unstaged.txt'), 'Original content.\n');
    const board = createWorkbench(file, assert.fail, { projectRoot: root });
    await board.initialize();
    await git('init', '-q', '-b', 'main');
    await git('config', '--local', 'user.name', 'Test');
    await git('config', '--local', 'user.email', 'test@example.com');
    await git('add', '.');
    await git('commit', '-qm', 'Base');
    await writeFile(path.join(root, 'unrelated-staged.txt'), 'Keep this staged.\n');
    await git('add', 'unrelated-staged.txt');
    await writeFile(path.join(root, 'unrelated-unstaged.txt'), 'Keep this unstaged.\n');

    const selection = (await board.getRoadmapItems())[1];
    const created = await board.createWork({
        revision: (await board.getState()).revision,
        workflow: 'feature',
        title: 'Edited title',
        context: 'Edited context',
        roadmapItemId: selection.id
    });

    assert.equal(created.items.length, 1);
    assert.equal(created.items[0].title, 'Edited title');
    assert.equal(created.items[0].context, 'Edited context');
    assert.equal(await readFile(roadmapFile, 'utf8'), '# Project\n\nIntro stays.\n\n## Selected idea\n\nKeep the first duplicate.\n\n## Keep this idea\n\nKeep this context.\n');
    assert.ok(!(await readFile(file, 'utf8')).includes(selection.id), 'Selection tokens are not persisted');
    assert.equal((await git('branch', '--show-current')).stdout.trim(), 'main');
    assert.deepEqual((await git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).stdout.trim().split(/\r?\n/).sort(),
        ['.github/workbench-dashboard/state.json', 'ROADMAP.md'].sort());
    assert.equal((await git('diff', '--cached', '--name-only')).stdout.trim(), 'unrelated-staged.txt');
    assert.ok((await git('status', '--porcelain', '--', 'unrelated-unstaged.txt')).stdout.startsWith(' M unrelated-unstaged.txt'));
});

async function roadmapRepository(t, contents = '## Repeat\n\nFirst section.\n\n## Repeat\n\nSecond section.\n') {
    const root = await mkdtemp(path.join(process.cwd(), '.scratch', 'roadmap-create-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const git = (...args) => promisify(execFile)('git', args, { cwd: root });
    const file = path.join(root, '.github', 'workbench-dashboard', 'state.json');
    const roadmapFile = path.join(root, 'ROADMAP.md');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(roadmapFile, contents);
    const board = createWorkbench(file, assert.fail, { projectRoot: root });
    await board.initialize();
    await git('init', '-q', '-b', 'main');
    await git('config', '--local', 'user.name', 'Test');
    await git('config', '--local', 'user.email', 'test@example.com');
    await git('add', '.');
    await git('commit', '-qm', 'Base');
    return { board, file, git, roadmapFile, root };
}

test('roadmap selection becomes stale after any roadmap change and duplicate headings remain distinct', async t => {
    const { board, git, roadmapFile } = await roadmapRepository(t);
    const original = await readFile(roadmapFile, 'utf8');
    const selection = (await board.getRoadmapItems())[1];
    const head = (await git('rev-parse', 'HEAD')).stdout.trim();
    await writeFile(roadmapFile, `${original}\nUnrelated roadmap note.\n`);

    await assert.rejects(board.createWork({
        revision: (await board.getState()).revision,
        workflow: 'feature',
        title: selection.title,
        context: selection.context,
        roadmapItemId: selection.id
    }), { code: 'STALE_ROADMAP', message: /stale.*refresh.*reselect/i });
    assert.equal((await board.getState()).items.length, 0);
    assert.equal((await git('rev-parse', 'HEAD')).stdout.trim(), head);
    assert.equal(await readFile(roadmapFile, 'utf8'), `${original}\nUnrelated roadmap note.\n`);
});

test('a stale dashboard revision is distinct from a stale roadmap selection', async t => {
    const { board, git, roadmapFile } = await roadmapRepository(t);
    const selection = (await board.getRoadmapItems())[0];
    await board.createWork({ revision: 0, workflow: 'feature', title: 'Manual', context: '' });
    await git('add', '.github/workbench-dashboard/state.json');
    await git('commit', '-qm', 'Save manual work');
    await assert.rejects(board.createWork({
        revision: 0, workflow: 'feature', title: selection.title, context: selection.context, roadmapItemId: selection.id
    }), { code: 'STALE_STATE', message: /Dashboard changed elsewhere/ });
    assert.equal((await board.getState()).items.length, 1);
    assert.match(await readFile(roadmapFile, 'utf8'), /First section/);
});

for (const [target, staged] of [
    ['ROADMAP.md', false], ['ROADMAP.md', true],
    ['.github/workbench-dashboard/state.json', false], ['.github/workbench-dashboard/state.json', true]
]) {
    test(`roadmap creation rejects ${staged ? 'staged' : 'unstaged'} changes to ${target}`, async t => {
        const { board, git, roadmapFile, file } = await roadmapRepository(t);
        const selected = (await board.getRoadmapItems())[0];
        const changed = target === 'ROADMAP.md' ? roadmapFile : file;
        const before = await readFile(changed, 'utf8');
        const change = target === 'ROADMAP.md' ? `${before}\nLocal change.\n` : `${before}\n`;
        await writeFile(changed, change);
        if (staged) await git('add', '--', target);
        const head = (await git('rev-parse', 'HEAD')).stdout.trim();
        const state = await board.getState();

        await assert.rejects(board.createWork({
            revision: state.revision,
            workflow: 'feature',
            title: selected.title,
            context: selected.context,
            roadmapItemId: selected.id
        }), /staged or unstaged changes/i);
        assert.equal((await board.getState()).items.length, 0);
        assert.equal((await git('rev-parse', 'HEAD')).stdout.trim(), head);
        assert.equal(await readFile(changed, 'utf8'), change);
    });
}

test('failed roadmap commit restores both files and does not create dashboard work', async t => {
    const { board, file, git, roadmapFile } = await roadmapRepository(t);
    const selection = (await board.getRoadmapItems())[0];
    const beforeRoadmap = await readFile(roadmapFile, 'utf8');
    const beforeDashboard = await readFile(file, 'utf8');
    const head = (await git('rev-parse', 'HEAD')).stdout.trim();
    await git('config', 'user.name', '');
    await git('config', 'user.email', '');

    await assert.rejects(board.createWork({
        revision: (await board.getState()).revision,
        workflow: 'feature',
        title: selection.title,
        context: selection.context,
        roadmapItemId: selection.id
    }), /Cannot commit[\s\S]*Both target files were restored/i);
    assert.equal(await readFile(roadmapFile, 'utf8'), beforeRoadmap);
    assert.equal(await readFile(file, 'utf8'), beforeDashboard);
    assert.equal((await board.getState()).items.length, 0);
    assert.equal((await git('rev-parse', 'HEAD')).stdout.trim(), head);
    assert.equal((await git('status', '--porcelain', '--', 'ROADMAP.md', '.github/workbench-dashboard/state.json')).stdout, '');
});

async function assertRoadmapWriteFailure(t, target) {
    if (target === 'dashboard' && process.platform !== 'win32') {
        t.skip('A Windows sharing lock permits the dashboard lock while blocking replacement');
        return;
    }
    const { board, file, git, roadmapFile, root } = await roadmapRepository(t);
    await writeFile(path.join(root, 'unrelated-unstaged.txt'), 'Original\n');
    await git('add', 'unrelated-unstaged.txt');
    await git('commit', '-qm', 'Add unrelated file');
    await writeFile(path.join(root, 'unrelated-unstaged.txt'), 'Unstaged change\n');
    await writeFile(path.join(root, 'unrelated-staged.txt'), 'Staged change\n');
    await git('add', 'unrelated-staged.txt');
    const selection = (await board.getRoadmapItems())[0];
    const state = await board.getState();
    const beforeRoadmap = await readFile(roadmapFile, 'utf8');
    const beforeDashboard = await readFile(file, 'utf8');
    const head = (await git('rev-parse', 'HEAD')).stdout;
    const status = (await git('status', '--porcelain')).stdout;
    const staged = (await git('diff', '--cached', '--binary')).stdout;
    const unstaged = (await git('diff', '--binary')).stdout;

    let release;
    if (process.platform === 'win32') {
        const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
            $ErrorActionPreference = 'Stop'
            $handle = [IO.File]::Open($env:WORKBENCH_TEST_FILE, 'Open', 'Read', 'ReadWrite')
            try { [Console]::WriteLine('locked'); $null = [Console]::ReadLine() } finally { $handle.Dispose() }
        `], { env: { ...process.env, WORKBENCH_TEST_FILE: target === 'roadmap' ? roadmapFile : file }, stdio: ['pipe', 'pipe', 'inherit'] });
        const closed = once(holder, 'close');
        release = async () => { holder.stdin.end(); await closed; };
        try {
            assert.equal(await Promise.race([once(holder.stdout, 'data').then(([chunk]) => chunk.toString().trim()), closed]), 'locked');
        } catch (error) {
            await release();
            throw error;
        }
    } else {
        await chmod(root, 0o555);
        release = () => chmod(root, 0o700);
        const probe = path.join(root, 'permission-probe');
        try {
            await writeFile(probe, '', { flag: 'wx' });
            await rm(probe);
            await release();
            t.skip('Directory permissions do not prevent writes for this process');
            return;
        } catch (error) {
            if (!['EACCES', 'EPERM'].includes(error.code)) {
                await release();
                throw error;
            }
        }
    }

    try {
        await assert.rejects(board.createWork({
            revision: state.revision,
            workflow: 'feature',
            title: selection.title,
            context: selection.context,
            roadmapItemId: selection.id
        }), error => {
            assert.ok(['EACCES', 'EPERM', 'EBUSY'].includes(error.code), error.message);
            assert.match(error.message, target === 'roadmap' ? /(?:open|rename).*ROADMAP\.md/i : /(?:open|rename).*state\.json/i);
            if (target === 'dashboard') assert.match(error.message, /Both target files were restored/i);
            return true;
        });
    } finally {
        await release();
    }
    assert.equal(await readFile(roadmapFile, 'utf8'), beforeRoadmap);
    assert.equal(await readFile(file, 'utf8'), beforeDashboard);
    assert.deepEqual(await board.getState(), state);
    assert.equal((await git('rev-parse', 'HEAD')).stdout, head);
    assert.equal((await git('branch', '--show-current')).stdout.trim(), 'main');
    assert.equal((await git('status', '--porcelain')).stdout, status);
    assert.equal((await git('diff', '--cached', '--binary')).stdout, staged);
    assert.equal((await git('diff', '--binary')).stdout, unstaged);
    assert.equal(await readFile(path.join(root, 'unrelated-staged.txt'), 'utf8'), 'Staged change\n');
    assert.equal(await readFile(path.join(root, 'unrelated-unstaged.txt'), 'utf8'), 'Unstaged change\n');
}

for (const target of ['roadmap', 'dashboard']) {
    test(`a ${target} atomic write failure leaves the work queue, files, and unrelated changes intact`,
        t => assertRoadmapWriteFailure(t, target));
}

test('roadmap recovery does not overwrite a concurrent edit made during a failed commit', async t => {
    const { board, file, git, roadmapFile, root } = await roadmapRepository(t, '## A roadmap idea\n\nOriginal context.\n');
    const selection = (await board.getRoadmapItems())[0];
    const beforeDashboard = await readFile(file, 'utf8');
    const head = (await git('rev-parse', 'HEAD')).stdout.trim();
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    await writeFile(hook, '#!/bin/sh\nnode -e \'require("node:fs").writeFileSync("ROADMAP.md", "Concurrent edit.\\n")\'\nexit 1\n');
    await chmod(hook, 0o755);

    await assert.rejects(board.createWork({
        revision: (await board.getState()).revision,
        workflow: 'feature',
        title: selection.title,
        context: selection.context,
        roadmapItemId: selection.id
    }), /Recovery blocker: ROADMAP\.md changed concurrently and was left untouched/i);
    assert.equal(await readFile(roadmapFile, 'utf8'), 'Concurrent edit.\n');
    assert.equal(await readFile(file, 'utf8'), beforeDashboard);
    assert.equal((await board.getState()).items.length, 0);
    assert.equal((await git('rev-parse', 'HEAD')).stdout.trim(), head);
});

test('roadmap rollback completes before another dashboard mutation can read it', { skip: process.platform !== 'win32' }, async t => {
    const { board, file, git, roadmapFile, root } = await roadmapRepository(t, '## Idea\n\nContext.\n');
    const selection = (await board.getRoadmapItems())[0];
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    await writeFile(hook, '#!/bin/sh\nnode -e \'const f=require("node:fs");f.writeFileSync("hook-ready","");while(!f.existsSync("hook-release")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10)\'\nexit 1\n');
    await chmod(hook, 0o755);
    const creation = board.createWork({ revision: 0, workflow: 'feature', title: 'Idea', context: selection.context,
        roadmapItemId: selection.id }).then(() => null, error => error);
    for (let i = 0; i < 500; i++) {
        if (await readFile(path.join(root, 'hook-ready')).then(() => true, () => false)) break;
        if (i === 499) assert.fail('Commit hook did not start');
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
        $handle = [IO.File]::Open($env:WORKBENCH_TEST_FILE, 'Open', 'Read', 'ReadWrite')
        try { [Console]::WriteLine('locked'); $null = [Console]::ReadLine() } finally { $handle.Dispose() }
    `], { env: { ...process.env, WORKBENCH_TEST_FILE: file }, stdio: ['pipe', 'pipe', 'inherit'] });
    const closed = once(holder, 'close');
    try {
        assert.equal((await once(holder.stdout, 'data'))[0].toString().trim(), 'locked');
        const manual = board.createWork({ revision: 0, workflow: 'feature', title: 'Manual', context: '' })
            .then(result => ({ result }), error => ({ error }));
        await writeFile(path.join(root, 'hook-release'), '');
        await new Promise(resolve => setTimeout(resolve, 300));
        holder.stdin.end();
        await closed;
        assert.match((await creation).message, /Cannot commit/);
        const outcome = await manual;
        if (outcome.error) throw outcome.error;
        assert.equal(outcome.result.items[0].title, 'Manual');
        assert.equal(await readFile(roadmapFile, 'utf8'), '## Idea\n\nContext.\n');
        assert.equal((await git('log', '--oneline')).stdout.trim().split('\n').length, 1);
    } finally {
        holder.stdin.end();
        await closed;
    }
});

test('a post-commit hook failure is recognized after the intended atomic commit succeeds', async t => {
    const { board, git, roadmapFile, root } = await roadmapRepository(t, '## A roadmap idea\n\nContext.\n');
    const selection = (await board.getRoadmapItems())[0];
    const head = (await git('rev-parse', 'HEAD')).stdout.trim();
    const hook = path.join(root, '.git', 'hooks', 'post-commit');
    await writeFile(hook, '#!/bin/sh\nexit 1\n');
    await chmod(hook, 0o755);

    const created = await board.createWork({
        revision: (await board.getState()).revision,
        workflow: 'feature',
        title: 'Started idea',
        context: selection.context,
        roadmapItemId: selection.id
    });

    assert.equal(created.items[0].title, 'Started idea');
    assert.equal((await git('rev-parse', 'HEAD^')).stdout.trim(), head);
    assert.deepEqual((await git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')).stdout.trim().split(/\r?\n/).sort(),
        ['.github/workbench-dashboard/state.json', 'ROADMAP.md'].sort());
    assert.equal((await git('show', 'HEAD:ROADMAP.md')).stdout, '');
    assert.equal(await readFile(roadmapFile, 'utf8'), '');
});

test('roadmap remains readable without a named branch and Freestyle cannot consume a selection', async t => {
    const { board, git, roadmapFile } = await roadmapRepository(t, '## A roadmap idea\n\nContext.\n');
    const selection = (await board.getRoadmapItems())[0];
    await assert.rejects(board.createWork({
        revision: (await board.getState()).revision,
        workflow: 'freestyle',
        title: selection.title,
        roadmapItemId: selection.id
    }), /only start a guided workflow/i);
    await git('switch', '--detach');
    assert.equal((await board.getRoadmapItems())[0].title, 'A roadmap idea');
    assert.match(await board.roadmapCreationRestriction(), /detached or unnamed Git branch.*create the work item manually/i);
    await assert.rejects(board.createWork({
        revision: (await board.getState()).revision,
        workflow: 'feature',
        title: selection.title,
        context: selection.context,
        roadmapItemId: selection.id
    }), /detached or unnamed Git branch.*create the work item manually/i);
    const manual = await board.createWork({
        revision: (await board.getState()).revision,
        workflow: 'feature',
        title: 'Manual work',
        context: ''
    });

    assert.equal(manual.items[0].title, 'Manual work');
    assert.equal(await readFile(roadmapFile, 'utf8'), '## A roadmap idea\n\nContext.\n');
});

test('roadmap creation explains missing Git history while keeping the roadmap readable', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.scratch', 'roadmap-no-git-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await promisify(execFile)('git', ['init', '-q', '-b', 'main'], { cwd: root });
    const file = path.join(root, '.github', 'workbench-dashboard', 'state.json');
    await writeFile(path.join(root, 'ROADMAP.md'), '## Idea\n\nDetails.\n');
    const board = createWorkbench(file, assert.fail, { projectRoot: root });
    await board.initialize();
    assert.equal((await board.getRoadmapItems())[0].title, 'Idea');
    assert.match(await board.roadmapCreationRestriction(), /Git.*create the work item manually/i);
});

test('a project with unavailable Git still opens the dashboard and roadmap', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.scratch', 'roadmap-invalid-git-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(path.join(root, '.git'), 'gitdir: missing\n');
    await writeFile(path.join(root, 'ROADMAP.md'), '## Idea\n\nDetails.\n');
    const board = createWorkbench(path.join(root, '.github', 'workbench-dashboard', 'state.json'), assert.fail,
        { projectRoot: root, manageWorkflowBranches: true });
    const state = await board.initialize();
    assert.equal(state.currentBranch, null);
    assert.equal((await board.getRoadmapItems())[0].title, 'Idea');
    assert.match(await board.roadmapCreationRestriction(), /Git.*create the work item manually/i);
});

test('authenticated roadmap discovery is read-only and uses the active project root', async t => {
    const root = await mkdtemp(path.join(process.cwd(), '.scratch', 'roadmap-server-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await promisify(execFile)('git', ['init', '-q', '-b', 'main'], { cwd: root });
    const file = path.join(root, 'state.json');
    await createWorkbench(file, assert.fail, { projectRoot: root }).initialize();
    const contents = '## Current project\n\nRead-only preview.\n';
    await writeFile(path.join(root, 'ROADMAP.md'), contents);
    const before = await readFile(file, 'utf8');
    const live = await serveWorkbench(
        createWorkbench(file, () => assert.fail('Roadmap discovery must not dispatch skills'), { projectRoot: root }),
        assert.fail
    );
    t.after(() => live.close());
    const html = await (await fetch(live.url)).text();
    const token = html.match(/name="workbench-token" content="([^"]+)"/)[1];
    const url = new URL('api/roadmap', live.url);

    assert.equal((await fetch(url)).status, 403);
    const response = await fetch(url, { headers: { 'X-Workbench-Token': token } });
    assert.equal(response.status, 200);
    const { items: [item], restriction } = await response.json();
    assert.equal(item.title, 'Current project');
    assert.equal(item.context, '\nRead-only preview.\n');
    assert.match(restriction, /Git.*create the work item manually/i);
    assert.equal(await readFile(file, 'utf8'), before);
    assert.equal(await readFile(path.join(root, 'ROADMAP.md'), 'utf8'), contents);
});

test('roadmap creation reports a stale selection as a conflict through the server', async t => {
    const { board, git, roadmapFile } = await roadmapRepository(t);
    const selection = (await board.getRoadmapItems())[0];
    await writeFile(roadmapFile, '## Changed\n\nNew details.\n');
    await git('add', 'ROADMAP.md');
    await git('commit', '-qm', 'Update roadmap');
    const live = await serveWorkbench(board, assert.fail);
    t.after(() => live.close());
    const html = await (await fetch(live.url)).text();
    const token = html.match(/name="workbench-token" content="([^"]+)"/)[1];
    const response = await fetch(new URL('api/create', live.url), {
        method: 'POST',
        headers: { 'X-Workbench-Token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: 0, workflow: 'feature', title: selection.title,
            context: selection.context, roadmapItemId: selection.id })
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'STALE_ROADMAP');
});
