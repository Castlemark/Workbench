import { lstat, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import MarkdownIt from './vendor/markdown-it.mjs';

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

function roadmapSections(contents) {
    const offsets = lineOffsets(contents);
    const lines = markdown.parse(contents, {});
    const headings = [];
    for (let index = 0; index < lines.length; index++) {
        const token = lines[index];
        if (token.type === 'heading_open' && token.tag === 'h2' && token.map) {
            headings.push({ start: token.map[0], end: token.map[1], title: headingText(lines[index + 1]) });
        }
    }
    const digest = createHash('sha256').update(contents).digest('hex');
    return headings.map((heading, index) => {
        const start = offsets[heading.start] ?? contents.length;
        const end = offsets[headings[index + 1]?.start] ?? contents.length;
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
    const sections = roadmapSections(contents);
    return sections.length > 0 && !contents.slice(0, sections[0].start).trim()
        && sections.every(section => section.title && section.title.length <= 160);
}

export function appendRoadmapEntries(before, entries) {
    if (!validRoadmapEntries(entries)) return null;
    const prefix = before === null ? '# Roadmap\n\n'
        : before + (before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n');
    const after = `${prefix}${entries.trim()}\n`;
    const expected = roadmapSections(entries.trim());
    const appended = roadmapSections(after).filter(section => section.start >= prefix.length);
    if (appended.length !== expected.length
        || appended.some((section, index) => section.start !== prefix.length + expected[index].start)) return null;
    return after;
}

export async function readRoadmapItems(projectRoot) {
    if (!projectRoot) return [];
    const file = path.join(projectRoot, 'ROADMAP.md');
    let contents;
    try {
        if (!(await lstat(file)).isFile()) throw new Error('ROADMAP.md must be a regular file.');
        contents = await readFile(file, 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
    }
    if (!contents) return [];

    return roadmapSections(contents).map(({ id, title, context }) => ({ id, title, context }));
}

export function removeRoadmapItem(contents, id) {
    const selected = roadmapSections(contents).find(item => item.id === id);
    if (!selected) return null;
    return contents.slice(0, selected.start) + contents.slice(selected.end);
}
