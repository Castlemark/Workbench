export const historyColumns = {
    date: { label: 'Date', visible: true, width: 132 },
    author: { label: 'Author', visible: true, width: 120 },
    hash: { label: 'Commit', visible: true, width: 72 }
};

export function historyDisplay(value = {}) {
    return {
        lines: value?.lines !== false,
        remotes: value?.remotes !== false,
        columns: Object.fromEntries(Object.entries(historyColumns).map(([key, defaults]) => {
            const entry = value?.columns?.[key];
            return [key, {
                visible: typeof entry?.visible === 'boolean' ? entry.visible : defaults.visible,
                width: Number.isInteger(entry?.width) && entry.width >= 48 && entry.width <= 480 ? entry.width : defaults.width
            }];
        }))
    };
}
