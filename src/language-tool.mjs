import { createRequire } from 'node:module';
import { diagnoseJavaScriptTypeScript, jsTsFile, javascriptTypescript } from './typescript-diagnostics.mjs';

const require = createRequire(import.meta.url);

export function languageResult(outcome, { scope = null, diagnostics = [], omittedFiles = [], omittedProjects = [],
    truncated = false, reason } = {}) {
    return { outcome, scope, diagnostics, omittedFiles, omittedProjects, truncated, ...(reason ? { reason } : {}) };
}

export function createLanguageTool({ repo, languageAdapters = async () => ({}), loadTypeScript = () => require('typescript') }) {
    return {
        name: 'workbench_language',
        skipPermission: false,
        description: 'Read-only analysis of saved source in the active Workbench project. Read the outcome and scope before interpreting diagnostics.',
        parameters: {
            type: 'object', additionalProperties: false, required: ['operation'],
            properties: {
                operation: { type: 'string', description: 'diagnostics' },
                file: { type: 'string', description: 'Project-relative source path; omit for project-wide diagnostics.' },
                language: { type: 'string', description: 'javascript-typescript; inferred from a source path when provided.' }
            }
        },
        async handler(args) {
            const result = await analyze(args);
            return JSON.stringify(result);
        }
    };

    async function analyze({ operation, file, language } = {}) {
        if (operation !== 'diagnostics' || (language !== undefined && language !== javascriptTypescript) ||
            (file !== undefined && (typeof file !== 'string' || !jsTsFile.test(file)))) {
            return languageResult('unsupported', { reason: 'Unsupported language or operation.' });
        }
        try {
            if ((await languageAdapters()).javascriptTypescript !== true) {
                return languageResult('unavailable', { reason: 'Enable the JavaScript/TypeScript adapter in Settings.' });
            }
            const ts = await loadTypeScript();
            if (!ts?.createLanguageService) {
                return languageResult('unavailable', { reason: 'Bundled TypeScript tooling is unavailable.' });
            }
            return diagnoseJavaScriptTypeScript(ts, repo, { file, language }, languageResult);
        } catch (error) {
            return languageResult('unavailable', {
                reason: error.code === 'MODULE_NOT_FOUND' ? 'Bundled TypeScript tooling is unavailable.' : `Analysis could not run: ${error.message}`
            });
        }
    }
}
