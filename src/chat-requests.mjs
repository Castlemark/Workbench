import { animateBlockSize, measureBlockSize } from './motion.mjs';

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

    function fitPermissionActions() {
        const row = list.querySelector('.permission-row');
        if (!row) return;
        const card = row.parentElement;
        card.removeAttribute('data-pin-actions');
        const preview = row.querySelector('pre');
        if (preview) {
            row.removeAttribute('data-stacked');
            const horizontalHeight = row.getBoundingClientRect().height;
            const horizontalWidth = preview.getBoundingClientRect().width;
            row.setAttribute('data-stacked', '');
            const stackedHeight = row.getBoundingClientRect().height;
            const stackedWidth = preview.getBoundingClientRect().width;
            row.toggleAttribute('data-stacked', stackedHeight < horizontalHeight
                || (stackedHeight === horizontalHeight && stackedWidth > horizontalWidth));
        }
        card.toggleAttribute('data-pin-actions', card.offsetHeight > list.clientHeight);
    }

    let listInlineSize;
    new ResizeObserver(([entry]) => {
        const inlineSize = entry.contentBoxSize[0].inlineSize;
        const widthChanged = inlineSize !== listInlineSize;
        listInlineSize = inlineSize;
        if (!reveal.inert && (!slide || widthChanged)) fitPermissionActions();
    }).observe(list);

    function render(fallbackIndex = 0, closingCard) {
        const view = getView();
        const ids = [...view.pending];
        const selected = ids.indexOf(view.selectedRequestId);
        const index = selected < 0 ? Math.min(fallbackIndex, ids.length - 1) : selected;
        view.selectedRequestId = ids[index];
        const card = view.cards.get(view.selectedRequestId);
        const replacing = card?.parentElement !== list;
        const from = replacing && card && closingCard?.parentElement === list && !isLoading()
            && !reveal.getAnimations().some(animation => animation.transitionProperty === 'grid-template-rows')
            ? measureBlockSize(reveal) : 0;
        if (replacing) resize?.cancel();
        reveal.inert = !card;
        reveal.dataset.open = String(Boolean(card));
        if (card && replacing) {
            list.replaceChildren(card);
            list.scrollTop = 0;
        } else if (!card) {
            if (closingCard?.parentElement === list) {
                // The live card returns to the transcript; only its visual copy slides away.
                const leaving = closingCard.cloneNode(true);
                list.replaceChildren(leaving);
                const slides = reveal.getAnimations();
                if (slides.length) void Promise.allSettled(slides.map(slide => slide.finished)).then(() => leaving.remove());
                else leaving.remove();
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
        if (card && replacing) fitPermissionActions();
        if (replacing) resize = animateBlockSize(reveal, from);
        const nextSlide = reveal.getAnimations().find(animation => animation.transitionProperty === 'grid-template-rows');
        if (slide !== nextSlide) {
            slide = nextSlide;
            reveal.toggleAttribute('data-sliding', Boolean(slide));
            if (nextSlide) {
                const settle = () => {
                    if (slide !== nextSlide) return;
                    slide = undefined;
                    reveal.removeAttribute('data-sliding');
                    if (!reveal.inert) fitPermissionActions();
                };
                void nextSlide.finished.then(settle, settle);
            }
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
