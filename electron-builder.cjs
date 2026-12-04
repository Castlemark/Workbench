const artifacts = require('./src/release-artifact-templates.json');

module.exports = {
    appId: 'com.castlemark.workbench',
    artifactName: artifacts.package,
    asar: false,
    icon: 'assets/workbench-icon.png',
    files: ['src/**/*', 'assets/**/*', 'LICENSE'],
    win: { target: ['zip', 'nsis'] },
    nsis: { artifactName: artifacts.installer },
    mac: {
        icon: 'assets/workbench-icon-mac.png',
        target: [{ target: 'dmg', arch: ['arm64'] }],
        identity: '-',
        hardenedRuntime: false
    },
    linux: { target: 'AppImage', category: 'Development' }
};
