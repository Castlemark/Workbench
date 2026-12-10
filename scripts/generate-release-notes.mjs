import { execFileSync } from 'node:child_process';
import { CommitParser } from 'conventional-commits-parser';

const parser = new CommitParser({
    headerPattern: /^(\w*)(?:\(([^)]+)\))?!?: (.*)$/,
    breakingHeaderPattern: /^(\w*)(?:\(([^)]+)\))?!: (.*)$/,
    headerCorrespondence: ['type', 'scope', 'subject']
});

function git(args) {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function latestStableTag() {
    const tags = git(['tag', '--sort=-v:refname']).split(/\r?\n/).filter(Boolean);
    return tags.find(tag => /^v\d+\.\d+\.\d+$/.test(tag)) ?? null;
}

const previousTag = latestStableTag();
const range = previousTag ? `${previousTag}..HEAD` : 'HEAD';
const log = git(['log', '--no-merges', '--format=%H%x1f%h%x1f%B%x1e', range]);

const sections = {
    'Breaking changes': [],
    Features: [],
    Fixes: [],
    Performance: [],
    'Other changes': []
};

const routineTypes = new Set(['docs', 'test', 'refactor', 'build', 'ci', 'chore', 'style']);

for (const record of log.split('\x1e').filter(record => record.trim())) {
    const [hash, shortHash, ...messageParts] = record.split('\x1f');
    const message = messageParts.join('\x1f').trim();
    if (!hash || !shortHash || !message) continue;

    const commit = parser.parse(message);
    const breaking = commit.notes.some(note =>
        /^BREAKING(?: CHANGE|-CHANGE)$/i.test(note.title)
    ) || /^(\w*)(?:\([^)]*\))?!:/.test(commit.header ?? '');
    const type = commit.type?.toLowerCase() ?? null;
    const scope = commit.scope ? ` (${commit.scope})` : '';
    const subject = commit.subject ?? message.split(/\r?\n/, 1)[0];
    const hasBreakingFooter = /^BREAKING(?: CHANGE|-CHANGE):/mi.test(message);
    const breakingNotes = hasBreakingFooter
        ? commit.notes.filter(note => /^BREAKING(?: CHANGE|-CHANGE)$/i.test(note.title))
        : [];

    let section = null;
    if (breaking) {
        section = 'Breaking changes';
    } else if (type === 'feat') {
        section = 'Features';
    } else if (type === 'fix') {
        section = 'Fixes';
    } else if (type === 'perf') {
        section = 'Performance';
    } else if (type === 'revert') {
        section = 'Other changes';
    } else if (!type || !routineTypes.has(type)) {
        section = 'Other changes';
    }

    if (!section) continue;

    let text = subject;
    if (section === 'Other changes' && !commit.subject) {
        text = message.split(/\r?\n/, 1)[0];
    }
    const entry = `- ${text}${scope} (\`${shortHash}\`)`;
    if (breaking && breakingNotes.length) {
        const explanation = breakingNotes.map(note => note.text.trim()).join('\n').replace(/\n/g, '\n  ');
        sections[section].push(`${entry} — BREAKING CHANGE: ${explanation}`);
    } else {
        sections[section].push(entry);
    }
}

const entries = Object.values(sections).reduce((count, list) => count + list.length, 0);
const summary = process.env.RELEASE_SUMMARY?.trim();
const lines = summary ? ['## Summary', '', summary, '', '## Changelog'] : ['## Changelog'];
if (!entries) {
    lines.push('', 'No user-facing changes.');
} else {
    for (const [title, list] of Object.entries(sections)) {
        if (list.length) {
            lines.push('', `### ${title}`);
            lines.push(...list);
        }
    }
}

process.stdout.write(`${lines.join('\n')}\n`);
