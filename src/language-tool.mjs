import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { analyzeJavaScriptTypeScript, jsTsFile, javascriptTypescript } from './typescript-diagnostics.mjs';
import { csharpFile, discoverLanguages, dotnet } from './language-discovery.mjs';
import { analyzeDotnet } from './roslyn-diagnostics.mjs';
import { replaceFileAtomically } from './atomic-file.mjs';

const require = createRequire(import.meta.url);
const positionOperations = new Set(['definition', 'references', 'inspect']);
const resultLimit = 100;
const largerResultLimit = 500;
const cursorLifetime = 5 * 60_000;
const maxPageOffset = 2 ** 31 - 1 - largerResultLimit;
const resultLists = ['diagnostics', 'omittedFiles', 'omittedProjects', 'definitions', 'references', 'symbols', 'localReferenceIssues'];
const roslynPageLists = ['diagnostics', 'definitions', 'references', 'symbols', 'localReferenceIssues'];

export function languageResult(outcome, { scope = null, diagnostics = [], omittedFiles = [], omittedProjects = [],
    truncated = false, partial = false, reason, ...details } = {}, { offset = 0, limit = resultLimit, prePaged = [] } = {}) {
    const lists = { diagnostics, omittedFiles, omittedProjects, ...details };
    for (const key of resultLists) {
        if (!Array.isArray(lists[key]) || prePaged.includes(key)) continue;
        truncated ||= lists[key].length > offset + limit;
        lists[key] = lists[key].slice(offset, offset + limit);
    }
    if (outcome === 'complete' && (partial || truncated || omittedFiles.length || omittedProjects.length)) outcome = 'partial';
    return { outcome, scope, ...lists, truncated, ...(reason ? { reason } : {}) };
}

async function loadDotnetScope(file) {
    if (!file) return null;
    try {
        return JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
        if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
        throw error;
    }
}

async function saveDotnetScope(file, choice) {
    if (!file) return;
    await mkdir(path.dirname(file), { recursive: true });
    await replaceFileAtomically(file, `${JSON.stringify(choice)}\n`);
}

export function createLanguageTool({ repo, languageAdapters = async () => ({}), loadTypeScript = () => require('typescript'),
    roslynDirectory, dotnetScopeFile, chooseDotnetScope, approveLargerPage, dotnetHost, runDownload, log }) {
    const cursors = new Map();
    return {
        name: 'workbench_language',
        skipPermission: false,
        description: 'Analyze saved source in the active Workbench project. Analysis is read-only unless the user separately approves restoring missing .NET package assets with the project configuration. Missing local assemblies include their configured paths; correct them in the project or install them there and rerun analysis. The explicit .NET build operation requires its own approval and does not restore. Read the outcome and scope before interpreting results. Use continue with nextCursor to page through an unchanged project.',
        parameters: {
            type: 'object', additionalProperties: false, required: ['operation'],
            properties: {
                operation: { type: 'string', description: 'diagnostics, definition, references, inspect, file-symbols, continue, or build (.NET scope only)' },
                cursor: { type: 'string', description: 'For continue only: nextCursor from the preceding result in this chat.' },
                requestLargerPage: { type: 'boolean', description: 'For continue only: ask the user to allow up to 500 results per list on this page instead of 100.' },
                file: { type: 'string', description: 'Project-relative source path; omit for project-wide diagnostics and builds.' },
                language: { type: 'string', description: 'dotnet or javascript-typescript. Required for project-wide diagnostics in mixed-language projects.' },
                line: { type: 'integer', minimum: 1, description: 'One-based source line for position-based operations.' },
                column: { type: 'integer', minimum: 1, description: 'One-based UTF-16 column for position-based operations.' }
            }
        },
        async handler(args, invocation) {
            return JSON.stringify(await page(args, invocation));
        }
    };

    async function page(args = {}, invocation) {
        const { operation, cursor, requestLargerPage, ...query } = args;
        const sessionId = invocation?.sessionId;
        let request = { operation, ...query };
        let offset = 0;
        let limit = resultLimit;
        let prior;
        if (operation === 'continue') {
            if (Object.keys(query).length || (requestLargerPage !== undefined && typeof requestLargerPage !== 'boolean')) {
                return languageResult('unsupported', { reason: 'Continue accepts only a cursor and an optional larger-page request.' });
            }
            prior = cursors.get(cursor);
            if (!prior || !sessionId || prior.sessionId !== sessionId || prior.expires <= Date.now()) {
                return languageResult('unavailable', { reason: 'The result cursor is invalid or expired. Run the original analysis again.' });
            }
            cursors.delete(cursor);
            ({ request, offset } = prior);
            if (requestLargerPage && await approveLargerPage?.({ request, scope: prior.scope, limit: largerResultLimit }, invocation)) {
                limit = largerResultLimit;
            }
        } else if (cursor !== undefined || requestLargerPage !== undefined) {
            return languageResult('unsupported', { reason: 'A cursor or larger-page request requires the continue operation.' });
        }
        if (invocation?.signal?.aborted) return languageResult('unavailable', { reason: 'Language analysis was cancelled.' });
        const result = await analyze(request, invocation, { offset, limit });
        if (prior && result.scope && JSON.stringify(result.scope) !== JSON.stringify(prior.scope)) {
            return languageResult('unavailable', { reason: 'The analysis scope changed. Run the original analysis again.' });
        }
        if (sessionId && result.scope && result.outcome === 'partial' && result.truncated && request.operation !== 'build' &&
            !invocation?.signal?.aborted && offset + limit <= maxPageOffset) {
            if (cursors.size >= 100) cursors.delete(cursors.keys().next().value);
            result.nextCursor = randomUUID();
            cursors.set(result.nextCursor, {
                sessionId, request: { ...request, language: result.scope.language }, scope: result.scope,
                offset: offset + limit, expires: Date.now() + cursorLifetime
            });
        }
        return result;
    }

    async function analyze({ operation, file, language, line, column }, invocation, { offset, limit }) {
        const build = operation === 'build';
        const fileLanguage = typeof file === 'string' && (csharpFile.test(file) ? dotnet : jsTsFile.test(file) ? javascriptTypescript : null);
        if ((!build && operation !== 'diagnostics' && operation !== 'file-symbols' && !positionOperations.has(operation)) ||
            (language !== undefined && ![dotnet, javascriptTypescript].includes(language)) ||
            (file !== undefined && (!fileLanguage || (language !== undefined && language !== fileLanguage)))) {
            return languageResult('unsupported', { reason: 'Unsupported language or operation.' });
        }
        if (build && (file !== undefined || line !== undefined || column !== undefined || language === javascriptTypescript)) {
            return languageResult('unsupported', { reason: 'Build is a .NET scope operation; omit the file and position.' });
        }
        if (operation === 'file-symbols' && !file) {
            return languageResult('unavailable', { reason: 'Provide a source file to list its symbols.' });
        }
        if (positionOperations.has(operation) && (!file ||
            ![line, column].every(value => Number.isSafeInteger(value) && value >= 1))) {
            return languageResult('unavailable', { reason: 'Provide a source file and a one-based line and column.' });
        }
        try {
            let discovery;
            if (!build && language === undefined && file === undefined) {
                discovery = await discoverLanguages(repo, { languagesOnly: true });
                if (discovery.languages.size > 1) {
                    return languageResult('unsupported', { reason: 'Specify a language for project-wide diagnostics in a mixed-language project.' });
                }
            }
            const selected = build ? dotnet : language ?? (fileLanguage || discovery?.languages.values().next().value || javascriptTypescript);
            const settings = await languageAdapters();
            if (selected === dotnet) {
                if (settings.dotnet !== true) return languageResult('unavailable', { reason: 'Enable the .NET adapter in Settings.' });
                const position = positionOperations.has(operation) ? { line, column } : {};
                return await analyzeDotnet(await discoverLanguages(repo),
                    { operation, file, ...position }, roslynDirectory, (outcome, details) => languageResult(outcome, details, build
                        ? undefined : { offset, limit, prePaged: roslynPageLists }), {
                        resultLimit: limit,
                        resultOffset: offset,
                        loadScope: () => loadDotnetScope(dotnetScopeFile),
                        saveScope: choice => saveDotnetScope(dotnetScopeFile, choice),
                        chooseScope: choices => !offset && chooseDotnetScope?.(choices, invocation),
                        signal: invocation?.signal,
                        host: dotnetHost,
                        log,
                        download: !offset && runDownload ? (description, perform) => runDownload(invocation, description, perform) : undefined
                    });
            }
            if (settings.javascriptTypescript !== true) {
                return languageResult('unavailable', { reason: 'Enable the JavaScript/TypeScript adapter in Settings.' });
            }
            const ts = await loadTypeScript();
            if (!ts?.createLanguageService) {
                return languageResult('unavailable', { reason: 'Bundled TypeScript tooling is unavailable.' });
            }
            return analyzeJavaScriptTypeScript(ts, repo, { operation, file, line, column },
                (outcome, details) => languageResult(outcome, details, { offset, limit }));
        } catch (error) {
            return languageResult('unavailable', {
                reason: error.code === 'MODULE_NOT_FOUND' ? 'Bundled TypeScript tooling is unavailable.' : `Analysis could not run: ${error.message}`
            });
        }
    }
}
