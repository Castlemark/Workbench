import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function createRepository() {
    const root = await mkdtemp(path.join(process.cwd(), '.scratch', 'release-notes-'));
    const git = (...args) => execFileAsync('git', ['-c', 'user.name=Release Test', '-c', 'user.email=test@example.com', ...args], { cwd: root });
    await git('init', '-q', '-b', 'main');
    await writeFile(path.join(root, 'history.txt'), 'initial\n');
    await git('add', 'history.txt');
    await git('commit', '-q', '-m', 'initial legacy commit');
    return { root, git };
}

async function commit(git, root, message) {
    await writeFile(path.join(root, 'history.txt'), `${message}\n`, { flag: 'a' });
    await git('add', 'history.txt');
    await git('commit', '-q', '-m', message);
    return (await git('rev-parse', '--short', 'HEAD')).stdout.trim();
}

async function generate(root, summary = '') {
    const script = path.join(process.cwd(), 'scripts', 'generate-release-notes.mjs');
    const { stdout } = await execFileAsync(process.execPath, [script], {
        cwd: root, env: { ...process.env, RELEASE_SUMMARY: summary }
    });
    return stdout;
}

test('desktop release notes put the optional Markdown summary before the changelog', async () => {
    const { root, git } = await createRepository();
    try {
        const hash = await commit(git, root, 'fix: preserve drafts');
        const changelog = `## Changelog\n\n### Fixes\n- preserve drafts (\`${hash}\`)\n\n### Other changes\n`;
        const notes = await generate(root, '\n**Highlights**\n\n- Drafts stay saved.\n');
        assert.ok(notes.startsWith(`## Summary\n\n**Highlights**\n\n- Drafts stay saved.\n\n${changelog}`));
        assert.equal(await generate(root, ' \n\t'), await generate(root));
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('desktop release notes group conventional commits and preserve fallbacks', async () => {
    const { root, git } = await createRepository();
    try {
        const feat = await commit(git, root, 'feat(chat): add reconnect');
        await commit(git, root, 'fix: preserve drafts');
        await commit(git, root, 'perf(search): reduce startup time');
        await commit(git, root, 'docs: update guide');
        await commit(git, root, 'chore: bump generated files');
        const legacy = await commit(git, root, 'Legacy change without a type');
        const revert = await commit(git, root, 'revert(chat): restore reconnect behavior');
        await commit(git, root, 'feat!: remove legacy login');
        await commit(git, root, 'chore(core): change storage');
        const footer = await commit(git, root, 'fix(api): change response format\n\nBREAKING CHANGE: clients must use the versioned endpoint\nMigrate existing integrations.');

        await git('checkout', '-q', '-b', 'feature');
        await commit(git, root, 'feat: merge-only change');
        await git('checkout', '-q', 'main');
        await git('merge', '-q', '--no-ff', 'feature', '-m', 'Merge feature branch');

        const notes = await generate(root);
        assert.match(notes, /^## Changelog\n/);
        assert.match(notes, /### Features[\s\S]*- add reconnect \(chat\) \(`[^`]+`\)/);
        assert.match(notes, /### Fixes\n- preserve drafts \(`[^`]+`\)/);
        assert.match(notes, /### Performance\n- reduce startup time \(search\) \(`[^`]+`\)/);
        assert.match(notes, /### Other changes\n/);
        assert.ok(notes.includes('- Legacy change without a type (`' + legacy + '`)'));
        assert.ok(notes.includes('- restore reconnect behavior (chat) (`' + revert + '`)'));
        assert.doesNotMatch(notes, /revert: restore reconnect behavior/);
        assert.match(notes, /remove legacy login \(`[^`]+`\)/);
        assert.match(notes, /change response format \(api\) \(`[^`]+`\) — BREAKING CHANGE: clients must use the versioned endpoint/);
        assert.match(notes, /Migrate existing integrations\./);
        assert.doesNotMatch(notes, /update guide|bump generated files/);
        assert.equal((notes.match(/^- add reconnect/gm) || []).length, 1);
        assert.match(notes, new RegExp(feat));
        assert.match(notes, new RegExp(footer));
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('desktop release notes place header and footer breaking changes in one dedicated section', async () => {
    const { root, git } = await createRepository();
    try {
        await commit(git, root, 'feat!: remove legacy login');
        await commit(git, root, 'chore(core): replace storage\n\nBREAKING CHANGE: local data moves to a new directory\nBack up the old directory.');
        await commit(git, root, 'fix(api)!: change response format\n\nBREAKING-CHANGE: clients must use the versioned endpoint\nMigrate integrations within 30 days.');
        await commit(git, root, 'docs: update guide');

        const notes = await generate(root);
        assert.match(notes, /### Breaking changes\n/);
        assert.match(notes, /- remove legacy login \(`[^`]+`\)/);
        assert.match(notes, /- replace storage \(core\) \(`[^`]+`\) — BREAKING CHANGE: local data moves to a new directory\n  Back up the old directory\./);
        assert.match(notes, /- change response format \(api\) \(`[^`]+`\) — BREAKING CHANGE: clients must use the versioned endpoint\n  Migrate integrations within 30 days\./);
        assert.doesNotMatch(notes, /update guide/);
        assert.doesNotMatch(notes, /- remove legacy login.*— BREAKING CHANGE:/);
        assert.equal((notes.match(/replace storage/g) || []).length, 1);
        assert.equal((notes.match(/change response format/g) || []).length, 1);
        assert.equal((notes.match(/remove legacy login/g) || []).length, 1);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('desktop release notes use the latest stable tag and exclude merge commits', async () => {
    const { root, git } = await createRepository();
    try {
        const beforeTag = await commit(git, root, 'feat: before stable tag');
        await git('tag', 'v1.2.3');
        await commit(git, root, 'fix: after stable tag');
        await commit(git, root, 'Unreleased legacy commit');

        await git('checkout', '-q', '-b', 'side');
        await commit(git, root, 'feat: side commit');
        await git('checkout', '-q', 'main');
        await git('merge', '-q', '--no-ff', 'side', '-m', 'Merge side branch');

        await git('tag', 'release-canary');
        await commit(git, root, 'perf: final improvement');

        const notes = await generate(root);
        assert.doesNotMatch(notes, /before stable tag/);
        assert.doesNotMatch(notes, new RegExp(beforeTag));
        assert.match(notes, /after stable tag/);
        assert.match(notes, /Unreleased legacy commit/);
        assert.match(notes, /side commit/);
        assert.match(notes, /final improvement/);
        assert.doesNotMatch(notes, /Merge side branch/);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('desktop release notes say when no user-facing changes qualify', async () => {
    const { root, git } = await createRepository();
    try {
        await git('tag', 'v1.0.0');
        await commit(git, root, 'docs: update docs');
        await commit(git, root, 'chore: bump dependencies');
        await commit(git, root, 'style: format files');

        assert.equal(await generate(root), '## Changelog\n\nNo user-facing changes.\n');
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('automation commit subjects use routine chore configuration', async () => {
    const dependabot = await readFile(path.join(process.cwd(), '.github', 'dependabot.yml'), 'utf8');
    const npm = dependabot.match(/- package-ecosystem: npm[\s\S]*?(?=- package-ecosystem:|$)/)?.[0] ?? '';
    const githubActions = dependabot.match(/- package-ecosystem: github-actions[\s\S]*$/)?.[0] ?? '';

    assert.match(npm, /commit-message:[\s\S]*prefix:\s*"chore"/);
    assert.match(githubActions, /commit-message:[\s\S]*prefix:\s*"chore"/);

    const releaseWorkflow = await readFile(
        path.join(process.cwd(), '.github', 'workflows', 'release-desktop.yml'),
        'utf8'
    );
    assert.match(releaseWorkflow, /git commit -m "chore: release Workbench v\$VERSION"/);

    const { root, git } = await createRepository();
    try {
        await git('tag', 'v1.0.0');
        await commit(git, root, 'chore: release Workbench v1.1.0');
        await commit(git, root, 'chore(deps): bump electron');
        await commit(git, root, 'chore(actions): bump actions/checkout');

        assert.equal(await generate(root), '## Changelog\n\nNo user-facing changes.\n');
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
