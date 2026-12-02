import { createHash, randomUUID, verify } from 'node:crypto';
import { renameSync } from 'node:fs';
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createComputerUseRelease } from './computer-use-release.mjs';

const targets = ['win32-x64', 'darwin-arm64'];
const fields = ['target', 'sdkVersion', 'runtimeVersion', 'pluginVersion'];
const maxFixtureBytes = 16_384;

export function createComputerUseAcquisition({
    target = `${process.platform}-${process.arch}`, sdkVersion, runtimeVersion, directory, pin, retrieve, release
} = {}) {
    if (release) return createComputerUseRelease(release);
    // The fixture source is supplied only through the in-process test seam.
    const unavailable = !targets.includes(target) ? 'Fixtures require Windows x64 or macOS arm64.'
        : !pin || !directory || typeof retrieve !== 'function' ? 'No authorized desktop computer use download source is configured.'
        : pin.target !== target || !sdkVersion || !runtimeVersion || pin.sdkVersion !== sdkVersion ||
          pin.runtimeVersion !== runtimeVersion || typeof pin.pluginVersion !== 'string' || !pin.pluginVersion
            ? 'The pinned fixture is incompatible with this platform or SDK/runtime.'
        : !/^[a-f0-9]{64}$/.test(pin.sha256) || pin.publisherKey?.asymmetricKeyType !== 'ed25519' || !Buffer.isBuffer(pin.signature)
            ? 'The fixture pin is missing integrity or publisher verification information.'
        : undefined;
    const cache = unavailable ? undefined : path.join(directory, 'computer-use-fixtures');
    const file = cache && path.join(cache, `${target}-${pin.sha256}.json`);

    function validate(bytes) {
        if (!Buffer.isBuffer(bytes) || bytes.length > maxFixtureBytes ||
            createHash('sha256').update(bytes).digest('hex') !== pin.sha256) {
            throw new Error('Fixture failed SHA-256 integrity verification.');
        }
        if (!verify(null, bytes, pin.publisherKey, pin.signature)) {
            throw new Error('Fixture failed expected publisher signature verification.');
        }
        let manifest;
        try {
            manifest = JSON.parse(bytes.toString('utf8'));
        } catch {
            throw new Error('Fixture manifest is invalid.');
        }
        if (manifest?.kind !== 'workbench-computer-use-fixture' || fields.some(key => manifest[key] !== pin[key])) {
            throw new Error('Fixture is incompatible with this platform or pinned SDK/runtime/plugin.');
        }
    }

    async function state() {
        if (unavailable) return { state: 'unavailable', message: unavailable };
        try {
            if (!(await lstat(cache)).isDirectory()) throw new Error('Fixture cache is not a Workbench directory.');
            const stat = await lstat(file);
            if (!stat.isFile() || stat.size > maxFixtureBytes) throw new Error('Cached fixture is not a valid fixture file.');
            validate(await readFile(file));
            return { state: 'installed', message: 'Fixture installed and verified. Desktop computer use is not activated; real plugin setup is unavailable.' };
        } catch (error) {
            return error.code === 'ENOENT' ? { state: 'available', message: 'Download and verify the desktop computer use fixture.' }
                : { state: 'available', message: `Cached fixture could not be verified. ${error.message}` };
        }
    }

    async function install({ signal, progress }) {
        signal.throwIfAborted();
        progress('downloading');
        const bytes = await retrieve({ signal });
        signal.throwIfAborted();
        if (!Buffer.isBuffer(bytes) || bytes.length > maxFixtureBytes) throw new Error('Fixture asset has an invalid size or format.');
        await mkdir(cache, { recursive: true });
        if (!(await lstat(cache)).isDirectory()) throw new Error('Fixture cache is not a Workbench directory.');
        const staged = path.join(cache, `${randomUUID()}.staging`);
        try {
            progress('installing');
            await writeFile(staged, bytes, { flag: 'wx', signal });
            progress('verifying');
            validate(await readFile(staged));
            signal.throwIfAborted();
            // Publish synchronously at the cancellation boundary: no abort can race the rename.
            renameSync(staged, file);
        } catch (error) {
            await rm(staged, { force: true });
            throw error;
        }
    }

    return { state, install, fixtureDirectory: cache && path.resolve(cache), offer: {
        title: 'Desktop computer use fixture',
        reason: 'Workbench will verify and store a synthetic fixture. This will not activate desktop computer use.',
        source: 'Controlled Workbench fixture'
    } };
}
