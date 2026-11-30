import { createRequire } from 'node:module';
import { diagnoseJavaScriptTypeScript, jsTsFile, javascriptTypescript } from './typescript-diagnostics.mjs';
import { csharpFile, discoverLanguages, dotnet } from './language-discovery.mjs';
import { diagnoseDotnet } from './roslyn-diagnostics.mjs';

const require = createRequire(import.meta.url);

export function languageResult(outcome, { scope = null, diagnostics = [], omittedFiles = [], omittedProjects = [],
    truncated = false, reason } = {}) {
    return { outcome, scope, diagnostics, omittedFiles, omittedProjects, truncated, ...(reason ? { reason } : {}) };
}

export function createLanguageTool({ repo, languageAdapters = async () => ({}), loadTypeScript = () => require('typescript'), roslynDirectory }) {
    return {
        name: 'workbench_language',
        skipPermission: false,
        description: 'Read-only analysis of saved source in the active Workbench project. Read the outcome and scope before interpreting diagnostics.',
        parameters: {
            type: 'object', additionalProperties: false, required: ['operation'],
            properties: {
                operation: { type: 'string', description: 'diagnostics' },
                file: { type: 'string', description: 'Project-relative source path; omit for project-wide diagnostics.' },
                language: { type: 'string', description: 'dotnet or javascript-typescript. Required for project-wide diagnostics in mixed-language projects.' }
            }
        },
        async handler(args) {
            const result = await analyze(args);
            return JSON.stringify(result);
        }
    };

    async function analyze({ operation, file, language } = {}) {
        const fileLanguage = typeof file === 'string' && (csharpFile.test(file) ? dotnet : jsTsFile.test(file) ? javascriptTypescript : null);
        if (operation !== 'diagnostics' || (language !== undefined && ![dotnet, javascriptTypescript].includes(language)) ||
            (file !== undefined && (!fileLanguage || (language !== undefined && language !== fileLanguage)))) {
            return languageResult('unsupported', { reason: 'Unsupported language or operation.' });
        }
        try {
            let discovery;
            if (language === undefined && file === undefined) {
                discovery = await discoverLanguages(repo, { languagesOnly: true });
                if (discovery.languages.size > 1) {
                    return languageResult('unsupported', { reason: 'Specify a language for project-wide diagnostics in a mixed-language project.' });
                }
            }
            const selected = language ?? (fileLanguage || discovery?.languages.values().next().value || javascriptTypescript);
            const settings = await languageAdapters();
            if (selected === dotnet) {
                if (settings.dotnet !== true) return languageResult('unavailable', { reason: 'Enable the .NET adapter in Settings.' });
                return await diagnoseDotnet(discovery ?? await discoverLanguages(repo), file, roslynDirectory, languageResult);
            }
            if (settings.javascriptTypescript !== true) {
                return languageResult('unavailable', { reason: 'Enable the JavaScript/TypeScript adapter in Settings.' });
            }
            const ts = await loadTypeScript();
            if (!ts?.createLanguageService) {
                return languageResult('unavailable', { reason: 'Bundled TypeScript tooling is unavailable.' });
            }
            return diagnoseJavaScriptTypeScript(ts, repo, { file, language: selected }, languageResult);
        } catch (error) {
            return languageResult('unavailable', {
                reason: error.code === 'MODULE_NOT_FOUND' ? 'Bundled TypeScript tooling is unavailable.' : `Analysis could not run: ${error.message}`
            });
        }
    }
}
