import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { releaseUrl } from './fixtures/computer-use-release.mjs';

export async function checkUpdateNotifications(contents, { until, releaseNotifications, window, live, openedReleases }) {
    const execute = source => contents.executeJavaScript(source);
    const setReducedMotion = value => contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value }]
    });
    const animation = `getComputedStyle(document.querySelector('#update-dialog form')).animationName`;
    await execute(`document.querySelector('#settings-button').click()`);
    await until(`document.querySelector('#settings-update-action').checkVisibility()`);
    await execute(`document.querySelector('#settings-update-action').click()`);
    await until(`document.querySelector('#settings-update-status').textContent === "You're up to date."`);
    assert.ok(await execute(`!document.querySelector('#update-dialog').open`));
    await setReducedMotion('no-preference');
    await releaseNotifications.launch();
    await until(`document.querySelector('#update-dialog').open`);
    assert.equal(await execute(animation), 'surface-reveal', 'The launch notification uses the shared reveal with full motion');
    await setReducedMotion('reduce');
    await until(`${animation} === 'none'`);
    assert.ok(await execute(`document.querySelector('#update-dialog').open`));
    await execute(`document.querySelector('#update-dialog button[autofocus]').click()`);
    await until(`!document.querySelector('#update-dialog').open`);
    for (let attempt = 0; releaseNotifications.state().prompt && attempt < 50; attempt++) await delay(20);
    assert.equal(releaseNotifications.state().prompt, false);
    assert.ok(await execute(`document.querySelector('#settings-button').hasAttribute('data-update-available')`));
    assert.equal(await execute(`getComputedStyle(document.querySelector('#settings-update-icon')).display`), 'block');
    await window.loadURL(live.url);
    await until(`document.querySelector('#settings-update-action').textContent === 'Open release'`);
    assert.equal(await execute(`document.querySelector('#update-dialog').open`), false);
    await execute(`document.querySelector('#settings-button').click(); document.querySelector('#settings-update-action').click()`);
    await until(`document.querySelector('#settings-menu').matches(':popover-open')`);
    for (let attempt = 0; !openedReleases.length && attempt < 50; attempt++) await delay(20);
    assert.deepEqual(openedReleases, ['https://github.com/Castlemark/Workbench/releases/tag/v1.1.0']);
}

export async function checkComputerUseDownload(contents, { until, acquisition }) {
    const execute = source => contents.executeJavaScript(source);
    const button = `document.querySelector('#settings-computer-use-download')`;
    const status = `document.querySelector('#settings-computer-use-status')`;
    const card = `document.querySelector('#settings-computer-use-consent')`;
    const answer = label => execute(`[...${card}.querySelectorAll('button')].find(button => button.textContent === '${label}').click()`);
    await until(`document.querySelector('.workflow-graph .step.current')`);
    await execute(`document.querySelector('#settings-button').click()`);
    await until(`${button}?.checkVisibility() && !${button}.disabled`);
    assert.equal(acquisition.retrievals, 0);
    await execute(`${button}.click()`);
    await until(`${card}.textContent.includes('Controlled Workbench fixture')`);
    assert.equal(acquisition.retrievals, 0);
    await answer('Decline');
    await until(`${status}.textContent.includes('declined') && ${button}.checkVisibility()`);
    assert.equal(acquisition.retrievals, 0);
    await execute(`${button}.click()`);
    await until(`${card}.textContent.includes('Controlled Workbench fixture')`);
    await answer('Download');
    await until(`${card}.textContent.includes('Downloading')`);
    await answer('Cancel');
    await until(`${status}.textContent.includes('cancelled') && ${button}.checkVisibility()`);
    await execute(`${button}.click()`);
    await until(`${card}.textContent.includes('Controlled Workbench fixture')`);
    await answer('Download');
    await until(`${status}.textContent.includes('Download failed') && ${button}.checkVisibility()`);
    await execute(`${button}.click()`);
    await until(`${card}.textContent.includes('Controlled Workbench fixture')`);
    await answer('Download');
    await until(`${status}.textContent.includes('installed and verified') && !${button}.checkVisibility()`);
    assert.match(await execute(`${status}.textContent`), /not activated/);
    const optIn = `document.querySelector('#settings-computer-use-toggle')`;
    const limitations = `document.querySelector('#settings-computer-use-limitations')`;
    assert.match(await execute(`${limitations}.textContent`), /chat approval is not an application grant/i);
    assert.match(await execute(`${limitations}.textContent`), /does not confirm.*helper.*stopped/i);
    assert.equal(await execute(`${optIn}.disabled`), true);
    assert.match(await execute(`${status}.textContent`), /could not determine/i);
    acquisition.policy = 'allowed';
    await execute(`document.querySelector('#settings-button').click()`);
    await until(`!document.querySelector('#settings-menu').matches(':popover-open')`);
    await execute(`document.querySelector('#settings-button').click()`);
    await until(`${optIn}.checkVisibility() && !${optIn}.disabled && !${optIn}.checked`);
    await execute(`${optIn}.click()`);
    await until(`${optIn}.checked && !${optIn}.disabled`);
    await execute(`${optIn}.click()`);
    await until(`!${optIn}.checked && !${optIn}.disabled`);
    assert.equal(acquisition.retrievals, 3);
}

export async function checkComputerUseRelease(contents, { until, acquisition }) {
    const execute = source => contents.executeJavaScript(source);
    const button = `document.querySelector('#settings-computer-use-download')`;
    const card = `document.querySelector('#settings-computer-use-consent')`;
    await until(`document.querySelector('.workflow-graph .step.current')`);
    await execute(`document.querySelector('#settings-button').click()`);
    await until(`${button}?.checkVisibility() && !${button}.disabled`);
    await execute(`${button}.click()`);
    await until(`${card}.textContent.includes(${JSON.stringify(releaseUrl)})`);
    assert.equal(acquisition.retrievals, 0);
    await execute(`[...${card}.querySelectorAll('button')].find(button => button.textContent === 'Download').click()`);
    const toggle = `document.querySelector('#settings-computer-use-toggle')`;
    await until(`${toggle}.checkVisibility() && !${toggle}.disabled && !${toggle}.checked`);
    assert.equal(await execute(`${button}.checkVisibility()`), false);
    assert.match(await execute(`document.querySelector('#settings-computer-use-limitations').textContent`), /other Copilot sessions/);
    await execute(`${toggle}.click()`);
    await until(`!${toggle}.disabled && ${toggle}.checked`);
    await execute(`${toggle}.click()`);
    await until(`!${toggle}.disabled && !${toggle}.checked`);
    assert.equal(acquisition.retrievals, 1);
}
