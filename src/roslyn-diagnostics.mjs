import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { discoverLanguages, dotnet, savedSource } from './language-discovery.mjs';
import { buildDotnet, restoreDotnet } from './dotnet-build.mjs';
import { resolveDotnetPrerequisite, sdkSelection } from './dotnet-prerequisite.mjs';

const exec = promisify(execFile);
const helperSources = ['Diagnostics.cs', 'SymbolNavigation.cs'];
const helperOptions = ['-nologo', '-noconfig', '-nostdlib+'];
const digest = data => createHash('sha256').update(data).digest();
const cacheAccessErrors = ['EACCES', 'EISDIR', 'ENOTDIR', 'EPERM', 'EROFS'];
const env = { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1',
    MSBuildEnableWorkloadResolver: 'false' };
for (const key of Object.keys(env)) {
    if (/^(?:MSBUILD|DOTNET_STARTUP_HOOKS|DOTNET_ADDITIONAL_DEPS)/i.test(key) &&
        key !== 'MSBuildEnableWorkloadResolver') delete env[key];
}
const run = (args, cwd, extraEnv, executable = 'dotnet', signal) => exec(executable, args, {
    cwd, env: { ...env, ...extraEnv }, signal, windowsHide: true, timeout: 45_000, maxBuffer: 8 * 1024 * 1024
});

const within = (root, file) => {
    const relative = path.relative(root, file);
    return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
};

async function* installedDotnet(projectRoot) {
    const filename = process.platform === 'win32' ? 'dotnet.exe' : 'dotnet';
    const project = await realpath(projectRoot);
    const seen = new Set();
    for (const entry of (process.env.PATH ?? '').split(path.delimiter)) {
        const folder = entry.replace(/^"(.*)"$/, '$1');
        if (!path.isAbsolute(folder) || within(project, folder)) continue;
        try {
            const host = await realpath(path.join(folder, filename));
            if (seen.has(host) || within(project, host) || !(await stat(host)).isFile()) continue;
            seen.add(host);
            yield host;
        } catch (error) {
            if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code)) throw error;
        }
    }
}

export async function discoverRoslynSdk(directory, executable, signal, selection, projectRoot = directory) {
    if (executable) return probeSdk(await realpath(executable), {}, true, signal);
    const settings = selection ?? await sdkSelection(directory) ?? {};
    for await (const host of installedDotnet(projectRoot)) {
        signal?.throwIfAborted();
        const tooling = await probeSdk(host, settings, false, signal);
        if (tooling) return tooling;
    }
    return null;
}

async function probeSdk(executable, settings, managed, signal) {
    let probe;
    try {
        probe = await mkdtemp(path.join(tmpdir(), 'workbench-sdk-'));
        const sdkSettings = Object.fromEntries(['version', 'rollForward', 'allowPrerelease']
            .filter(key => Object.hasOwn(settings, key)).map(key => [key, settings[key]]));
        await writeFile(path.join(probe, 'global.json'), JSON.stringify({ sdk: sdkSettings }));
        const sdkRoot = path.join(path.dirname(executable), 'sdk');
        const { stdout: installed } = await run(['--list-sdks'], probe, undefined, executable, signal);
        const listed = installed.split(/\r?\n/).map(line => /^(\S+) \[(.+)\]$/.exec(line))
            .filter(item => item && path.relative(sdkRoot, item[2]) === '' && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(item[1]));
        if (!listed.length || path.relative(sdkRoot, await realpath(sdkRoot)) !== '') return null;
        for (const [, version] of listed) {
            const folder = path.join(sdkRoot, version);
            const assembly = path.join(folder, 'dotnet.dll');
            if (path.relative(assembly, await realpath(assembly)) !== '') return null;
        }
        const selected = (await run(['--version'], probe, undefined, executable, signal)).stdout.trim();
        const match = listed.find(item => item[1] === selected);
        if (!match || Number(match[1].split('.')[0]) < 7) return null;
        const version = match[1];
        const sdk = path.join(match[2], version);
        const format = path.join(sdk, 'DotnetTools', 'dotnet-format');
        const csc = path.join(sdk, 'Roslyn', 'bincore', 'csc.dll');
        const config = path.join(format, 'dotnet-format.runtimeconfig.json');
        const packs = path.resolve(sdk, '..', '..', 'packs');
        const runtime = JSON.parse(await readFile(config, 'utf8')).runtimeOptions;
        const runtimeFamily = runtime.tfm.slice(3);
        const referencePack = path.join(packs, 'Microsoft.NETCore.App.Ref');
        const versions = (await readdir(referencePack)).filter(name => name.startsWith(`${runtimeFamily}.`));
        versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
        const references = path.join(referencePack, versions[0], 'ref', runtime.tfm);
        await Promise.all([access(csc), access(path.join(format, 'Microsoft.CodeAnalysis.CSharp.Workspaces.dll')), access(references)]);
        if (managed) await run([csc, '-version'], probe, undefined, executable, signal);
        return { sdk, format, csc, config, packs, references, version, executable };
    } catch {
        signal?.throwIfAborted();
        return null;
    } finally {
        if (probe) await rm(probe, { recursive: true, force: true });
    }
}

async function prepareHelper(tooling, directory, output, dll, signal, log) {
    const { sdk, format, csc, config, references, executable, version } = tooling;
    const sdkDependencies = ['Microsoft.Build', 'Microsoft.Build.Framework', 'NuGet.Versioning'];
    const roslynDependencies = ['Microsoft.CodeAnalysis', 'Microsoft.CodeAnalysis.CSharp', 'Microsoft.CodeAnalysis.Workspaces',
        'Microsoft.CodeAnalysis.CSharp.Workspaces', 'System.Composition.Runtime'];
    const assemblies = [
        ...(await readdir(references)).filter(name => name.endsWith('.dll')).sort().map(name => path.join(references, name)),
        ...sdkDependencies.map(name => path.join(sdk, `${name}.dll`)),
        ...roslynDependencies.map(name => path.join(format, `${name}.dll`))
    ];
    const [sources, inputs] = await Promise.all([
        Promise.all(helperSources.map(name => readFile(fileURLToPath(new URL(`./roslyn/${name}`, import.meta.url))))),
        Promise.all([executable, csc, config, ...assemblies].map(async file => {
            const { size, mtimeMs, ctimeMs } = await stat(file);
            return [file, size, mtimeMs, ctimeMs];
        }))
    ]);
    const key = digest(JSON.stringify([version, helperOptions, inputs,
        helperSources.map((name, i) => [name, digest(sources[i]).toString('hex')])])).toString('hex');
    const cache = path.join(directory, 'helper-cache');
    const entry = path.join(cache, `${key}.bin`);
    const saved = await readFile(entry).catch(error => {
        if (error.code === 'ENOENT') return null;
        if (!cacheAccessErrors.includes(error.code)) throw error;
        log(`Cannot read Roslyn helper cache: ${error.message}`);
        return null;
    });
    signal?.throwIfAborted();
    if (saved) {
        // Keep the checksum and assembly in one file so publication is atomic.
        const checksum = saved.subarray(0, 32);
        const assembly = saved.subarray(32);
        if (assembly.length && digest(assembly).equals(checksum)) {
            await writeFile(dll, assembly);
            return;
        }
        log('Roslyn helper cache failed its checksum; recompiling the bundled helper.');
    }

    // Compile the same bundled source bytes used in the key; never run MSBuild targets.
    const sourceFiles = helperSources.map(name => path.join(output, name));
    await Promise.all(sourceFiles.map((file, i) => writeFile(file, sources[i])));
    await run([csc, ...helperOptions, `-out:${dll}`, ...assemblies.map(name => `-r:${name}`), ...sourceFiles],
        output, undefined, executable, signal);
    const assembly = await readFile(dll);
    signal?.throwIfAborted();
    try {
        await mkdir(cache, { recursive: true, mode: 0o700 });
        const staged = path.join(output, 'helper.bin');
        await writeFile(staged, Buffer.concat([digest(assembly), assembly]), { mode: 0o600 });
        signal?.throwIfAborted();
        await rename(staged, entry);
    } catch (error) {
        if (![...cacheAccessErrors, 'ENOSPC', 'EBUSY'].includes(error.code)) throw error;
        log(`Cannot publish Roslyn helper cache: ${error.message}`);
    }
}

async function analyzeWithRoslyn(tooling, directory, root, candidate, target, { operation, line, column, resultLimit, resultOffset, signal, download, log }) {
    const { sdk, format, config, packs, executable } = tooling;
    await mkdir(directory, { recursive: true });
    const output = await mkdtemp(path.join(directory, 'request-'));
    try {
        const dll = path.join(output, 'Diagnostics.dll');
        await prepareHelper(tooling, directory, output, dll, signal, log);
        // Use the SDK's NuGet parsers without installing its SDK resolver.
        await Promise.all(['NuGet.Frameworks', 'NuGet.Versioning'].map(name =>
            copyFile(path.join(sdk, `${name}.dll`), path.join(output, `${name}.dll`))));
        const analyze = async (activeSignal = signal) => {
            const { stdout } = await run(['exec', '--runtimeconfig', config, dll, format, sdk, packs, root, candidate,
                target ?? '', operation, String(line ?? 0), String(column ?? 0), String(resultLimit), String(resultOffset)], output, {
                MSBUILD_EXE_PATH: dll,
                MSBuildExtensionsPath: sdk,
                MSBuildSDKsPath: path.join(sdk, 'Sdks'),
                RoslynTargetsPath: path.join(sdk, 'Roslyn')
            }, executable, activeSignal);
            return JSON.parse(stdout);
        };
        const initial = await analyze();
        if (!initial.restoreProjects?.length) return initial;
        let latest = initial;
        try {
            return await restoreDotnet(tooling, root, candidate, { env, download, signal }, async activeSignal => {
                latest = await analyze(activeSignal);
                const verified = new Set(latest.verifiedPackageProjects);
                const unverified = new Set([...initial.restoreProjects.filter(project => !verified.has(project)),
                    ...(latest.restoreProjects ?? [])]);
                if (unverified.size) throw new Error(`Could not verify usable project restore assets for ${[...unverified].join(', ')}.`);
                return latest;
            });
        } catch (error) {
            return { ...latest, reason: [`.NET restore could not finish: ${error.message}`, latest.reason].filter(Boolean).join(' ') };
        }
    } catch (error) {
        return { reason: signal?.aborted ? '.NET analysis was cancelled.'
            : `Roslyn helper could not run: ${(error.stderr || error.stdout || error.message).trim().slice(0, 1000)}` };
    } finally {
        await rm(output, { recursive: true, force: true });
    }
}

export async function analyzeDotnet(discovery, { operation, file, line, column }, directory, result,
    { resultLimit, resultOffset, loadScope, saveScope, chooseScope, signal, host, download, log = console.warn }) {
    const { root, candidates } = discovery;
    const hostPageLists = ['diagnostics', 'definitions', 'references', 'symbols', 'localReferenceIssues'];
    const noSource = () => result('unavailable', { reason: 'No saved C# source file at that path in the active project.' });
    const unavailable = reason => result('unavailable', { omittedProjects: candidates, reason });
    let target = file === undefined ? null : await savedSource(root, file);
    if (file !== undefined && !target) return noSource();
    if (!candidates.length) return unavailable('No .NET solution or C# project was found.');
    let candidate = candidates.length === 1 ? candidates[0] : await loadScope();
    if (!candidates.includes(candidate)) {
        candidate = await chooseScope(candidates);
        if (!candidates.includes(candidate) || signal?.aborted) return unavailable('No .NET analysis scope was selected.');
        discovery = await discoverLanguages(root);
        if (!discovery.candidates.includes(candidate)) {
            return unavailable('The selected .NET analysis scope changed while chat was waiting. Run analysis again.');
        }
        if (file !== undefined && !(target = await savedSource(root, file))) return noSource();
        if (signal?.aborted) return unavailable('No .NET analysis scope was selected.');
        await saveScope(candidate);
    }
    if (signal?.aborted) return unavailable('.NET analysis was cancelled.');
    const { sources, omittedFiles: undiscovered } = discovery;
    const requested = target ? [target] : sources;
    const missingFiles = (covered = new Set(), additional = []) =>
        [...new Set(requested.filter(name => !covered.has(name)).concat(additional, target ? [] : undiscovered))].sort();
    const unavailableInScope = (reason, omittedProjects = [candidate], omittedFiles = missingFiles(), truncated = false, details) =>
        result('unavailable', { omittedProjects, omittedFiles, truncated, reason, ...details }, hostPageLists);
    const scope = path.dirname(path.join(root, candidate));
    let tooling;
    try {
        const discover = host?.discover ?? ((folder, executable, signal, selection) =>
            discoverRoslynSdk(folder, executable, signal, selection, root));
        tooling = await resolveDotnetPrerequisite(scope, candidate, directory, discover, download, host, signal);
    } catch (error) {
        return unavailableInScope(signal?.aborted ? '.NET analysis was cancelled.' : error.message);
    }
    if (signal?.aborted) return unavailable('.NET analysis was cancelled.');
    if (!tooling || !directory) {
        return unavailableInScope('A compatible local .NET SDK with Roslyn is required.');
    }
    if (operation === 'build') {
        const { outcome, ...details } = await buildDotnet(tooling, root, candidate, { env, download, signal });
        return result(outcome, details);
    }
    const analysis = await analyzeWithRoslyn(tooling, directory, root, candidate, target,
        { operation, line, column, resultLimit, resultOffset, signal, download, log });
    const referenceDetails = analysis.localReferenceIssues?.length ? { localReferenceIssues: analysis.localReferenceIssues } : {};
    const covered = new Set(analysis.files);
    const omittedFiles = missingFiles(covered, analysis.omittedFiles);
    if (!analysis.projects?.length) {
        const omittedProjects = analysis.omittedProjects?.length ? analysis.omittedProjects : [candidate];
        return unavailableInScope(analysis.reason ?? 'No C# projects in the selected scope could be loaded.',
            omittedProjects, omittedFiles, Boolean(analysis.truncated), referenceDetails);
    }
    const { diagnostics = [], omittedProjects, navigation } = analysis;
    return result(navigation?.reason ? 'unavailable' : 'complete', {
        scope: { language: dotnet, kind: 'configured', file: target, projects: analysis.projects,
            fileCount: operation === 'diagnostics' ? requested.filter(name => covered.has(name)).length : covered.size },
        diagnostics, omittedFiles, omittedProjects, truncated: analysis.truncated, partial: analysis.partial,
        ...navigation, ...referenceDetails, reason: analysis.reason ?? navigation?.reason
    }, hostPageLists);
}
