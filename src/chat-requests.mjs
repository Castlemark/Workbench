import { animateBlockSize, measureBlockSize, motionAllowed, settleMotion } from './motion.mjs';

export function createPendingRequests(reveal, list, { getView, isLoading, afterSwitch }) {
    let resize;
    let slide;
    const make = tag => document.createElement(tag);
    const pager = make('div');
    pager.className = 'chat-request-pager';
    pager.setAttribute('role', 'group');
    pager.setAttribute('aria-label', 'Pending requests');
    const position = make('span');
    position.setAttribute('role', 'status');
    const [previous, next] = [-1, 1].map(offset => {
        const label = offset < 0 ? 'Previous request' : 'Next request';
        const control = make('button');
        control.type = 'button';
        control.className = 'quiet';
        control.title = label;
        control.setAttribute('aria-label', label);
        const chevron = make('span');
        chevron.className = 'picker-section-chevron';
        control.append(chevron);
        control.onclick = () => select(offset);
        return control;
    });
    pager.append(previous, position, next);

    function watchSlide(leaving) {
        const current = slide = {};
        reveal.setAttribute('data-sliding', '');
        // Let the transcript finish moving the live card before asking Chromium for layout.
        queueMicrotask(() => {
            const settle = () => {
                leaving?.remove();
                if (slide !== current) return;
                slide = undefined;
                reveal.removeAttribute('data-sliding');
            };
            if (slide !== current) {
                leaving?.remove();
                return;
            }
            const transition = reveal.getAnimations().find(animation => animation.transitionProperty === 'grid-template-rows');
            settleMotion(transition, settle);
        });
    }

    function render(fallbackIndex = 0, closingCard) {
        const view = getView();
        const ids = [...view.pending];
        const selected = ids.indexOf(view.selectedRequestId);
        const index = selected < 0 ? Math.min(fallbackIndex, ids.length - 1) : selected;
        view.selectedRequestId = ids[index];
        const card = view.cards.get(view.selectedRequestId);
        const replacing = card?.parentElement !== list;
        const wasOpen = !reveal.inert;
        const hadContent = list.firstElementChild !== null;
        const animate = motionAllowed();
        const from = animate && replacing && card && closingCard?.parentElement === list && !isLoading() && !slide
            ? measureBlockSize(reveal) : 0;
        if (replacing) resize?.cancel();
        reveal.inert = !card;
        reveal.dataset.open = String(Boolean(card));
        let leaving;
        if (card && replacing) {
            list.replaceChildren(card);
        } else if (!card) {
            if (animate && closingCard?.parentElement === list) {
                // The live card returns to the transcript; only its visual copy slides away.
                leaving = closingCard.cloneNode(true);
                list.replaceChildren(leaving);
            } else {
                list.replaceChildren();
            }
        }
        if (ids.length < 2) {
            pager.remove();
        } else {
            position.textContent = `${index + 1}/${ids.length}`;
            previous.disabled = index === 0;
            next.disabled = index === ids.length - 1;
            const heading = card.firstElementChild;
            if (pager.parentElement !== heading) heading.append(pager);
        }
        if (replacing) resize = animateBlockSize(reveal, from);
        if (card && replacing && hadContent) list.scrollTop = 0;
        if (animate && wasOpen !== Boolean(card)) {
            watchSlide(leaving);
        } else if (!animate && slide) {
            slide = undefined;
            reveal.removeAttribute('data-sliding');
        }
    }

    function select(offset) {
        const view = getView();
        const ids = [...view.pending];
        const id = ids[ids.indexOf(view.selectedRequestId) + offset];
        if (id === undefined) return;
        view.selectedRequestId = id;
        render();
        afterSwitch();
        const [control, fallback] = offset < 0 ? [previous, next] : [next, previous];
        (control.disabled ? fallback : control).focus({ preventScroll: true });
    }

    return render;
}
