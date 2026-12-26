const imageTypes = new Map([
    ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
    ['.gif', 'image/gif'], ['.webp', 'image/webp']
]);

export function localImageType(file) {
    const name = file.split(/[\\/]/).at(-1);
    const dot = name.lastIndexOf('.');
    return dot > 0 ? imageTypes.get(name.slice(dot).toLowerCase()) : undefined;
}

export async function decodeImage(blob, alt) {
    const image = document.createElement('img');
    image.alt = alt;
    const url = URL.createObjectURL(blob);
    try {
        image.src = url;
        await image.decode();
        return image;
    } finally {
        URL.revokeObjectURL(url);
    }
}
