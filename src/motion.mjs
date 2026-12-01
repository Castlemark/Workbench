export function createMotionVisibilityObserver({ margin = '0px' } = {}) {
    return new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
            target.toggleAttribute('data-motion-offscreen', !isIntersecting);
        }
    }, { rootMargin: margin, scrollMargin: margin });
}

export function measureBlockSize(node) {
    return matchMedia('(prefers-reduced-motion: no-preference)').matches ? node.getBoundingClientRect().height : 0;
}

export function animateBlockSize(node, from, { reveal = false } = {}) {
    return prepareBlockSizeAnimation(node, from, { reveal })?.();
}

export function prepareBlockSizeAnimation(node, from, { reveal = false } = {}) {
    if (!from && !reveal) return;
    const to = node.getBoundingClientRect().height;
    if (Math.abs(to - from) <= 0.5) return;
    const style = getComputedStyle(node);
    const duration = style.getPropertyValue('--fold-duration').trim();
    const frames = [{ blockSize: `${from}px` }, { blockSize: `${to}px` }];
    if (reveal) {
        for (const frame of frames) frame.clipPath = 'inset(-8px -15px 0)';
        if (!from) {
            frames[0].opacity = 0;
            frames[1].opacity = 1;
        }
    }
    const options = {
        duration: parseFloat(duration) * (duration.endsWith('ms') ? 1 : 1000),
        easing: style.getPropertyValue('--fold-easing').trim()
    };
    return () => node.animate(frames, options);
}
