import { lstat, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import MarkdownIt from './vendor/markdown-it.mjs';
import { workingTreeFiles } from './git.mjs';

const markdown = new MarkdownIt({ html: false });

function lineOffsets(contents) {
    const offsets = [0];
    for (const match of contents.matchAll(/\r\n|\n|\r/g)) offsets.push(match.index + match[0].length);
    return offsets;
}

function headingText(inline) {
    return (inline?.children ?? []).map(token => {
        if (token.type === 'text' || token.type === 'code_inline' || token.type === 'image') return token.content;
        if (token.type === 'softbreak' || token.type === 'hardbreak') return ' ';
        return token.children ? headingText(token) : '';
    }).join('').trim();
}

function roadmapSections(contents, { source = '', categorized = true } = {}) {
    const offsets = lineOffsets(contents);
    const lines = markdown.parse(contents, {});
    const headings = [];
    let planned = false;
    let hasPlanned = false;
    if (categorized) {
        hasPlanned = lines.some((token, index) => token.type === 'heading_open' && token.tag === 'h2'
            && token.level === 0 && headingText(lines[index + 1]).toLowerCase() === 'planned');
    }
    let plannedEnd = contents.length;
    for (let index = 0; index < lines.length; index++) {
        const token = lines[index];
        if (token.type !== 'heading_open' || token.level !== 0 || !token.map) continue;
        if (hasPlanned && token.tag === 'h2') {
            if (planned) plannedEnd = offsets[token.map[0]] ?? contents.length;
            planned = headingText(lines[index + 1]).toLowerCase() === 'planned';
            continue;
        }
        if ((!hasPlanned && token.tag === 'h2') || (planned && token.tag === 'h3')) {
            headings.push({ start: token.map[0], end: token.map[1], title: headingText(lines[index + 1]) });
        }
    }
    const digest = createHash('sha256').update(`${source}\0${contents}`).digest('hex');
    return headings.map((heading, index) => {
        const start = offsets[heading.start] ?? contents.length;
        const end = offsets[headings[index + 1]?.start] ?? plannedEnd;
        const contextStart = offsets[heading.end] ?? contents.length;
        return {
            ...heading,
            start,
            end,
            context: contents.slice(contextStart, end),
            id: createHash('sha256')
                .update(`${digest}\0${heading.start}\0${contents.slice(start, end)}`)
                .digest('hex')
        };
    });
}

export function validRoadmapEntries(contents) {
    if (typeof contents !== 'string' || !contents.trim() || contents.length > 50000) return false;
    const sections = roadmapSections(contents, { categorized: false });
    return sections.length > 0 && !contents.slice(0, sections[0].start).trim()
        && sections.every(section => section.title && section.title.length <= 160);
}

export function appendRoadmapEntries(before, entries) {
    if (!validRoadmapEntries(entries)) return null;
    if (before !== null) {
        const lines = markdown.parse(before, {});
        const planned = lines.findIndex((token, index) => token.type === 'heading_open' && token.tag === 'h2'
            && token.level === 0 && headingText(lines[index + 1]).toLowerCase() === 'planned');
        if (planned !== -1) {
            const next = lines.slice(planned + 1).find(token => token.type === 'heading_open' && token.tag === 'h2' && token.level === 0);
            const position = next ? lineOffsets(before)[next.map[0]] : before.length;
            const original = entries.trim();
            const proposal = roadmapSections(original, { categorized: false });
            const tokens = markdown.parse(original, {});
            const offsets = lineOffsets(original);
            const edits = [];
            for (let index = 0; index < tokens.length; index++) {
                const token = tokens[index];
                if (token.type !== 'heading_open' || token.level !== 0 || !/^h[2-5]$/.test(token.tag) || !token.map) continue;
                const start = offsets[token.map[0]];
                const end = offsets[token.map[1]] ?? original.length;
                const raw = original.slice(start, end);
                const changed = /^ {0,3}#{2,5}(?=\s|$)/.test(raw)
                    ? raw.replace(/^( {0,3})#/, '$1##')
                    : `### ${tokens[index + 1].content}\n`;
                edits.push({ start, end, changed });
            }
            let converted = original;
            for (const edit of edits.toReversed()) {
                converted = converted.slice(0, edit.start) + edit.changed + converted.slice(edit.end);
            }
            const prefix = before.slice(0, position);
            const separator = prefix.endsWith('\n\n') ? '' : prefix.endsWith('\n') ? '\n' : '\n\n';
            const after = `${prefix}${separator}${converted.trim()}\n\n${before.slice(position)}`;
            const added = roadmapSections(after).filter(section => section.start >= position && section.start < position + separator.length + converted.length + 2);
            return added.length === proposal.length ? after : null;
        }
    }
    const prefix = before === null ? '# Roadmap\n\n'
        : before + (before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n');
    const after = `${prefix}${entries.trim()}\n`;
    const expected = roadmapSections(entries.trim(), { categorized: false });
    const appended = roadmapSections(after).filter(section => section.start >= prefix.length);
    if (appended.length !== expected.length
        || appended.some((section, index) => section.start !== prefix.length + expected[index].start)) return null;
    return after;
}

export async function findRoadmap(projectRoot) {
    if (!projectRoot) return null;
    const rootFile = path.join(projectRoot, 'ROADMAP.md');
    let rootExists = false;
    try {
        const info = await lstat(rootFile);
        if (!info.isFile() || info.isSymbolicLink()) throw new Error('ROADMAP.md must be a regular file.');
        rootExists = true;
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    let files;
    try {
        files = await workingTreeFiles(projectRoot);
    } catch (error) {
        if (rootExists && (error.cause?.code === 'ENOENT' || /not a git repository|gitfile does not point to a valid repository/i.test(error.message))) return 'ROADMAP.md';
        throw error;
    }
    if (rootExists && files.includes('ROADMAP.md')) return 'ROADMAP.md';
    const candidates = files.filter(file => file.endsWith('/ROADMAP.md')
        && !file.split('/').some(part => ['.git', 'node_modules'].includes(part.toLowerCase())))
        .sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : a > b ? 1 : 0));
    for (const source of candidates) {
        let current = projectRoot;
        let valid = true;
        for (const part of source.split('/')) {
            current = path.join(current, part);
            try {
                const info = await lstat(current);
                if (info.isSymbolicLink()) { valid = false; break; }
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
                valid = false;
                break;
            }
        }
        if (valid && (await lstat(current)).isFile()) return source;
    }
    return null;
}

export async function readRoadmapItems(projectRoot) {
    const source = await findRoadmap(projectRoot);
    if (!source) return [];
    const file = path.join(projectRoot, ...source.split('/'));
    let contents;
    try {
        if (!(await lstat(file)).isFile()) throw new Error('ROADMAP.md must be a regular file.');
        contents = await readFile(file, 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
    }
    if (!contents) return [];

    return roadmapSections(contents, { source }).map(({ id, title, context }) => ({ id, title, context, source }));
}

export function removeRoadmapItem(contents, id, source = 'ROADMAP.md') {
    const selected = roadmapSections(contents, { source }).find(item => item.id === id);
    if (!selected) return null;
    return contents.slice(0, selected.start) + contents.slice(selected.end);
}
