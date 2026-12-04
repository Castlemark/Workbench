import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { analyzeJavaScriptTypeScript, jsTsFile, javascriptTypescript } from './typescript-diagnostics.mjs';
import { csharpFile, discoverLanguages, dotnet } from './language-discovery.mjs';
import { analyzeDotnet } from './roslyn-diagnostics.mjs';

const require = createRequire(import.meta.url);
const positionOperations = new Set(['definition', 'references', 'inspect']);
const resultLimit = 100;
const navigationLists = ['definitions', 'references', 'symbols'];

export function languageResult(outcome, { scope = null, diagnostics = [], omittedFiles = [], omittedProjects = [],
    truncated = false, partial = false, reason, ...details } = {}) {
    const lists = [diagnostics, omittedFiles, omittedProjects];
    for (const key of navigationLists) {
        if (!Array.isArray(details[key])) continue;
        lists.push(details[key]);
        details[key] = details[key].slice(0, resultLimit);
    }
    truncated = truncated || lists.some(list => list.length > resultLimit);
    if (outcome === 'complete' && (partial || truncated || omittedFiles.length || omittedProjects.length)) outcome = 'partial';
    return { outcome, scope, diagnostics: diagnostics.slice(0, resultLimit), omittedFiles: omittedFiles.slice(0, resultLimit),
        omittedProjects: omittedProjects.slice(0, resultLimit), truncated, ...(reason ? { reason } : {}), ...details };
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
    const temporary = `${file}.${randomUUID()}.tmp`;
    await mkdir(path.dirname(file), { recursive: true });
    try {
        await writeFile(temporary, `${JSON.stringify(choice)}\n`);
        await rename(temporary, file);
    } finally {
        await rm(temporary, { force: true });
    }
}

export function createLanguageTool({ repo, languageAdapters = async () => ({}), loadTypeScript = () => require('typescript'),
    roslynDirectory, dotnetScopeFile, chooseDotnetScope, dotnetHost, runDownload, log }) {
    return {
        name: 'workbench_language',
        skipPermission: false,
        description: 'Analyze saved source in the active Workbench project. Analysis is read-only unless the user separately approves restoring missing .NET package assets with the project configuration. Missing local assemblies include their configured paths; correct them in the project or install them there and rerun analysis. The explicit .NET build operation requires its own approval and does not restore. Read the outcome and scope before interpreting results.',
        parameters: {
            type: 'object', additionalProperties: false, required: ['operation'],
            properties: {
                operation: { type: 'string', description: 'diagnostics, definition, references, inspect, file-symbols, or build (.NET scope only)' },
                file: { type: 'string', description: 'Project-relative source path; omit for project-wide diagnostics and builds.' },
                language: { type: 'string', description: 'dotnet or javascript-typescript. Required for project-wide diagnostics in mixed-language projects.' },
                line: { type: 'integer', minimum: 1, description: 'One-based source line for position-based operations.' },
                column: { type: 'integer', minimum: 1, description: 'One-based UTF-16 column for position-based operations.' }
            }
        },
        async handler(args, invocation) {
            const result = await analyze(args, invocation);
            return JSON.stringify(result);
        }
    };

    async function analyze({ operation, file, language, line, column } = {}, invocation) {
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
                    { operation, file, ...position }, roslynDirectory, languageResult, {
                        loadScope: () => loadDotnetScope(dotnetScopeFile),
                        saveScope: choice => saveDotnetScope(dotnetScopeFile, choice),
                        chooseScope: choices => chooseDotnetScope?.(choices, invocation),
                        signal: invocation?.signal,
                        host: dotnetHost,
                        log,
                        download: runDownload && ((description, perform) => runDownload(invocation, description, perform))
                    });
            }
            if (settings.javascriptTypescript !== true) {
                return languageResult('unavailable', { reason: 'Enable the JavaScript/TypeScript adapter in Settings.' });
            }
            const ts = await loadTypeScript();
            if (!ts?.createLanguageService) {
                return languageResult('unavailable', { reason: 'Bundled TypeScript tooling is unavailable.' });
            }
            return analyzeJavaScriptTypeScript(ts, repo, { operation, file, line, column }, languageResult);
        } catch (error) {
            return languageResult('unavailable', {
                reason: error.code === 'MODULE_NOT_FOUND' ? 'Bundled TypeScript tooling is unavailable.' : `Analysis could not run: ${error.message}`
            });
        }
    }
}
