import { motionAllowed } from './motion.mjs';

const timers = new WeakMap();
const fades = new WeakMap();
const forcedColors = matchMedia('(forced-colors: active)');
const thumb = '--scrollbar-thumb';
let hovered;
let pointerFrame;
let pointer;

function show(element, attribute) {
    fades.get(element)?.cancel();
    element.setAttribute(attribute, '');
}

function hide(element, attribute) {
    element.removeAttribute(attribute);
    if (motionAllowed() && !forcedColors.matches && !element.matches('[data-scrolling], [data-scrollbar-hover]')) {
        fades.set(element, element.animate([{ [thumb]: 'var(--muted)' }, { [thumb]: 'var(--scrollbar-idle-color)' }],
            { duration: 160, easing: 'ease-out' }));
    }
}

document.addEventListener('scroll', ({ target }) => {
    const element = target === document ? document.scrollingElement : target;
    if (!(element instanceof HTMLElement)) return;
    show(element, 'data-scrolling');
    clearTimeout(timers.get(element));
    timers.set(element, setTimeout(() => hide(element, 'data-scrolling'), 700));
}, { capture: true, passive: true });

function gutterAt(element, x, y) {
    if (!(element instanceof HTMLElement) || !element.isConnected) return false;
    const root = element === document.scrollingElement;
    const style = root ? null : getComputedStyle(element);
    const nativeTrack = overflow => overflow === 'auto' || overflow === 'scroll';
    const scrollsVertically = root || nativeTrack(style.overflowY);
    const scrollsHorizontally = root || nativeTrack(style.overflowX);
    if (!scrollsVertically && !scrollsHorizontally) return false;
    const width = (root ? innerWidth : element.offsetWidth) - element.clientWidth;
    const height = (root ? innerHeight : element.offsetHeight) - element.clientHeight;
    if (width <= 0 && height <= 0) return false;
    const { left, top, right, bottom } = root
        ? { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
        : element.getBoundingClientRect();
    if (x < left || x > right || y < top || y > bottom) return false;
    const vertical = width - (root ? 0 : parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth));
    const horizontal = height - (root ? 0 : parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth));
    return (vertical > 1 && scrollsVertically && right - x <= vertical + 4)
        || (horizontal > 1 && scrollsHorizontally && bottom - y <= horizontal + 4);
}

function setHovered(element) {
    if (element === hovered) return;
    if (hovered) hide(hovered, 'data-scrollbar-hover');
    hovered = element;
    if (hovered) show(hovered, 'data-scrollbar-hover');
}

document.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse') return;
    pointer = { path: event.composedPath(), x: event.clientX, y: event.clientY };
    pointerFrame ??= requestAnimationFrame(() => {
        pointerFrame = undefined;
        const { path, x, y } = pointer;
        pointer = undefined;
        setHovered(path.find(element => gutterAt(element, x, y)));
    });
}, { passive: true });
document.addEventListener('pointerout', ({ relatedTarget }) => {
    if (relatedTarget) return;
    if (pointerFrame !== undefined) cancelAnimationFrame(pointerFrame);
    pointerFrame = pointer = undefined;
    setHovered(undefined);
}, { passive: true });

document.documentElement.setAttribute('data-scrollbars-ready', '');
