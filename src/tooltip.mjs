let tip;
let anchor;

export function showTip(target) {
    if (!target.dataset.tip) {
        return;
    }
    if (!tip) {
        tip = document.createElement('div');
        tip.id = 'workbench-tooltip';
        tip.className = 'progress-tip speech-bubble';
        tip.setAttribute('role', 'tooltip');
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                hideTip();
            }
        });
    }
    hideTip();
    anchor = target;
    const descriptions = target.getAttribute('aria-describedby');
    target.setAttribute('aria-describedby', descriptions ? `${descriptions} ${tip.id}` : tip.id);
    // Keep the tooltip in the same top layer as its trigger.
    const host = target.closest('dialog[open], :popover-open') ?? document.body;
    if (tip.parentElement !== host) {
        host.append(tip);
    }
    tip.textContent = target.dataset.tip;
    tip.hidden = false;
    const rect = target.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const margin = 8;
    const offset = 13;
    const clamp = (value, size, limit) => Math.max(0, Math.min(Math.max(value, margin), limit - size - margin));
    const center = rect.left + rect.width / 2;
    const left = clamp(center - width / 2, width, window.innerWidth);
    const above = rect.top - height - offset;
    const below = rect.bottom + offset;
    const placeAbove = above >= margin || below + height + margin > window.innerHeight;
    tip.style.left = `${left}px`;
    tip.style.top = `${placeAbove ? clamp(above, height, window.innerHeight) : below}px`;
    tip.dataset.wedge = placeAbove ? 'bottom' : 'top';
    tip.style.setProperty('--wedge-at', `${Math.max(18, Math.min(center - left, width - 18))}px`);
}

export function hideTip(target = anchor) {
    if (!anchor || target !== anchor) {
        return;
    }
    const descriptions = anchor.getAttribute('aria-describedby')?.split(/\s+/).filter(id => id !== tip.id).join(' ');
    if (descriptions) {
        anchor.setAttribute('aria-describedby', descriptions);
    } else {
        anchor.removeAttribute('aria-describedby');
    }
    tip.hidden = true;
    anchor = undefined;
}

export function attachTip(target) {
    target.addEventListener('pointerenter', () => showTip(target));
    target.addEventListener('pointerleave', () => hideTip(target));
    target.addEventListener('focus', () => showTip(target));
    target.addEventListener('blur', () => hideTip(target));
}
