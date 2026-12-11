import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { chmod, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import yauzl from 'yauzl';

const windowsPin = Object.freeze({
    target: 'win32-x64', sdkVersion: '1.0.34', runtimeVersion: '1.0.112', pluginVersion: '0.1.102',
    url: 'https://github.com/github/computer-use-plugin/releases/download/v0.1.102/computer-use-v0.1.102-win32-x64.zip',
    sha256: '04445664837ddb1ccfe1d32484ab54b28cbb24bfb4e4a72d1cda569e9c9564ad', size: 3_031_275,
    publisher: 'GitHub, Inc.', thumbprint: '0D436DED65496AF567A836DB58FFC920A8BB34B3'
});
const macosArm64Pin = Object.freeze({
    target: 'darwin-arm64', sdkVersion: '1.0.34', runtimeVersion: '1.0.112', pluginVersion: '0.1.102',
    url: 'https://github.com/github/computer-use-plugin/releases/download/v0.1.102/computer-use-v0.1.102-darwin-arm64.zip',
    sha256: 'ebdde6d8af9afb866fd351032c139376827260cd20f1669687f5a86f247b3e07', size: 5_704_359
});
const releasePins = Object.freeze({
    [windowsPin.target]: windowsPin,
    [macosArm64Pin.target]: macosArm64Pin
});
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const maxExpanded = 64 * 1024 * 1024;
const installedMessages = Object.freeze({
    [windowsPin.target]: 'Windows plugin installed and verified. The pinned tuple passed registration only and is not qualified for desktop use. Workbench does not activate it.',
    [macosArm64Pin.target]: 'macOS arm64 plugin archive and cache verified. Installation does not enable it.'
});

async function download(pin, fetch, signal) {
    signal = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
    const request = url => fetch(url, { signal, redirect: 'manual', credentials: 'omit' });
    let response = await request(pin.url);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const url = new URL(response.headers.get('location') ?? '', pin.url);
        if (url.origin !== 'https://release-assets.githubusercontent.com' || url.username || url.password) {
            throw new Error('GitHub Releases returned an unexpected download redirect.');
        }
        response = await request(url.href);
    }
    if (response.status !== 200 || !response.body) {
        await response.body?.cancel();
        throw new Error(`GitHub Releases download was unavailable (HTTP ${response.status}).`);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
        signal.throwIfAborted();
        size += chunk.length;
        if (size > pin.size) throw new Error('Plugin archive failed size verification.');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
}

const exec = promisify(execFile);
const signatureCommand = Buffer.from(`
$ErrorActionPreference = 'Stop'
$signature = Get-AuthenticodeSignature -LiteralPath $env:WORKBENCH_VERIFY_FILE
$signer = $signature.SignerCertificate
if ($null -eq $signer) { throw 'No signer certificate' }
@{ status = [string]$signature.Status; publisher = $signer.GetNameInfo('SimpleName', $false);
   thumbprint = $signer.Thumbprint } | ConvertTo-Json -Compress
`, 'utf16le').toString('base64');

async function authenticode(file, signal) {
    if (process.platform !== 'win32' || !process.env.SystemRoot) throw new Error('Windows verification unavailable.');
    const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const { stdout } = await exec(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', signatureCommand], {
        env: { ...process.env, WORKBENCH_VERIFY_FILE: file }, signal, windowsHide: true, timeout: 15_000
    });
    return JSON.parse(stdout);
}

function safeSegment(name) {
    return /^[a-z0-9._ -]+$/i.test(name) && !/[. ]$/.test(name) &&
        !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]) *(?:\.|$)/i.test(name);
}

async function inspectArchive(bytes, pin, signal) {
    if (bytes.length !== pin.size || digest(bytes) !== pin.sha256) {
        throw new Error('Plugin archive failed size or SHA-256 integrity verification.');
    }
    const zip = await yauzl.fromBufferPromise(bytes, { strictFileNames: true });
    const entries = new Map();
    const declared = new Set();
    let expanded = 0;
    function directory(name) {
        const key = name.toLowerCase();
        const existing = entries.get(key);
        if (existing && (existing.name !== name || existing.bytes)) throw new Error('Conflicting plugin archive paths.');
        if (existing) return;
        entries.set(key, { name, ...(pin.target === macosArm64Pin.target ? { mode: 0o755 } : {}) });
    }
    try {
        if (zip.entryCount > 128) throw new Error('Plugin archive contains too many entries.');
        for await (const entry of zip.eachEntry()) {
            signal?.throwIfAborted();
            const isDirectory = entry.fileName.endsWith('/');
            const pieces = entry.fileName.replace(/\/$/, '').split('/');
            const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
            const fileType = unixMode & 0xf000;
            const permissions = unixMode & 0o777;
            const macosModeIsSafe = (unixMode & 0o7000) === 0 &&
                (isDirectory ? permissions === 0o755 : permissions === 0o644 || permissions === 0o755);
            if (pieces.shift() !== pin.target || !pieces.every(safeSegment) || pieces.length > 12 ||
                (pin.target === macosArm64Pin.target
                    ? fileType !== (isDirectory ? 0x4000 : 0x8000) || !macosModeIsSafe
                    : fileType !== 0 && fileType !== (isDirectory ? 0x4000 : 0x8000)) ||
                (entry.externalFileAttributes & 0x400) ||
                (isDirectory && entry.uncompressedSize !== 0) || (!isDirectory && !pieces.length)) {
                throw new Error('Unsafe plugin archive entry.');
            }
            const name = pieces.join('/');
            const key = name.toLowerCase();
            if (declared.has(key)) throw new Error('Duplicate plugin archive entry.');
            declared.add(key);
            for (let i = 1; i < pieces.length; i++) directory(pieces.slice(0, i).join('/'));
            if (isDirectory) {
                if (name) {
                    directory(name);
                    if (pin.target === macosArm64Pin.target) entries.get(key).mode = permissions;
                }
            } else {
                if (entries.has(key)) throw new Error('Conflicting plugin archive paths.');
                expanded += entry.uncompressedSize;
                if (expanded > maxExpanded) throw new Error('Expanded plugin archive is too large.');
                const stream = await zip.openReadStreamPromise(entry);
                const chunks = [];
                for await (const chunk of stream) {
                    signal?.throwIfAborted();
                    chunks.push(chunk);
                }
                entries.set(key, {
                    name, bytes: Buffer.concat(chunks),
                    ...(pin.target === macosArm64Pin.target ? { mode: permissions } : {})
                });
            }
        }
    } finally {
        zip.close();
    }
    const executables = [...entries.values()].filter(entry => entry.bytes && /\.exe$/i.test(entry.name));
    if (pin.target === macosArm64Pin.target) {
        const expected = [
            'plugin.json',
            'mcp.json',
            'computer-use-mcp',
            'Copilot Computer Use.app/Contents/MacOS/Copilot Computer Use'
        ];
        if (!expected.every(name => entries.get(name.toLowerCase())?.bytes) ||
            expected.slice(2).some(name => entries.get(name.toLowerCase()).mode !== 0o755)) {
            throw new Error('Plugin archive does not contain the expected macOS app and executable files.');
        }
    } else if (executables.length !== 2) {
        throw new Error('Plugin archive does not contain both expected Windows executables.');
    }
    return { entries, executables };
}

async function regularDirectory(file, mode) {
    const stat = await lstat(file);
    if (!stat.isDirectory() || (mode !== undefined && (stat.mode & 0o777) !== mode)) {
        throw new Error('Plugin cache is not a regular Workbench directory.');
    }
}

async function regularFile(file, size, mode) {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== size ||
        (mode !== undefined && (stat.mode & 0o777) !== mode)) {
        throw new Error('Plugin cache contains an invalid file.');
    }
    const bytes = await readFile(file);
    if (bytes.length !== size) throw new Error('Plugin cache file size changed.');
    return bytes;
}

async function verifyTree(root, entries, relative = '') {
    await regularDirectory(root, relative ? entries.get(relative.toLowerCase())?.mode : undefined);
    for (const leaf of await readdir(root)) {
        const name = relative ? `${relative}/${leaf}` : leaf;
        const entry = entries.get(name.toLowerCase());
        if (entry?.name !== name) throw new Error('Plugin cache contains an unexpected entry.');
        entries.delete(name.toLowerCase());
        const file = path.join(root, leaf);
        if (!entry.bytes) await verifyTree(file, entries, name);
        else if (!(await regularFile(file, entry.bytes.length, entry.mode)).equals(entry.bytes)) {
            throw new Error('Plugin cache does not match the pinned archive.');
        }
    }
}

export function createComputerUseRelease({
    directory, target = `${process.platform}-${process.arch}`, sdkVersion, runtimeVersion,
    fetch = globalThis.fetch, signature = authenticode, fixturePin
}) {
    // Fixture metadata is accepted only with both in-process I/O adapters replaced.
    const authorizedPin = releasePins[target];
    const pin = authorizedPin && fixturePin && fetch !== globalThis.fetch && signature !== authenticode
        ? { ...authorizedPin, sha256: fixturePin.sha256, size: fixturePin.size } : authorizedPin;
    const unavailable = !pin ? 'No authorized desktop computer use download is configured for this target.'
        : !directory || sdkVersion !== pin.sdkVersion || runtimeVersion !== pin.runtimeVersion
            ? `The authorized ${target === macosArm64Pin.target ? 'macOS arm64' : 'Windows x64'} plugin requires the pinned SDK and bundled runtime.`
            : undefined;
    if (unavailable) return { state: async () => ({ state: 'unavailable', message: unavailable }) };
    const cache = path.join(directory, 'computer-use-releases');
    const installDir = path.join(cache, `${target}-sdk-${sdkVersion}-runtime-${runtimeVersion}-plugin-${pin.pluginVersion}-${pin.sha256}`);

    async function verifyInstall(root, signal) {
        await regularDirectory(root);
        const children = await readdir(root);
        if (children.length !== 2 || !children.includes('archive.zip') || !children.includes('plugin')) {
            throw new Error('Unexpected plugin cache contents.');
        }
        const archive = await regularFile(path.join(root, 'archive.zip'), pin.size);
        const { entries, executables } = await inspectArchive(archive, pin, signal);
        const plugin = path.join(root, 'plugin');
        await verifyTree(plugin, entries);
        if (entries.size) throw new Error('Plugin cache is incomplete.');
        for (const entry of pin.publisher ? executables : []) {
            signal?.throwIfAborted();
            let result;
            try { result = await signature(path.join(plugin, entry.name), signal); } catch { /* Fail closed. */ }
            signal?.throwIfAborted();
            if (result?.status !== 'Valid' || result.publisher !== pin.publisher || result.thumbprint !== pin.thumbprint) {
                throw new Error('Plugin executable failed expected Authenticode publisher verification.');
            }
        }
    }

    async function state(inspect) {
        try {
            await regularDirectory(directory);
            await regularDirectory(cache);
            await lstat(installDir);
        } catch (error) {
            return error.code === 'ENOENT'
                ? { state: 'available', message: `Download and verify the ${target === macosArm64Pin.target ? 'macOS arm64' : 'Windows x64'} desktop computer use plugin. Installation does not enable desktop access.` }
                : { state: 'unavailable', message: `Plugin cache could not be verified. ${error.message}` };
        }
        try {
            await verifyInstall(installDir);
        } catch (error) {
            return { state: 'unavailable', message: `Cached plugin could not be verified. ${error.message}` };
        }
        const installed = { state: 'installed', message: installedMessages[target] };
        return inspect ? { ...installed, experiment: await inspect(path.join(installDir, 'plugin'), pin.pluginVersion) } : installed;
    }

    async function install({ signal, progress }) {
        signal.throwIfAborted();
        progress('downloading');
        const bytes = await download(pin, fetch, signal);
        progress('verifying');
        const { entries } = await inspectArchive(bytes, pin, signal);
        signal.throwIfAborted();
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await regularDirectory(directory);
        await mkdir(cache, { recursive: true, mode: 0o700 });
        await regularDirectory(cache);
        const staged = path.join(cache, `${randomUUID()}.staging`);
        await mkdir(staged, { mode: 0o700 });
        try {
            progress('installing');
            await writeFile(path.join(staged, 'archive.zip'), bytes, { flag: 'wx', signal, mode: 0o600 });
            const plugin = path.join(staged, 'plugin');
            await mkdir(plugin, { mode: 0o700 });
            for (const { name, bytes } of entries.values()) {
                signal.throwIfAborted();
                const file = path.join(plugin, name);
                const mode = entries.get(name.toLowerCase()).mode;
                if (bytes) {
                    await writeFile(file, bytes, { flag: 'wx', signal, mode: mode ?? 0o600 });
                    if (mode !== undefined) await chmod(file, mode);
                } else {
                    await mkdir(file, { mode: mode ?? 0o700 });
                    if (mode !== undefined) await chmod(file, mode);
                }
            }
            progress('verifying');
            await verifyInstall(staged, signal);
            signal.throwIfAborted();
            renameSync(staged, installDir);
        } finally {
            await rm(staged, { recursive: true, force: true });
        }
    }

    async function withVerifiedPlugin(use) {
        await regularDirectory(directory);
        await regularDirectory(cache);
        await verifyInstall(installDir);
        return use(path.join(installDir, 'plugin'), pin.pluginVersion);
    }

    return { state, install, withVerifiedPlugin, offer: {
        title: `Desktop computer use plugin ${pin.pluginVersion} (${target === macosArm64Pin.target ? 'macOS arm64' : 'Windows x64'})`,
        reason: `Workbench will download and verify the pinned ${target === macosArm64Pin.target ? 'macOS arm64' : 'signed Windows x64'} plugin. This will not register or activate it.`,
        source: pin.url
    } };
}
