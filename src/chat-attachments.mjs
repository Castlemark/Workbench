const maxFiles = 10;
const maxFileBytes = 10 * 1024 * 1024;
const maxTotalBytes = 18 * 1024 * 1024;

function readFile(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });
}

export function createComposerAttachments(list, { getScope, canEdit, showError }) {
    let files = [];
    function render() {
        list.replaceChildren(...files.map(item => {
            const chip = document.createElement('li');
            chip.className = 'chat-chip';
            if (item.mimeType.startsWith('image/')) {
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
            chip.append(name, remove);
            return chip;
        }));
        list.hidden = files.length === 0;
    }

    function removeFiles(sent) {
        files = files.filter(file => !sent.includes(file));
        render();
    }

    function limitError(file) {
        if (files.length >= maxFiles) return `Attach at most ${maxFiles} files.`;
        if (file.size > maxFileBytes || files.reduce((sum, item) => sum + item.size, 0) + file.size > maxTotalBytes) {
            return `"${file.name}" is too large (10 MB per file, 18 MB in total).`;
        }
        return null;
    }

    return {
        snapshot: () => [...files],
        clear: () => removeFiles(files),
        remove: removeFiles,
        async add(incoming) {
            if (!canEdit()) return 0;
            const scope = getScope();
            const starting = scope.starting;
            showError(null);
            let added = 0;
            for (const file of incoming) {
                const error = limitError(file);
                if (error) {
                    showError(error);
                    if (files.length >= maxFiles) break;
                    continue;
                }
                let data;
                try {
                    data = await readFile(file);
                } catch (failure) {
                    if (getScope() === scope && canEdit()) showError(`Cannot attach "${file.name}": ${failure.message}`);
                    continue;
                }
                if (getScope() !== scope || scope.starting !== starting || !canEdit()) return added;
                const lateError = limitError(file);
                if (lateError) {
                    showError(lateError);
                    continue;
                }
                const name = file.name && file.name !== 'image.png' ? file.name
                    : `pasted-${new Date().toISOString().replace(/[:.]/g, '-')}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
                files.push({ name, mimeType: file.type || 'application/octet-stream', size: file.size, data });
                added += 1;
                render();
            }
            return added;
        }
    };
}
