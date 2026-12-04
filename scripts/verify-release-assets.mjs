import { copyFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { desktopAssetNames } from '../src/release-assets.mjs';

const [version, source, target, destination] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version) || !source) throw new Error('Provide a release version and asset directory.');
const names = desktopAssetNames(version, target);
if (!names.length) throw new Error(`Unsupported desktop packaging target: ${target}`);
for (const name of names) {
    const file = path.join(source, name);
    const asset = await stat(file);
    if (!asset.isFile() || !asset.size) throw new Error(`Invalid release artifact: ${file}`);
}
if (destination) {
    await mkdir(destination, { recursive: true });
    for (const name of names) await copyFile(path.join(source, name), path.join(destination, name));
}
