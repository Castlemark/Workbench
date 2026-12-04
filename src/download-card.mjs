const phases = {
    downloading: 'Downloading…', installing: 'Installing…', verifying: 'Verifying…',
    restoring: 'Restoring…', building: 'Building…'
};

function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
}

export function createDownloadCard(data, answer) {
    const build = data.action === 'build';
    const restore = data.action === 'restore';
    const card = element('div', undefined, 'chat-card download');
    const heading = element('div', undefined, 'chat-request-heading');
    heading.append(element('p', build ? 'BUILD APPROVAL' : restore ? 'RESTORE APPROVAL' : 'DOWNLOAD REQUEST', 'eyebrow'), element('h3', data.title));
    const status = element('p', undefined, 'hint');
    status.setAttribute('role', 'status');
    const actions = element('div', undefined, 'dialog-actions');
    const button = (text, className, decision) => {
        const node = element('button', text, className);
        node.type = 'button';
        node.onclick = () => answer(card, decision);
        return node;
    };
    const cancel = button('Cancel', 'quiet', 'cancel');
    const decline = button('Decline', 'quiet', 'decline');
    const approve = button(build ? 'Approve build and network access' : restore ? 'Approve restore and network access' : 'Download', 'primary', 'approve');
    card.setDownloadPhase = phase => {
        status.textContent = phases[phase] ?? '';
        if (phase && actions.firstChild !== cancel) actions.replaceChildren(cancel);
        else if (!phase && actions.firstChild !== decline) actions.replaceChildren(decline, approve);
    };
    card.append(heading, element('p', data.reason, 'hint'), element('p', `Source: ${data.source}`, 'hint'), status, actions);
    card.setDownloadPhase(data.phase);
    return card;
}
