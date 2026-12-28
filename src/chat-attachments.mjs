import { isChatImage, maxChatAttachments, maxChatAttachmentBytes, maxChatFileBytes } from './chat-attachment-limits.mjs';

const maxResizeInputBytes = 64 * 1024 * 1024;

function readFile(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });
}

async function fitImage(file, budget) {
    if (file.size > maxResizeInputBytes) throw new Error('Resize images larger than 64 MB before attaching them.');
    const mimeType = file.type === 'image/gif' ? 'image/png' : file.type === 'image/jpg' ? 'image/jpeg' : file.type;
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    try {
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Image resizing is unavailable.');
        let scale = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height));
        while (true) {
            canvas.width = Math.max(1, Math.floor(bitmap.width * scale));
            canvas.height = Math.max(1, Math.floor(bitmap.height * scale));
            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            const copy = await new Promise(resolve => canvas.toBlob(resolve, mimeType, 0.9));
            if (!copy || copy.type !== mimeType) throw new Error('Could not encode a smaller copy.');
            if (copy.size <= budget) return copy;
            if (canvas.width === 1 && canvas.height === 1) throw new Error('The image cannot fit in the remaining attachment space.');
            scale *= Math.min(0.9, Math.sqrt(budget / copy.size));
        }
    } finally {
        bitmap.close();
        canvas.width = canvas.height = 0;
    }
}

export function createComposerAttachments(list, { getScope, canEdit, showError, registerReference }) {
    let files = [];
    function render() {
        list.replaceChildren(...files.map(item => {
            const chip = document.createElement('li');
            chip.className = 'chat-chip';
            if (item.mimeType?.startsWith('image/')) {
                const preview = document.createElement('img');
                preview.src = `data:${item.mimeType};base64,${item.data}`;
                preview.alt = '';
                chip.append(preview);
            }
            const name = document.createElement('span');
            name.textContent = item.name;
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'chat-chip-remove';
            remove.textContent = '\u00d7';
            remove.setAttribute('aria-label', `Remove ${item.name}`);
            remove.onclick = () => removeFiles([item]);
            chip.append(name);
            if (item.reference || item.resized) {
                const note = document.createElement('span');
                note.className = 'chat-chip-detail';
                note.textContent = item.reference ? 'File reference' : 'Resized copy';
                note.title = item.reference ? 'Uses the original file, not a copy.'
                    : 'Only the first frame is attached if the original is animated.';
                chip.append(note);
            }
            chip.append(remove);
            return chip;
        }));
        list.hidden = files.length === 0;
    }

    function removeFiles(sent) {
        files = files.filter(file => !sent.includes(file));
        render();
    }

    function remainingBytes() {
        return maxChatAttachmentBytes - files.reduce((sum, item) => sum + (item.size ?? 0), 0);
    }

    function hasSpace() {
        if (files.length < maxChatAttachments) return true;
        showError(`Attach at most ${maxChatAttachments} files.`);
        return false;
    }

    return {
        snapshot: () => [...files],
        clear: () => removeFiles(files),
        remove: removeFiles,
        async add(incoming, { preferReference = false } = {}) {
            if (!canEdit()) return 0;
            const scope = getScope();
            const starting = scope.starting;
            const current = () => getScope() === scope && scope.starting === starting && canEdit();
            showError(null);
            let added = 0;
            for (const file of incoming) {
                if (!hasSpace()) break;
                const image = isChatImage(file.type);
                if (!image && preferReference && registerReference) {
                    let item;
                    try {
                        item = await registerReference(file);
                    } catch (failure) {
                        if (!current()) return added;
                        showError(`Cannot reference "${file.name}": ${failure.message}`);
                        continue;
                    }
                    if (!current()) return added;
                    if (item) {
                        if (!hasSpace()) break;
                        files.push(item);
                        added += 1;
                        render();
                        continue;
                    }
                }
                const budget = remainingBytes();
                const totalError = `"${file.name}" does not fit (18 MB in total). Remove an attachment or choose a smaller file.`;
                if (!image && file.size > maxChatFileBytes) {
                    showError(`"${file.name}" is too large (10 MB per non-image file).`);
                    continue;
                }
                if (file.size > budget && (!image || budget === 0)) {
                    showError(totalError);
                    continue;
                }
                let prepared = file;
                let data;
                try {
                    if (file.size > budget) prepared = await fitImage(file, budget);
                    if (!current()) return added;
                    data = await readFile(prepared);
                } catch (failure) {
                    if (!current()) return added;
                    showError(`Cannot attach "${file.name}": ${failure.message}`);
                    continue;
                }
                if (!current()) return added;
                if (!hasSpace()) break;
                if (prepared.size > remainingBytes()) {
                    showError(totalError);
                    continue;
                }
                const extension = (prepared.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
                const name = file.name && file.name !== 'image.png'
                    ? (file.type === 'image/gif' && prepared !== file ? `${file.name.replace(/\.gif$/i, '')}.png` : file.name)
                    : `pasted-${new Date().toISOString().replace(/[:.]/g, '-')}.${extension}`;
                files.push({ name, mimeType: prepared.type || 'application/octet-stream', size: prepared.size, data, resized: prepared !== file });
                added += 1;
                render();
            }
            return added;
        }
    };
}
