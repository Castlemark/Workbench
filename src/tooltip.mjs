import { positionOverlay } from './overlay-position.mjs';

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
    positionOverlay(tip, target, { sides: ['above', 'below'], offset: 13, inset: 18, align: 'center' });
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
