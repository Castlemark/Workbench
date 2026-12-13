import { motionAllowed, restartSurfaceReveal } from './motion.mjs';

export function installGitPanelLayout({ onRestore }) {
    const panel = document.querySelector('#git-panel');
    const dashboard = document.querySelector('#dashboard');
    const workspace = dashboard.querySelector('.workspace');
    const trigger = document.querySelector('#project-branch');
    const heading = document.querySelector('#git-heading');
    const maximize = document.querySelector('#git-maximize');
    const browseToggle = document.querySelector('#git-browse-toggle');
    const scroll = document.querySelector('#git-scroll');
    const compactLayout = () => getComputedStyle(panel).getPropertyValue('--git-compact-layout').trim() === '1';
    const columns = Object.fromEntries([
        ['changes', '#git-changes'], ['browse', '#git-browse-view'],
        ['preview', '#git-file-preview'], ['history', '#git-history-group']
    ].map(([name, selector]) => [name, document.querySelector(selector)]));
    const groups = ['changes', 'files', 'history'].map(name => document.querySelector(`#git-${name}-group`));
    const separators = ['changes', 'browse', 'preview'].map(name =>
        ({ name, element: document.querySelector(`#git-resize-${name}`) }));
    const widthsByColumns = new Map();
    const state = { visibility: 'closed', expansion: 'side', browsing: false, preview: false, available: false };
    let wide = false;
    let savedDisclosures;
    let previewReturnFocus;
    let transition = 0;

    function activeColumns() {
        return ['changes', ...(state.browsing ? ['browse'] : []), ...(state.preview ? ['preview'] : []), 'history'];
    }

    function applyWidths() {
        const names = activeColumns();
        const saved = widthsByColumns.get(names.join(':'));
        const changesWidth = names.length === 2 ? '480px' : names.length === 4 ? '280px' : '360px';
        const defaults = { changes: changesWidth, browse: state.preview ? '330px' : '390px', preview: '1fr', history: '1fr' };
        scroll.style.gridTemplateColumns = wide ? names.map((name, index) =>
            `[${name}] minmax(${saved ? 'var(--git-column-min)' : '0px'}, ${saved ? `${Math.max(1, saved[index])}fr` : defaults[name]})`).join(' ') : '';
        for (const { name, element } of separators) {
            const index = names.indexOf(name);
            element.hidden = !wide || !state.available || index < 0 || index === names.length - 1;
            if (!element.hidden) element.style.gridColumn = name;
        }
    }

    const measuredWidths = new Map();
    const observeWidths = new ResizeObserver(entries => {
        let changed = false;
        for (const { target, borderBoxSize: [{ inlineSize }] } of entries) {
            if (measuredWidths.get(target) === inlineSize) continue;
            measuredWidths.set(target, inlineSize);
            changed = true;
        }
        if (!changed || !wide || !state.available) return;
        const names = activeColumns();
        const minimum = parseFloat(getComputedStyle(panel).getPropertyValue('--git-column-min'));
        for (const { name, element } of separators) {
            if (element.hidden) continue;
            const left = measuredWidths.get(columns[name]);
            const right = measuredWidths.get(columns[names[names.indexOf(name) + 1]]);
            if (left === undefined || right === undefined) continue;
            const min = Math.min(minimum, (left + right) / 2);
            element.setAttribute('aria-valuemin', String(Math.round(min)));
            element.setAttribute('aria-valuemax', String(Math.round(left + right - min)));
            element.setAttribute('aria-valuenow', String(Math.round(left)));
            element.setAttribute('aria-valuetext', `${Math.round(left)} pixels`);
        }
    });
    for (const element of [...Object.values(columns), ...separators.map(separator => separator.element)]) {
        observeWidths.observe(element, { box: 'border-box' });
    }

    let compact = compactLayout();
    function apply() {
        const open = state.visibility !== 'closed';
        const full = open && (state.expansion !== 'side' || compact);
        panel.hidden = !open;
        panel.toggleAttribute('data-leaving', state.visibility === 'closing');
        dashboard.toggleAttribute('data-git-open', open);
        dashboard.toggleAttribute('data-git-expanded', full);
        workspace.inert = full;
        panel.toggleAttribute('data-git-browse', state.browsing);
        panel.toggleAttribute('data-git-preview', state.preview);
        columns.browse.hidden = !state.browsing || !state.available;
        browseToggle.setAttribute('aria-pressed', String(state.browsing));
        trigger.setAttribute('aria-expanded', String(open));
        trigger.setAttribute('aria-label', open ? 'Close Git panel' : 'Open Git panel');
        const nextWide = full && !compact;
        if (wide !== nextWide) {
            wide = nextWide;
            if (wide) savedDisclosures = groups.map(group => group.open);
            groups.forEach((group, index) => {
                const summary = group.querySelector(':scope > summary');
                group.open = wide ? true : savedDisclosures[index];
                for (const [attribute, value] of [['tabindex', '-1'], ['role', 'heading'], ['aria-level', '3']]) {
                    if (wide) summary.setAttribute(attribute, value);
                    else summary.removeAttribute(attribute);
                }
            });
        }
        maximize.hidden = compact;
        const expanded = state.expansion !== 'side';
        maximize.setAttribute('aria-label', expanded ? 'Restore' : 'Maximize');
        maximize.title = expanded ? 'Restore' : 'Maximize';
        maximize.setAttribute('aria-pressed', String(expanded));
        applyWidths();
    }

    function resize(name, delta) {
        const names = activeColumns();
        const index = names.indexOf(name);
        if (!wide || index < 0 || index === names.length - 1) return;
        const widths = names.map(key => columns[key].getBoundingClientRect().width);
        const pair = widths[index] + widths[index + 1];
        const min = Math.min(parseFloat(getComputedStyle(panel).getPropertyValue('--git-column-min')), pair / 2);
        widths[index] = Math.max(min, Math.min(pair - min, widths[index] + delta));
        widths[index + 1] = pair - widths[index];
        widthsByColumns.set(names.join(':'), widths);
        applyWidths();
    }

    for (const { name, element } of separators) bindColumnResize(element, delta => resize(name, delta), () => wide);
    groups.forEach(group => group.querySelector(':scope > summary').addEventListener('click', event => {
        if (wide) event.preventDefault();
    }));
    maximize.addEventListener('click', () => {
        state.expansion = state.expansion === 'side' ? 'manual' : 'side';
        if (state.expansion === 'side' && state.preview) onRestore();
        apply();
    });
    browseToggle.addEventListener('click', () => {
        state.browsing = !state.browsing;
        apply();
        for (const target of state.browsing ? [columns.browse] : [columns.changes, columns.history]) {
            restartSurfaceReveal(target, { fade: true });
        }
    });
    window.addEventListener('resize', () => {
        const next = compactLayout();
        if (next === compact) return;
        compact = next;
        apply();
    });

    return {
        get isOpen() { return state.visibility === 'open'; },
        open({ focus = true } = {}) {
            transition++;
            state.visibility = 'open';
            apply();
            if (focus) heading.focus({ preventScroll: true });
        },
        close({ focus = true } = {}) {
            const id = ++transition;
            if (focus) trigger.focus({ preventScroll: true });
            const animate = motionAllowed() && state.visibility !== 'closed';
            state.visibility = animate ? 'closing' : 'closed';
            apply();
            if (animate) void Promise.allSettled(panel.getAnimations().map(animation => animation.finished)).then(() => {
                if (id !== transition) return;
                state.visibility = 'closed';
                apply();
            });
        },
        setAvailable(available) {
            if (state.available === available) return;
            state.available = available;
            apply();
        },
        showPreview() {
            if (!state.preview) previewReturnFocus = document.activeElement;
            state.preview = true;
            if (state.expansion === 'side') state.expansion = 'preview';
            apply();
            if (compact) document.querySelector('#git-file-close').focus({ preventScroll: true });
        },
        hidePreview(returnFocus) {
            state.preview = false;
            if (state.expansion === 'preview') state.expansion = 'side';
            apply();
            if (returnFocus && state.visibility === 'open') {
                const target = previewReturnFocus?.isConnected && previewReturnFocus.checkVisibility()
                    ? previewReturnFocus : browseToggle;
                target.focus({ preventScroll: true });
            }
            previewReturnFocus = undefined;
        }
    };
}

export function bindColumnResize(element, resize, enabled) {
    let startX;
    let applied = 0;
    element.addEventListener('pointerdown', event => {
        if (!enabled() || event.button !== 0) return;
        event.preventDefault();
        element.focus({ preventScroll: true });
        startX = event.clientX;
        applied = 0;
        element.setPointerCapture(event.pointerId);
    });
    element.addEventListener('pointermove', event => {
        if (startX === undefined || !enabled() || !element.hasPointerCapture(event.pointerId)) return;
        const delta = event.clientX - startX - applied;
        applied += resize(delta) ?? delta;
    });
    element.addEventListener('lostpointercapture', () => { startX = undefined; });
    element.addEventListener('keydown', event => {
        if (!enabled() || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        resize(event.key === 'Home' ? -Infinity : event.key === 'End' ? Infinity
            : (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 50 : 10));
    });
}
