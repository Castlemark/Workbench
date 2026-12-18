// @ts-check
import { randomUUID } from 'node:crypto';

const prefix = 'workbench.request.';
export const attachmentPrompt = 'See the attached files.';
const labels = {
    attachments: 'Attachment-only message',
    message: 'User message',
    'wayfinder-research': 'Automatic Wayfinder research',
    step: 'Skill request',
    setup: 'Skill request',
    resume: 'Session resumed',
    summary: 'Workflow summary request',
    roadmap: 'Roadmap proposal request'
};

// Copilot persists clientTurnId in user.message, including when a session is reopened.
export function generatedTurnId(request, turnId = randomUUID()) {
    return `${prefix}${Buffer.from(JSON.stringify({ ...request, turnId })).toString('base64url')}`;
}

export function readGeneratedTurn(id) {
    if (typeof id !== 'string' || !id.startsWith(prefix)) return null;
    try {
        const { kind, title, skill, promptLength, noteLength, turnId, workId, stepId } =
            JSON.parse(Buffer.from(id.slice(prefix.length), 'base64url').toString('utf8'));
        if (!Object.hasOwn(labels, kind) || typeof turnId !== 'string') return null;
        const step = kind === 'step' && typeof workId === 'string' && typeof stepId === 'string' ? { workId, stepId } : {};
        return { turnId, request: { kind, label: labels[kind], title, skill, promptLength, noteLength, ...step } };
    } catch (error) {
        if (error instanceof SyntaxError || error instanceof TypeError) return null;
        throw error;
    }
}
