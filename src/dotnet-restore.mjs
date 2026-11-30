import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const xml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
export const nugetSource = 'https://api.nuget.org/v3/index.json';

async function localFolder(folder) {
    try {
        const resolved = await realpath(folder);
        if (!/^[\\/]{2}/.test(resolved) && (await stat(resolved)).isDirectory()) return resolved;
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
}

function restoreEnvironment(tooling, folder) {
    // MSBuild treats environment variables as properties. Inherit only what the host OS needs.
    const env = Object.fromEntries(Object.entries(process.env)
        .filter(([name]) => /^(path|systemroot|windir|systemdrive|comspec|pathext)$/i.test(name)));
    return { ...env, HOME: folder, USERPROFILE: folder, APPDATA: folder, LOCALAPPDATA: folder,
        PROGRAMDATA: folder, ALLUSERSPROFILE: folder, PROGRAMFILES: folder, 'PROGRAMFILES(X86)': folder,
        NUGET_COMMON_APPLICATION_DATA: folder, NUGET_HTTP_CACHE_PATH: path.join(folder, 'http-cache'),
        DOTNET_CLI_HOME: folder, TMPDIR: folder, TMP: folder, TEMP: folder,
        DOTNET_CLI_TELEMETRY_OPTOUT: '1', MSBuildEnableWorkloadResolver: 'false',
        MSBuildSDKsPath: path.join(tooling.sdk, 'Sdks'), NUGET_CERT_REVOCATION_MODE: 'offline' };
}

export async function restorePackages(tooling, directory, request, plan, { signal, localPackages, approvedSource }) {
    signal?.throwIfAborted();
    const folder = await mkdtemp(path.join(request, 'restore-'));
    const cache = path.join(directory, 'nuget-packages');
    await mkdir(cache, { recursive: true });
    const packages = await localFolder(cache);
    if (!packages) throw new Error('Workbench package restore requires a local cache.');
    const local = await localFolder(localPackages ?? path.join(os.homedir(), '.nuget', 'packages'));
    const empty = path.join(folder, 'empty-source');
    await mkdir(empty);
    const config = path.join(folder, 'NuGet.Config');
    await writeFile(config, `<configuration><packageSources><clear />
        <add key="offline" value="${xml(local ?? empty)}" />${approvedSource ?
        `<add key="approved" value="${xml(approvedSource)}" />` : ''}
        </packageSources><fallbackPackageFolders><clear /></fallbackPackageFolders></configuration>`);
    const project = path.join(folder, 'Packages.csproj');
    // Never pass repository paths, imports, targets, or configuration to the restore engine.
    await writeFile(project, `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>
        <TargetFramework>${xml(plan.framework)}</TargetFramework>
        <DisableImplicitFrameworkReferences>true</DisableImplicitFrameworkReferences>
        <NuGetAudit>false</NuGetAudit>
        </PropertyGroup><ItemGroup>${plan.packages.map(({ id, version }) =>
            `<PackageReference Include="${xml(id)}" Version="[${xml(version)}]" />`).join('')}</ItemGroup></Project>`);
    try {
        await exec(tooling.executable ?? 'dotnet', ['exec', path.join(tooling.sdk, 'MSBuild.dll'), project,
            '-target:Restore', '-noAutoResponse', '-nodeReuse:false', '-nologo', '-verbosity:quiet',
            '-property:ImportDirectoryBuildProps=false', '-property:ImportDirectoryBuildTargets=false',
            '-property:ImportDirectoryPackagesProps=false', '-property:ImportProjectExtensionProps=false',
            '-property:ImportProjectExtensionTargets=false',
            ...['Props', 'Targets'].flatMap(kind => ['Before', 'After'].flatMap(when =>
                ['ImportByWildcard', 'ImportUserLocationsByWildcard'].map(prefix =>
                    `-property:${prefix}${when}MicrosoftCommon${kind}=false`))),
            `-property:RestoreConfigFile="${config}"`,
            `-property:RestorePackagesPath="${packages}"`, '-property:RestoreForce=true'],
        { cwd: folder, env: restoreEnvironment(tooling, folder), windowsHide: true, signal, timeout: 45_000 });
    } catch (error) {
        signal?.throwIfAborted();
        const output = `${error.stdout ?? ''}\n${error.stderr ?? ''}`.trim();
        const codes = [...output.matchAll(/\berror (NU\d+)\b/g)].map(match => match[1]);
        if (codes.length && codes.every(code => ['NU1101', 'NU1102', 'NU1103'].includes(code))) return null;
        throw new Error(`NuGet restore failed: ${(output || error.message).slice(0, 500)}`);
    }
    const assets = JSON.parse(await readFile(path.join(folder, 'obj', 'project.assets.json'), 'utf8'));
    const target = assets.targets?.[plan.framework];
    if (!target || !Object.keys(assets.packageFolders ?? {}).some(folder => path.relative(packages, folder) === ''))
        throw new Error('NuGet restore did not produce the expected compile assets.');
    const references = [];
    for (const [name, library] of Object.entries(target)) {
        if (library.type !== 'package') continue;
        const info = assets.libraries[name];
        if (info.files.some(file => /^(build(?:transitive|multitargeting)?|contentfiles|analyzers)\//i.test(file)))
            throw new Error(`NuGet analysis restore does not support build, content or analyzer assets in ${name}.`);
        for (const file of Object.keys(library.compile ?? {})) {
            if (path.basename(file) === '_._') continue;
            const relative = `${info.path}/${file}`;
            const resolved = await realpath(path.resolve(packages, relative));
            const inside = path.relative(packages, resolved);
            if (!inside || path.isAbsolute(inside) || inside.split(path.sep)[0] === '..' || path.extname(resolved).toLowerCase() !== '.dll')
                throw new Error('NuGet restore returned an unsupported compile asset.');
            references.push(resolved);
        }
    }
    return references;
}
