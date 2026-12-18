import { positionOverlay } from './overlay-position.mjs';

export function menuItem(label, data, activate) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'picker-option';
    button.textContent = label;
    Object.assign(button.dataset, data);
    button.onclick = activate;
    return button;
}

export function isContextMenuKey(event) {
    return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
}

export function installContextMenu(menu, scroller) {
    let source;

    function hide() {
        if (menu.matches(':popover-open')) menu.hidePopover();
        source = undefined;
    }

    function show(origin, { x, y, focus = true, anchor }) {
        source = origin;
        if (!menu.matches(':popover-open')) menu.showPopover({ source });
        if (anchor) {
            positionOverlay(menu, anchor, { sides: ['below', 'above'], gap: 4, offset: 4 });
        } else {
            menu.style.left = `${Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4))}px`;
            menu.style.top = `${Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4))}px`;
        }
        if (focus) menu.querySelector('button:enabled')?.focus({ preventScroll: true });
    }

    scroller.addEventListener('scroll', hide, { passive: true });
    menu.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.preventDefault();
            const origin = source;
            hide();
            origin?.focus({ preventScroll: true });
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            const items = [...menu.querySelectorAll('button:enabled')];
            const index = items.indexOf(document.activeElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
            items[next]?.focus();
        }
    });
    return { show, hide };
}
