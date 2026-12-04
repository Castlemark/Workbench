import manifest from '../package.json' with { type: 'json' };
import templates from './release-artifact-templates.json' with { type: 'json' };

const targets = {
    'win32-x64': [
        ['win', 'x64', 'exe', templates.installer],
        ['win', 'x64', 'zip', templates.package]
    ],
    'darwin-arm64': [['mac', 'arm64', 'dmg', templates.package]],
    'linux-x64': [['linux', 'x86_64', 'AppImage', templates.package]]
};

function names(version, entries) {
    return entries.map(([os, arch, ext, template]) => {
        const values = { productName: manifest.productName, version, os, arch, ext };
        return template.replace(/\$\{(\w+)\}/g, (_, key) => {
            if (!Object.hasOwn(values, key)) throw new Error(`Unknown release artifact variable: ${key}`);
            return values[key];
        });
    });
}

export function desktopAssetNames(version, target) {
    const entries = target === undefined ? Object.values(targets).flat() : Object.hasOwn(targets, target) ? targets[target] : [];
    return names(version, entries);
}
