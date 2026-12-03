import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { requireValue } from './errors.mjs';

export const projectSetupSkill = 'mattpocock-skills:setup-matt-pocock-skills';

export function createProjectSkillSetup(repo, hub, attemptFile) {
    let sessionId;
    let changing;

    async function clear() {
        await unlink(attemptFile);
        sessionId = undefined;
    }

    async function recover() {
        try {
            sessionId = (await readFile(attemptFile, 'utf8')).trim();
        } catch (error) {
            if (error.code === 'ENOENT') return;
            throw error;
        }
        requireValue(/^[\w.-]+$/.test(sessionId), 'The local repository setup attempt is invalid.', 'SETUP_STATE_INVALID');
        if (!await hub.hasSession(sessionId)) await clear();
    }

    async function change(kind, action) {
        const operation = Promise.resolve().then(action);
        changing = { kind, operation };
        try {
            return await operation;
        } finally {
            changing = undefined;
        }
    }

    async function configured() {
        const files = await Promise.all(['issue-tracker.md', 'domain.md'].map(async name => {
            try {
                return (await readFile(path.join(repo, 'docs', 'agents', name), 'utf8')).trim();
            } catch (error) {
                if (error.code === 'ENOENT') return '';
                throw error;
            }
        }));
        return files.every(Boolean);
    }

    async function status() {
        const ready = !changing && !sessionId && await configured();
        if (!ready || changing || sessionId) {
            return { skill: projectSetupSkill, sessionId: changing?.kind === 'start' ? null : sessionId ?? null };
        }
        return null;
    }

    async function requireReady() {
        requireValue(!await status(), 'Finish setting up the repository skills before starting a workflow.', 'SETUP_REQUIRED');
    }

    return {
        recover, status, requireReady, ownsSession: id => id === sessionId,
        async settle() {
            await changing?.operation.then(() => {}, () => {}); // The initiating request reports the error.
        },
        async start({ settings, note, attachments }) {
            requireValue(!changing && !sessionId, 'A repository setup session already exists.', 'SESSION_BUSY');
            return change('start', async () => {
                requireValue(!await configured(), 'Repository skills are already configured. Refresh the dashboard.', 'SETUP_REQUIRED');
                const prompt = `The user clicked "Set up repository skills" in Workbench, which invoked the "${projectSetupSkill}" skill.\n\nConfigure this repository. Follow the skill's confirmation steps and stop after setup.`;
                requireValue(note === undefined || (typeof note === 'string' && note.length <= 12000), 'The message must be text of at most 12000 characters.');
                try {
                    await hub.start({
                        settings, prompt: note ? `${prompt}\n\nMessage from the user for this step:\n\n${note}` : prompt,
                        skill: projectSetupSkill, attachments,
                        generatedRequest: { kind: 'setup', title: 'Set up repository skills', promptLength: prompt.length, noteLength: note?.length },
                        acquireSessionId: async () => {
                            const id = randomUUID();
                            await mkdir(path.dirname(attemptFile), { recursive: true });
                            const temporary = `${attemptFile}.tmp`;
                            await writeFile(temporary, id);
                            await rename(temporary, attemptFile);
                            sessionId = id;
                            return id;
                        }
                    });
                    return { sessionId };
                } catch (error) {
                    if (sessionId && error.code !== 'DELIVERY_FAILED') {
                        try {
                            await hub.remove(sessionId, { strict: true, allowMissing: true });
                            await clear();
                        } catch (cleanupError) {
                            throw new AggregateError([error, cleanupError], `${error.message} Could not delete the setup session: ${cleanupError.message}`);
                        }
                    }
                    throw error;
                }
            });
        },
        async finish() {
            requireValue(!changing && sessionId, 'There is no setup session to finish.', 'INVALID_STEP');
            return change('finish', async () => {
                requireValue(await configured(), 'Setup is not finished. Ask the agent to write docs/agents/issue-tracker.md and docs/agents/domain.md, then try again.', 'SETUP_REQUIRED');
                await hub.remove(sessionId, { strict: true, requireIdle: true, allowMissing: true });
                await clear();
            });
        }
    };
}
