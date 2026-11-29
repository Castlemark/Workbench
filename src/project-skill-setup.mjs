import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { requireValue } from './errors.mjs';

export const projectSetupSkill = 'mattpocock-skills:setup-matt-pocock-skills';

export function createProjectSkillSetup(repo, hub) {
    let sessionId;
    let changing = false;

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
        if (changing || sessionId || !await configured()) return { skill: projectSetupSkill, sessionId: sessionId ?? null };
        return null;
    }

    async function requireReady() {
        requireValue(!await status(), 'Finish setting up the repository skills before starting a workflow.', 'SETUP_REQUIRED');
    }

    return {
        status, requireReady, ownsSession: id => id === sessionId,
        async start({ settings, note, attachments }) {
            requireValue(!changing && !sessionId, 'A repository setup session already exists.', 'SESSION_BUSY');
            changing = true;
            try {
                requireValue(!await configured(), 'Repository skills are already configured. Refresh the dashboard.', 'SETUP_REQUIRED');
                const prompt = `The user clicked "Set up repository skills" in Workbench, which invoked the "${projectSetupSkill}" skill.\n\nConfigure this repository. Follow the skill's confirmation steps and stop after setup.`
                    + (note ? `\n\nMessage from the user for this step:\n\n${note}` : '');
                ({ sessionId } = await hub.start({ settings, prompt, skill: projectSetupSkill, attachments }));
                return { sessionId };
            } catch (error) {
                if (error.code === 'DELIVERY_FAILED' && error.sessionId) sessionId = error.sessionId;
                else if (error.sessionId) {
                    try {
                        await hub.remove(error.sessionId, { strict: true });
                    } catch (cleanupError) {
                        throw new AggregateError([error, cleanupError], `${error.message} Could not delete the setup session: ${cleanupError.message}`);
                    }
                }
                throw error;
            } finally {
                changing = false;
            }
        },
        async finish() {
            requireValue(!changing && sessionId, 'There is no setup session to finish.', 'INVALID_STEP');
            changing = true;
            try {
                requireValue(await configured(), 'Setup is not finished. Ask the agent to write docs/agents/issue-tracker.md and docs/agents/domain.md, then try again.', 'SETUP_REQUIRED');
                await hub.remove(sessionId, { strict: true, requireIdle: true });
                sessionId = undefined;
            } finally {
                changing = false;
            }
        }
    };
}
