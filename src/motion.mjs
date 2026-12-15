const systemMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');

export function motionAllowed() {
    return !systemMotion?.matches && document.documentElement.dataset.motionPreference !== 'reduce';
}

const surfaceReveals = new WeakMap();

export function createSurfaceExit() {
    let cancel;
    function invalidate() {
        cancel?.(false);
        cancel = undefined;
    }
    return {
        invalidate,
        wait(animations) {
            invalidate();
            return new Promise(resolve => {
                cancel = resolve;
                void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
                    if (cancel !== resolve) return;
                    cancel = undefined;
                    resolve(true);
                });
            });
        }
    };
}

export function settleMotion(animation, finish) {
    let settled = false;
    const settle = () => {
        if (settled) return;
        settled = true;
        finish();
    };
    if (animation) void animation.finished.then(settle, settle);
    else settle();
    return settle;
}

export function restartSurfaceReveal(node, { fade = false } = {}) {
    surfaceReveals.get(node)?.();
    node.classList.remove('surface-reveal', 'surface-fade');
    if (!motionAllowed()) return;
    const cleanup = () => {
        if (surfaceReveals.get(node) !== cleanup) return;
        node.classList.remove('surface-reveal', 'surface-fade');
        surfaceReveals.delete(node);
    };
    void node.offsetWidth;
    node.classList.add('surface-reveal');
    node.classList.toggle('surface-fade', fade);
    surfaceReveals.set(node, cleanup);
    const animation = node.getAnimations().find(animation => animation.animationName === 'surface-reveal');
    settleMotion(animation, cleanup);
}

export function setMotionPreference(mode) {
    document.documentElement.dataset.motionPreference = mode;
    document.dispatchEvent(new Event('workbench-motion-change'));
}

export function onMotionChange(callback) {
    systemMotion.addEventListener('change', callback);
    document.addEventListener('workbench-motion-change', callback);
}

export function createMotionVisibilityObserver({ margin = '0px', isCurrent } = {}) {
    return new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
            if (isCurrent && !isCurrent(target)) continue;
            target.toggleAttribute('data-motion-offscreen', !isIntersecting);
        }
    }, { rootMargin: margin, scrollMargin: margin });
}

export function measureBlockSize(node) {
    return motionAllowed() ? node.getBoundingClientRect().height : 0;
}

export function foldTiming(node) {
    const style = getComputedStyle(node);
    const duration = style.getPropertyValue('--fold-duration').trim();
    return {
        duration: parseFloat(duration) * (duration.endsWith('ms') ? 1 : 1000),
        easing: style.getPropertyValue('--fold-easing').trim()
    };
}

export function animateBlockSize(node, from, { reveal = false } = {}) {
    return prepareBlockSizeAnimation(node, from, { reveal })?.();
}

export function animateBlockCollapse(node) {
    const height = measureBlockSize(node);
    if (!height) return;
    const style = getComputedStyle(node);
    const start = { blockSize: `${height}px`, opacity: style.opacity, overflow: 'clip' };
    const end = { blockSize: '0px', opacity: '0', overflow: 'clip' };
    for (const property of ['marginBlockStart', 'marginBlockEnd', 'paddingBlockStart', 'paddingBlockEnd',
        'borderBlockStartWidth', 'borderBlockEndWidth']) {
        start[property] = style[property];
        end[property] = '0px';
    }
    return node.animate([start, end], foldTiming(node));
}

export function prepareBlockSizeAnimation(node, from, { reveal = false } = {}) {
    if ((!from && !reveal) || !motionAllowed()) return;
    const to = node.getBoundingClientRect().height;
    if (Math.abs(to - from) <= 0.5) return;
    const frames = [{ blockSize: `${from}px` }, { blockSize: `${to}px` }];
    if (reveal) {
        for (const frame of frames) frame.clipPath = 'inset(-8px -15px 0)';
        if (!from) {
            frames[0].opacity = 0;
            frames[1].opacity = 1;
        }
    }
    const options = foldTiming(node);
    return () => node.animate(frames, options);
}
