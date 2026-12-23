import { execFile, spawn } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { WorkbenchError, requireValue } from './errors.mjs';

const maxPaths = 40;
const separator = '\x1f';

const gitArgs = (args, literalPathspecs) => ['--no-pager', ...(literalPathspecs ? ['--literal-pathspecs'] : []), ...args];
const gitEnv = env => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', ...env });

function git(root, args, maxBuffer = 1024 * 1024, timeout = 5000, { input, env, encoding = 'utf8', literalPathspecs = true, onFailureOutput } = {}) {
    return new Promise((resolve, reject) => {
        const child = execFile('git', gitArgs(args, literalPathspecs), { cwd: root, timeout, maxBuffer,
            encoding, env: gitEnv(env) },
            (error, stdout, stderr) => {
                if (!error) { resolve(stdout); return; }
                onFailureOutput?.(stdout.toString());
                reject(new Error(stderr.toString().trim() || error.message, { cause: error }));
            });
        child.stdin.on('error', error => {
            if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') reject(error);
        });
        child.stdin.end(input);
    });
}

export { git as runGit };

// Passes stdout chunks to onChunk instead of buffering, for output with no useful size bound.
export function streamGit(root, args, onChunk, timeout = 5000, { env, literalPathspecs = true } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn('git', gitArgs(args, literalPathspecs), { cwd: root, timeout, env: gitEnv(env), stdio: ['ignore', 'pipe', 'pipe'] });
        const stderr = [];
        let stderrBytes = 0;
        let failure;
        child.stdout.on('data', chunk => {
            if (failure) return;
            try { onChunk(chunk); } catch (error) { failure = error; child.kill(); }
        });
        child.stderr.on('data', chunk => {
            if (stderrBytes < 64 * 1024) { stderr.push(chunk); stderrBytes += chunk.length; }
        });
        child.on('error', reject);
        child.on('close', (code, signal) => {
            if (failure) { reject(failure); return; }
            if (code === 0) { resolve(); return; }
            const cause = Object.assign(new Error(signal ? `git ${args[0]} was terminated by ${signal}` : `git ${args[0]} exited with code ${code}`),
                { code, signal, killed: child.killed });
            reject(new Error(Buffer.concat(stderr).toString().trim() || cause.message, { cause }));
        });
    });
}

const gitOwners = new Map();
const gitContext = new AsyncLocalStorage();

export async function acquireGitOperation(root) {
    const directory = await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    const identity = await realpath(directory.replace(/\r?\n$/, ''));
    if (gitContext.getStore() === identity) return { identity, release() {} };
    requireValue(!gitOwners.has(identity),
        'Another Workbench Git operation owns this repository. Wait for it to finish and refresh.', 'REPOSITORY_BUSY');
    const owner = Symbol();
    gitOwners.set(identity, owner);
    return { identity, release() { if (gitOwners.get(identity) === owner) gitOwners.delete(identity); } };
}

async function withGitOperation(root, operation) {
    const lease = await acquireGitOperation(root);
    try { return await gitContext.run(lease.identity, operation); }
    finally { lease.release(); }
}

async function workflowGit(root, args, message) {
    try {
        return (await git(root, args)).trim();
    } catch (error) {
        throw new WorkbenchError('INVALID_INPUT', `${message} ${error.message}`);
    }
}

export async function currentWorkflowBranch(root) {
    return (await git(root, ['branch', '--show-current'])).trim() || null;
}

async function workflowStatus(root, files = []) {
    const status = await git(root, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all',
        ...(files.length ? ['--ignored=matching'] : []), '--', ...files]);
    return status.split('\0').filter(Boolean);
}

async function requireClean(root, dashboardFile, { allowUntracked = false } = {}) {
    const allowed = dashboardFile && path.relative(root, dashboardFile).split(path.sep).join('/');
    requireValue((await workflowStatus(root)).every(record =>
        (allowUntracked && record.startsWith('??')) ||
        (allowed && [' M', '??'].includes(record.slice(0, 2)) && record.slice(3) === allowed)),
    'Commit or set aside local changes before changing branches. Workbench will not stash or overwrite them.');
}

export async function commitWorkflowRecords(root, branch, files, message = 'Record workflow completion', readCommit = true, { wholeFiles = false } = {}) {
    return withGitOperation(root, async () => {
        requireValue(await currentWorkflowBranch(root) === branch, `Check out ${branch} before committing completion records.`);
        const records = await workflowStatus(root, files);
        if (!records.length) return { commit: null };
        requireValue(records.every(record => files.includes(record.slice(3))
            && (wholeFiles ? ['??', ' M', 'M ', 'MM', 'A ', 'AM', ' A'] : ['??', ' M', 'M ', 'A ', ' A']).includes(record.slice(0, 2))),
        'Completion records are ignored, conflicted, deleted, or partially staged. Resolve and commit them manually.');
        const untracked = records.filter(record => record.startsWith('??')).map(record => record.slice(3));
        if (untracked.length) {
            await workflowGit(root, ['add', '--intent-to-add', '--', ...untracked], 'Cannot add new completion records.');
        }
        await workflowGit(root, ['commit', '--only', '-m', message, '--', ...records.map(record => record.slice(3))],
            'Cannot commit completion records. Check Git status and retry or commit manually.');
        return { commit: readCommit ? await workflowGit(root, ['rev-parse', '--short', 'HEAD'], 'Cannot read the completion commit.') : null };
    });
}

function roadmapGitError(error) {
    if (error instanceof WorkbenchError) return error;
    return new WorkbenchError('INVALID_INPUT',
        `Cannot create from the roadmap because Git is unavailable or the project is not a usable repository. The roadmap is still available for reference; create the work item manually. ${error.message}`);
}

export async function roadmapBranch(root) {
    try {
        const branch = await currentWorkflowBranch(root);
        requireValue(branch, 'Cannot create from the roadmap on a detached or unnamed Git branch. The roadmap is still available for reference; create the work item manually.');
        const head = (await git(root, ['rev-parse', '--verify', 'HEAD'])).trim();
        return { branch, head };
    } catch (error) {
        throw roadmapGitError(error);
    }
}

export async function prepareRoadmapCreation(root, files) {
    try {
        const ready = await roadmapBranch(root);
        const records = await workflowStatus(root, files);
        requireValue(!records.length,
            'Cannot create from the roadmap because ROADMAP.md or the dashboard state has staged or unstaged changes. Commit or set aside changes to both files, then retry.');
        return ready;
    } catch (error) {
        throw roadmapGitError(error);
    }
}

export async function commitRoadmapCreation(root, branch, expectedHead, files, expectedContents) {
    return withGitOperation(root, async () => {
        requireValue(await currentWorkflowBranch(root) === branch,
            `Cannot create from the roadmap because the checked-out branch changed. Check out ${branch} and retry.`);
        requireValue((await git(root, ['rev-parse', '--verify', 'HEAD'])).trim() === expectedHead,
            'Cannot create from the roadmap because Git history changed during creation. Refresh and retry.');
        const records = await workflowStatus(root, files);
        requireValue(records.length === files.length
            && records.every(record => files.includes(record.slice(3)) && [' M', '??'].includes(record.slice(0, 2))),
        'Cannot safely commit the roadmap removal and dashboard update. The target files changed during creation; recover them manually and retry.');
        try {
            return await commitWorkflowRecords(root, branch, files, 'Create work from roadmap item', false);
        } catch (error) {
            try {
                const head = (await git(root, ['rev-parse', '--verify', 'HEAD'])).trim();
                if (head !== expectedHead
                    && (await git(root, ['rev-parse', '--verify', 'HEAD^'])).trim() === expectedHead
                    && (await currentWorkflowBranch(root)) === branch) {
                    const committedFiles = (await git(root, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', 'HEAD']))
                        .split('\0').filter(Boolean).sort();
                    if (JSON.stringify(committedFiles) === JSON.stringify([...files].sort())) {
                        const contentsMatch = await Promise.all(files.map(async file => {
                            const committed = await git(root, ['show', `HEAD:${file}`], 16 * 1024 * 1024);
                            return committed.replace(/\r\n/g, '\n') === expectedContents[file].replace(/\r\n/g, '\n');
                        }));
                        if (contentsMatch.every(Boolean)) return { commit: null };
                    }
                }
            } catch {
                // Preserve the original commit error when Git cannot verify the outcome.
            }
            throw error;
        }
    });
}

export async function createWorkflowBranch(root, name, dashboardFile) {
    return withGitOperation(root, async () => {
        requireValue(typeof name === 'string' && name.length <= 200 && !name.startsWith('-') && !name.includes('@{'), 'Enter a new workflow branch name.');
        requireValue(await workflowGit(root, ['check-ref-format', '--branch', name], 'Invalid branch name.') === name, 'Enter a literal branch name.');
        const refs = (await git(root, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'])).trim().split('\n');
        requireValue(!refs.some(ref => {
            const existing = ref.replace(/^refs\/(?:heads\/|remotes\/[^/]+\/)/, '').replace(/\r$/, '').toLowerCase();
            const candidate = name.toLowerCase();
            return existing === candidate || existing.startsWith(`${candidate}/`) || candidate.startsWith(`${existing}/`);
        }), 'That branch name is already in use locally or in a known remote.');
        const targetBranch = await currentWorkflowBranch(root);
        requireValue(targetBranch, 'Check out a named base branch before starting the workflow.');
        requireValue(targetBranch.length <= 200, 'The destination branch name must be at most 200 characters.');
        await requireClean(root, dashboardFile);
        await workflowGit(root, ['switch', '--no-track', '--no-overwrite-ignore', '-c', name, `refs/heads/${targetBranch}`], 'Cannot create the workflow branch.');
        return targetBranch;
    });
}

export async function deliverWorkflowBranch(root, source, target, action, records) {
    return withGitOperation(root, async () => {
        requireValue(source !== target, 'The workflow and destination branches must be different.');
        if (action === 'pr' && records?.length) {
            requireValue(!(await workflowStatus(root, records)).length,
                'Commit the workflow completion records before delivering.');
        }
        const sourceRef = `refs/heads/${source}`;
        const targetRef = `refs/heads/${target}`;
        let tip = await workflowGit(root, ['rev-parse', '--verify', '--end-of-options', `${sourceRef}^{commit}`], 'Cannot find the workflow branch.');
        if (action === 'pr') {
            const remote = await workflowGit(root, ['config', '--get', 'remote.origin.url'], 'A GitHub origin is required.');
            const url = URL.parse(webUrl(remote) ?? '');
            requireValue(url?.hostname === 'github.com' && /^\/[\w.-]+\/[\w.-]+\/?$/.test(url.pathname), 'Open pull request requires a GitHub origin.');
            async function remoteBranches() {
                let branches;
                try {
                    branches = await git(root, ['ls-remote', '--heads', 'origin', sourceRef, targetRef]);
                } catch {
                    throw new WorkbenchError('INVALID_INPUT', 'Cannot check branches on origin. Check your connection and Git credentials, then try again.');
                }
                const refs = new Map(branches.trimEnd().split(/\r?\n/).filter(Boolean).map(line => line.split('\t').reverse()));
                requireValue(refs.has(targetRef), `Destination branch ${target} does not exist on origin.`);
                requireValue(refs.get(targetRef) !== tip, 'The workflow commit is already the tip of the destination branch on origin.');
                return refs;
            }
            if ((await remoteBranches()).get(sourceRef) !== tip) {
                try {
                    await git(root, ['push', '--no-force', '--no-follow-tags', '--recurse-submodules=no', 'origin', `${tip}:${sourceRef}`],
                        undefined, 120_000);
                } catch (error) {
                    throw new WorkbenchError('INVALID_INPUT', error.cause?.killed
                        ? `Push of ${source} to origin timed out. Check the remote branch before retrying.`
                        : `Could not push ${source} to origin. Check Git credentials, branch permissions, and whether the remote branch has changes to integrate.`);
                }
                requireValue((await remoteBranches()).get(sourceRef) === tip,
                    `Could not verify the pushed commit on origin/${source}. Check the remote branch before retrying.`);
            }
            return { url: `${url.origin}${url.pathname.replace(/\/$/, '')}/compare/${encodeURIComponent(target)}...${encodeURIComponent(source)}?expand=1` };
        }
        const current = await currentWorkflowBranch(root);
        requireValue(current === source || current === target, `Check out ${source} or ${target} before merging.`);
        const base = await workflowGit(root, ['rev-parse', '--verify', '--end-of-options', `${targetRef}^{commit}`], 'Cannot find the destination branch.');
        await workflowGit(root, ['merge-base', '--is-ancestor', base, tip], 'A fast-forward is not possible. Integrate the destination changes on the workflow branch first.');
        if (records?.length && (await workflowStatus(root, records)).length) {
            await commitWorkflowRecords(root, source, records);
            tip = await workflowGit(root, ['rev-parse', '--verify', '--end-of-options', `${sourceRef}^{commit}`], 'Cannot find the workflow branch.');
        }
        await requireClean(root, undefined, { allowUntracked: true });
        if (current !== target) await workflowGit(root, ['switch', '--no-overwrite-ignore', '--', target], 'Cannot switch to the destination branch.');
        requireValue(await currentWorkflowBranch(root) === target, `Check out ${target} before merging.`);
        await workflowGit(root, ['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', '--', tip],
            `Cannot fast-forward ${target}. Check the current branch before retrying.`);
        return { merged: true };
    });
}

export async function workingTreeFiles(root, file) {
    const output = await git(root, ['ls-files', '-z', '--deduplicate', '--cached', '--others', '--exclude-standard', '--',
        ...(file === undefined ? [] : [file])], 16 * 1024 * 1024);
    return output.split('\0').filter(name => name && !name.endsWith('/')).sort();
}

export function referencedPaths(text) {
    const paths = new Set();
    for (const match of text.matchAll(/(?:^|[\s`'"(\[])((?:Assets|Packages|Submodules|ProjectSettings|Docs|\.github)[\\/][^\s`'"()\[\]<>]+)/g)) {
        const candidate = match[1].replaceAll('\\', '/').replace(/[.,;:!?*]+$/, '').replace(/:\d+(?::\d+)?$/, '');
        if (!candidate.split('/').some(part => part === '..' || part === '.') && paths.size < maxPaths) {
            paths.add(candidate);
        }
    }
    return [...paths];
}

export function webUrl(remote) {
    const trimmed = remote.trim().replace(/\.git$/, '');
    const scp = /^(?:[^@\s/]+@)?([^:\s/]+):(?!\/)(.+)$/.exec(trimmed);
    if (scp) {
        return `https://${scp[1]}/${scp[2]}`;
    }
    try {
        const url = new URL(trimmed);
        if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol)) {
            return null;
        }
        return `https://${url.hostname}${url.pathname}`;
    } catch {
        return null;
    }
}

export async function repositoryWebUrl(root) {
    return webUrl(await git(root, ['remote', 'get-url', 'origin']));
}

export async function repositoryJiraUrl(root) {
    let value;
    try {
        value = (await git(root, ['config', '--local', '--get', 'workbench.jiraUrl'])).trim();
    } catch (error) {
        if (error.cause?.code === 1) {
            return null;
        }
        throw error;
    }

    const url = /^https?:\/\/[^\s\\?#]+$/i.test(value) ? URL.parse(value) : null;
    if (!url || url.username || url.password) {
        throw new Error('Invalid workbench.jiraUrl in local Git config. Set an HTTP(S) Jira base URL without credentials, a query, or a fragment, or unset the option.');
    }
    return url.href.replace(/\/+$/, '');
}

export async function gitActivity(root, requestedPaths) {
    const paths = [...new Set(requestedPaths)].slice(0, maxPaths);
    const branch = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    const repository = await repositoryWebUrl(root).catch(() => null);
    if (!paths.length) {
        return { branch, paths, commits: [], uncommitted: 0, repository };
    }
    const [log, status] = await Promise.all([
        git(root, ['log', '-n', '8', `--format=%H${separator}%h${separator}%an${separator}%aI${separator}%s`, '--', ...paths]),
        git(root, ['status', '--porcelain', '--', ...paths])
    ]);
    const commits = log.split('\n').filter(Boolean).map(line => {
        const [sha, shortSha, author, date, subject] = line.split(separator);
        return { sha, shortSha, author, date, subject, url: repository ? `${repository}/commit/${sha}` : null };
    });
    return { branch, paths, commits, uncommitted: status.split('\n').filter(Boolean).length, repository };
}
