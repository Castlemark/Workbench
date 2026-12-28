export const maxChatAttachments = 10;
export const maxChatFileBytes = 10 * 1024 * 1024;
export const maxChatAttachmentBytes = 18 * 1024 * 1024;

export function isChatImage(mimeType) {
    return /^image\/(png|jpe?g|gif|webp)$/.test(mimeType);
}
