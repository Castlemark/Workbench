import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { requireValue } from './errors.mjs';

const imageExtensions = new Map([
    ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'], ['image/webp', 'webp']
]);
const maxImageBytes = 10 * 1024 * 1024;
const maxCachedImageBytes = 64 * 1024 * 1024;

export function createChatMediaStore() {
    const files = new Map();
    const images = new Map();
    let cachedImageBytes = 0;

    function image(sessionId, name, mimeType, data) {
        if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
        const extension = imageExtensions.get(mimeType);
        if (!extension || typeof data !== 'string' || !data.length
            || data.length > Math.ceil(maxImageBytes / 3) * 4 || data.length % 4
            || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
        const bytes = Buffer.from(data, 'base64');
        if (!bytes.length || bytes.length > maxImageBytes) return null;
        const media = { id: randomUUID(), sessionId, name: name ?? `screenshot.${extension}`, preview: 'image' };
        images.set(media.id, { sessionId, bytes, mimeType });
        cachedImageBytes += bytes.length;
        while (cachedImageBytes > maxCachedImageBytes || images.size > 256) {
            const [oldest, record] = images.entries().next().value;
            cachedImageBytes -= record.bytes.length;
            images.delete(oldest);
        }
        return media;
    }

    function file(sessionId, filename, name, mimeType) {
        const preview = /\.(md|markdown)$/i.test(name) || mimeType === 'text/markdown' ? 'markdown'
            : mimeType.startsWith('text/') || /\.txt$/i.test(name) ? 'text' : null;
        const media = { id: randomUUID(), sessionId, name, preview };
        const record = { sessionId, filename, media, mimeType: 'application/octet-stream' };
        files.set(media.id, record);
        files.set(filename, record);
    }

    function attachment(sessionId, item, name) {
        if (item.type === 'blob') return image(sessionId, name, item.mimeType, item.data);
        const record = item.type === 'file' && files.get(item.path);
        return record?.sessionId === sessionId ? record.media : null;
    }

    async function read(sessionId, id) {
        const record = images.get(id) ?? files.get(id);
        requireValue(record?.sessionId === sessionId && (!record.media || record.media.id === id),
            'Attachment is no longer available.', 'NOT_FOUND');
        return { mimeType: record.mimeType, bytes: record.bytes ?? await readFile(record.filename) };
    }

    return { image, file, attachment, read };
}
