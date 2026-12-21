import MarkdownIt from './vendor/markdown-it.mjs';
import { documentHref, resolveLink, targetHref } from './link-target.mjs';

export { documentHref } from './link-target.mjs';

const markdown = configure(new MarkdownIt({ html: false, linkify: true }), { localLinks: true });
const notesMarkdown = configure(new MarkdownIt({ html: false, linkify: true, breaks: true }));
notesMarkdown.core.ruler.after('linkify', 'workbench-references', linkReferences);

const renderFence = markdown.renderer.rules.fence;
markdown.renderer.rules.fence = (tokens, index, options, environment, renderer) => {
    const token = tokens[index];
    return environment.hideHandoff && token.level === 0 && token.info.trim() === 'workbench-handoff'
        ? '' : renderFence(tokens, index, options, environment, renderer);
};

function configure(markdown, { localLinks = false } = {}) {
    markdown.linkify.set({ fuzzyLink: true });
    if (localLinks) {
        const { parseLinkDestination } = markdown.helpers;
        markdown.helpers = {
            ...markdown.helpers,
            parseLinkDestination(text, start, end) {
                const result = parseLinkDestination(text, start, end);
                if (!result.ok) return result;
                const raw = text[start] === '<' ? text.slice(start + 1, result.pos - 1) : text.slice(start, result.pos);
                if (/^[a-z]:\\/i.test(raw)) {
                    // Markdown unescapes `\.` before the local resolver can see the directory separator.
                    result.str = markdown.utils.unescapeAll(raw.replace(/(?<!\\)\\\./g, '/.'));
                }
                return result;
            }
        };
        const validateLink = markdown.validateLink.bind(markdown);
        markdown.validateLink = href => /^file:/i.test(href) || validateLink(href);
        const renderImage = markdown.renderer.rules.image;
        markdown.renderer.rules.image = (tokens, index, options, environment, renderer) => {
            const token = tokens[index];
            const src = token.attrGet('src');
            if (environment.sourceLinks && !/^data:image\//i.test(src)) {
                const target = resolveLink(src, environment);
                const alt = renderer.renderInlineAsText(token.children, options, environment) || 'Image';
                const label = markdown.utils.escapeHtml(alt);
                if (target?.kind !== 'file') return `${label} (image blocked)`;
                return `<span data-local-image="${markdown.utils.escapeHtml(target.path)}">${label}</span>`;
            }
            if (/^file:/i.test(src)) token.attrs = token.attrs.filter(([name]) => name !== 'src');
            return renderImage(tokens, index, options, environment, renderer);
        };
    }

    // Strip task markers before inline parsing so reference links cannot consume [x].
    markdown.core.ruler.before('inline', 'task-list-markers', state => {
        for (let index = 2; index < state.tokens.length; index++) {
            const token = state.tokens[index];
            if (token.type !== 'inline' || state.tokens[index - 1].type !== 'paragraph_open'
                || state.tokens[index - 2].type !== 'list_item_open') {
                continue;
            }
            const marker = /^\[([xX\s])\](?=\s|$)/.exec(token.content);
            if (!marker) {
                continue;
            }
            token.content = token.content.slice(marker[0].length).replace(/^[ \t]+/, '');
            token.meta = { ...token.meta, taskChecked: /x/i.test(marker[1]) };
            state.tokens[index - 2].attrJoin('class', 'task-list-item');
        }
    });
    markdown.core.ruler.after('inline', 'task-list-checkboxes', state => {
        for (const token of state.tokens) {
            if (token.type === 'inline' && typeof token.meta?.taskChecked === 'boolean') {
                const checked = token.meta.taskChecked;
                const checkbox = new state.Token('html_inline', '', 0);
                checkbox.content = `<input class="task-checkbox" type="checkbox" disabled aria-label="${checked ? 'Completed' : 'Incomplete'} task"${checked ? ' checked' : ''}> `;
                token.children.unshift(checkbox);
            }
        }
    });

    for (const rule of ['th_open', 'td_open']) {
        markdown.renderer.rules[rule] = (tokens, index, options, environment, renderer) => {
            const token = tokens[index];
            const alignment = /^text-align:(left|center|right)$/.exec(token.attrGet('style') ?? '')?.[1];
            if (alignment) {
                token.attrs = token.attrs.filter(([name]) => name !== 'style');
                token.attrJoin('class', `align-${alignment}`);
            }
            return renderer.renderToken(tokens, index, options);
        };
    }

    markdown.renderer.rules.link_open = (tokens, index, options, environment, renderer) => {
        const token = tokens[index];
        const target = resolveLink(token.attrGet('href'), environment);
        if (target) {
            token.attrSet('href', targetHref(target));
            if (target.kind === 'web') token.attrSet('data-workbench-web-link', '');
            if (target.kind === 'blocked' || target.kind === 'unsupported') {
                token.attrSet(`data-${target.kind}-link`, target.reason);
            }
        }
        token.attrSet('rel', 'noopener noreferrer');
        return renderer.renderToken(tokens, index, options);
    };

    return markdown;
}

const notJiraProjects = new Set(['UTF', 'SHA', 'ISO', 'RFC', 'TLS', 'SSL', 'HTTP', 'HTTPS', 'TCP', 'UDP', 'IPV', 'MD', 'AES', 'RSA', 'ECMA', 'ES', 'GPT', 'CVE', 'COVID', 'WCAG', 'ARM', 'X']);
const referencePattern = /(?<![\w/-])(\.scratch\/[\w.\/-]+\.md)(?![\w/-])|(?<![\w-])((?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40})(?![\w-])|(?<![\w-])(([A-Z][A-Z0-9]+)-\d+)(?![\w-])/g;

export function referenceHref(match, references = {}) {
    if (match[1]) {
        return references.documents?.has(match[1]) ? documentHref(match[1]) : null;
    }
    if (match[2]) {
        return references.commitBase ? `${references.commitBase}${match[2]}` : null;
    }
    return match[3] && references.jiraBase && !notJiraProjects.has(match[4]) ? `${references.jiraBase}/browse/${match[3]}` : null;
}

function linkReferences(state) {
    const references = state.env.references;
    for (const block of state.tokens) {
        if (block.type !== 'inline' || !block.children) {
            continue;
        }
        let depth = 0;
        const children = [];
        for (const token of block.children) {
            depth += token.type === 'link_open' ? 1 : token.type === 'link_close' ? -1 : 0;
            if (depth > 0 || !['text', 'code_inline'].includes(token.type)) {
                children.push(token);
                continue;
            }
            if (token.type === 'code_inline') {
                const [match] = token.content.matchAll(referencePattern);
                const href = match?.index === 0 && match[0] === token.content ? referenceHref(match, references) : null;
                children.push(...(href ? linkTokens(state, href, [token]) : [token]));
                continue;
            }
            let last = 0;
            for (const match of token.content.matchAll(referencePattern)) {
                const href = referenceHref(match, references);
                if (!href) {
                    continue;
                }
                if (match.index > last) {
                    children.push(textToken(state, token.content.slice(last, match.index), token.level));
                }
                children.push(...linkTokens(state, href, [textToken(state, match[0], token.level + 1)]));
                last = match.index + match[0].length;
            }
            children.push(last ? textToken(state, token.content.slice(last), token.level) : token);
        }
        block.children = children.filter(token => token.type !== 'text' || token.content);
    }
}

function textToken(state, content, level) {
    const token = new state.Token('text', '', 0);
    token.content = content;
    token.level = level;
    return token;
}

function linkTokens(state, href, inner) {
    const open = new state.Token('link_open', 'a', 1);
    open.attrs = [['href', href], ['class', 'reference-link']];
    return [open, ...inner, new state.Token('link_close', 'a', -1)];
}

export function readHandoffDraft(contents) {
    if (!contents?.includes('workbench-handoff')) return null;
    const token = markdown.parse(contents, {}).at(-1);
    if (token?.type !== 'fence' || token.level !== 0 || token.info.trim() !== 'workbench-handoff') return null;
    const lines = contents.trimEnd().split(/\r\n?|\n/);
    const closing = /^ {0,3}(`{3,}|~{3,})$/.exec(lines.at(-1));
    const note = token.content.trim();
    return token.map[1] === lines.length && closing?.[1].startsWith(token.markup)
        && note && note.length <= 12000 ? note : null;
}

export function renderNotes(contents, references) {
    return notesMarkdown.render(contents, { references, reportUnsupportedSchemes: true });
}

export function renderMarkdown(contents, source, { hideHandoff = false, sourceLinks = false, sourceKind } = {}) {
    return markdown.render(contents, { source, hideHandoff, sourceLinks, sourceKind });
}
