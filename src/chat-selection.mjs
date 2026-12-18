import { installContextMenu, isContextMenuKey, menuItem } from './context-menu.mjs';

function selectionAnchor(selection, range, element) {
    const backward = selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const anchor = document.createRange();
    // A browser selection can end in whitespace or at a block boundary.
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!range.intersectsNode(node)) continue;
        const start = node === range.startContainer ? range.startOffset : 0;
        const end = node === range.endContainer ? range.endOffset : node.length;
        const selected = node.data.slice(start, end);
        const trimmed = selected.trimEnd();
        if (!trimmed || !node.parentElement.checkVisibility() || getComputedStyle(node.parentElement).userSelect === 'none') continue;
        anchor.setStart(node, start + (backward ? selected.search(/\S/) : trimmed.length));
        anchor.collapse(true);
        if (backward) break;
    }
    return anchor.getBoundingClientRect().height ? anchor : range;
}

export function installChatSelection(log, input, showError) {
    const menu = document.querySelector('#chat-selection-menu');
    const status = document.querySelector('#chat-selection-status');
    const { show, hide } = installContextMenu(menu, log);
    let text;
    let dragging = false;

    const quote = menuItem('Quote', {}, () => {
        hide();
        const end = input.value.length;
        const separator = end && !input.value.endsWith('\n') ? '\n' : '';
        const insertion = `${separator}> ${text.replaceAll('\n', '\n> ')}\n\n`;
        if (end + insertion.length > input.maxLength) {
            showError('The quote does not fit in the message. Shorten the draft or select less text.');
            return;
        }
        input.setRangeText(insertion, end, end, 'end');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
        input.scrollTop = input.scrollHeight;
        status.textContent = 'Quoted selection inserted.';
    });
    const copy = menuItem('Copy', {}, async () => {
        hide();
        try {
            await navigator.clipboard.writeText(text);
            status.textContent = 'Selected response text copied.';
        } catch (error) {
            showError(`Cannot copy: ${error.message}`);
        }
    });
    menu.append(quote, document.createElement('hr'), copy);

    function sync() {
        quote.disabled = input.disabled || input.readOnly;
    }

    function present(event) {
        const selection = window.getSelection();
        if (!selection.rangeCount || selection.isCollapsed) return hide();
        const range = selection.getRangeAt(0);
        const node = range.commonAncestorContainer;
        const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
        const response = element?.closest('.chat-message.assistant:not(.chat-progress), .chat-reasoning > .markdown-body');
        if (!log.contains(response) || element.closest('button, input, textarea, [contenteditable], .chat-timestamp')
            || (event?.type === 'contextmenu' && !response.contains(event.target))) return hide();
        text = selection.toString().trimEnd();
        if (!text) return hide();
        event?.preventDefault();
        status.textContent = '';
        sync();
        show(log, { focus: Boolean(event), anchor: selectionAnchor(selection, range, element) });
    }

    log.addEventListener('pointerdown', event => {
        if (event.button === 0 && event.isPrimary) dragging = true;
    });
    window.addEventListener('pointerup', event => {
        if (!dragging || !event.isPrimary) return;
        dragging = false;
        // Let the selecting click finish native popover dismissal before opening the menu.
        requestAnimationFrame(() => {
            if (!dragging && log.checkVisibility() && !menu.matches(':popover-open')) present();
        });
    });
    window.addEventListener('pointercancel', () => { dragging = false; });
    document.addEventListener('selectionchange', () => {
        if (dragging || menu.contains(document.activeElement)) return;
        if (log.contains(window.getSelection().anchorNode)) present();
        else hide();
    });
    log.addEventListener('contextmenu', present);
    log.addEventListener('keydown', event => {
        if (isContextMenuKey(event)) present(event);
    });
    return { hide, sync, get open() { return menu.matches(':popover-open'); } };
}
