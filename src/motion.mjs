export function measureBlockSize(node) {
    return matchMedia('(prefers-reduced-motion: no-preference)').matches ? node.getBoundingClientRect().height : 0;
}

export function animateBlockSize(node, from) {
    if (!from) return;
    const to = node.getBoundingClientRect().height;
    if (Math.abs(to - from) <= 0.5) return;
    const style = getComputedStyle(node);
    const duration = style.getPropertyValue('--fold-duration').trim();
    return node.animate([{ blockSize: `${from}px` }, { blockSize: `${to}px` }], {
        duration: parseFloat(duration) * (duration.endsWith('ms') ? 1 : 1000),
        easing: style.getPropertyValue('--fold-easing').trim()
    });
}
