import { createRequire } from 'node:module';
import { analyzeJavaScriptTypeScript, jsTsFile, javascriptTypescript } from './typescript-diagnostics.mjs';

const require = createRequire(import.meta.url);
const positionOperations = new Set(['definition', 'references', 'inspect']);

export function languageResult(outcome, { scope = null, diagnostics = [], omittedFiles = [], omittedProjects = [],
    truncated = false, reason, ...navigation } = {}) {
    return { outcome, scope, diagnostics, omittedFiles, omittedProjects, truncated, ...(reason ? { reason } : {}), ...navigation };
}

export function createLanguageTool({ repo, languageAdapters = async () => ({}), loadTypeScript = () => require('typescript') }) {
    return {
        name: 'workbench_language',
        skipPermission: false,
        description: 'Read-only analysis of saved source in the active Workbench project. Read the outcome and scope before interpreting results.',
        parameters: {
            type: 'object', additionalProperties: false, required: ['operation'],
            properties: {
                operation: { type: 'string', description: 'diagnostics, definition, references, inspect, or file-symbols' },
                file: { type: 'string', description: 'Project-relative source path; omit for project-wide diagnostics.' },
                language: { type: 'string', description: 'javascript-typescript; inferred from a source path when provided.' },
                line: { type: 'integer', minimum: 1, description: 'One-based source line for position-based operations.' },
                column: { type: 'integer', minimum: 1, description: 'One-based UTF-16 column for position-based operations.' }
            }
        },
        async handler(args) {
            const result = await analyze(args);
            return JSON.stringify(result);
        }
    };

    async function analyze({ operation, file, language, line, column } = {}) {
        if ((operation !== 'diagnostics' && operation !== 'file-symbols' && !positionOperations.has(operation)) ||
            (language !== undefined && language !== javascriptTypescript) ||
            (file !== undefined && (typeof file !== 'string' || !jsTsFile.test(file)))) {
            return languageResult('unsupported', { reason: 'Unsupported language or operation.' });
        }
        if (operation === 'file-symbols' && !file) {
            return languageResult('unavailable', { reason: 'Provide a source file to list its symbols.' });
        }
        if (positionOperations.has(operation) && (!file ||
            ![line, column].every(value => Number.isSafeInteger(value) && value >= 1))) {
            return languageResult('unavailable', { reason: 'Provide a source file and a one-based line and column.' });
        }
        try {
            if ((await languageAdapters()).javascriptTypescript !== true) {
                return languageResult('unavailable', { reason: 'Enable the JavaScript/TypeScript adapter in Settings.' });
            }
            const ts = await loadTypeScript();
            if (!ts?.createLanguageService) {
                return languageResult('unavailable', { reason: 'Bundled TypeScript tooling is unavailable.' });
            }
            return analyzeJavaScriptTypeScript(ts, repo, { operation, file, language, line, column }, languageResult);
        } catch (error) {
            return languageResult('unavailable', {
                reason: error.code === 'MODULE_NOT_FOUND' ? 'Bundled TypeScript tooling is unavailable.' : `Analysis could not run: ${error.message}`
            });
        }
    }
}
