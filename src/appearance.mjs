export const appearances = ['dark', 'light', 'system'];
export const contrasts = ['system', 'high'];

export function resolveAppearance(settings) {
    return {
        appearance: appearances.includes(settings?.appearance) ? settings.appearance : 'dark',
        contrast: contrasts.includes(settings?.contrast) ? settings.contrast : 'system'
    };
}
