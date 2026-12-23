import { copyFile, link, lstat, mkdir, mkdtemp, open, readFile, readlink, realpath, rm, rmdir, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createPatch } from 'diff';
import { acquireGitOperation, runGit, streamGit } from './git.mjs';
import { requireValue } from './errors.mjs';
import { conflicted, staged, canUnstage, unstaged } from './git-status.mjs';
import { branchActions, planBranchAction, reconcileRemoteDeletion } from './repository-branches.mjs';
import { integrationFields, planIntegration, recoveryFor } from './repository-integration.mjs';
import { protectLocalFiles } from './repository-rewrite.mjs';
import { readStashes, saveUnstagedStash, verifyStash } from './repository-stash.mjs';
import { executePush, planPush, readPushOptions, samePushTarget } from './repository-push.mjs';
import { planTag, readCreatedTag, tagFields } from './repository-tags.mjs';
import { branchNetworkFields, executeBranchNetwork, executeRemoteFetch, planBranchNetwork, planRemoteFetch, readRemoteVersion, sameRemoteFetchTarget } from './repository-remotes.mjs';
import { fileStamp } from './file-stamp.mjs';

const operations = new Map();
const commitDrafts = new Map();
const backgroundRecheckMs = 30_000;
const configReadRetryDelays = [25, 50, 100, 200];

async function retrySnapshotConfigRead(read) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await read();
        } catch (error) {
            if (attempt >= configReadRetryDelays.length || error.cause?.code !== 128
                || !/^warning: unable to access '\.git\/config': Permission denied\r?$/m.test(error.message)) throw error;
            await delay(configReadRetryDelays[attempt]);
        }
    }
}

const pendingEffects = {
    'discard-worktree': 'Restore working files from the index; keep staged changes.',
    'reset-pending': 'Reset the selected index entries and working files to HEAD; lose staged and unstaged changes.',
    'clean-untracked': 'Permanently remove the listed untracked files; keep ignored files.'
};

async function planPending(input, current, paths) {
    requireValue(!current.activeOperation && !current.changes.some(conflicted),
        'Finish the active Git operation and resolve conflicts before discarding or cleaning.');
    const clean = input.action === 'clean-untracked';
    const hard = input.action === 'reset-pending';
    requireValue(!hard || current.head.oid, 'Resetting pending changes requires a commit.');
    const index = await runGit(current.checkout, ['ls-files', '--stage', '-z']);
    const gitlinks = new Set();
    const trackedFiles = new Set();
    const trackedDirectories = new Set();
    function recordEntries(entries) {
        for (const entry of entries.split('\0').filter(Boolean)) {
            const file = entry.slice(entry.indexOf('\t') + 1);
            trackedFiles.add(file);
            if (entry.startsWith('160000 ')) gitlinks.add(file);
            for (let i = file.indexOf('/'); i !== -1; i = file.indexOf('/', i + 1)) {
                trackedDirectories.add(file.slice(0, i));
            }
        }
    }
    recordEntries(index);
    if (hard) {
        recordEntries(await runGit(current.checkout, ['ls-tree', '-r', '-z', current.head.oid]));
    }
    paths = clean && !input.paths && !input.includeDirectories
        ? paths.filter(file => !file.includes('/') || trackedDirectories.has(file.slice(0, file.lastIndexOf('/'))))
        : paths;
    requireValue(paths.length, 'No untracked files match. Enable Include untracked directories to include them.');
    requireValue(!clean || paths.reduce((size, file) => size + file.length * 2 + 3, 0) <= 24000,
        'Too many paths for one clean. Select fewer files or use Git externally.');
    const stagedDeletions = new Set(hard ? current.changes.filter(change => change.index === 'D').map(change => change.path) : []);
    const selected = new Set(paths);
    const directories = new Set();
    const statusNames = { A: 'added', M: 'modified', D: 'deleted', T: 'type changed' };
    for (const file of paths) {
        repositoryFilePath(file, 'Select a safe repository file.');
        requireValue(!trackedDirectories.has(file), 'The selected path contains tracked files. Use Git externally.');
        const parts = file.split('/');
        for (let i = 1; i <= parts.length; i++) {
            const prefix = parts.slice(0, i).join('/');
            requireValue(!gitlinks.has(prefix), 'Submodule changes must be managed externally.');
            requireValue(i === parts.length || !trackedFiles.has(prefix),
                'A tracked file obstructs a selected path. Use Git externally.');
            const info = await lstat(path.join(current.checkout, prefix)).catch(error => {
                if (error.code !== 'ENOENT') throw error;
            });
            requireValue(i === parts.length ? !info || info.isFile() || info.isSymbolicLink()
                : !info || info.isDirectory(), 'A directory or linked parent obstructs a selected file. Use Git externally.');
            requireValue(i !== parts.length || !info || !stagedDeletions.has(file),
                'An untracked or ignored file occupies a staged deletion. Move it before resetting.');
            if (clean && input.includeDirectories && !input.paths && i < parts.length && !trackedDirectories.has(prefix)) {
                directories.add(prefix);
            }
        }
    }
    const emptyDirectories = [...directories].sort((a, b) => b.length - a.length);
    return {
        paths,
        emptyDirectories,
        args: clean ? ['clean', '-f', '--', ...paths]
            : ['restore', ...(hard ? ['--source=HEAD', '--staged'] : []),
                '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'],
        confirmation: `${current.checkout}\n${pendingEffects[input.action]}\n${current.changes.flatMap(change => {
            if (!selected.has(change.path)) return [];
            const file = JSON.stringify(change.path);
            if (clean) return [`${file}: delete untracked file`];
            const index = change.index === ' ' ? '' : `index ${statusNames[change.index] ?? change.index}`;
            const worktree = change.worktree === ' ' ? '' : `working tree ${statusNames[change.worktree] ?? change.worktree}`;
            const effect = hard && change.index === 'A' ? '; remove staged addition from the working tree' : '';
            return [`${file}: ${[index, worktree].filter(Boolean).join(', ')}${effect}`];
        }).concat(emptyDirectories.map(directory => `${JSON.stringify(directory)}: remove only if empty`)).join('\n')}`
    };
}

function repositoryFilePath(file, message) {
    requireValue(typeof file === 'string' && file.length <= 4096 && !file.includes('\0')
        && !path.isAbsolute(file) && !file.split(/[\\/]/).some(part => !part
            || ['.', '..', '.git'].includes(part.toLowerCase())), message);
    return file;
}

function revisionId(oid) {
    requireValue(typeof oid === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid), 'Select a valid commit.');
    return oid;
}

function changedFiles(output) {
    const fields = output.split('\0');
    const files = [];
    for (let index = 0; index < fields.length && fields[index];) {
        const status = fields[index++][0];
        const first = fields[index++];
        requireValue(first, 'Git returned an incomplete changed-file listing.');
        if (status === 'R' || status === 'C') {
            const target = fields[index++];
            requireValue(target, 'Git returned an incomplete changed-file listing.');
            files.push({ status, oldPath: first, path: target });
        } else {
            files.push({ status, path: first });
        }
    }
    return files;
}

async function boundedGitText(root, args, limit, label, env) {
    let bytes;
    try {
        bytes = await runGit(root, args, limit, 15000, { encoding: 'buffer', env });
    } catch (error) {
        if (error.cause?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
            requireValue(false, `${label} exceeds the ${limit / (1024 * 1024)} MiB limit; no content is shown.`);
        }
        throw error;
    }
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        requireValue(false, `${label} contains unsupported non-UTF-8 content; no content is shown.`);
    }
}

const explicitPlanFamilies = new Map([
    ['push', { plan: planPush, fresh: (before, after) => samePushTarget(before.push, after.push) }],
    ['remote-fetch', { plan: (_input, snapshot) => planRemoteFetch(snapshot),
        fresh: (before, after) => sameRemoteFetchTarget(before.remoteFetch, after.remoteFetch) }]
]);

export function createRepositoryControl(projectRoot, reportError) {
    const preparations = new Map();
    let displayVersion, pendingDisplay;
    function planAction(input, current, paths) {
        const { action } = input;
        if (Object.hasOwn(integrationFields, action)) return planIntegration(input, current, revisionId);
        if (Object.hasOwn(tagFields, action)) return planTag(input, current, revisionId);
        if (branchActions.has(action)) return planBranchAction(input, current, revisionId);
        if (Object.hasOwn(pendingEffects, action)) return planPending(input, current, paths);
        const family = explicitPlanFamilies.get(action);
        if (family) return family.plan(input, current);
        if (Object.hasOwn(branchNetworkFields, action)) return planBranchNetwork(input, current);
    }

    const control = {
        async revision(input) {
            requireValue(input && Object.keys(input).every(key => ['oid', 'view'].includes(key))
                && [undefined, 'details', 'annotations'].includes(input.view), 'Select a valid commit view.');
            const id = revisionId(input.oid);
            if (input.view === 'details') {
                const current = await discoverCheckout();
                requireValue(current.state === 'available', current.message ?? 'Repository revisions are unavailable.');
                return readRevisionDetails(current.checkout, id);
            }
            const current = await revisionContext();
            const history = await historyIdentity(current);
            const stashes = history.stashes.filter(stash => stash.oid === id);
            const annotationsOnly = input.view === 'annotations';
            const [details, refOutput, headAncestry] = await Promise.all([
                annotationsOnly ? null : readRevisionDetails(current.checkout, id),
                boundedGitText(current.checkout, ['for-each-ref', '--contains', id,
                    '--format=%(refname)%00%(objecttype)%00%(tag)%00%(taggername)%00%(taggerdate:iso-strict)%00%(contents)%00%(taggeremail:trim)%00%(objectname)%00',
                    ...(annotationsOnly ? ['refs/tags'] : ['refs/heads', 'refs/remotes', 'refs/tags'])],
                8 * 1024 * 1024, 'Revision references'),
                !annotationsOnly && (id === current.head.oid || (current.head.oid ? runGit(current.checkout, ['merge-base', '--is-ancestor', id, current.head.oid])
                    .then(() => true, error => {
                        if (error.cause?.code !== 1) throw error;
                        return history.shallow ? null : false;
                    }) : false))
            ]);
            const refFields = refOutput.split('\0');
            const refs = [];
            for (let index = 0; index + 7 < refFields.length; index += 8) {
                const [name, type, tagName, tagger, date, tagMessage, email, oid] = refFields.slice(index, index + 8);
                refs.push({ name: name.replace(/^\r?\n/, ''), ...(type === 'tag' ? {
                    tag: { name: tagName, tagger, date, message: tagMessage, email, oid }
                } : {}) });
            }
            const stashChanges = stashes.length ? await readStashChanges(current.checkout, id) : [];
            const after = await revisionContext();
            requireValue(after.checkout === current.checkout && after.commonDirectory === current.commonDirectory
                && (await historyIdentity(after)).version === history.version,
                'History changed while reading the revision. Refresh and retry.', 'STALE_REPOSITORY');
            return { checkout: current.checkout, ...details, ...(annotationsOnly ? {} : { headAncestry }),
                refs, stashes, stashChanges };
        },
        async revisionContent(input) {
            requireValue(input && Object.keys(input).length === 2, 'Select a revision and file.');
            const oid = revisionId(input.oid);
            const filePath = repositoryFilePath(input.path, 'Select a valid revision file path.');
            const current = await availableSnapshot('Revision content is unavailable.');
            const entry = await boundedGitText(current.checkout, ['ls-tree', '-z', oid, '--', filePath],
                1024 * 1024, 'Revision file listing');
            const match = /^(100644|100755) blob [a-f0-9]+\t([\s\S]+)\0$/.exec(entry);
            requireValue(match && match[2] === filePath, 'Only regular revision files can be previewed.');
            let bytes;
            try {
                bytes = await runGit(current.checkout, ['cat-file', 'blob', `${oid}:${filePath}`],
                    1024 * 1024 + 1, 15000, { encoding: 'buffer' });
            } catch (error) {
                if (error.cause?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
                    requireValue(false, 'File exceeds the 1 MiB preview limit.');
                }
                throw error;
            }
            requireValue(bytes.length <= 1024 * 1024, 'File exceeds the 1 MiB preview limit.');
            requireValue(!bytes.includes(0), 'Binary file content cannot be previewed.');
            let text;
            try {
                text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            } catch (error) {
                if (!(error instanceof TypeError)) throw error;
                requireValue(false, 'File uses unsupported non-UTF-8 encoding.');
            }
            await assertUnchanged(current, 'Repository changed while reading the revision. Refresh and retry.');
            return { checkout: current.checkout, oid, path: filePath, text };
        },
        async comparison(input) {
            requireValue(input && Object.keys(input).every(key => ['from', 'to', 'path'].includes(key)),
                'Select valid comparison revisions.');
            const from = input.from === 'root' ? 'root' : revisionId(input.from);
            const to = ['index', 'working'].includes(input.to) ? input.to : revisionId(input.to);
            requireValue(from !== 'root' || !['index', 'working'].includes(to), 'Select a root commit.');
            const filePath = input.path === undefined ? undefined
                : repositoryFilePath(input.path, 'Select a valid comparison file.');
            const current = await availableSnapshot('Repository comparisons are unavailable.');
            if (from === 'root') {
                const parents = (await runGit(current.checkout, ['rev-list', '--parents', '-n', '1', to])).trim().split(' ');
                requireValue(parents.length === 1 && parents[0] === to, 'Select a root commit.');
            }
            const args = from === 'root'
                ? ['diff-tree', '--root', '--no-commit-id', '-r', '--no-ext-diff', '--no-textconv', '--no-color', '-M', to]
                : ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-M',
                    ...(to === 'index' ? ['--cached', from] : to === 'working' ? [from] : [from, to])];
            async function readComparison(env) {
                const additions = new Set();
                let sparseFiles = [];
                let sparsePaths = new Set();
                if (to === 'working') {
                    const [baseline, tracked, tagged] = await Promise.all([
                        boundedGitText(current.checkout, ['ls-files', '-z'], 16 * 1024 * 1024, 'Comparison file listing', env),
                        boundedGitText(current.checkout, ['ls-files', '-z'], 16 * 1024 * 1024, 'Comparison file listing'),
                        boundedGitText(current.checkout, ['ls-files', '-t', '-z'], 16 * 1024 * 1024, 'Comparison file listing')
                    ]);
                    sparsePaths = new Set(tagged.split('\0').filter(record => record.startsWith('S ')).map(record => record.slice(2)));
                    const baselinePaths = new Set(baseline.split('\0'));
                    const sparseBaseline = [...sparsePaths].filter(file => baselinePaths.has(file));
                    if (sparseBaseline.length) {
                        await runGit(current.checkout, ['update-index', '--skip-worktree', '-z', '--stdin'],
                            1024 * 1024, 15000, { env, input: `${sparseBaseline.join('\0')}\0` });
                    }
                    if (sparsePaths.size) {
                        const sparseNames = await boundedGitText(current.checkout, ['diff', '--cached', '--no-ext-diff',
                            '--no-textconv', '--no-color', '-M', from, '--name-status', '-z', '--'],
                        16 * 1024 * 1024, 'Comparison file listing');
                        sparseFiles = changedFiles(sparseNames).filter(file =>
                            sparsePaths.has(file.path) || file.oldPath && sparsePaths.has(file.oldPath))
                            .map(file => ({ ...file, source: 'sparse-index' }));
                    }
                    const others = await boundedGitText(current.checkout, ['ls-files', '--others', '--exclude-standard', '-z'],
                        16 * 1024 * 1024, 'Comparison file listing', env);
                    for (const file of others.split('\0')) if (file && !file.endsWith('/')) additions.add(file);
                    for (const file of new Set(tracked.split('\0').filter(Boolean))) {
                        if (baselinePaths.has(file) || additions.has(file) || sparsePaths.has(file)) continue;
                        repositoryFilePath(file, 'Select a valid comparison file.');
                        const parent = file.split('/').slice(0, -1).join('/');
                        if (parent) await safeWorkingPath(current.checkout, parent);
                        try {
                            await lstat(path.join(current.checkout, file));
                            additions.add(file);
                        } catch (error) {
                            if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
                        }
                    }
                    if (additions.size) {
                        await runGit(current.checkout, ['add', '--intent-to-add', '--force',
                            '--pathspec-from-file=-', '--pathspec-file-nul'], 1024 * 1024, 15000,
                        { env, input: `${[...additions].join('\0')}\0` });
                    }
                }
                const names = await boundedGitText(current.checkout, [...args, '--name-status', '-z', '--'],
                    16 * 1024 * 1024, 'Comparison file listing', env);
                const sparseChangedPaths = new Set(sparseFiles.flatMap(file => [file.path, file.oldPath].filter(Boolean)));
                const files = changedFiles(names).filter(file => !sparseChangedPaths.has(file.path)
                    && !(file.oldPath && sparseChangedPaths.has(file.oldPath))).concat(sparseFiles);
                if (!filePath) {
                    await assertUnchanged(current, 'Repository changed while comparing revisions. Refresh and retry.');
                    return { checkout: current.checkout, from, to, files };
                }
                const file = files.find(item => item.path === filePath);
                requireValue(file, 'Select a changed file in this comparison.');
                const sparse = sparseFiles.some(item => item.path === filePath);
                if (to === 'working' && !sparse) {
                    await safeWorkingPath(current.checkout, filePath);
                    if (file.oldPath) await safeWorkingPath(current.checkout, file.oldPath);
                }
                const diffArgs = sparse ? ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color', '-M', from] : args;
                const text = await boundedGitText(current.checkout, [...diffArgs, ...(from === 'root' ? ['-p'] : []),
                    '--', ...(file.oldPath ? [file.oldPath] : []), filePath], 2 * 1024 * 1024, 'Diff', sparse ? undefined : env);
                await assertUnchanged(current, 'Repository changed while comparing revisions. Refresh and retry.');
                return { checkout: current.checkout, from, to, path: filePath,
                    text, ...(sparse ? { source: 'sparse-index' } : {}),
                    binary: /^Binary files .* differ$/m.test(text) || text.includes('GIT binary patch') };
            }
            if (to !== 'working') return readComparison();
            const directory = await mkdtemp(path.join(os.tmpdir(), 'workbench-git-comparison-'));
            const index = path.join(directory, 'index');
            const objects = path.join(directory, 'objects');
            try {
                await mkdir(objects);
                const repositoryObjects = (await runGit(current.checkout,
                    ['rev-parse', '--path-format=absolute', '--git-path', 'objects'])).replace(/\r?\n$/, '');
                const env = { GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: objects,
                    GIT_ALTERNATE_OBJECT_DIRECTORIES: [JSON.stringify(repositoryObjects),
                        process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(path.delimiter) };
                await runGit(current.checkout, ['read-tree', from], 1024 * 1024, 15000, { env });
                return await readComparison(env);
            } finally {
                await rm(index, { force: true });
                await rm(`${index}.lock`, { force: true });
                await rm(objects, { recursive: true, force: true });
                await rmdir(directory);
            }
        },
        async content(input) {
            requireValue(input && Object.keys(input).length === 1, 'Select a valid repository file path.');
            const filePath = repositoryFilePath(input.path, 'Select a valid repository file path.');
            const { listing, requested } = await currentFile(filePath);
            const info = await lstat(requested);
            requireValue(info.isFile() && path.relative(requested, await realpath(requested)) === '',
                'Only regular files without symbolic links can be previewed.');
            const handle = await open(requested, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
            try {
                const opened = await handle.stat();
                requireValue(opened.isFile() && opened.dev === info.dev && opened.ino === info.ino,
                    'File changed while opening. Refresh and retry.');
                requireValue(opened.size <= 1024 * 1024, 'File exceeds the 1 MiB preview limit.');
                const bytes = Buffer.alloc(opened.size + 1);
                let offset = 0;
                while (offset < bytes.length) {
                    const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
                    if (!bytesRead) break;
                    offset += bytesRead;
                }
                requireValue(offset === opened.size, 'File changed while reading. Refresh and retry.');
                requireValue(!bytes.subarray(0, offset).includes(0), 'Binary file content cannot be previewed.');
                let text;
                try {
                    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset));
                } catch (error) {
                    if (!(error instanceof TypeError)) throw error;
                    requireValue(false, 'File uses unsupported non-UTF-8 encoding.');
                }
                await assertUnchanged(listing, 'Repository changed while reading the file. Refresh and retry.');
                return { checkout: listing.checkout, path: filePath, text };
            } finally {
                await handle.close();
            }
        },
        async diff(input) {
            requireValue(input && Object.keys(input).length === 2
                && ['staged', 'unstaged'].includes(input.side), 'Select a staged or unstaged file.');
            const filePath = repositoryFilePath(input.path, 'Select a staged or unstaged file.');
            const current = await availableSnapshot('Repository diffs are unavailable.');
            const change = current.changes.find(item => item.path === filePath);
            requireValue(change && (input.side === 'staged' ? staged(change) : unstaged(change)), 'Select a current change.');
            if (change.index === '?' && input.side === 'unstaged') {
                const file = await control.content({ path: filePath });
                const after = await readSnapshot();
                requireValue(after.version === current.version && file.checkout === current.checkout,
                    'Repository changed while reading the diff. Refresh and retry.', 'STALE_REPOSITORY');
                return { checkout: current.checkout, path: filePath, side: input.side,
                    text: createPatch(filePath, '', file.text) };
            }
            if (input.side === 'unstaged') {
                await safeWorkingPath(current.checkout, filePath);
            }
            let bytes;
            try {
                bytes = await runGit(current.checkout, ['diff', '--no-ext-diff', '--no-textconv', '--no-color',
                    '--no-renames', ...(input.side === 'staged' ? ['--cached'] : []), '--', filePath],
                2 * 1024 * 1024, 15000, { encoding: 'buffer' });
            } catch (error) {
                if (error.cause?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
                    requireValue(false, 'Diff exceeds the 2 MiB limit; no content is shown.');
                }
                throw error;
            }
            await assertUnchanged(current, 'Repository changed while reading the diff. Refresh and retry.');
            let text;
            try {
                text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            } catch (error) {
                if (!(error instanceof TypeError)) throw error;
                requireValue(false, 'Diff contains unsupported non-UTF-8 content; no content is shown.');
            }
            const binary = /^Binary files .* differ$/m.test(text) || text.includes('GIT binary patch');
            return { checkout: current.checkout, path: filePath, side: input.side, text, binary };
        },
        async files() {
            const current = await availableSnapshot('Repository files are unavailable.');
            let tracked, untracked, status;
            try {
                [tracked, untracked, status] = await Promise.all([
                    runGit(current.checkout, ['ls-files', '--stage', '-z'], 16 * 1024 * 1024),
                    runGit(current.checkout, ['ls-files', '--others', '--exclude-standard', '-z'], 16 * 1024 * 1024),
                    runGit(current.checkout, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], 16 * 1024 * 1024)
                ]);
            } catch (error) {
                if (error.cause?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
                    requireValue(false, 'Repository file listing exceeds the 16 MiB limit; no file tree is shown.');
                }
                throw error;
            }
            const files = new Map();
            for (const record of tracked.split('\0').filter(Boolean)) {
                const match = /^(\d+) [a-f0-9]+ \d\t([\s\S]+)$/.exec(record);
                requireValue(match, 'Git returned an incomplete file listing.');
                files.set(match[2], { path: match[2], kind: match[1] === '160000' ? 'submodule' : 'file' });
            }
            for (const file of untracked.split('\0').filter(Boolean)) {
                if (file.endsWith('/')) continue;
                files.set(file, { path: file, kind: 'file' });
            }
            const statusFields = status.split('\0').filter(Boolean);
            for (let index = 0; index < statusFields.length; index++) {
                const record = statusFields[index];
                const code = record.slice(0, 2);
                const filePath = record.slice(3);
                const renamed = code.includes('R') || code.includes('C');
                const renameFrom = renamed ? statusFields[++index] : undefined;
                if (code === '??' && filePath.endsWith('/')) continue;
                if (renameFrom) files.delete(renameFrom);
                const file = files.get(filePath) ?? { path: filePath, kind: 'file' };
                Object.assign(file, { index: code[0], worktree: code[1], ...(renameFrom ? { renameFrom } : {}) });
                files.set(filePath, file);
            }
            const renameSources = new Set([...files.values()].map(file => file.renameFrom).filter(Boolean));
            for (const change of current.changes) {
                if (files.get(change.path)?.renameFrom || renameSources.has(change.path)) continue;
                const file = files.get(change.path) ?? { path: change.path, kind: 'file' };
                Object.assign(file, { index: change.index, worktree: change.worktree });
                files.set(change.path, file);
            }
            await assertUnchanged(current, 'Repository changed while reading files. Refresh and retry.');
            return { checkout: current.checkout, version: current.version,
                files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)) };
        },
        async history(input = {}) {
            const { branch, pattern, remotes } = input;
            requireValue(Object.keys(input).every(key => ['offset', 'version', 'branch', 'pattern', 'remotes'].includes(key))
                && (remotes === undefined || remotes === '0')
                && (branch === undefined || typeof branch === 'string' && branch.length <= 4096
                    && branch.split('\n').every(ref => /^refs\/(?:heads|remotes)\/[^\s]+$/.test(ref)))
                && (pattern === undefined || typeof pattern === 'string' && pattern.length <= 256
                    && !/[\x00-\x09\x0b-\x1f]/.test(pattern))
                && (input.offset === undefined || /^(0|[1-9]\d*)$/.test(input.offset)
                    && Number.isSafeInteger(Number(input.offset)))
                && (input.version === undefined || /^[a-f0-9]{64}$/.test(input.version))
                && (!Number(input.offset) || input.version), 'Provide a valid history continuation.');
            const current = await availableSnapshot('Repository history is unavailable.');
            const before = await historyIdentity(current);
            const scoped = branch !== undefined || pattern !== undefined;
            const version = scoped || remotes === '0'
                ? createHash('sha256').update(JSON.stringify([before.version, branch, pattern, remotes])).digest('hex')
                : before.version;
            requireValue(!input.version || input.version === version,
                'History changed. Reload history before loading older commits.', 'STALE_REPOSITORY');
            const offset = Number(input.offset ?? 0);
            const selected = new Set(branch?.split('\n'));
            const globs = pattern?.split('\n').filter(Boolean) ?? [];
            const refs = remotes === '0' ? before.refs.filter(ref => !ref.name.startsWith('refs/remotes/')) : before.refs;
            const branchRefs = refs.filter(ref => !ref.symbolicTarget && /^refs\/(?:heads|remotes)\//.test(ref.name));
            const scopedRoots = () => branchRefs.filter(({ name }) => selected.has(name) || globs.some(glob =>
                path.posix.matchesGlob(glob.startsWith('refs/') ? name : name.replace(/^refs\/(?:heads|remotes)\//, ''), glob)))
                .map(ref => ref.oid);
            const allRoots = () => [current.head.oid, ...refs.filter(ref => ref.name !== 'refs/stash').map(ref => ref.oid),
                ...before.stashes.map(stash => stash.base)];
            const roots = [...new Set((scoped ? scopedRoots() : allRoots()).filter(Boolean))];
            const log = messages => roots.length ? runGit(current.checkout, ['log', '--topo-order', '--no-decorate',
                '--no-show-signature', '--encoding=UTF-8', '-z',
                `--format=%H%x00%P%x00%s%x00%an%x00%aI%x00${messages ? '%B' : ''}`,
                '--max-count=251', `--skip=${offset}`, '--stdin'], 8 * 1024 * 1024, 15000,
            { input: `${roots.join('\n')}\n`, env: { GIT_NO_LAZY_FETCH: '1' } }) : '';
            let messagesOmitted = false;
            let output;
            try {
                output = await log(true);
            } catch (error) {
                if (error.cause?.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error;
                output = await log(false);
                messagesOmitted = true;
            }
            const fields = output.split('\0');
            if (fields.at(-1) === '') fields.pop();
            requireValue(fields.length % 6 === 0, 'Git returned incomplete history. Retry loading history.');
            const commits = [];
            for (let index = 0; index < fields.length; index += 6) {
                commits.push({ id: fields[index], parents: fields[index + 1].split(' ').filter(Boolean),
                    subject: fields[index + 2], author: fields[index + 3], date: fields[index + 4],
                    ...(messagesOmitted ? {} : { message: fields[index + 5] }) });
            }
            const after = await historyIdentity(await readSnapshot());
            requireValue(after.version === before.version,
                'History changed while reading. Reload history.', 'STALE_REPOSITORY');
            const complete = commits.length <= 250;
            const stashesByBase = new Map();
            const stashRows = new Map();
            for (const { oid, base, subject, author, date } of before.stashes) {
                if (stashRows.has(oid)) continue;
                const row = { id: oid, parents: base ? [base] : [], subject, author, date, stash: true };
                stashRows.set(oid, row);
                if (!stashesByBase.has(base)) stashesByBase.set(base, []);
                stashesByBase.get(base).push(row);
            }
            // Paginate the Git walk, then add stash rows without walking their hidden parents.
            const rows = commits.slice(0, 250).flatMap(commit => [
                ...(stashesByBase.get(commit.id) ?? []),
                ...(!stashRows.has(commit.id) ? [commit] : [])
            ]);
            if (!offset && !scoped) rows.unshift(...(stashesByBase.get('') ?? []));
            return { ...before, refs, version, checkout: current.checkout, head: current.head, commits: rows, messagesOmitted,
                complete, next: complete ? null : { offset: offset + 250, version,
                    ...(branch !== undefined && { branch }), ...(pattern !== undefined && { pattern }), ...(remotes && { remotes }) } };
        },
        async fileToOpen(input) {
            requireValue(input && Object.keys(input).length === 1, 'Select a repository file path.');
            const filePath = repositoryFilePath(input.path, 'Select a repository file path.');
            const { listing, requested } = await currentFile(filePath);
            requireValue(path.relative(requested, await realpath(requested)) === '',
                'Workbench does not follow symbolic links when opening changed files.');
            requireValue((await lstat(requested)).isFile(), 'Only existing regular files can be opened.');
            requireValue(!/\.(?:exe|com|bat|cmd|ps1|vbs|vbe|js|jse|wsf|wsh|msi|msp|scr|cpl|lnk|url|desktop|app|application|command|sh)$/i.test(requested),
                'Executable files and launchers cannot be opened from the Git panel. Open them in an editor instead.');
            await assertUnchanged(listing, 'Repository changed while preparing to open the file. Refresh and retry.');
            return requested;
        },
        async archive(input, chooseDestination, assertActive) {
            requireValue(input && Object.keys(input).every(key => ['version', 'target'].includes(key)), 'Select a repository ref to archive.');
            const current = await control.snapshot();
            requireValue(current.state === 'available' && current.version === input.version, 'Repository changed. Refresh and retry.', 'STALE_REPOSITORY');
            const ref = current.refs.find(ref => ref.name === input.target && !ref.symbolicTarget
                && /^refs\/(heads|remotes|tags)\//.test(ref.name));
            requireValue(ref, 'Select a branch or tag to archive.');
            const oid = (await runGit(current.checkout, ['rev-parse', '--verify', `${ref.oid}^{commit}`])
                .catch(() => requireValue(false, 'Select a branch or tag that points to a commit.'))).trim();
            const name = ref.name.split('/').at(-1).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100);
            const selected = await chooseDestination(`archive-${name}.zip`);
            if (!selected) return { saved: false };
            const parent = await realpath(path.dirname(selected));
            const destination = path.join(parent, path.basename(selected));
            requireValue(path.extname(destination).toLowerCase() === '.zip', 'Choose a ZIP archive filename.');
            for (const root of [current.checkout, current.commonDirectory]) {
                const relative = path.relative(root, destination);
                requireValue(path.isAbsolute(relative) || relative.startsWith(`..${path.sep}`), 'Save the archive outside the checkout and Git directory.');
            }
            const lease = await acquireGitOperation(current.checkout);
            let record, temp;
            try {
                await assertUnchanged(current, 'Repository changed while choosing a destination. Refresh and retry.');
                assertActive();
                record = { id: randomUUID(), action: 'archive', target: ref.name, state: 'running', message: 'Creating ZIP archive…' };
                operations.set(current.checkout, record);
                temp = await mkdtemp(path.join(parent, '.workbench-archive-'));
                const output = path.join(temp, 'archive.zip');
                await runGit(current.checkout, ['archive', '--format=zip', `--output=${output}`, oid], undefined, 120000,
                    { env: { GIT_NO_LAZY_FETCH: '1' } }).catch(() => requireValue(false, 'Git could not create the ZIP archive. Check disk space and Git permissions.'));
                await assertUnchanged(current, 'Repository changed while generating the ZIP archive. Refresh and retry.');
                await link(output, destination).catch(async error => {
                    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(error.code)) throw error;
                    await copyFile(output, destination, constants.COPYFILE_EXCL);
                }).catch(error => {
                    requireValue(false, error.code === 'EEXIST' ? 'The archive destination already exists. Choose a different filename.'
                        : 'Could not save the archive. Check disk space and destination permissions.');
                });
                Object.assign(record, { state: 'succeeded', message: 'ZIP archive saved.' });
                return { saved: true };
            } catch (error) {
                if (record) Object.assign(record, { state: 'failed', message: error.code === 'INVALID_INPUT' || error.code === 'STALE_REPOSITORY'
                    ? error.message : 'Could not write the ZIP archive. Check the destination and try again.' });
                throw error;
            } finally {
                lease.release();
                if (temp) {
                    try {
                        await rm(path.join(temp, 'archive.zip'), { force: true });
                        await rmdir(temp);
                    } catch (error) {
                        reportError?.(new Error('Could not clean up the temporary Git archive.', { cause: error }));
                    }
                }
            }
        },
        async prepare(input) {
            const push = input?.action === 'push';
            const tagAction = typeof input?.action === 'string' && Object.hasOwn(tagFields, input.action);
            const remoteAction = input?.action === 'remote-fetch';
            const branchNetwork = typeof input?.action === 'string' && Object.hasOwn(branchNetworkFields, input.action);
            const branchAction = branchActions.has(input?.action);
            const integrationAction = typeof input?.action === 'string' && Object.hasOwn(integrationFields, input.action);
            const pendingAction = typeof input?.action === 'string' && Object.hasOwn(pendingEffects, input.action);
            requireValue(input && typeof input === 'object' && !Array.isArray(input)
                && Object.keys(input).every(key => (integrationAction ? ['action', 'version', ...integrationFields[input.action]]
                    : tagAction ? ['action', 'version', ...tagFields[input.action]]
                    : branchAction ? ['action', 'version', 'target', 'name', 'checkout', 'force']
                    : pendingAction ? ['action', 'version', 'paths', ...(input.action === 'clean-untracked' ? ['includeDirectories'] : [])]
                    : push ? ['action', 'version', 'target', 'destinations', 'force', 'setUpstream']
                    : remoteAction ? ['action', 'version']
                    : branchNetwork ? ['action', 'version', ...branchNetworkFields[input.action]]
                    : ['action', 'version', 'paths', 'message']).includes(key)),
            'Unsupported repository action fields.');
            requireValue(push || tagAction || remoteAction || branchNetwork || branchAction || integrationAction || pendingAction || ['stage', 'unstage', 'commit'].includes(input.action), 'Choose a supported repository action.');
            requireValue(tagAction || integrationAction || (input.action === 'commit' ? input.paths === undefined : input.message === undefined),
                'Unsupported fields for this repository action.');
            requireValue(input.paths === undefined || Array.isArray(input.paths) && input.paths.length,
                'Select changed files or omit paths for all eligible files.');
            const current = await control.snapshot();
            requireValue(current.state === 'available' && current.version === input.version,
                'Repository changed. Refresh and retry.', 'STALE_REPOSITORY');
            requireValue(current.operation?.state !== 'running', 'A repository operation is already running.', 'REPOSITORY_BUSY');
            requireValue(input.includeDirectories === undefined || typeof input.includeDirectories === 'boolean',
                'Choose whether to include untracked directories.');
            const eligible = input.action === 'clean-untracked'
                ? change => change.index === '?'
                : input.action === 'discard-worktree' ? change => change.index !== '?' && unstaged(change)
                : input.action === 'reset-pending' ? change => change.index !== '?'
                : input.action === 'stage' ? unstaged : canUnstage;
            const paths = input.paths ?? current.changes.filter(eligible).map(change => change.path);
            requireValue(push || tagAction || remoteAction || branchNetwork || branchAction || integrationAction || input.action === 'commit' || Array.isArray(paths) && paths.length
                && paths.every(file => typeof file === 'string' && !file.includes('\0')
                    && !file.split(/[\\/]/).some(part => part === '..' || part === '.')
                    && !path.isAbsolute(file) && current.changes.some(change => change.path === file
                        && eligible(change))),
            'Select changed files from the current snapshot.');
            if (input.action === 'commit') {
                requireValue(typeof input.message === 'string' && input.message.trim() && input.message.length <= 12000
                    && !input.message.includes('\0'), 'Enter a nonempty commit message of at most 12,000 characters.');
                requireValue(!current.activeOperation && !current.changes.some(conflicted),
                    'Finish the active Git operation and resolve conflicts before committing.');
                requireValue(current.changes.some(staged), 'Stage changes before committing.');
            }
            const plan = await planAction(input, current, paths);
            if (plan) await assertUnchanged(current, 'Repository changed while preparing the action. Refresh and retry.');
            if (input.action === 'rebase-preview') {
                return { commits: plan.commits };
            }
            const id = randomUUID();
            for (const [key, value] of preparations) {
                if (Date.now() - value.created > 60000) preparations.delete(key);
            }
            requireValue(preparations.size < 32, 'Too many prepared actions. Wait a minute, refresh and retry.');
            preparations.set(id, { action: input.action, message: input.message, paths, plan,
                ...(plan && { input }),
                scope: input.paths === undefined ? 'all' : 'files', version: current.version, created: Date.now() });
            return plan ? { id, action: input.action, target: input.target, confirmation: plan.confirmation,
                ...(pendingAction && { paths: plan.paths }) }
                : { id, action: input.action, paths };
        },
        async execute(input) {
            requireValue(input && Object.keys(input).every(key => ['preparation', 'confirmation'].includes(key))
                && typeof input.preparation === 'string', 'Provide the prepared action identifier and any required confirmation.');
            const prepared = preparations.get(input?.preparation);
            requireValue(prepared && Date.now() - prepared.created <= 60000, 'Prepare the repository action again.');
            requireValue(input.confirmation === prepared.plan?.confirmation, 'Confirm the exact repository action first.');
            preparations.delete(input.preparation);
            const lease = await acquireGitOperation(projectRoot);
            let current;
            try {
                current = await control.snapshot();
                requireValue(current.version === prepared.version && current.commonDirectory === lease.identity,
                    'Repository changed. Refresh and retry.', 'STALE_REPOSITORY');
                if (prepared.plan) {
                    const plan = await planAction(prepared.input, current, prepared.paths);
                    const family = explicitPlanFamilies.get(prepared.action);
                    const sameTarget = family ? plan.confirmation === prepared.plan.confirmation
                        && family.fresh(prepared.plan, plan) : JSON.stringify(plan) === JSON.stringify(prepared.plan);
                    requireValue(sameTarget,
                        'Action target changed. Refresh and retry.', 'STALE_REPOSITORY');
                    await assertUnchanged(current, 'Repository changed while validating the action. Refresh and retry.');
                    if (plan.protectedTrees) await protectLocalFiles(current.checkout, plan.protectedTrees);
                }
            } catch (error) {
                lease.release();
                throw error;
            }
            const pendingAction = Object.hasOwn(pendingEffects, prepared.action);
            const record = { id: randomUUID(), action: prepared.action, state: 'running',
                ...(prepared.plan && !pendingAction ? { target: prepared.input.target } : prepared.action !== 'commit'
                    && { scope: prepared.scope, paths: prepared.scope === 'files' ? prepared.paths : [] }) };
            operations.set(current.checkout, record);
            const settle = async (execute, reconcile) => {
                try {
                    Object.assign(record, await execute());
                } catch (error) {
                    try {
                        Object.assign(record, await reconcile(error));
                    } catch (reconcileError) {
                        Object.assign(record, { state: 'uncertain', message: 'Inspect the repository before retrying.' });
                        reportError?.(reconcileError);
                    }
                } finally {
                    lease.release();
                }
            };
            if (prepared.plan?.branchNetwork) {
                void settle(() => executeBranchNetwork(current.checkout, prepared.plan.branchNetwork, readSnapshot, record),
                    () => ({ state: 'uncertain',
                        message: `${record.message ? `${record.message} ` : ''}Inspect the checkout and branch refs before retrying.` }));
                return { ...record };
            }
            if (prepared.plan?.remoteFetch) {
                void settle(() => executeRemoteFetch(current.checkout, prepared.plan.remoteFetch),
                    () => ({ state: 'uncertain', message: 'Inspect remote configuration and local refs before retrying.' }));
                return { ...record };
            }
            if (prepared.plan?.push) {
                void settle(() => executePush(current.checkout, prepared.plan.push, record),
                    () => ({ state: 'uncertain', message: 'Push outcome could not be verified. Inspect the remote before retrying.' }));
                return { ...record };
            }
            if (prepared.action === 'commit') commitDrafts.set(current.checkout, prepared.message);
            const args = prepared.plan?.args ?? (prepared.action === 'commit' ? ['commit', '-m', prepared.message]
                : prepared.action === 'stage' ? ['add', '--all', '--pathspec-from-file=-', '--pathspec-file-nul']
                    : current.head.kind === 'unborn'
                        ? ['rm', '--cached', '-f', '--ignore-unmatch', '--pathspec-from-file=-', '--pathspec-file-nul']
                        : ['reset', '--quiet', 'HEAD', '--pathspec-from-file=-', '--pathspec-file-nul']);
            // The lease belongs to the Git process, not the HTTP request that returns this record.
            const run = args => runGit(current.checkout, args, undefined, 120000, {
                // Stash push generates its own wildcard pathspec for untracked cleanup.
                literalPathspecs: prepared.action !== 'stash-staged' && prepared.action !== 'stash-unstaged',
                input: (prepared.plan && (!pendingAction || prepared.action === 'clean-untracked')) || prepared.action === 'commit'
                    ? undefined : `${(pendingAction ? prepared.plan.paths : prepared.paths).join('\0')}\0`,
                env: { GIT_EDITOR: prepared.plan?.noEditor ? 'true' : 'false',
                    GIT_SEQUENCE_EDITOR: prepared.plan?.todo ? 'sh -c \'printf "%s" "$WORKBENCH_REBASE_TODO" > "$1"\' --' : 'false',
                    ...(prepared.plan?.todo && { WORKBENCH_REBASE_TODO: prepared.plan.todo }),
                    ...(prepared.plan && { GIT_NO_LAZY_FETCH: '1' }) }
            });
            void settle(async () => {
                if (prepared.plan?.unstagedStash) {
                    await saveUnstagedStash(current.checkout, prepared.plan.unstagedStash,
                        () => assertUnchanged(current, 'Repository changed before saving unstaged changes. Refresh and retry.'));
                } else await run(args);
                if (prepared.plan?.deleteTagRemotely) {
                    const result = await executePush(current.checkout, prepared.plan.deleteTagRemotely, record)
                        .catch(() => ({ state: 'uncertain', message: 'Remote deletion could not be verified.' }));
                    return { state: result.state, message: `Deleted the local tag. ${result.message}` };
                }
                if (prepared.plan?.pushCreatedTag) {
                    const { ref, destinations } = prepared.plan.pushCreatedTag;
                    let oid;
                    try {
                        oid = await readCreatedTag(current.checkout, prepared.plan.pushCreatedTag);
                    } catch {
                        return { state: 'failed',
                            message: `Created ${ref} locally, but did not push it because the tag could not be verified. Inspect it before retrying.` };
                    }
                    const result = await executePush(current.checkout, { target: ref, oid, destinations, tag: true }, record)
                        .catch(() => ({ state: 'uncertain', message: 'Push outcome could not be verified.' }));
                    return { state: result.state,
                        message: `Created ${ref} locally. ${result.message}${result.state === 'succeeded' ? '' : ' Inspect the remote before retrying with Push Tag.'}` };
                }
                if (prepared.plan?.stashRestore) await run(prepared.plan.stashRestore);
                if (prepared.plan?.stashDrop) {
                    const observed = await readStashes(current.checkout);
                    requireValue(JSON.stringify(observed) === JSON.stringify(current.stashes),
                        'Files were restored, but the stash list changed. Workbench did not remove a stash.');
                    await run(prepared.plan.stashDrop);
                }
                if (prepared.plan?.stashEffect !== undefined) {
                    await verifyStash(current.checkout, current.stashes, prepared.plan.stashEffect);
                }
                if (pendingAction) {
                    const after = await readSnapshot();
                    const selected = new Set(prepared.plan.paths);
                    if (prepared.action === 'clean-untracked') {
                        for (const file of selected) {
                            const remaining = await lstat(path.join(current.checkout, file)).catch(error => {
                                if (error.code !== 'ENOENT') throw error;
                            });
                            requireValue(!remaining, 'Git did not remove all selected files. Refresh and inspect them.');
                        }
                        for (const directory of prepared.plan.emptyDirectories) {
                            await rmdir(path.join(current.checkout, directory)).catch(error => {
                                if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
                            });
                        }
                    }
                    requireValue(after.state === 'available' && after.head.oid === current.head.oid
                        && !after.changes.some(change => selected.has(change.path)
                            && (prepared.action === 'clean-untracked'
                                || (prepared.action === 'discard-worktree' ? unstaged(change)
                                    : change.index !== '?'))),
                    'Git did not clear all selected changes. Refresh and inspect the remaining files.');
                }
                if (prepared.action === 'commit') commitDrafts.delete(current.checkout);
                return { state: 'succeeded', message: `${prepared.action} completed.` };
            }, async error => {
                let outcome = error.cause?.killed || error.cause?.signal || error.cause?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
                    ? 'uncertain' : 'failed';
                if (prepared.plan?.remoteDeletion) {
                    const result = await reconcileRemoteDeletion(current.checkout, prepared.plan.remoteDeletion).catch(() => ({
                        state: 'uncertain',
                        message: 'Remote deletion could not be reconciled. Check remote access and fetch or inspect the remote before retrying.'
                    }));
                    if (result.state !== 'succeeded') reportError?.(new Error(result.message));
                    return result;
                }
                if (prepared.plan || prepared.action === 'commit') {
                    try {
                        const after = await readSnapshot();
                        if (after.state !== 'available' || after.head.oid !== current.head.oid
                            || after.head.branch !== current.head.branch
                            || prepared.plan && JSON.stringify(after.refs) !== JSON.stringify(current.refs)
                            || pendingAction && after.version !== current.version) outcome = 'uncertain';
                        if (prepared.plan?.stashEffect !== undefined && after.state === 'available') {
                            const retained = JSON.stringify(after.stashes) === JSON.stringify(current.stashes);
                            const conflicts = after.changes.some(conflicted);
                            const message = `${error.message.slice(0, 3000)} ${retained && prepared.input.target
                                ? 'The saved stash is still present.' : 'Inspect the stash list before retrying.'}${conflicts
                                ? ' Resolve the files in Changes; Git has no stash Continue or Abort command.' : ''}`;
                            reportError?.(error);
                            return { state: retained && (conflicts || outcome === 'failed' && !prepared.input.target)
                                ? outcome : 'uncertain', message };
                        }
                    } catch (reconcileError) {
                        outcome = 'uncertain';
                        reportError?.(reconcileError);
                    }
                }
                reportError?.(error);
                return { state: outcome,
                    message: `${error.message.slice(0, 4000)} Check Git status before retrying; do not retry an uncertain outcome blindly.` };
            });
            return { ...record };
        },
        snapshot({ background = false } = {}) {
            if (!background) return readObservedSnapshot(false);
            pendingDisplay ??= readObservedSnapshot(true).finally(() => { pendingDisplay = undefined; });
            return pendingDisplay;
        }
    };

    async function readObservedSnapshot(background) {
        // A terminal result must not be paired with Git state sampled before it finished.
        const before = new Map([...operations].map(([checkout, operation]) => [checkout, `${operation.id}:${operation.state}`]));
        let snapshot = await retrySnapshotConfigRead(() => readSnapshot(background));
        if (snapshot.state === 'available') {
            const operation = operations.get(snapshot.checkout);
            if (operation && operation.state !== 'running'
                && before.get(snapshot.checkout) !== `${operation.id}:${operation.state}`) {
                snapshot = await retrySnapshotConfigRead(() => readSnapshot());
            }
        }
        return snapshot.state === 'available' ? { ...snapshot, operation: operations.get(snapshot.checkout) ?? null,
            commitDraft: commitDrafts.get(snapshot.checkout) ?? '' } : snapshot;
    }

    async function availableSnapshot(message) {
        const current = await readSnapshot();
        requireValue(current.state === 'available', current.message ?? message);
        return current;
    }

    async function readRevisionDetails(checkout, oid) {
        const revision = `${oid}^{commit}`;
        const [metadata, names] = await Promise.allSettled([
            boundedGitText(checkout, ['show', '-s', '--no-show-signature', '--encoding=UTF-8',
                '--format=%H%x00%P%x00%s%x00%B%x00%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00',
                revision], 8 * 1024 * 1024, 'Commit metadata'),
            boundedGitText(checkout, ['diff-tree', '--root', '--diff-merges=first-parent', '--no-ext-diff', '--no-textconv',
                '--no-commit-id', '--name-status', '-r', '-M', '-z', revision], 16 * 1024 * 1024, 'Changed-file listing')
        ]);
        if (metadata.status === 'rejected') throw metadata.reason;
        const [id, parents, subject, message, authorName, authorEmail, authorDate,
            committerName, committerEmail, committerDate] = metadata.value.split('\0');
        requireValue(id === oid && typeof message === 'string', 'Git returned incomplete commit metadata.');
        if (names.status === 'rejected') throw names.reason;
        return { checkout, commit: { id, parents: parents.split(' ').filter(Boolean), subject, message,
            author: { name: authorName, email: authorEmail, date: authorDate },
            committer: { name: committerName, email: committerEmail, date: committerDate } },
        files: changedFiles(names.value) };
    }

    async function readStashChanges(checkout, oid) {
        const [, base, index, untracked] = (await runGit(checkout, ['rev-list', '--parents', '-n', '1', oid])).trim().split(' ');
        const groups = [{ label: 'Saved index', from: base, to: index }, ...(untracked
            ? [{ label: 'Saved untracked files', from: 'root', to: untracked }] : [])];
        return Promise.all(groups.map(async group => ({
            ...group,
            files: changedFiles(await boundedGitText(checkout, ['diff-tree', '--root', '--no-commit-id',
                '--name-status', '-r', '-z', ...(group.from === 'root' ? [group.to] : [group.from, group.to])],
            16 * 1024 * 1024, group.label))
        })));
    }

    async function safeWorkingPath(checkout, filePath) {
        let target = checkout;
        const parts = filePath.split(/[\\/]/);
        for (let index = 0; index < parts.length; index++) {
            target = path.join(target, parts[index]);
            let info;
            try {
                info = await lstat(target);
            } catch (error) {
                if (error.code === 'ENOENT' || error.code === 'ENOTDIR') break;
                throw error;
            }
            requireValue(!info.isSymbolicLink(),
                'Diffs through symbolic links are unavailable. Inspect the link in Git externally.');
            requireValue(index === parts.length - 1 || info.isDirectory(),
                'Diff path contains a non-directory parent.');
        }
    }

    async function assertUnchanged(before, message) {
        const after = await readSnapshot();
        requireValue(after.state === 'available' && after.checkout === before.checkout && after.version === before.version,
            message, 'STALE_REPOSITORY');
    }

    async function currentFile(filePath) {
        const listing = await control.files();
        const entry = listing.files.find(file => file.path === filePath);
        requireValue(entry && entry.kind === 'file', 'Select a current repository file, not a submodule.');
        const requested = path.resolve(listing.checkout, filePath);
        const relative = path.relative(listing.checkout, requested);
        requireValue(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
            'Select a file inside the checkout.');
        return { listing, requested };
    }

    async function historyIdentity(current) {
        requireValue(current.state === 'available', 'Repository history is unavailable.');
        const [refOutput, stashes] = await Promise.all([
            runGit(current.checkout, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(upstream)%00%(upstream:remotename)%00%(symref)']),
            readStashes(current.checkout)
        ]);
        const refs = refOutput.trimEnd().split('\n').filter(Boolean).map(line => {
            const [name, oid, type, peeled, peeledType, upstream, upstreamRemote, symbolicTarget] = line.split('\0');
            return { name, oid: type === 'commit' ? oid : peeledType === 'commit' ? peeled : null,
                ...(upstream && { upstream, upstreamRemote }), ...(symbolicTarget && { symbolicTarget }) };
        }).filter(ref => ref.oid && !ref.name.startsWith('refs/agents/'));
        let shallow = '';
        try {
            shallow = await readFile(path.join(current.commonDirectory, 'shallow'), 'utf8');
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
        const version = createHash('sha256').update(JSON.stringify([current.checkout, current.head, refs, stashes, shallow])).digest('hex');
        return { version, refs, stashes, shallow: Boolean(shallow.trim()) };
    }
    async function discoverCheckout() {
        requireValue(projectRoot, 'Repository control needs an active project.', 'NOT_FOUND');
        const project = await realpath(projectRoot);
        let topLevel;
        try {
            topLevel = await runGit(project, ['rev-parse', '--show-toplevel']);
        } catch (error) {
            if (error.cause?.code === 'ENOENT') return { state: 'unavailable', reason: 'missing-git',
                message: 'Git is not installed or is not available on PATH.' };
            if (error.cause?.code === 128 && /not a git repository/i.test(error.message)) {
                return { state: 'unavailable', reason: 'not-repository',
                    message: 'The selected project is not inside a Git working copy.' };
            }
            throw error;
        }
        return { state: 'available', checkout: await realpath(topLevel.replace(/\r?\n$/, '')) };
    }

    function resolveGitDirectory(checkout, args) {
        return runGit(checkout, args).then(value => realpath(value.replace(/\r?\n$/, '')));
    }

    async function revisionContext() {
        const current = await discoverCheckout();
        requireValue(current.state === 'available', current.message ?? 'Repository revisions are unavailable.');
        const [commonDirectory, oid] = await Promise.all([
            resolveGitDirectory(current.checkout, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
            runGit(current.checkout, ['rev-parse', '--verify', '--quiet', 'HEAD']).then(value => value.trim(), error => {
                if (error.cause?.code === 1) return null;
                throw error;
            })
        ]);
        return { ...current, commonDirectory, head: { oid } };
    }

    async function displayStamp(checkout, gitDirectory, changes, digest) {
        const index = process.env.GIT_INDEX_FILE === undefined ? path.join(gitDirectory, 'index')
            : (await runGit(checkout, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).replace(/\r?\n$/, '');
        async function stamp(file, submodule = false) {
            try {
                const info = await lstat(file, { bigint: true });
                return submodule && info.isDirectory()
                    ? `${fileStamp(info)}:${await runGit(file, ['rev-parse', 'HEAD'])}` : fileStamp(info);
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
                return 'missing';
            }
        }
        digest.update(await stamp(index));
        for (let offset = 0; offset < changes.length; offset += 32) {
            const stamps = await Promise.all(changes.slice(offset, offset + 32)
                .map(change => stamp(path.join(checkout, change.path), true)));
            digest.update(JSON.stringify(stamps));
        }
        return digest.digest('hex');
    }

    async function readSnapshot(background = false) {
        const startedAt = performance.now();
        const current = await discoverCheckout();
        if (current.state !== 'available') {
            if (background) displayVersion = undefined;
            return current;
        }
        const { checkout } = current;
        const [commonDirectory, gitDirectory] = await Promise.all([
            resolveGitDirectory(checkout, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
            resolveGitDirectory(checkout, ['rev-parse', '--absolute-git-dir'])
        ]);
        // Exact reads can also overlap a mutation; status does not need to persist its stat refresh.
        const readStatus = args => runGit(checkout, ['status', ...args], undefined, undefined,
            { env: { GIT_OPTIONAL_LOCKS: '0' } });
        const status = await readStatus(['--porcelain=v2', '--branch', '-z', '--untracked-files=no']);
        const records = status.split('\0');
        const oid = records.find(record => record.startsWith('# branch.oid '))?.slice(13);
        const branchName = records.find(record => record.startsWith('# branch.head '))?.slice(14);
        requireValue(oid && branchName, 'Git did not return a readable HEAD state.');
        const head = { kind: oid === '(initial)' ? 'unborn' : branchName === '(detached)' ? 'detached' : 'branch',
            branch: branchName === '(detached)' ? null : branchName, oid: oid === '(initial)' ? null : oid };
        const [fileStatus, refStatus] = await Promise.all([
            readStatus(['--porcelain=v1', '-z', '--no-renames', '--untracked-files=all']),
            runGit(checkout, ['for-each-ref', '--format=%(objectname)%00%(refname)%00%(symref)%00%(*objectname)%00%(*objecttype)'])
        ]);
        const changes = fileStatus.split('\0').filter(record => record && !(record.startsWith('?? ') && record.endsWith('/'))).map(record => ({
            index: record[0], worktree: record[1], path: record.slice(3)
        }));
        const refs = refStatus.trimEnd().split(/\r?\n/).filter(Boolean).map(record => {
            const [oid, name, symbolicTarget, peeled, peeledType] = record.split('\0');
            return { oid, name, ...(symbolicTarget && { symbolicTarget }), ...(peeledType === 'commit' && { peeled }) };
        });
        const operations = [['rebase-merge', 'rebase'], ['rebase-apply/applying', 'am'], ['rebase-apply', 'rebase'],
            ['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']];
        let activeOperation = null;
        for (const [file, kind] of operations) {
            try {
                await stat(path.join(gitDirectory, file));
                activeOperation = kind;
                break;
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
            }
        }
        const [stashes, pushOptions, remoteVersion] = await Promise.all([readStashes(checkout), readPushOptions(checkout), readRemoteVersion(checkout)]);
        const snapshot = { state: 'available', checkout, commonDirectory, gitDirectory, head, changes, refs, stashes, activeOperation, pushOptions, remoteVersion };
        snapshot.recovery = recoveryFor(snapshot);
        const digest = createHash('sha256').update(JSON.stringify(snapshot));
        if (snapshot.recovery) {
            for (const file of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD', 'MERGE_MSG', 'MERGE_MODE',
                'MERGE_AUTOSTASH', 'ORIG_HEAD', 'sequencer/head', 'sequencer/todo', 'sequencer/opts', 'sequencer/abort-safety',
                ...(activeOperation === 'rebase' ? ['rebase-merge/git-rebase-todo', 'rebase-merge/onto', 'rebase-merge/orig-head',
                    'rebase-merge/head-name', 'rebase-merge/workbench-pre-edit', 'rebase-apply/onto', 'rebase-apply/orig-head', 'rebase-apply/head-name',
                    'rebase-apply/next', 'rebase-apply/last'] : [])]) {
                const state = await open(path.join(gitDirectory, file), 'r').catch(error => {
                    if (error.code !== 'ENOENT') throw error;
                });
                if (!state) continue;
                try {
                    const info = await state.stat();
                    requireValue(info.isFile(), 'Git recovery metadata is not a regular file. Use Git externally.');
                    const limit = 1024 * 1024;
                    requireValue(info.size <= limit, 'Git recovery metadata exceeds the freshness-check limit. Use Git externally.');
                    const buffer = Buffer.alloc(info.size + 1);
                    const { bytesRead } = await state.read(buffer);
                    requireValue(bytesRead === info.size, 'Git recovery metadata changed while reading. Refresh and retry.', 'STALE_REPOSITORY');
                    digest.update(file).update(buffer.subarray(0, bytesRead));
                    const text = buffer.toString('utf8', 0, bytesRead).trim();
                    if (file === 'MERGE_HEAD' || file === 'CHERRY_PICK_HEAD' || file === 'REVERT_HEAD' || file === 'REBASE_HEAD') {
                        const targets = text.split(/\r?\n/);
                        if (targets.every(id => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id))) snapshot.recovery.targets = targets;
                    } else if (file.endsWith('/orig-head') && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(text)) {
                        snapshot.recovery.originalHead = text;
                    } else if (file.endsWith('/head-name') && text.startsWith('refs/heads/')) {
                        snapshot.recovery.branch = text.slice('refs/heads/'.length);
                    }
                } finally {
                    await state.close();
                }
                Object.assign(snapshot.recovery, recoveryFor(snapshot));
            }
        }
        // These metadata hints are for display only. Action preparation, execution and bounded reads never use them.
        const stamp = background ? await displayStamp(checkout, gitDirectory, changes, digest.copy()) : undefined;
        if (background && displayVersion?.stamp === stamp && startedAt - displayVersion.checkedAt < backgroundRecheckMs) {
            return { ...snapshot, version: displayVersion.version };
        }
        if (background) displayVersion = undefined;
        await streamGit(checkout, ['ls-files', '--stage', '-z'], chunk => digest.update(chunk));
        let bytes = 0;
        for (const change of changes) {
            const file = path.join(checkout, change.path);
            try {
                const info = await lstat(file);
                digest.update(`${info.mode}:`);
                if (info.isDirectory()) {
                    digest.update(await runGit(file, ['rev-parse', 'HEAD']));
                    continue;
                }
                requireValue(info.isFile() || info.isSymbolicLink(),
                    `Cannot safely read freshness for ${change.path}: unsupported file type. Use Git externally.`);
                bytes += info.size;
                requireValue(bytes <= 64 * 1024 * 1024,
                    'Changed content exceeds the 64 MiB freshness-check limit. Use Git externally for these changes.');
                const contents = info.isSymbolicLink() ? await readlink(file) : await readFile(file);
                digest.update(createHash('sha256').update(contents).digest('hex'));
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
                digest.update('missing');
            }
        }
        const version = digest.digest('hex');
        if (background) displayVersion = { stamp, version, checkedAt: startedAt };
        return { ...snapshot, version };
    }
    return control;
}
