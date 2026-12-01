import { execFile } from 'node:child_process';
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { discoverLanguages, dotnet, savedSource } from './language-discovery.mjs';
import { buildDotnet } from './dotnet-build.mjs';
import { resolveDotnetPrerequisite, sdkSelection } from './dotnet-prerequisite.mjs';
import { nugetSource, restorePackages } from './dotnet-restore.mjs';

const exec = promisify(execFile);
const helper = fileURLToPath(new URL('./roslyn/Diagnostics.cs', import.meta.url));
const navigationHelper = fileURLToPath(new URL('./roslyn/SymbolNavigation.cs', import.meta.url));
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

async function installedDotnet(projectRoot) {
    const filename = process.platform === 'win32' ? 'dotnet.exe' : 'dotnet';
    const project = await realpath(projectRoot);
    for (const entry of (process.env.PATH ?? '').split(path.delimiter)) {
        const folder = entry.replace(/^"(.*)"$/, '$1');
        if (!path.isAbsolute(folder) || within(project, folder)) continue;
        const host = await realpath(path.join(folder, filename)).catch(error => {
            if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null;
            throw error;
        });
        if (host && !within(project, host)) return host;
    }
}

export async function discoverRoslynSdk(directory, executable, signal, selection, projectRoot = directory) {
    let probe;
    try {
        const managed = Boolean(executable);
        executable = managed ? await realpath(executable) : await installedDotnet(projectRoot);
        if (!executable) return null;
        probe = await mkdtemp(path.join(tmpdir(), 'workbench-sdk-'));
        const settings = managed ? {} : (selection ?? await sdkSelection(directory) ?? {});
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
        return null;
    } finally {
        if (probe) await rm(probe, { recursive: true, force: true });
    }
}

async function analyzeWithRoslyn(tooling, directory, root, candidate, target, { operation, line, column, signal, host, download }) {
    const { sdk, format, csc, config, packs, references, executable } = tooling;
    await mkdir(directory, { recursive: true });
    const output = await mkdtemp(path.join(directory, 'request-'));
    try {
        const dll = path.join(output, 'Diagnostics.dll');
        const reference = name => `-r:${name}`;
        const sdkDependencies = ['Microsoft.Build', 'Microsoft.Build.Framework', 'NuGet.Versioning'];
        const roslynDependencies = ['Microsoft.CodeAnalysis', 'Microsoft.CodeAnalysis.CSharp', 'Microsoft.CodeAnalysis.Workspaces',
            'Microsoft.CodeAnalysis.CSharp.Workspaces', 'System.Composition.Runtime'];
        // Compile only the bundled helper; never invoke MSBuild targets (even to prepare the helper).
        await run([csc, '-nologo', '-noconfig', '-nostdlib+', `-out:${dll}`,
            ...(await readdir(references)).filter(name => name.endsWith('.dll')).map(name => reference(path.join(references, name))),
            ...sdkDependencies.map(name => reference(path.join(sdk, `${name}.dll`))),
            ...roslynDependencies.map(name => reference(path.join(format, `${name}.dll`))), helper, navigationHelper], output, undefined, executable, signal);
        // Use the SDK's NuGet parsers without installing its SDK resolver.
        await Promise.all(['NuGet.Frameworks', 'NuGet.Versioning'].map(name =>
            copyFile(path.join(sdk, `${name}.dll`), path.join(output, `${name}.dll`))));
        const restoreFile = path.join(output, 'restored.json');
        const analyze = async (activeSignal = signal) => {
            const { stdout } = await run(['exec', '--runtimeconfig', config, dll, format, sdk, packs, root, candidate,
                target ?? '', operation, String(line ?? 0), String(column ?? 0), restoreFile], output, {
                MSBUILD_EXE_PATH: dll,
                MSBuildExtensionsPath: sdk,
                MSBuildSDKsPath: path.join(sdk, 'Sdks'),
                RoslynTargetsPath: path.join(sdk, 'Roslyn')
            }, executable, activeSignal);
            return JSON.parse(stdout);
        };
        const analysis = await analyze();
        const plans = Object.entries(analysis.restorePlans ?? {});
        if (!plans.length) return analysis;
        const restored = {};
        const missing = [];
        const attempt = async (plan, activeSignal, approvedSource) => {
            try {
                const references = await restorePackages(tooling, directory, output, plan, {
                    signal: activeSignal, localPackages: host?.localPackages, approvedSource
                });
                return references ? { references } : null;
            } catch (error) {
                activeSignal?.throwIfAborted();
                return { reason: error.message };
            }
        };
        const reload = async (results, activeSignal) => {
            activeSignal?.throwIfAborted();
            await writeFile(restoreFile, JSON.stringify(results));
            const ready = await analyze(activeSignal);
            if (Object.keys(ready.restorePlans ?? {}).length)
                ready.reason = 'NuGet package requirements changed during restore. Run .NET analysis again.';
            return ready;
        };
        for (const [key, plan] of plans) {
            const outcome = await attempt(plan, signal);
            if (outcome) restored[key] = outcome;
            else missing.push([key, plan]);
        }
        if (missing.length && download) {
            try {
                return await download({
                    title: 'NuGet packages',
                    reason: `Some packages needed to analyze ${candidate} aren’t available locally. Restore will use nuget.org, without building the project.`,
                    source: nugetSource
                }, async ({ signal: consentSignal, progress }) => {
                    const activeSignal = signal ? AbortSignal.any([signal, consentSignal]) : consentSignal;
                    const staged = { ...restored };
                    progress('restoring');
                    for (const [key, plan] of missing) {
                        const outcome = await attempt(plan, activeSignal, host?.packageSource ?? nugetSource);
                        if (!outcome?.references) throw new Error(outcome?.reason ?? 'Required packages were not found on nuget.org.');
                        staged[key] = outcome;
                    }
                    progress('verifying');
                    const ready = await reload(staged, activeSignal);
                    const loaded = new Set(ready.projects);
                    if (Object.keys(ready.restorePlans ?? {}).length ||
                        missing.some(([, plan]) => plan.projects.some(project => !loaded.has(project))))
                        throw new Error(`Roslyn could not reload the affected projects after NuGet restore.${ready.reason ? ` ${ready.reason}` : ''}`);
                    return ready;
                });
            } catch (error) {
                signal?.throwIfAborted();
                for (const [key] of missing) restored[key] = { reason: error.message };
            }
        }
        for (const [key] of missing) restored[key] ??= { reason: 'Required NuGet packages are not available locally; download consent requires an interactive chat.' };
        return await reload(restored, signal);
    } catch (error) {
        return { reason: signal?.aborted ? '.NET analysis was cancelled.'
            : `Roslyn helper could not run: ${(error.stderr || error.stdout || error.message).trim().slice(0, 1000)}` };
    } finally {
        await rm(output, { recursive: true, force: true });
    }
}

export async function analyzeDotnet(discovery, { operation, file, line, column }, directory, result,
    { loadScope, saveScope, chooseScope, signal, host, download }) {
    const { root, candidates } = discovery;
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
    const scope = path.dirname(path.join(root, candidate));
    let tooling;
    try {
        const discover = host?.discover ?? ((folder, executable, signal, selection) =>
            discoverRoslynSdk(folder, executable, signal, selection, root));
        tooling = await resolveDotnetPrerequisite(scope, candidate, directory, discover, download, host);
    } catch (error) {
        return result('unavailable', { omittedProjects: [candidate], reason: error.message });
    }
    if (signal?.aborted) return unavailable('.NET analysis was cancelled.');
    if (!tooling || !directory) {
        return result('unavailable', { omittedProjects: [candidate], reason: 'A compatible local .NET SDK with Roslyn is required.' });
    }
    if (operation === 'build') {
        const { outcome, ...details } = await buildDotnet(tooling, root, candidate, { env, download, signal });
        return result(outcome, details);
    }
    const analysis = await analyzeWithRoslyn(tooling, directory, root, candidate, target, { operation, line, column, signal, host, download });
    const covered = new Set(analysis.files);
    const requested = target ? [target] : sources;
    const omittedFiles = [...new Set(requested.filter(name => !covered.has(name))
        .concat(analysis.omittedFiles ?? [], target ? [] : undiscovered))].sort();
    if (!analysis.projects?.length) {
        const omittedProjects = analysis.omittedProjects?.length ? analysis.omittedProjects : [candidate];
        return result('unavailable', { omittedProjects, omittedFiles, truncated: Boolean(analysis.truncated),
            reason: analysis.reason ?? 'No C# projects in the selected scope could be loaded.' });
    }
    const { diagnostics = [], omittedProjects, navigation } = analysis;
    return result(navigation?.reason ? 'unavailable' : 'complete', {
        scope: { language: dotnet, kind: 'configured', file: target, projects: analysis.projects,
            fileCount: operation === 'diagnostics' ? requested.filter(name => covered.has(name)).length : covered.size },
        diagnostics, omittedFiles, omittedProjects, truncated: analysis.truncated, partial: analysis.partial,
        ...navigation, reason: analysis.reason ?? navigation?.reason
    });
}
