import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const vendor = 'https://builds.dotnet.microsoft.com/dotnet';
const metadata = `${vendor}/release-metadata/10.0/releases.json`;
const sdk10 = /^10\.0\.\d+$/;
const windows = process.platform === 'win32';
const executable = windows ? 'dotnet.exe' : 'dotnet';
const extension = windows ? 'zip' : 'tar.gz';
const platform = { win32: 'win', darwin: 'osx', linux: 'linux' }[process.platform];
const tar = windows ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
const exec = promisify(execFile);
const manual = 'Install a compatible .NET SDK yourself from https://dotnet.microsoft.com/download, then retry. Workbench does not run system installers.';

export async function sdkSelection(scope) {
    for (let folder = scope; ; folder = path.dirname(folder)) {
        try {
            const { sdk } = JSON.parse(await readFile(path.join(folder, 'global.json'), 'utf8'));
            if (sdk && Object.keys(sdk).some(key => key.toLowerCase() === 'paths')) {
                throw new Error(`Workbench does not use project-controlled SDK search paths. ${manual}`);
            }
            return sdk;
        } catch (error) {
            if (error instanceof SyntaxError) throw new Error(`Workbench could not validate global.json. ${manual}`);
            if (error.code !== 'ENOENT') throw error;
        }
        if (folder === path.dirname(folder)) return undefined;
    }
}

async function probe(directory, discover, signal) {
    const host = path.join(directory, executable);
    try {
        if (!(await lstat(directory)).isDirectory() || !(await lstat(host)).isFile()) return null;
        return await discover(directory, host, signal);
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
}

async function unpack(archive, directory, signal) {
    const env = { ...process.env };
    delete env.TAR_OPTIONS;
    await exec(tar, ['--no-same-owner', '--no-same-permissions', '-xf', archive, '-C', directory], {
        cwd: directory, env, windowsHide: true, signal, timeout: 180_000
    });
}

export async function resolveDotnetPrerequisite(scope, candidate, directory, discover, download, host, signal) {
    signal?.throwIfAborted();
    const selection = await sdkSelection(scope);
    signal?.throwIfAborted();
    const local = await discover(scope, undefined, signal, selection);
    signal?.throwIfAborted();
    if (local) return local;
    if (!directory) throw new Error(manual);
    const required = selection?.version;
    if (required !== undefined && (typeof required !== 'string' || !sdk10.test(required)))
        throw new Error(`Workbench cannot use its managed SDK with this global.json. ${manual}`);
    const cache = path.join(directory, 'dotnet-sdk-10');
    const usable = tooling => tooling && sdk10.test(tooling.version) && (!required || tooling.version === required);
    const cached = await probe(cache, discover, signal);
    signal?.throwIfAborted();
    if (usable(cached)) return cached;
    if (cached || !download || !platform || !['x64', 'arm64'].includes(process.arch) ||
        (!host?.extract && !(await access(tar).then(() => true, () => false)))) throw new Error(manual);

    return download({
        title: '.NET 10 SDK',
        reason: `Roslyn needs a compatible SDK to analyze ${candidate}. Workbench will install it in its own data directory.`,
        source: 'Microsoft (builds.dotnet.microsoft.com)'
    }, async ({ progress, signal }) => {
        const fetchArtifact = host?.fetch ?? fetch;
        const get = async url => {
            signal.throwIfAborted();
            const response = await fetchArtifact(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(600_000)]), redirect: 'error' });
            if (!response.ok) throw new Error(`Microsoft SDK download failed (HTTP ${response.status}).`);
            return response;
        };
        progress('downloading');
        const releases = await (await get(metadata)).json();
        const version = required ?? releases['latest-sdk'];
        if (typeof version !== 'string' || !sdk10.test(version)) throw new Error(`No supported .NET SDK release was found. ${manual}`);
        const rid = `${platform}-${process.arch}`;
        const url = `${vendor}/Sdk/${version}/dotnet-sdk-${version}-${rid}.${extension}`;
        const checksum = releases.releases.flatMap(release => release.sdks ?? [release.sdk])
            .find(sdk => sdk?.version === version)?.files.find(file => file.rid === rid && file.url === url)?.hash;
        if (typeof checksum !== 'string' || !/^[a-f0-9]{128}$/i.test(checksum)) {
            throw new Error(`Microsoft did not publish a verifiable SDK archive for this platform. ${manual}`);
        }

        await mkdir(directory, { recursive: true });
        const staging = await mkdtemp(path.join(directory, 'install-'));
        try {
            const archive = path.join(staging, `sdk.${extension}`);
            const hash = createHash('sha512');
            const body = (await get(url)).body;
            await pipeline(body, new Transform({
                transform(chunk, _encoding, callback) {
                    hash.update(chunk);
                    callback(null, chunk);
                }
            }), createWriteStream(archive, { flags: 'wx' }), { signal });
            if (hash.digest('hex') !== checksum.toLowerCase()) throw new Error('Microsoft SDK archive failed SHA-512 verification.');
            const install = path.join(staging, 'sdk');
            await mkdir(install);
            progress('installing');
            await (host?.extract ?? unpack)(archive, install, signal);
            progress('verifying');
            const staged = await probe(install, discover, signal);
            if (staged?.version !== version) throw new Error('Installed .NET SDK did not pass Roslyn verification.');
            signal.throwIfAborted();
            try {
                await rename(install, cache);
            } catch (error) {
                // Another consented request may have published a compatible SDK first.
                if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error;
            }
            const ready = await probe(cache, discover, signal);
            if (!usable(ready)) throw new Error(`No compatible managed .NET SDK is ready. ${manual}`);
            return ready;
        } finally {
            await rm(staging, { recursive: true, force: true, maxRetries: 3 });
        }
    });
}
