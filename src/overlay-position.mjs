export function dismissOnHostClose(panel, dismiss) {
    document.addEventListener('close', ({ target }) => {
        if (target instanceof Element && !target.matches('dialog[open]') && target.contains(panel)) dismiss();
    }, true);
    document.addEventListener('toggle', ({ target, newState }) => {
        if (newState === 'closed' && target instanceof Element && target !== panel
            && !target.matches(':popover-open') && target.contains(panel)) dismiss();
    }, true);
}

export function positionOverlay(panel, anchor, { sides, gap = 8, offset = 14, inset = 24, fitHeight = false, align = 'start' }) {
    const target = anchor.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = document.documentElement.clientHeight;
    const anchorHeight = fitHeight === 'available';
    if (fitHeight && (!anchorHeight || sides.length > 1)) panel.style.maxHeight = '';
    const width = panel.offsetWidth;
    const natural = panel.offsetHeight;
    const available = {
        below: viewportHeight - target.bottom - offset - gap,
        above: target.top - offset - gap,
        right: viewportWidth - target.right - offset - gap
    };
    const side = sides.find(side => available[side] >= (side === 'right' ? width : natural))
        ?? sides.reduce((best, side) => available[side] > available[best] ? side : best);
    const beside = side === 'right';
    const height = fitHeight ? Math.min(natural, Math.max(0, available[side])) : natural;
    const center = target.left + target.width / 2;
    const clamp = (value, size, limit) => Math.max(gap, Math.min(value, limit - size - gap));
    const left = clamp(beside ? target.right + offset : align === 'center' ? center - width / 2 : target.left, width, viewportWidth);
    const top = clamp(beside ? target.top : side === 'above' ? target.top - offset - height : target.bottom + offset, height, viewportHeight);
    panel.style.left = `${left}px`;
    if (anchorHeight && !beside) {
        const above = side === 'above';
        const edge = clamp(above ? viewportHeight - target.top + offset : target.bottom + offset, 0, viewportHeight);
        panel.style.maxHeight = `${viewportHeight - edge - gap}px`;
        panel.style.top = above ? '' : `${edge}px`;
        panel.style.bottom = above ? `${edge}px` : '';
    } else {
        if (fitHeight) panel.style.maxHeight = `${height}px`;
        panel.style.top = `${top}px`;
        if (anchorHeight) panel.style.bottom = '';
    }
    panel.dataset.wedge = beside ? 'left' : side === 'above' ? 'bottom' : 'top';
    const at = beside ? target.top + target.height / 2 - top
        : (align === 'near-start' ? Math.min(center, target.left + inset) : center) - left;
    panel.style.setProperty('--wedge-at', `${Math.max(inset, Math.min(at, (beside ? height : width) - inset))}px`);
    return side;
}
