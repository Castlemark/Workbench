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

export function gitFileStatus(file, side) {
    const index = file.index ?? ' ';
    const worktree = file.worktree ?? ' ';
    const pair = index + worktree;
    if (!side && file.kind === 'submodule') return { letter: 'S', color: 'submodule', text: 'Submodule' };
    if (['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(pair)) {
        return { letter: '!', color: 'conflicting', text: 'Conflicted' };
    }
    if (pair === '??') return { letter: 'U', color: 'untracked', text: 'Untracked' };
    const code = side === 'staged' ? index : side === 'unstaged' ? worktree
        : worktree !== ' ' ? worktree : index;
    const statuses = {
        M: ['modified', 'Modified'], A: ['added', 'Added'], D: ['deleted', 'Deleted'],
        R: ['renamed', 'Renamed'], C: ['renamed', 'Copied'], T: ['modified', 'Type changed']
    };
    if (code === ' ' || !code) return undefined;
    const status = statuses[code];
    if (!status) throw new Error(`Unknown Git status: ${pair}`);
    return { letter: code, color: status[0], text: status[1] };
}

export function appendGitFileLabel(button, file, icons, side) {
    if (icons) {
        const icon = document.createElement('img');
        icon.className = 'git-tree-icon';
        icon.alt = '';
        icon.src = icons.file(file.path);
        button.append(icon);
    }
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
