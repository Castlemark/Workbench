import path from 'node:path';

export const javascriptTypescript = 'javascript-typescript';
const extensions = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'];
export const jsTsFile = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const configNames = new Set(['tsconfig.json', 'jsconfig.json']);
const ignored = ['**/node_modules/**', '**/.git/**'];
const inferredOptions = { allowJs: true, checkJs: true, noEmit: true, types: [] };
const relative = (root, file) => path.relative(root, file).split(path.sep).join('/');
const within = (root, file) => {
    const name = relative(root, file);
    return name !== '..' && !name.startsWith('../') && !path.isAbsolute(name);
};

function readProjects(ts, host, configs) {
    const projects = new Map();
    for (const config of configs) {
        if (projects.has(config)) continue;
        const errors = [];
        const parsed = ts.getParsedCommandLineOfConfigFile(config, {}, {
            ...host,
            onUnRecoverableConfigFileDiagnostic: error => errors.push(error)
        });
        projects.set(config, { config, parsed, errors: [...errors, ...parsed?.errors ?? []] });
        for (const ref of parsed?.projectReferences ?? []) {
            const referenced = path.normalize(ts.resolveProjectReferencePath(ref));
            if (!configs.includes(referenced)) configs.push(referenced);
        }
    }
    return [...projects.values()];
}

function diagnostic(ts, root, item) {
    const result = { file: item.file && within(root, item.file.fileName) ? relative(root, item.file.fileName) : null,
        line: null, column: null, code: item.code, severity: ts.DiagnosticCategory[item.category].toLowerCase(),
        message: ts.flattenDiagnosticMessageText(item.messageText, '\n') };
    if (result.file !== null && item.start !== undefined) {
        const position = item.file.getLineAndCharacterOfPosition(item.start);
        result.line = position.line + 1;
        result.column = position.character + 1;
    }
    return result;
}

export function diagnoseJavaScriptTypeScript(ts, repo, { file, language }, result) {
    const root = ts.sys.realpath(path.resolve(repo));
    const target = file === undefined ? null : path.resolve(root, file);
    const normalize = name => ts.sys.useCaseSensitiveFileNames ? path.normalize(name) : path.normalize(name).toLowerCase();
    const omittedFiles = new Set();
    const omittedProjects = new Set();
    const library = path.dirname(ts.getDefaultLibFilePath({}));
    const projectPath = name => within(root, name) && !relative(root, name).toLowerCase().split('/').includes('.git');
    const readable = name => within(library, name) || (projectPath(name) && projectPath(ts.sys.realpath(name)));
    const host = {
        useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
        fileExists: name => readable(name) && ts.sys.fileExists(name),
        directoryExists: name => readable(name) && ts.sys.directoryExists(name),
        readFile: name => {
            if (!readable(name)) return undefined;
            const text = ts.sys.readFile(name);
            if (text === undefined && projectPath(name) && ts.sys.fileExists(name)) omittedFiles.add(relative(root, name));
            return text;
        },
        realpath: name => readable(name) ? ts.sys.realpath(name) : name,
        getCurrentDirectory: () => root,
        readDirectory: (name, exts, excludes, includes, depth) => {
            if (!readable(name)) return [];
            // Use the bundled compiler's glob rules, but check each directory before listing it.
            const files = ts.matchFiles(name, exts, [...(excludes ?? []), '**/.git/**'], includes,
                ts.sys.useCaseSensitiveFileNames, root, depth, directory => {
                    if (readable(directory)) return ts.sys.getAccessibleFileSystemEntries(directory);
                    if (projectPath(directory)) omittedFiles.add(`${relative(root, directory)}/`);
                    return { files: [], directories: [] };
                }, directory => readable(directory) ? ts.sys.realpath(directory) : directory);
            return files.filter(file => {
                if (readable(file)) return true;
                if (projectPath(file)) (configNames.has(path.basename(file)) ? omittedProjects : omittedFiles).add(relative(root, file));
                return false;
            });
        }
    };
    if (target && (path.isAbsolute(file) || !projectPath(target) || !host.fileExists(target))) {
        return result('unavailable', { reason: 'No saved source file at that path in the active project.' });
    }
    const configs = host.readDirectory(root, ['.json'], ignored, ['**/tsconfig.json', '**/jsconfig.json']).map(path.normalize).sort();
    if (!target && language === undefined && host.readDirectory(root, ['.cs'], ignored).length) {
        return result('unsupported', { reason: 'Specify a language for project-wide diagnostics in a mixed-language project.' });
    }
    const projects = readProjects(ts, host, configs);
    const candidates = projects.filter(project => !target || within(path.dirname(project.config), target))
        .sort((a, b) => path.dirname(b.config).length - path.dirname(a.config).length ||
            Number(path.basename(a.config) !== 'tsconfig.json') - Number(path.basename(b.config) !== 'tsconfig.json'));
    const includes = (project, name) => project.parsed?.fileNames.some(file => normalize(file) === normalize(name));
    const selected = target ? [candidates.find(project => includes(project, target))
        ?? projects.find(project => includes(project, target)) ?? candidates[0]].filter(Boolean) : projects;
    const source = target ? [target] : host.readDirectory(root, extensions, ignored).map(path.normalize).sort();
    const covered = new Set();
    const diagnostics = new Map();
    const record = item => {
        const entry = diagnostic(ts, root, item);
        diagnostics.set(JSON.stringify(entry), entry);
    };
    function run(files, options, report, projectReferences) {
        if (!files.length) return;
        const service = ts.createLanguageService({
            ...host,
            getCompilationSettings: () => ({ ...options, noEmit: true }),
            getScriptFileNames: () => files,
            getProjectReferences: () => projectReferences,
            getScriptVersion: () => '0',
            getDefaultLibFileName: opts => ts.getDefaultLibFilePath(opts),
            getScriptSnapshot: name => {
                const text = host.readFile(name);
                return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
            }
        });
        try {
            const optionErrors = service.getCompilerOptionsDiagnostics();
            optionErrors.forEach(record);
            for (const name of report) {
                if (!service.getProgram()?.getSourceFile(name)) {
                    omittedFiles.add(relative(root, name));
                    continue;
                }
                covered.add(normalize(name));
                service.getSyntacticDiagnostics(name).forEach(record);
                service.getSemanticDiagnostics(name).forEach(record);
            }
            return optionErrors.some(item => item.category === ts.DiagnosticCategory.Error);
        } finally {
            service.dispose();
        }
    }
    for (const { config, parsed, errors } of selected) {
        const label = projectPath(config) ? relative(root, config) : '(outside active project)';
        errors.forEach(record);
        if (!parsed || errors.length) omittedProjects.add(label);
        if (!parsed) continue;
        const files = parsed.fileNames.map(path.normalize).filter(name => {
            if (projectPath(name) && host.fileExists(name)) return true;
            if (projectPath(name)) omittedFiles.add(relative(root, name));
            else omittedProjects.add(label);
            return false;
        });
        const report = target ? files.filter(name => normalize(name) === normalize(target)) : files;
        if (run(files, parsed.options, report, parsed.projectReferences)) omittedProjects.add(label);
    }
    const inferred = source.filter(name => !covered.has(normalize(name)) &&
        !(target ? selected.length : projects.some(project => within(path.dirname(project.config), name))));
    const inferredIncomplete = run(inferred, inferredOptions, inferred);
    for (const name of source) {
        if (!covered.has(normalize(name))) omittedFiles.add(relative(root, name));
    }
    const scope = {
        language: javascriptTypescript,
        kind: selected.length ? (inferred.length ? 'mixed' : 'configured') : 'inferred',
        file: target ? relative(root, target) : null,
        projects: selected.filter(({ config }) => projectPath(config)).map(({ config }) => relative(root, config)).sort(),
        fileCount: covered.size
    };
    const limit = 100;
    const truncated = [diagnostics.size, omittedFiles.size, omittedProjects.size].some(count => count > limit);
    return result(truncated || omittedFiles.size || omittedProjects.size || inferredIncomplete ? 'partial' : 'complete', {
        scope, diagnostics: [...diagnostics.values()].slice(0, limit), truncated,
        omittedFiles: [...omittedFiles].sort().slice(0, limit), omittedProjects: [...omittedProjects].sort().slice(0, limit)
    });
}
