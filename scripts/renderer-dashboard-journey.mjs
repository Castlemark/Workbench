import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { workflowCatalog } from '../src/workflows.mjs';
import manifest from '../package.json' with { type: 'json' };
import { arrowEndLengths, assertWorkflowLabelsClear, inputControls, resolveCssColor, sampleMotion } from './renderer-journey-helpers.mjs';

export async function checkHeaderSettings(contents, inProject, { until, dashboardFixture }) {
    const originalZoom = contents.getZoomFactor();
    const popupGaps = await contents.executeJavaScript(`(() => {
        const header = document.querySelector('body > header').getBoundingClientRect();
        const gear = document.querySelector('#settings-button').getBoundingClientRect();
        return ['#project-button', '#settings-button'].map(selector => {
            const button = document.querySelector(selector);
            button.click();
            const popup = document.getElementById(button.getAttribute('popovertarget')).getBoundingClientRect();
            button.click();
            return [Math.round(popup.top - header.bottom) + 0, Math.round(popup.right - gear.right) + 0];
        });
    })()`);
    assert.deepEqual(popupGaps, [[8, 0], [8, 0]], 'Both popovers align to the same header edges');
    await contents.executeJavaScript(`(() => {
        const button = document.querySelector('#settings-button');
        button.focus();
        button.click();
    })()`);
    await until(`document.querySelector('#settings-menu:popover-open')
        && document.querySelector('#settings-version').textContent === ${JSON.stringify(manifest.version)}`);
    assert.deepEqual(await contents.executeJavaScript(`[
        document.querySelector('#settings-zoom').hidden,
        document.querySelectorAll('#setup-panel').length
    ]`), [false, 1]);
    const adapter = "document.querySelector('#settings-javascript-typescript')";
    const dotnet = "document.querySelector('#settings-dotnet')";
    await until(`${adapter} && !${adapter}.disabled`);
    assert.equal(await contents.executeJavaScript(`${adapter}.checked`), false);
    assert.equal(await contents.executeJavaScript(`${dotnet}?.checked`), false);
    assert.ok(await contents.executeJavaScript(`(() => {
        const group = document.querySelector('.settings-language');
        const rows = [...group.querySelectorAll('label')];
        const tracks = rows.map(row => row.lastElementChild.getBoundingClientRect());
        return group.querySelector('h3').textContent === 'Language analysis'
            && tracks[0].right === tracks[1].right && rows.every((row, index) => {
                const text = row.firstElementChild.getBoundingClientRect();
                return text.right < tracks[index].left && text.top < tracks[index].bottom && text.bottom > tracks[index].top;
            });
    })()`), 'Language switches sit beside their labels and align at the trailing edge');
    await contents.executeJavaScript(`${dotnet}.focus()`);
    for (const type of ['keyDown', 'keyUp']) {
        await contents.debugger.sendCommand('Input.dispatchKeyEvent', {
            type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32
        });
    }
    await until(`!${dotnet}.disabled && ${dotnet}.checked && !${adapter}.checked`);
    for (const enabled of [true, false]) {
        await contents.executeJavaScript(`${adapter}.labels[0].firstElementChild.click()`);
        await until(`!${adapter}.disabled && ${adapter}.checked === ${enabled}`);
        await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
        await until(`!document.querySelector('#settings-menu').matches(':popover-open')`);
        await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
        await until(`document.querySelector('#settings-menu:popover-open') && !${adapter}.disabled`);
        assert.equal(await contents.executeJavaScript(`${adapter}.checked`), enabled);
        assert.equal(await contents.executeJavaScript(`${dotnet}.checked`), true);
    }
    await contents.executeJavaScript(`${dotnet}.click()`);
    await until(`!${dotnet}.disabled && !${dotnet}.checked && !${adapter}.checked`);
    const save = dashboardFixture.adapterSaveGate = Promise.withResolvers();
    const reload = dashboardFixture.adapterReloadGate = { skip: 1, started: Promise.withResolvers(), release: Promise.withResolvers() };
    try {
        await contents.executeJavaScript(`${dotnet}.click(); document.querySelector('#settings-button').click()`);
        await until(`!document.querySelector('#settings-menu').matches(':popover-open')`);
        await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
        await until(`document.querySelector('#settings-status').textContent.startsWith('Loading settings')`);
        save.resolve();
        await reload.started.promise;
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
        });
        assert.deepEqual(await contents.executeJavaScript(`(() => {
            const panel = document.querySelector('#settings-menu');
            const overlay = document.querySelector('#settings-loading-overlay');
            const style = getComputedStyle(overlay);
            const panelStyle = getComputedStyle(panel);
            return {
                busy: panel.getAttribute('aria-busy'),
                hidden: overlay.hidden,
                position: style.position,
                pointerEvents: style.pointerEvents,
                stripes: panelStyle.backgroundImage.includes('repeating-linear-gradient'),
                animation: panelStyle.animationName
            };
        })()`), {
            busy: 'true', hidden: false, position: 'absolute', pointerEvents: 'auto',
            stripes: true, animation: 'none'
        },
        'Settings shows a static, interaction-blocking striped overlay even when motion is enabled');
        assert.ok(await contents.executeJavaScript(`${dotnet}.disabled && ${adapter}.disabled`),
            'Reopening during a save keeps both switches disabled until the queued load finishes');
        await contents.executeJavaScript(`(() => {
            const panel = document.querySelector('#settings-menu');
            panel.addEventListener('animationend', function finished(event) {
                if (event.target !== panel || event.animationName !== 'accent-wipe') return;
                panel.dataset.wipeFinished = 'true';
                panel.removeEventListener('animationend', finished);
            });
        })()`);
        reload.release.resolve();
        await until(`document.querySelector('#settings-menu').dataset.wipeFinished === 'true'`);
    } finally {
        save.resolve();
        reload.release.resolve();
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
        });
    }
    await until(`!${dotnet}.disabled && ${dotnet}.checked && !${adapter}.checked`);
    await until(`!document.querySelector('#settings-menu').hasAttribute('aria-busy')
        && document.querySelector('#settings-loading-overlay').hidden
        && getComputedStyle(document.querySelector('#settings-menu')).backgroundImage === 'none'`);
    dashboardFixture.rejectAdapterSave = true;
    await contents.executeJavaScript(`${dotnet}.click()`);
    await until(`!${dotnet}.disabled && ${dotnet}.checked &&
        document.querySelector('#settings-language-status').textContent.includes('Fixture settings save rejected')`);
    await contents.executeJavaScript(`${dotnet}.click()`);
    await until(`!${dotnet}.disabled && !${dotnet}.checked`);
    await until(`document.querySelector('#settings-setup #setup-panel #welcome-copilot-status')?.textContent === 'Copilot signed in'
        && document.querySelector('#welcome-skills-status').textContent === 'Matt Pocock skills ready'`);
    assert.ok(await contents.executeJavaScript(`Boolean(document.querySelector(
        '#settings-setup > #setup-panel ~ section #settings-computer-use-heading'
    )?.checkVisibility())`), 'Settings lists computer use after the setup panel');
    if (inProject) assert.ok(await contents.executeJavaScript(`document.querySelector('#dashboard')
        && document.querySelector('#settings-menu:popover-open')`), 'The settings menu opens over the dashboard');
    assert.ok(await contents.executeJavaScript(`['in', 'out'].every(direction => {
        const button = document.querySelector('#settings-zoom [data-zoom="' + direction + '"]');
        const stroke = getComputedStyle(button.querySelector('.symbol-icon'), '::before');
        return stroke.visibility === 'visible' && Math.abs(parseFloat(stroke.width) - 12) < 0.05
            && Math.abs(parseFloat(stroke.left) - button.clientWidth / 2) < 1
            && Math.abs(parseFloat(stroke.top) - button.clientHeight / 2) < 1;
    })`), 'Zoom buttons center their 12px strokes');
    await contents.executeJavaScript(`document.querySelector('#settings-zoom [data-zoom="in"]').click()`);
    await until(`document.querySelector('#settings-zoom-value').value === '130%'`);
    assert.ok(Math.abs(contents.getZoomFactor() - 1.3) < 0.001);
    await contents.executeJavaScript(`document.querySelector('#settings-zoom [data-zoom="reset"]').click()`);
    await until(`document.querySelector('#settings-zoom-value').value === '100%'`);
    contents.setZoomFactor(originalZoom);
    await contents.executeJavaScript(`document.querySelector('#settings-button').click()`);
    await until(`!document.querySelector('#settings-menu').matches(':popover-open')`);
    if (!inProject) await until(`document.querySelector('.welcome-grid > #setup-panel')`);
}

export async function checkDashboardFit(contents) {
    assert.ok(await contents.executeJavaScript(`(() => {
        const body = document.body.getBoundingClientRect();
        return ['body > header', '#dashboard'].every(selector => {
            const rect = document.querySelector(selector).getBoundingClientRect();
            return Math.abs(rect.left - body.left) < 1 && Math.abs(rect.right - body.right) < 1;
        });
    })()`), 'The header and dashboard fill the viewport width');
    const { narrow, area, queue } = await contents.executeJavaScript(`(() => {
        const padding = selector => getComputedStyle(document.querySelector(selector)).padding;
        return { narrow: matchMedia('(max-width: 700px)').matches, area: padding('#active'), queue: padding('.workspace > aside') };
    })()`);
    assert.equal(area, narrow ? '10px' : '15px', 'Work area uses half its previous inset on every side');
    assert.equal(queue, '8px 12px 12px', 'Work queue keeps half its previous top and side insets');
    const shortPanel = await contents.insertCSS('#dashboard > .workspace > * { display: none; }');
    try {
        const layout = await contents.executeJavaScript(`(() => {
            const rect = selector => document.querySelector(selector).getBoundingClientRect();
            const logo = rect('.brand');
            const picker = rect('#project-button');
            return {
                logoTopOffset: Math.round(logo.top - picker.top),
                logoBottomOffset: Math.round(logo.bottom - picker.bottom),
                bottomGap: Math.round(innerHeight - rect('#dashboard > .workspace').bottom)
            };
        })()`);
        assert.ok((layout.logoTopOffset === 0 && layout.logoBottomOffset === 0)
            || (layout.logoTopOffset < 0 && layout.logoBottomOffset < 0),
        'The logo aligns with the project picker or precedes it when the header wraps');
        assert.ok(Math.abs(layout.bottomGap - 12) <= 1,
            `The work panel fills the viewport with a 12px inset (measured ${layout.bottomGap}px)`);
    } finally {
        await contents.removeInsertedCSS(shortPanel);
    }
}

export async function checkWorkflowPicker(contents, { until, dashboardFixture }) {
    const originalWidth = await contents.executeJavaScript('innerWidth');
    const callsBefore = dashboardFixture.createWorkCalls;
    assert.ok(await contents.executeJavaScript(`(() => {
        const title = document.querySelector('.home-link');
        const button = document.querySelector('#workflow-button');
        const project = document.querySelector('#project-picker');
        return button.checkVisibility() && !button.disabled && button.textContent.includes('Pick your path')
            && Boolean(title.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING)
            && Boolean(button.compareDocumentPosition(project) & Node.DOCUMENT_POSITION_FOLLOWING)
            && !document.querySelector('#dashboard .workflow-card');
    })()`), 'The workflow picker precedes the project picker and replaces the dashboard catalog');
    const key = async (key, code, windowsVirtualKeyCode) => {
        for (const type of ['keyDown', 'keyUp']) {
            await contents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode });
        }
    };
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: 1000, height: 500, deviceScaleFactor: 0, mobile: false
    });
    await contents.executeJavaScript(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
    await contents.executeJavaScript(`document.querySelector('#workflow-button').focus()`);
    await key(' ', 'Space', 32);
    await until(`document.querySelector('#workflow-menu').matches(':popover-open')`);
    const pickerPosition = await contents.executeJavaScript(`(() => {
        const button = document.querySelector('#workflow-button').getBoundingClientRect();
        const menu = document.querySelector('#workflow-menu').getBoundingClientRect();
        return { buttonLeft: button.left, buttonBottom: button.bottom, menuLeft: menu.left, menuTop: menu.top };
    })()`);
    assert.ok(Math.abs(pickerPosition.menuLeft - pickerPosition.buttonLeft) <= 1
        && pickerPosition.menuTop >= pickerPosition.buttonBottom,
    `The workflow panel opens below and aligned with its trigger: ${JSON.stringify(pickerPosition)}`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const menu = document.querySelector('#workflow-menu');
        const cards = [...menu.querySelectorAll('.workflow-card')];
        const cardRects = cards.map(card => card.getBoundingClientRect());
        return { open: menu.matches(':popover-open'),
            reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
            twoColumns: cardRects.length > 1 && Math.abs(cardRects[0].top - cardRects[1].top) < 1
                && cardRects[0].left !== cardRects[1].left,
            titles: cards.map(card => card.querySelector('h3').textContent),
            descriptions: cards.map(card => card.querySelector('p').textContent) };
    })()`), { open: true, reducedMotion: true, twoColumns: true,
        titles: workflowCatalog.map(flow => flow.title),
        descriptions: workflowCatalog.map(flow => flow.description) },
    'Keyboard opens the full two-column catalog when reduced motion is requested');
    const { root } = await contents.debugger.sendCommand('DOM.getDocument');
    const { nodeId } = await contents.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#workflow-button' });
    const { nodes } = await contents.debugger.sendCommand('Accessibility.getPartialAXTree', { nodeId });
    assert.ok(nodes[0].properties.some(property => property.name === 'expanded' && property.value.value === true),
        'The open state is exposed to assistive technology');
    await key('Tab', 'Tab', 9);
    await until(`document.activeElement === document.querySelector('#workflow-menu .workflow-card')`);
    assert.ok(await contents.executeJavaScript(`document.activeElement === document.querySelector('#workflow-menu .workflow-card')`),
        'Tab reaches the first workflow from the trigger');
    await until(`!document.querySelector('#workflow-preview').hidden`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const card = document.querySelector('#workflow-menu .workflow-card');
        const preview = document.querySelector('#workflow-preview');
        return {
            inPopover: preview.parentElement === document.querySelector('#workflow-menu'),
            description: card.getAttribute('aria-describedby'),
            title: preview.getAttribute('aria-label'),
            steps: [...preview.querySelectorAll('.step strong')].map(node => node.textContent),
            disabled: [...preview.querySelectorAll('.step')].every(node => node.disabled),
            fittedWidth: Math.abs(preview.getBoundingClientRect().width - Math.min(
                preview.querySelector('.workflow-graph').getBoundingClientRect().width + 32, innerWidth - 16)) <= 1,
            visible: !preview.hidden
        };
    })()`), { inPopover: true, description: 'workflow-preview',
        title: `${workflowCatalog[0].title} workflow preview`,
        steps: workflowCatalog[0].steps.map(step => step.title), disabled: true, fittedWidth: true, visible: true },
    'Focusing a guided workflow shows its read-only graph in the picker top layer');
    await key('Escape', 'Escape', 27);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#workflow-preview').hidden
        && document.querySelector('#workflow-menu').matches(':popover-open')
        && !document.activeElement.hasAttribute('aria-describedby')`),
    'Escape dismisses the graph preview without closing the picker');
    await key('Escape', 'Escape', 27);
    await until(`!document.querySelector('#workflow-menu').matches(':popover-open')
        && document.activeElement === document.querySelector('#workflow-button')`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#workflow-menu').matches(':popover-open')
        && document.activeElement === document.querySelector('#workflow-button')
        && !document.querySelector('#new-work-dialog').open`),
    'Escape dismisses the picker and returns focus without starting work');
    await contents.executeJavaScript(`document.querySelector('#workflow-button').click()`);
    const hoverPoint = await contents.executeJavaScript(`(() => {
        const rect = document.querySelector('#workflow-menu .workflow-card:nth-child(2)').getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...hoverPoint });
    await until(`!document.querySelector('#workflow-preview').hidden`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const preview = document.querySelector('#workflow-preview');
        const rect = preview.getBoundingClientRect();
        return preview.getAttribute('aria-label') === ${JSON.stringify(`${workflowCatalog[1].title} workflow preview`)}
            && rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
    })()`), 'Hovering another workflow shows its graph within the viewport');
    // A pointer left over a card re-anchors the preview whenever the card is uncovered.
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
    for (const id of ['optimization', 'simplification']) {
        const title = workflowCatalog.find(flow => flow.id === id).title;
        await contents.executeJavaScript(`[...document.querySelectorAll('#workflow-menu .workflow-card')]
            .find(card => card.querySelector('h3').textContent === ${JSON.stringify(title)}).focus()`);
        await until(`!document.querySelector('#workflow-preview').hidden &&
            document.querySelector('#workflow-preview').getAttribute('aria-label') === ${JSON.stringify(`${title} workflow preview`)}`);
        assert.ok(await contents.executeJavaScript(`(() => {
            const preview = document.querySelector('#workflow-preview');
            return getComputedStyle(preview).backgroundColor === (() => {
                    const probe = document.createElement('span');
                    probe.style.color = 'var(--work-surface)';
                    preview.append(probe);
                    const result = getComputedStyle(probe).color;
                    probe.remove();
                    return result;
                })();
        })()`), `${id} preview uses the normal surface rather than its bright accent`);
    }
    await inputControls(contents).clickAt(2, 2);
    await until(`!document.querySelector('#workflow-menu').matches(':popover-open')`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#workflow-preview').hidden
        && !document.querySelector('#new-work-dialog').open`),
        'Clicking outside dismisses the picker without starting work');
    await contents.executeJavaScript(`document.querySelector('#workflow-button').click(); document.querySelector('#workflow-button').click()`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#workflow-menu').matches(':popover-open')`),
        'The trigger also closes the picker');
    await contents.executeJavaScript(`document.querySelector('#workflow-button').click();
        document.querySelector('#workflow-menu .workflow-card:last-child').focus()`);
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.ok(await contents.executeJavaScript(`document.querySelector('#workflow-preview').hidden`),
        'Freestyle has no graph preview');
    await contents.executeJavaScript(`[...document.querySelectorAll('#workflow-menu .workflow-card')]
        .find(card => card.querySelector('h3').textContent === 'Find a way').click()`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#workflow-menu').matches(':popover-open')
        && document.querySelector('#new-work-dialog').open
        && document.querySelector('#workflow').value === 'wayfinder'
        && document.querySelector('#title').type === 'text'
        && document.querySelector('#context').tagName === 'TEXTAREA'
        && document.activeElement === document.querySelector('#title')`),
    'Selecting Wayfinder opens the shared goal-and-context creation form');
    await contents.executeJavaScript(`document.querySelector('#new-work-close').click()`);
    assert.equal(dashboardFixture.createWorkCalls, callsBefore, 'Selecting and cancelling Wayfinder does not create work');
    await contents.executeJavaScript(`document.querySelector('#workflow-button').click()`);
    await until(`document.querySelector('#workflow-menu').matches(':popover-open')`);
    await contents.executeJavaScript(`document.querySelector('#workflow-menu .workflow-card:last-child').focus()`);
    await new Promise(resolve => setTimeout(resolve, 450));
    await contents.executeJavaScript(`
        document.querySelector('#workflow-menu .workflow-card:last-child').click()`);
    assert.ok(await contents.executeJavaScript(`!document.querySelector('#workflow-menu').matches(':popover-open')
        && document.querySelector('#new-work-dialog').open && document.querySelector('#workflow').value === 'freestyle'
        && document.activeElement === document.querySelector('#title')`),
    'Selecting Freestyle opens the existing creation dialog with the selected workflow and title focused');
    await contents.executeJavaScript(`document.querySelector('#new-work-close').click()`);
    assert.equal(dashboardFixture.createWorkCalls, callsBefore, 'Browsing and cancelling do not create work');
    await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: 380, height: 400, deviceScaleFactor: 0, mobile: false
    });
    const triggerCenter = await contents.executeJavaScript(`(() => {
        const { left, top, width, height } = document.querySelector('#workflow-button').getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
    })()`);
    await inputControls(contents).clickAt(triggerCenter.x, triggerCenter.y);
    await until(`document.querySelector('#workflow-menu').matches(':popover-open')`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const menu = document.querySelector('#workflow-menu');
        const scroll = menu.querySelector('.scroll-popover-body');
        const cards = [...menu.querySelectorAll('.workflow-card')];
        const cardRects = cards.map(card => card.getBoundingClientRect());
        const rect = menu.getBoundingClientRect();
        const button = document.querySelector('#workflow-button').getBoundingClientRect();
        return menu.matches(':popover-open') && rect.left >= 0 && rect.right <= innerWidth
            && rect.top >= 0 && rect.bottom <= innerHeight && scroll.scrollHeight > scroll.clientHeight
            && rect.top >= button.bottom && rect.left < button.right && rect.right > button.left
            && scroll.scrollWidth <= scroll.clientWidth
            && cardRects.length > 1 && cardRects[1].top > cardRects[0].top
            && Math.abs(cardRects[0].left - cardRects[1].left) < 1;
    })()`), 'The narrow picker stays below its trigger within the viewport and scrolls a single column');
    await contents.executeJavaScript(`document.querySelector('#workflow-menu .workflow-card').focus()`);
    await until(`!document.querySelector('#workflow-preview').hidden`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const preview = document.querySelector('#workflow-preview');
        const rect = preview.getBoundingClientRect();
        const graph = preview.querySelector('.graph-viewport');
        return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight
            && graph.scrollWidth > graph.clientWidth && getComputedStyle(graph).overflowX === 'auto';
    })()`), 'The narrow preview stays visible and allows horizontal graph scrolling');
    await key('Escape', 'Escape', 27);
    await contents.executeJavaScript(`document.querySelector('#workflow-menu .scroll-popover-body').scrollTop = 10000`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#workflow-menu .scroll-popover-body').scrollTop > 0`),
        'The last choices are reachable by scrolling');
    await key('Escape', 'Escape', 27);
    await until(`!document.querySelector('#workflow-menu').matches(':popover-open')`);
    await contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    await until(`innerWidth === ${originalWidth}`);
}

export async function checkWorkflowQueueLayout(contents) {
    const measure = (openCount = Infinity, completedCount = Infinity) => contents.executeJavaScript(`(() => {
        const open = document.querySelector('#open-work');
        const completed = document.querySelector('#completed-work');
        const queue = open.closest('aside');
        for (const [section, count] of [[open, ${openCount}], [completed, ${completedCount}]]) {
            [...section.querySelectorAll('.item')].forEach((item, index) => {
                item.style.display = index < count ? '' : 'none';
            });
        }
        const bounds = section => section.getBoundingClientRect();
        const overflows = section => {
            const list = section.querySelector('.item-list');
            return list.scrollHeight > list.clientHeight;
        };
        return {
            openHeight: bounds(open.parentElement).height,
            completedHeight: bounds(completed).height,
            completedInset: bounds(queue).bottom - bounds(completed).bottom,
            sectionGap: bounds(completed).top - bounds(open.parentElement).bottom,
            queueOverflows: queue.scrollHeight > queue.clientHeight,
            scrolling: [overflows(open), overflows(completed)]
        };
    })()`);
    try {
        const oneOpen = await measure(1, 24);
        const shortOpen = await measure(2, 24);
        assert.deepEqual(shortOpen.scrolling, [false, true], 'Two open workflows fit while completed workflows scroll');
        assert.ok(shortOpen.openHeight > oneOpen.openHeight && shortOpen.completedHeight < oneOpen.completedHeight,
            'Open workflows claim more space before scrolling');
        const bothLong = await measure(24, 24);
        assert.deepEqual(bothLong.scrolling, [true, true], 'Both long lists scroll independently');
        assert.ok(Math.abs(bothLong.openHeight - bothLong.completedHeight) <= 1, 'Long lists split the available height evenly');
        const bothShort = await measure(2, 1);
        assert.deepEqual(bothShort.scrolling, [false, false], 'Neither short list scrolls');
        assert.ok(bothShort.sectionGap > bothLong.sectionGap, 'Short lists leave spare room between sections');
        for (const layout of [shortOpen, bothLong, bothShort]) {
            assert.equal(layout.queueOverflows, false, 'The Work queue itself does not scroll');
            assert.ok(Math.abs(layout.completedInset - 12) <= 1, 'Completed workflows stay anchored to the bottom padding');
        }
    } finally {
        await measure();
    }
}

async function checkWorkflowListScrollbar(contents, until) {
    const shortQueue = await contents.insertCSS('.item-list { min-height: 0; max-height: 70px; }');
    try {
        assert.deepEqual(await contents.executeJavaScript(`Array.from(
            document.querySelectorAll('.workspace > aside .item-list'), list => {
                const queue = list.closest('aside').getBoundingClientRect();
                const card = list.querySelector('.item').getBoundingClientRect();
                const border = parseFloat(getComputedStyle(list.closest('aside')).borderRightWidth);
                return [list.scrollHeight > list.clientHeight,
                    Math.round(card.left - queue.left), Math.round(queue.right - border - card.right)];
            })`), [[true, 12, 12], [true, 12, 12]], 'Both workflow lists keep equal card insets when scrolling');
        assert.ok(await contents.executeJavaScript(`Array.from(document.querySelectorAll('.workspace > aside .item-list'), list => {
            const track = getComputedStyle(list, '::-webkit-scrollbar-track').backgroundColor;
            return track !== 'rgba(0, 0, 0, 0)' && track !== 'transparent'
                && parseFloat(getComputedStyle(list, '::-webkit-scrollbar-track').borderTopLeftRadius) > 0
                && getComputedStyle(list, '::-webkit-scrollbar-corner').backgroundColor === track;
        })`), 'Scrollbar tracks and corners have a visible background');
        await contents.executeJavaScript(`(() => {
            const list = document.querySelector('#open-work .item-list');
            list.scrollTop = list.scrollHeight;
        })()`);
        await until(`(() => {
            const list = document.querySelector('#open-work .item-list');
            return list.scrollTop > 0 && list.hasAttribute('data-scrolling')
                && getComputedStyle(list, '::-webkit-scrollbar-thumb').backgroundColor !== 'rgba(0, 0, 0, 0)';
        })()`);
        await until(`(() => {
            const list = document.querySelector('#open-work .item-list');
            const context = document.createElement('canvas').getContext('2d');
            context.fillStyle = getComputedStyle(list, '::-webkit-scrollbar-thumb').backgroundColor;
            context.fillRect(0, 0, 1, 1);
            return !list.hasAttribute('data-scrolling')
                && Math.abs(context.getImageData(0, 0, 1, 1).data[3] / 255 - 1 / 3) < 0.01;
        })()`);
        await contents.executeJavaScript(`document.querySelector('#open-work .item-list').scrollTop = 0`);
    } finally {
        await contents.removeInsertedCSS(shortQueue);
    }
}

export async function checkDashboard(contents, {
    until, dashboardFixture, window, live, work, queue, board, hub, workflowSelection
}) {
    await until(`document.querySelector('#project-list .project-option[aria-current="true"]')`);
    await assertWorkflowLabelsClear(contents, false);
    assert.ok(await contents.executeJavaScript(`(() => {
        const button = document.querySelector('#workflow-button');
        const title = document.querySelector('.home-link').getBoundingClientRect();
        const project = document.querySelector('#project-button').getBoundingClientRect();
        const rect = button.getBoundingClientRect();
        return button.checkVisibility() && !button.disabled && button.textContent.includes('Pick your path')
            && (rect.top > title.top || rect.left >= title.right)
            && (project.top > rect.top || rect.right <= project.left);
    })()`), 'The workflow picker is available between the title and project picker');
    await checkWorkflowPicker(contents, { until, dashboardFixture });
    await checkDashboardFit(contents);
    const titlebar = await contents.executeJavaScript(`(() => {
        const header = document.querySelector('.desktop-titlebar');
        const logo = header.querySelector('.home-link');
        const picker = header.querySelector('.project-picker');
        const drag = element => getComputedStyle(element).getPropertyValue('-webkit-app-region');
        const overlay = navigator.windowControlsOverlay?.getTitlebarAreaRect();
        return {
            regions: [drag(header), drag(logo), drag(picker), drag(header.querySelector('#workflow-button'))],
            clear: Boolean(overlay?.width && logo.getBoundingClientRect().left >= overlay.left
                && picker.getBoundingClientRect().right <= overlay.right
                && header.getBoundingClientRect().bottom >= overlay.bottom)
        };
    })()`);
    assert.deepEqual(titlebar, { regions: ['drag', 'no-drag', 'no-drag', 'no-drag'], clear: true });
    const headerSize = await contents.executeJavaScript(`(() => {
        const header = document.querySelector('.desktop-titlebar');
        const controls = [...header.querySelectorAll('.brand, h1, #project-button, #refresh')];
        const size = () => controls.map(control => {
            const { width, height } = control.getBoundingClientRect();
            return [width, height];
        });
        const compact = { height: header.getBoundingClientRect().height, contents: size() };
        header.style.paddingBlock = '16px';
        const regularHeight = header.getBoundingClientRect().height;
        const regularContents = size();
        header.style.removeProperty('padding-block');
        return { saved: Math.round(regularHeight - compact.height), unchanged: JSON.stringify(compact.contents) === JSON.stringify(regularContents) };
    })()`);
    assert.deepEqual(headerSize, { saved: 24, unchanged: true }, 'The desktop header saves 24px without shrinking its contents');
    assert.equal(await contents.executeJavaScript(`getComputedStyle(document.querySelector('#dashboard')).paddingBlockEnd`),
        '12px', 'The dashboard keeps only a small bottom inset');
    const scroll = await contents.executeJavaScript(`(() => {
        const header = document.querySelector('.desktop-titlebar');
        const page = document.querySelector('#dashboard');
        const root = document.scrollingElement;
        const before = header.getBoundingClientRect().top;
        page.scrollTop = 200;
        const result = {
            rootOverflow: root.scrollHeight - root.clientHeight,
            contentScrolled: page.scrollTop > 0,
            startsBelowTitlebar: page.getBoundingClientRect().top >= header.getBoundingClientRect().bottom,
            pinned: header.getBoundingClientRect().top === before
        };
        page.scrollTop = 0;
        return result;
    })()`);
    assert.deepEqual(scroll, { rootOverflow: 0, contentScrolled: true, startsBelowTitlebar: true, pinned: true },
        'The desktop scrollbar belongs to the content below the title bar, not the window');
    contents.setZoomFactor(1);
    const originalContentSize = window.getContentSize();
    window.setContentSize(1157, 768);
    await until('document.documentElement.clientWidth === 1157');
    const scrollbarStartsBelowTitlebar = await contents.executeJavaScript(`(() => {
        const header = document.querySelector('.desktop-titlebar').getBoundingClientRect();
        const page = document.querySelector('#dashboard');
        const { right, top } = page.getBoundingClientRect();
        const x = right - 2;
        const hit = document.elementFromPoint(x, header.bottom - 2);
        return header.right === right && top === header.bottom
            && Boolean(hit?.closest('.desktop-titlebar'))
            && page.scrollHeight > page.clientHeight;
    })()`);
    assert.equal(scrollbarStartsBelowTitlebar, true, 'The right edge above the content scrollbar is part of the title bar');
    const { pointer } = inputControls(contents);
    await until(`document.documentElement.hasAttribute('data-scrollbars-ready')`);
    const rail = await contents.executeJavaScript(`(() => {
        const page = document.querySelector('#dashboard');
        const { right, top, bottom } = page.getBoundingClientRect();
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = (${resolveCssColor})(page, 'var(--muted)');
        ctx.fillRect(0, 0, 1, 1);
        const [red, green, blue] = ctx.getImageData(0, 0, 1, 1).data;
        return { x: right - (page.offsetWidth - page.clientWidth) / 2, top: top + 8, bottom: bottom - 8,
            scale: devicePixelRatio, width: page.clientWidth, thumbColor: [blue, green, red] };
    })()`);
    const thumbPosition = async () => {
        const image = await contents.capturePage();
        const { width, height } = image.getSize();
        const bitmap = image.toBitmap();
        const x = Math.floor(rail.x * rail.scale);
        let run = 0;
        for (let y = Math.ceil(rail.top * rail.scale); y < Math.min(height, rail.bottom * rail.scale); y++) {
            const offset = 4 * (y * width + x);
            run = rail.thumbColor.every((channel, i) => Math.abs(bitmap[offset + i] - channel) <= 6) ? run + 1 : 0;
            if (run === 4) return (y - run + 1) / rail.scale;
        }
        return null;
    };
    const waitForPaintedThumb = async message => {
        let top = await thumbPosition();
        for (let attempt = 0; top === null && attempt < 10; attempt++) {
            await delay(30);
            top = await thumbPosition();
        }
        assert.notEqual(top, null, message);
        return top;
    };
    await pointer('mouseMoved', 200, rail.top + 10);
    await until(`!document.querySelector('#dashboard').matches('[data-scrolling], [data-scrollbar-hover]')`);
    await delay(200);
    assert.equal(await thumbPosition(), null, 'The idle scrollbar is not painted at full opacity');
    await pointer('mouseWheel', 200, rail.top + 10, { deltaX: 0, deltaY: 400 });
    await until(`document.querySelector('#dashboard[data-scrolling]')?.scrollTop > 0`);
    await waitForPaintedThumb('Scrolling paints the native thumb');
    assert.equal(await contents.executeJavaScript(`document.querySelector('#dashboard').clientWidth`), rail.width);
    await until(`!document.querySelector('#dashboard').hasAttribute('data-scrolling')`);
    await delay(200);
    assert.equal(await thumbPosition(), null, 'The scrollbar dims again after scrolling');
    const scrollBeforeDrag = await contents.executeJavaScript(`(() => {
        const page = document.querySelector('#dashboard');
        page.scrollTop = (page.scrollHeight - page.clientHeight) / 2;
        return page.scrollTop;
    })()`);
    assert.ok(scrollBeforeDrag > 0, 'The drag starts with room to scroll toward the top');
    await pointer('mouseMoved', rail.x, rail.top);
    await until(`(() => {
        const page = document.querySelector('#dashboard');
        return page.hasAttribute('data-scrollbar-hover');
    })()`);
    const thumbTop = await waitForPaintedThumb('Hovering the scrollbar track reveals the thumb');
    const grabY = thumbTop + 2;
    const dragY = Math.max(rail.top, grabY - 40);
    assert.ok(dragY < grabY, 'The painted thumb starts below the top of the track');
    await pointer('mouseMoved', rail.x, grabY);
    await pointer('mousePressed', rail.x, grabY, { button: 'left', buttons: 1, clickCount: 1 });
    await pointer('mouseMoved', rail.x, dragY, { button: 'left', buttons: 1 });
    await until(`document.querySelector('#dashboard').scrollTop < ${scrollBeforeDrag}`, undefined, () =>
        contents.executeJavaScript(`(() => {
            const page = document.querySelector('#dashboard');
            return { scrollBeforeDrag: ${scrollBeforeDrag}, scrollTop: page.scrollTop,
                scrollRange: page.scrollHeight - page.clientHeight, railX: ${rail.x},
                thumbTop: ${thumbTop}, grabY: ${grabY}, dragY: ${dragY} };
        })()`));
    await until(`!document.querySelector('#dashboard').hasAttribute('data-scrolling')`);
    await delay(200);
    assert.notEqual(await thumbPosition(), null, 'The scrollbar stays visible while held during a drag');
    await pointer('mouseReleased', rail.x, dragY, { button: 'left', clickCount: 1 });
    await pointer('mouseMoved', 200, rail.top + 10);
    await until(`!document.querySelector('#dashboard').matches('[data-scrolling], [data-scrollbar-hover]')`);
    await delay(200);
    assert.equal(await thumbPosition(), null, 'The scrollbar dims after release and pointer exit');
    await contents.executeJavaScript(`document.querySelector('#dashboard').scrollTop = 0`);
    await checkWorkflowQueueLayout(contents);
    await checkWorkflowListScrollbar(contents, until);
    await checkHeaderSettings(contents, true, { until, dashboardFixture });
    window.setContentSize(...originalContentSize);
    contents.setZoomFactor(1.25);
    await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: 2400, height: 760, deviceScaleFactor: 0, mobile: false
    });
    await until(`document.documentElement.clientWidth > 1540`);
    const wideLayout = await contents.executeJavaScript(`(() => {
        const viewport = document.documentElement.clientWidth;
        const edges = (selector, rightEdge = viewport) => {
            const {left, right} = document.querySelector(selector).getBoundingClientRect();
            return [Math.round(left), Math.round(rightEdge - right) + 0];
        };
        return {
            edges: [edges('body > header'), edges('#dashboard'),
                edges('#dashboard > .workspace', document.querySelector('#dashboard').clientWidth)],
            workAreaPadding: getComputedStyle(document.querySelector('#active')).padding
        };
    })()`);
    assert.deepEqual(wideLayout, { edges: [[0, 0], [0, 0], [38, 38]], workAreaPadding: '15px' });
    assert.ok(await contents.executeJavaScript(`(() => {
        const title = document.querySelector('.active-heading .active-title').getBoundingClientRect();
        const close = document.querySelector('.active-heading .close-toggle').getBoundingClientRect();
        const centerY = rect => rect.top + rect.height / 2;
        return Math.abs(centerY(title) - centerY(close)) <= 1 && close.left >= title.right;
    })()`), 'Close is vertically centered beside the active title');
    await until(`document.querySelector('#project-list .project-option[aria-current="true"]')`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const name = document.querySelector('#project-list .project-option[aria-current="true"] .project-option-name');
        return name.textContent === 'Renderer project' && ['none', 'normal'].includes(getComputedStyle(name, '::after').content);
    })()`), 'The current project retains its selected state without a checkmark');
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const button = document.querySelector('#project-button');
        const menu = document.querySelector('#project-menu');
        button.click();
        const open = menu.matches(':popover-open') && getComputedStyle(button.querySelector('.project-chevron')).rotate === '0deg';
        const animationCount = menu.getAnimations().length + button.querySelector('.project-chevron').getAnimations().length;
        menu.hidePopover();
        return { open, animationCount };
    })()`), { open: true, animationCount: 0 }, 'Reduced motion opens the picker and flips its chevron immediately');
    await contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');
    await until(`document.documentElement.clientWidth < 700`);
    await contents.executeJavaScript(`(() => {
        const row = document.querySelector('[data-work-id="fixture"] .item-select');
        row.focus();
        const viewport = document.querySelector('.graph-viewport');
        window.dashboardFixture = { row, viewport, card: document.querySelector('.workflow-card') };
    })()`);
    await until(`!document.querySelector('#refresh').hasAttribute('aria-busy')`);
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    await contents.executeJavaScript(`document.querySelector('#project-button').click()`);
    await until(`document.querySelector('#project-menu').matches(':popover-open')`);
    await contents.executeJavaScript(`document.querySelector('#project-menu').hidePopover()`);
    await until(`getComputedStyle(document.querySelector('#project-menu')).display === 'none'
        && getComputedStyle(document.querySelector('#project-button .project-chevron')).rotate === '180deg'`);
    queue.find(item => item.id === 'false-4').title = 'Changed outside the active view';
    dashboardFixture.dashboardRefreshGate = Promise.withResolvers();
    try {
        await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
        await until(`document.querySelector('#refresh[aria-busy="true"]')`);
        assert.ok(await contents.executeJavaScript(`(() => {
            const button = document.querySelector('header #project-button + #refresh');
            const { width, height } = button.getBoundingClientRect();
            return width > 0 && width === height && !document.querySelector('.status-row');
        })()`), 'Refresh is a square header icon and the status row is removed');
    } finally {
        dashboardFixture.dashboardRefreshGate.resolve();
        dashboardFixture.dashboardRefreshGate = undefined;
    }
    await until(`document.querySelector('[data-work-id="false-4"] .item-select').textContent === 'Changed outside the active view'
        && !document.querySelector('#refresh').hasAttribute('aria-busy')`);
    dashboardFixture.dashboardRefreshGate = Promise.withResolvers();
    dashboardFixture.dashboardRefreshStarted = Promise.withResolvers();
    try {
        await Promise.race([
            dashboardFixture.dashboardRefreshStarted.promise,
            delay(4500, undefined, { ref: false }).then(() => assert.fail('Background refresh did not start'))
        ]);
        assert.ok(await contents.executeJavaScript(`!document.querySelector('#refresh').hasAttribute('aria-busy')`),
            'A background refresh does not show the manual refresh busy state');
    } finally {
        dashboardFixture.dashboardRefreshGate.resolve();
        dashboardFixture.dashboardRefreshGate = dashboardFixture.dashboardRefreshStarted = undefined;
    }
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });
    assert.ok(await contents.executeJavaScript(`(() => {
        const { row, viewport, card } = window.dashboardFixture;
        return document.activeElement === row && viewport === document.querySelector('.graph-viewport')
            && card === document.querySelector('.workflow-card');
    })()`), 'An unrelated refresh preserves queue focus, the catalogue, and the active graph');
    await contents.executeJavaScript(`(() => {
        const fetchState = window.fetch;
        window.fetch = async (target, options) => {
            const response = await fetchState(target, options);
            if (target === '/api/state' && options?.headers?.['X-Workbench-State-Version']) {
                window.fetch = fetchState;
                const json = response.json.bind(response);
                response.json = async () => {
                    const snapshot = await json();
                    let mutations = 0;
                    const observer = new MutationObserver(records => { mutations += records.length; });
                    observer.observe(document.querySelector('#open-work'), { attributes: true, childList: true, subtree: true });
                    setTimeout(() => {
                        window.unchangedDashboardMutations = mutations + observer.takeRecords().length;
                        observer.disconnect();
                    }, 0);
                    return snapshot;
                };
            }
            return response;
        };
    })()`);
    await until(`Number.isInteger(window.unchangedDashboardMutations)`);
    assert.equal(await contents.executeJavaScript('window.unchangedDashboardMutations'), 0,
        'An unchanged background poll does not touch the queue');
    const graphScroll = await contents.executeJavaScript(`(() => {
        const viewport = document.querySelector('.graph-viewport');
        const context = document.querySelector('.work-context');
        const removed = new Set();
        const observer = new MutationObserver(records => records.forEach(record =>
            record.removedNodes.forEach(node => removed.add(node))));
        observer.observe(viewport.parentNode, { childList: true });
        Object.assign(window.dashboardFixture, { context, removed, observer });
        viewport.scrollLeft = viewport.scrollWidth;
        viewport.focus({ preventScroll: true });
        return viewport.scrollLeft;
    })()`);
    assert.ok(graphScroll > 0, 'The fixture graph overflows the narrow viewport');
    work.title = 'Updated renderer fixture';
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('.active-title').textContent === 'Updated renderer fixture'`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const { viewport, context, removed, observer } = window.dashboardFixture;
        observer.disconnect();
        return !removed.has(viewport) && !removed.has(context)
            && viewport === document.querySelector('.graph-viewport')
            && context === document.querySelector('.work-context') && document.activeElement === viewport;
    })()`), 'Changing the dashboard heading leaves the focused graph and work context mounted');
    work.project = { ...work.project, tickets: [{ ...work.project.tickets[0], title: 'Updated graph ticket' }, ...work.project.tickets.slice(1)] };
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    await until(`document.querySelector('.graph-viewport')?.textContent.includes('Updated graph ticket')`);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const viewport = document.querySelector('.graph-viewport');
        return [viewport.scrollLeft, document.activeElement === viewport];
    })()`), [graphScroll, true], 'A same-work redraw restores graph scroll and focus');
    await contents.executeJavaScript(`document.querySelector('.graph-viewport').scrollLeft = 0`);
    const refreshCenter = await contents.executeJavaScript(`(() => {
        document.querySelector('#refresh-status').textContent = '';
        const { left, top, width, height } = document.querySelector('#refresh').getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
    })()`);
    await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', ...refreshCenter });
    await until(`(() => {
        const tip = document.querySelector('#workbench-tooltip[role="tooltip"]:not([hidden])');
        return tip?.textContent.includes('workflow and ticket updates')
            && tip.textContent.includes('after editing a spec or ticket outside Workbench')
            && document.querySelector('#refresh').getAttribute('aria-describedby') === tip.id;
    })()`);
    for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]]) {
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...refreshCenter, button: 'left', buttons, clickCount: 1 });
    }
    await until(`document.querySelector('#refresh-status')?.checkVisibility()
        && document.querySelector('#refresh-status').textContent === 'Dashboard refreshed.'`);
    assert.ok(await contents.executeJavaScript(`document.querySelector('#workbench-tooltip').hidden`),
        'The tooltip clears when refresh feedback appears');
    await contents.executeJavaScript(`(() => {
        const context = document.querySelector('#active .work-context');
        context.open = true;
        context.querySelector('.context-heading button').click();
        const draft = context.querySelector('#context-editor');
        draft.value = 'Unsaved context';
        draft.dispatchEvent(new Event('input'));
        document.querySelector('#refresh').click();
    })()`);
    await until(`document.querySelector('#refresh-status').textContent === 'Finish your current action or edits before refreshing.'`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#context-editor').value`), 'Unsaved context');
    await contents.executeJavaScript(`document.querySelector('#context-editor').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        document.querySelector('#active .work-context').open = false`);
    assert.equal(await contents.executeJavaScript(`(() => {
        const node = document.querySelector('.workflow-graph .step.current');
        const graph = node.closest('.workflow-graph');
        const edges = graph.querySelector('.graph-edges');
        const tickets = graph.querySelector('.node-tickets');
        return node.getBoundingClientRect().width > 0 && edges.clientWidth === graph.clientWidth
            && edges.querySelectorAll('[data-from="tickets"] path').length === 2
            && edges.querySelector('[data-from="implement"][data-to="implement"] path').getTotalLength() > 0
            && tickets.clientHeight > 0 && tickets.scrollHeight > tickets.clientHeight;
    })()`), true);
    assert.deepEqual(await contents.executeJavaScript(`(() => {
        const rows = [...document.querySelectorAll('#active .node-tickets li')].slice(0, 2);
        return rows.map(row => {
            const icon = row.querySelector('svg');
            return icon.parentElement.dataset.ticketState;
        });
    })()`), ['ready', 'blocked'], 'Workflow card tickets show ready and blocked icons');
    const dashboardArrowEnds = await contents.executeJavaScript(`(() => {
        const path = document.querySelector('#active .graph-edge[data-from="tickets"][data-to="implement-spec"] > path');
        return (${arrowEndLengths})(path);
    })()`);
    assert.ok(dashboardArrowEnds[0] > 0 && Math.abs(dashboardArrowEnds[0] - dashboardArrowEnds[1]) < 0.1,
        `Bent dashboard arrow ends have equal visible lengths: ${dashboardArrowEnds}`);
    await contents.executeJavaScript(`document.querySelector('[data-work-id="false-0"] .item-select').click()`);
    await until(`document.querySelector('.workflow-graph .step.skipped[data-step-id="implement"]')`);
    assert.ok(await contents.executeJavaScript(`(() => {
        const svg = document.querySelector('.workflow-graph .graph-edges');
        const dotted = svg.querySelectorAll('.graph-edge:is([data-from="implement"], [data-to="implement"]) > path');
        const grey = (${resolveCssColor})(svg, 'var(--muted)');
        const confirmed = svg.querySelector('[data-from="tickets"][data-to="implement-spec"] > path');
        const future = svg.querySelector('[data-from="implement-spec"][data-to="review"] > path');
        return dotted.length === 3 && Array.from(dotted).every(path => {
            const markerId = path.getAttribute('marker-end').slice(5, -1);
            const stroke = getComputedStyle(path).stroke;
            return getComputedStyle(path).strokeDasharray !== 'none' && stroke === grey
                && getComputedStyle(path).strokeWidth === getComputedStyle(future).strokeWidth
                && getComputedStyle(document.getElementById(markerId).firstElementChild).fill === stroke;
        }) && confirmed.parentElement.matches('.taken')
            && getComputedStyle(confirmed).strokeDasharray === 'none' && getComputedStyle(future).strokeDasharray === 'none';
    })()`), 'Incoming, outgoing, and loop arrows at the skipped step are dotted grey; other paths are unchanged');
    await contents.executeJavaScript(`document.querySelector('[data-work-id="fixture"] .item-select').click()`);
    await contents.executeJavaScript(`document.querySelector('#open-work summary').click()`);
    assert.equal(await contents.executeJavaScript(`document.querySelector('#open-work').open`), false);
    await contents.executeJavaScript(`document.querySelector('#open-work summary').click()`);
    assert.equal(await contents.executeJavaScript(`(() => {
        const [open, completed] = document.querySelectorAll('aside details .item-list');
        open.scrollTop = open.scrollHeight;
        const independent = open.scrollTop > 0 && completed.scrollTop === 0;
        completed.scrollTop = completed.scrollHeight;
        return independent && completed.scrollTop > 0;
    })()`), true);
    await contents.executeJavaScript(`document.querySelector('.workflow-graph .spec-link').focus()`);
    const previewText = await until(`(() => {
        const body = document.querySelector('#document-preview:not([hidden]) article');
        return body?.textContent !== 'Loading preview...' && body?.textContent;
    })()`);
    assert.equal(previewText.trim(), 'Preview contents');
    assert.equal(await contents.executeJavaScript(`(() => {
        const panel = document.querySelector('#document-preview');
        const {left, top, right, bottom} = panel.getBoundingClientRect();
        return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
    })()`), true);
    await contents.executeJavaScript(`document.querySelector('#document-preview .preview-fullscreen').focus()`);
    assert.ok(await contents.executeJavaScript(`document.activeElement.matches('#document-preview .preview-fullscreen')`));
    await contents.debugger.sendCommand('Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27
    });
    assert.deepEqual(await contents.executeJavaScript(`[
        document.querySelector('#document-preview').hidden, document.activeElement.className
    ]`), [true, 'spec-link']);
    const { clickAt, escape } = inputControls(contents);
    await contents.executeJavaScript(`(() => {
        const link = document.querySelector('.workflow-graph .spec-link');
        link.blur();
        link.focus();
    })()`);
    await until(`!document.querySelector('#document-preview').hidden`);
    await clickAt(4, 4);
    await until(`document.querySelector('#document-preview').hidden`);
    for (const dismiss of [() => clickAt(4, 4), escape]) {
        await contents.executeJavaScript(`document.querySelector('#new-work-button').click()`);
        await until(`document.querySelector('#new-work-dialog').matches(':modal')`);
        await dismiss();
        await until(`!document.querySelector('#new-work-dialog').open`);
    }
    const itemButton = id => `document.querySelector('[data-work-id="${id}"] .item-select')`;
    const selectWorkflow = id => contents.executeJavaScript(`${itemButton(id)}.click()`);
    const selectedWorkflow = id => until(`${itemButton(id)}?.getAttribute('aria-pressed') === 'true'`);
    await selectWorkflow('false-4');
    await until(`(async () => {
        const token = document.querySelector('meta[name="workbench-token"]').content;
        const response = await fetch('/api/state', { headers: { 'X-Workbench-Token': token } });
        return (await response.json()).lastOpenWorkflow === 'false-4';
    })()`);
    await selectWorkflow('true-0');
    await selectedWorkflow('true-0');
    await window.loadURL(live.url);
    await selectedWorkflow('false-4');
    live.setProject(board, hub, workflowSelection('another-repository'));
    await window.loadURL(live.url);
    await selectedWorkflow('fixture');
    queue.find(item => item.id === 'false-4').closed = true;
    live.setProject(board, hub, workflowSelection('fixture'));
    await window.loadURL(live.url);
    await selectedWorkflow('fixture');
    work.status = 'ready';
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
    });
    await contents.executeJavaScript(`document.querySelector('#refresh').click()`);
    const readyNode = `document.querySelector('#active-content > .graph-viewport .session-node:has(.session-head[data-state="next"])')`;
    await until(readyNode);
    // A hidden window need not deliver compositor frames after both loops pause.
    window.showInactive();
    try {
        await contents.executeJavaScript(`${readyNode}.scrollIntoView({ block: 'center', inline: 'center' })`);
        const readyGlow = `${readyNode}.previousElementSibling`;
        await until(`${readyGlow}.getAnimations().some(animation => animation.animationName === 'up-next-pulse' && animation.playState === 'running')`);
        await sampleMotion('dashboard visible idle');
        await contents.executeJavaScript(`(() => {
            const node = ${readyNode};
            window.readyPulse = node.previousElementSibling.getAnimations().find(animation => animation.animationName === 'up-next-pulse');
            window.readyTool = node.querySelector('.ready-pickaxe-tool').getAnimations().find(animation => animation.animationName === 'pickaxe-ready');
            const viewport = node.closest('.graph-viewport');
            viewport.scrollLeft = viewport.scrollWidth;
        })()`);
        await until(`window.readyPulse.playState === 'paused' && !window.readyPulse.pending`);
        await sampleMotion('dashboard offscreen idle');
        const pausedAt = await contents.executeJavaScript('window.readyPulse.currentTime');
        await delay(80);
        assert.equal(await contents.executeJavaScript('window.readyPulse.currentTime'), pausedAt,
            'The offscreen ready pulse keeps the same animation phase');
        await until(`window.readyTool.playState === 'paused' && !window.readyTool.pending`);
        await contents.executeJavaScript(`${readyNode}.scrollIntoView({ block: 'nearest', inline: 'center' })`);
        await until(`window.readyPulse.playState === 'running' && window.readyPulse.currentTime > ${pausedAt}
            && window.readyTool.playState === 'running'`);
        assert.ok(await contents.executeJavaScript(`${readyGlow}.getAnimations().includes(window.readyPulse)`),
            'Returning to view resumes the same animation');
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
        });
        await until(`${readyGlow}.getAnimations().length === 0 && getComputedStyle(${readyGlow}).opacity === '0'
            && ${readyNode}.querySelector('.ready-pickaxe-tool').getAnimations().length === 0`);
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
        });
    } finally {
        window.hide();
    }
    await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false
    });
    await contents.executeJavaScript(`document.querySelector('#chat-dialog').showModal()`);
    await until(`getComputedStyle(document.querySelector('#chat-dialog')).transform === 'none'`);
    const closeHit = await contents.executeJavaScript(`(() => {
        const header = document.querySelector('.desktop-titlebar');
        const chat = document.querySelector('#chat-dialog');
        const close = document.querySelector('#chat-close');
        const { top, right, width, height } = close.getBoundingClientRect();
        const x = right - width / 2;
        const y = top + height / 2;
        return {
            overlapsTitlebar: y < header.getBoundingClientRect().bottom
                && ![...header.querySelectorAll('.home-link, .project-picker')].some(control => {
                    const bounds = control.getBoundingClientRect();
                    return x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom;
                }),
            regions: [header, chat, close.closest('.chat-header')].map(element => getComputedStyle(element).getPropertyValue('-webkit-app-region')),
            closeAtPoint: close.contains(document.elementFromPoint(x, y))
        };
    })()`);
    assert.deepEqual(closeHit, { overlapsTitlebar: true, regions: ['drag', 'none', 'no-drag'], closeAtPoint: true },
        'The chat header masks the drag region beneath its close button without including the modal backdrop');
}
