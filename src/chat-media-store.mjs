import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { requireValue } from './errors.mjs';
import { maxChatAttachmentBytes } from './chat-attachment-limits.mjs';

const imageExtensions = new Map([
    ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'], ['image/webp', 'webp']
]);
const maxCachedImageBytes = 64 * 1024 * 1024;
const maxCachedImages = 256;

export function createChatMediaStore() {
    const imageKey = randomBytes(32);
    const files = new Map();
    const images = new Map();
    const aliases = new Map();
    const records = new Map();
    let cachedImageBytes = 0;

    function deleteImage(id) {
        cachedImageBytes -= images.get(id).bytes.length;
        images.delete(id);
        records.delete(id);
        for (const [key, alias] of aliases) {
            if (alias === id) aliases.delete(key);
        }
    }

    function image(sessionId, { assetId, mimeType, data }, name) {
        const key = typeof assetId === 'string' ? JSON.stringify([sessionId, assetId]) : null;
        if (key !== null) {
            const record = images.get(aliases.get(key));
            if (record) return { ...record.media, name: name ?? record.media.name };
        }
        if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
        const extension = imageExtensions.get(mimeType);
        if (!extension || typeof data !== 'string' || !data.length
            || data.length > Math.ceil(maxChatAttachmentBytes / 3) * 4 || data.length % 4
            || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
        const bytes = Buffer.from(data, 'base64');
        if (!bytes.length || bytes.length > maxChatAttachmentBytes) return null;
        // The same bytes can arrive inline, in a binary asset, or in replay.
        const id = createHmac('sha256', imageKey).update(JSON.stringify([sessionId, mimeType])).update(bytes).digest('hex');
        const media = { id, sessionId, name: `screenshot.${extension}`, preview: 'image' };
        if (!images.has(id)) {
            const record = { media, bytes, mimeType };
            records.set(id, record);
            images.set(id, record);
            cachedImageBytes += bytes.length;
            while (cachedImageBytes > maxCachedImageBytes || images.size > maxCachedImages) {
                deleteImage(images.keys().next().value);
            }
        }
        if (key !== null) {
            aliases.set(key, id);
            if (aliases.size > maxCachedImages) aliases.delete(aliases.keys().next().value);
        }
        return { ...media, name: name ?? media.name };
    }

    function file(sessionId, filename, name, mimeType) {
        const key = JSON.stringify([sessionId, filename]);
        if (files.has(key)) return;
        const preview = /\.(md|markdown)$/i.test(name) || mimeType === 'text/markdown' ? 'markdown'
            : mimeType.startsWith('text/') || /\.txt$/i.test(name) ? 'text' : null;
        const media = { id: randomUUID(), sessionId, name, preview };
        const record = { filename, media, mimeType: 'application/octet-stream' };
        files.set(key, record);
        records.set(media.id, record);
    }

    function attachment(sessionId, item, name) {
        if (item.type === 'blob' || item.type === 'image') return image(sessionId, item, name);
        if (item.type !== 'file' || typeof item.path !== 'string') return null;
        return files.get(JSON.stringify([sessionId, item.path]))?.media ?? null;
    }

    async function read(sessionId, id) {
        const record = records.get(id);
        const message = 'Attachment is no longer available.';
        requireValue(record && record.media.sessionId === sessionId, message, 'NOT_FOUND');
        const bytes = record.bytes ?? await readFile(record.filename).catch(error => {
            requireValue(error.code !== 'ENOENT', message, 'NOT_FOUND');
            throw error;
        });
        requireValue(records.get(id) === record, message, 'NOT_FOUND');
        return { mimeType: record.mimeType, bytes };
    }

    async function remove(sessionId) {
        const deletes = [];
        for (const [key, { filename, media }] of files) {
            if (media.sessionId !== sessionId) continue;
            files.delete(key);
            records.delete(media.id);
            deletes.push(rm(filename, { force: true }));
        }
        for (const [id, { media }] of images) {
            if (media.sessionId === sessionId) deleteImage(id);
        }
        await Promise.all(deletes);
    }

    function clear() {
        // Project shutdown removes the attachment directory after stopping the hub.
        files.clear();
        records.clear();
        images.clear();
        aliases.clear();
        cachedImageBytes = 0;
    }

    return { file, attachment, read, remove, clear };
}
