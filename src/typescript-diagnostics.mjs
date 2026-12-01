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

function sourceOffset(source, line, column) {
    const starts = source.getLineStarts();
    const start = starts[line - 1];
    if (start === undefined) return null;
    let end = starts[line] ?? source.text.length;
    while (end > start && /[\r\n\u2028\u2029]/.test(source.text[end - 1])) end--;
    const offset = start + column - 1;
    return offset <= end ? offset : null;
}

function compareLocations(a, b) {
    return a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column;
}

function navigate(ts, service, source, { operation, line, column }, locate) {
    const file = source.fileName;
    if (operation === 'file-symbols') {
        const symbols = [];
        function visit(items) {
            for (const item of items ?? []) {
                const span = item.nameSpan ?? item.spans[0];
                const location = span && locate(file, span.start);
                if (location) symbols.push({ name: item.text, kind: item.kind, ...location });
                visit(item.childItems);
            }
        }
        visit(service.getNavigationTree(file).childItems);
        return { symbols: symbols.sort(compareLocations) };
    }

    const offset = sourceOffset(source, line, column);
    if (offset === null) return { reason: 'The position is outside the saved source file.' };
    if (operation === 'definition') {
        const definitions = (service.getDefinitionAtPosition(file, offset) ?? [])
            .map(entry => locate(entry.fileName, entry.textSpan.start)).filter(Boolean);
        return { definitions };
    }
    if (operation === 'inspect') {
        const info = service.getQuickInfoAtPosition(file, offset);
        return { symbol: info ? {
            ...locate(file, info.textSpan.start), kind: info.kind,
            display: ts.displayPartsToString(info.displayParts),
            documentation: ts.displayPartsToString(info.documentation)
        } : null };
    }

    const unique = new Map();
    for (const { definition, references } of service.findReferences(file, offset) ?? []) {
        for (const entry of references) {
            // TypeScript does not set isDefinition for every reference group.
            if (entry.isDefinition || (entry.fileName === definition.fileName &&
                entry.textSpan.start === definition.textSpan.start)) continue;
            const location = locate(entry.fileName, entry.textSpan.start);
            if (location) unique.set(JSON.stringify(location), location);
        }
    }
    return { references: [...unique.values()].sort(compareLocations) };
}

export function analyzeJavaScriptTypeScript(ts, repo, { operation = 'diagnostics', file, language, line, column }, result) {
    const navigating = operation !== 'diagnostics';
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
    const selected = [];
    const source = target ? [target] : host.readDirectory(root, extensions, ignored).map(path.normalize).sort();
    const covered = new Set();
    const diagnostics = new Map();
    let navigation = operation === 'definition' ? { definitions: [] } : operation === 'references' ? { references: [] }
        : operation === 'inspect' ? { symbol: null } : operation === 'file-symbols' ? { symbols: [] } : {};
    function locate(program, name, start) {
        const source = program.getSourceFile(name);
        if (!source || !projectPath(name) || !readable(name)) {
            omittedFiles.add(projectPath(name) ? relative(root, name) : '(outside active project)');
            return null;
        }
        const position = source.getLineAndCharacterOfPosition(start);
        return { file: relative(root, name), line: position.line + 1, column: position.character + 1 };
    }
    const record = item => {
        const entry = diagnostic(ts, root, item);
        diagnostics.set(JSON.stringify(entry), entry);
    };
    function run(files, options, report, projectReferences, requireTarget = false) {
        if (!files.length) return requireTarget ? null : false;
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
            const program = service.getProgram();
            if (requireTarget && !program?.getSourceFile(target)) return null;
            const optionErrors = service.getCompilerOptionsDiagnostics();
            const optionIncomplete = optionErrors.some(item => item.category === ts.DiagnosticCategory.Error);
            if (navigating) {
                const source = report.length && program?.getSourceFile(report[0]);
                if (!source) return optionIncomplete;
                for (const included of program.getSourceFiles()) {
                    if (!program.isSourceFileDefaultLibrary(included) && projectPath(included.fileName) &&
                        readable(included.fileName)) covered.add(normalize(included.fileName));
                }
                navigation = { ...navigation, ...navigate(ts, service, source, { operation, line, column },
                    (name, start) => locate(program, name, start)) };
                return optionIncomplete;
            }
            optionErrors.forEach(record);
            for (const name of report) {
                if (!program?.getSourceFile(name)) continue;
                covered.add(normalize(name));
                service.getSyntacticDiagnostics(name).forEach(record);
                service.getSemanticDiagnostics(name).forEach(record);
            }
            return optionIncomplete;
        } finally {
            service.dispose();
        }
    }
    function runProject(project, requireTarget) {
        const { config, parsed, errors } = project;
        const label = projectPath(config) ? relative(root, config) : '(outside active project)';
        const files = parsed?.fileNames.map(path.normalize).filter(name => projectPath(name) && host.fileExists(name)) ?? [];
        const incomplete = run(files, parsed?.options, source, parsed?.projectReferences, requireTarget);
        if (incomplete === null) return false;
        selected.push(project);
        if (!navigating) errors.forEach(record);
        if (!parsed || errors.length || incomplete) omittedProjects.add(label);
        for (const name of parsed?.fileNames ?? []) {
            if (projectPath(name) && host.fileExists(name)) continue;
            if (projectPath(name)) omittedFiles.add(relative(root, name));
            else omittedProjects.add(label);
        }
        return true;
    }
    if (!target) projects.forEach(project => runProject(project, false));
    else if (![...candidates, ...projects.filter(project => !candidates.includes(project))]
        .some(project => runProject(project, true)) && candidates.length) runProject(candidates[0], false);
    const inferred = source.filter(name => !covered.has(normalize(name)) &&
        !(target ? selected.length : projects.some(project => within(path.dirname(project.config), name))));
    const inferredFiles = navigating && inferred.length
        ? [...inferred, ...host.readDirectory(root, extensions, ignored).filter(name => normalize(name) !== normalize(target) &&
            !projects.some(project => within(path.dirname(project.config), name)))]
        : inferred;
    const inferredIncomplete = run(inferredFiles, inferredOptions, inferred);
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
    const lists = Object.keys(navigation).filter(key => Array.isArray(navigation[key]));
    const truncated = [diagnostics.size, omittedFiles.size, omittedProjects.size, ...lists.map(key => navigation[key].length)]
        .some(count => count > limit);
    for (const key of lists) navigation[key] = navigation[key].slice(0, limit);
    const outcome = navigation.reason ? 'unavailable'
        : truncated || omittedFiles.size || omittedProjects.size || inferredIncomplete ? 'partial' : 'complete';
    return result(outcome, {
        scope, diagnostics: [...diagnostics.values()].slice(0, limit), truncated, ...navigation,
        omittedFiles: [...omittedFiles].sort().slice(0, limit), omittedProjects: [...omittedProjects].sort().slice(0, limit)
    });
}
