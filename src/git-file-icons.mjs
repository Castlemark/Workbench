import { gitFileStatus } from './git-status.mjs';

export async function loadGitFileIcons() {
    const response = await fetch('/material-icons.json');
    if (!response.ok) throw new Error(`Icon theme request failed (${response.status}).`);
    const theme = await response.json();

    function pathFor(id) {
        const path = Object.hasOwn(theme.iconDefinitions, id) && theme.iconDefinitions[id].iconPath;
        if (!path || !/^\.\/\.\.\/icons\/[a-zA-Z0-9._-]+\.svg$/.test(path)) {
            throw new Error(`Icon theme has no valid icon for ${id}.`);
        }

        return `/material-icons/${path.slice(path.lastIndexOf('/') + 1)}`;
    }

    function lookup(map, path) {
        const parts = path.toLowerCase().split('/');
        const name = parts.at(-1);
        const parent = parts.at(-2);
        const key = `${parent}/${name}`;
        return (parent && Object.hasOwn(map, key) && map[key]) || (Object.hasOwn(map, name) && map[name]);
    }

    return {
        folder(path, open) {
            const map = open ? theme.folderNamesExpanded : theme.folderNames;
            return pathFor(lookup(map, path) || (open ? theme.folderExpanded : theme.folder));
        },
        file(path) {
            const parts = path.toLowerCase().split('/');
            const name = parts.at(-1);
            let id = lookup(theme.fileNames, path);
            for (let dot = name.indexOf('.'); !id && dot >= 0; dot = name.indexOf('.', dot + 1)) {
                const extension = name.slice(dot + 1);
                const key = `${parts.at(-2)}/${extension}`;
                id = (parts.length > 1 && Object.hasOwn(theme.fileExtensions, key) && theme.fileExtensions[key])
                    || (Object.hasOwn(theme.fileExtensions, extension) && theme.fileExtensions[extension]);
            }
            return pathFor(id || theme.file);
        }
    };
}

export function appendGitFileLabel(button, file, icons, side) {
    if (icons) addGitFileIcon(button, file.path, icons);
    const label = document.createElement('span');
    label.className = 'git-tree-name';
    label.textContent = file.name ?? file.path;
    button.append(label);
    const status = gitFileStatus(file, side);
    if (status) {
        const badge = document.createElement('span');
        badge.className = 'git-tree-file-status';
        badge.textContent = status.letter;
        badge.setAttribute('aria-hidden', 'true');
        button.dataset.gitStatus = status.color;
        button.append(badge);
    }
}

export function addGitFileIcon(button, path, icons) {
    const icon = document.createElement('img');
    icon.className = 'git-tree-icon';
    icon.alt = '';
    icon.src = icons.file(path);
    button.prepend(icon);
}

export function styleGitFileAction(button, label, symbol) {
    button.classList.add('quiet', 'git-file-icon-action');
    button.setAttribute('aria-label', label);
    button.title = label;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(svg.namespaceURI, 'use');
    use.setAttribute('href', `#${symbol}`);
    svg.append(use);
    button.replaceChildren(svg);
    return button;
}

export function appendGitFileRow(row, label, actions) {
    const badge = label.querySelector('.git-tree-file-status');
    if (badge) row.dataset.gitStatus = label.dataset.gitStatus;
    row.style.setProperty('--git-action-count', String(actions.childElementCount));
    row.append(label, actions);
    if (badge) row.append(badge);
}
