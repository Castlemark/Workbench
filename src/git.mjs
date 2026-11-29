import { execFile } from 'node:child_process';

const maxPaths = 40;
const separator = '\x1f';

function git(root, args, maxBuffer = 1024 * 1024) {
    return new Promise((resolve, reject) => {
        execFile('git', ['--no-pager', '--literal-pathspecs', ...args], { cwd: root, timeout: 5000, maxBuffer },
            (error, stdout, stderr) => error ? reject(new Error(stderr.trim() || error.message, { cause: error })) : resolve(stdout));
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
