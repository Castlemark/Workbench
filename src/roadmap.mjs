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

    const offsets = lineOffsets(contents);
    const lines = markdown.parse(contents, {});
    const headings = [];
    for (let index = 0; index < lines.length; index++) {
        const token = lines[index];
        if (token.type === 'heading_open' && token.tag === 'h2' && token.map) {
            headings.push({ start: token.map[0], end: token.map[1], title: headingText(lines[index + 1]) });
        }
    }
    return headings.map((heading, index) => {
        const sectionStart = offsets[heading.start] ?? contents.length;
        const sectionEnd = offsets[headings[index + 1]?.start] ?? contents.length;
        const contextStart = offsets[heading.end] ?? contents.length;
        const context = contents.slice(contextStart, sectionEnd);
        const id = createHash('sha256')
            .update(`${heading.start}\0${contents.slice(sectionStart, sectionEnd)}`)
            .digest('hex');
        return { id, title: heading.title, context };
    });
}
