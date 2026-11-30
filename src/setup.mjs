import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { WorkbenchError } from './store.mjs';
import { workflows } from './workflows.mjs';
import { projectSetupSkill } from './project-skill-setup.mjs';

const pluginPrefix = 'mattpocock-skills:';
const requiredSkills = [...new Set([projectSetupSkill, ...workflows.flatMap(workflow => workflow.steps.map(step => step.skill))])].sort();
const requiredCommands = new Map(requiredSkills.map(skill => [skill.includes(':') ? skill : `${pluginPrefix}${skill}`, skill]));
const marketplaceName = 'mattpocock';
const marketplaceSource = 'mattpocock/skills';
const pluginName = 'mattpocock-skills';
const pluginSpec = `${pluginName}@${marketplaceName}`;
const runFile = promisify(execFile);

export async function inspectSetup(client) {
    const [auth, { skills }] = await Promise.all([
        client.getAuthStatus(),
        client.rpc.skills.discover({ projectPaths: [] })
    ]);
    const available = new Set(skills.filter(skill => skill.source === 'plugin' && skill.enabled && skill.userInvocable)
        .map(skill => skill.commandName));
    const missingSkills = [...requiredCommands].filter(([command]) => !available.has(command)).map(([, skill]) => skill);
    const authenticated = Boolean(auth.isAuthenticated);
    return { authenticated, missingSkills, ready: authenticated && missingSkills.length === 0 };
}

export async function signInToCopilot({ signal } = {}) {
    const candidates = process.platform === 'win32' && process.env.LOCALAPPDATA
        ? [path.join(process.env.LOCALAPPDATA, 'GitHubCopilotCLI', 'copilot.exe')]
        : process.platform === 'darwin' ? ['/opt/homebrew/bin/copilot', '/usr/local/bin/copilot'] : [];
    for (const executable of [...candidates, 'copilot']) {
        try {
            await runFile(executable, ['login', '--web-flow'], { signal, windowsHide: true, timeout: 300000 });
            return;
        } catch (error) {
            if (signal?.aborted) {
                throw error;
            }
            if (error.code === 'ENOENT') {
                continue;
            }
            throw new WorkbenchError('SETUP_ACTION_FAILED', error.killed
                ? 'GitHub sign-in timed out. Try again and finish authorizing in your browser.'
                : 'GitHub sign-in did not finish. Check the browser prompt and try again.');
        }
    }
    throw new WorkbenchError('CLI_NOT_FOUND', 'Copilot CLI was not found. Get Copilot CLI, then try signing in again.');
}

export function createSetupActions({ checkSetup, signIn, installSkills, reportError }) {
    let job;
    let signInError = null;
    let installing = false;
    const signInStatus = () => ({ pending: Boolean(job), error: signInError });
    const read = async () => ({ ...await checkSetup(), signIn: signInStatus() });

    function startSignIn() {
        if (installing) {
            throw new WorkbenchError('SETUP_ACTION_FAILED', 'Wait for skills setup to finish before signing in.');
        }
        if (!job) {
            signInError = null;
            const controller = new AbortController();
            const done = Promise.resolve().then(() => signIn({ signal: controller.signal })).catch(error => {
                if (controller.signal.aborted) {
                    return;
                }
                if (error instanceof WorkbenchError) {
                    signInError = { code: error.code, message: error.message };
                } else {
                    reportError(error);
                    signInError = { code: 'SETUP_ACTION_FAILED', message: 'Could not start GitHub sign-in. Try again.' };
                }
            }).finally(() => { job = undefined; });
            job = { controller, done };
        }
    }

    async function cancelSignIn() {
        if (job) {
            job.controller.abort();
            await job.done;
        }
    }

    return {
        checkSetup: read,
        signInStatus,
        cancelSignIn,
        signIn() {
            startSignIn();
            return read();
        },
        async installSkills() {
            if (job || installing) {
                throw new WorkbenchError('SETUP_ACTION_FAILED', 'Wait for the current setup step to finish.');
            }
            installing = true;
            try {
                await installSkills();
                return await read();
            } finally {
                installing = false;
            }
        }
    };
}

export async function installMattPocockSkills(client) {
    const { plugins, skills } = client.rpc;
    const { plugins: installed } = await plugins.list();
    const existing = installed.find(plugin => plugin.name === pluginName && plugin.marketplace === marketplaceName);
    const { marketplaces } = await plugins.marketplaces.list();
    const marketplace = marketplaces.find(candidate => candidate.name === marketplaceName);
    if (marketplace && marketplace.source !== `GitHub: ${marketplaceSource}`) {
        throw new WorkbenchError('SETUP_ACTION_FAILED', 'The registered mattpocock marketplace does not point to the official GitHub repository.');
    }
    if (!marketplace) {
        await plugins.marketplaces.add({ source: marketplaceSource });
    }
    if (!existing) {
        await plugins.install({ source: pluginSpec });
    } else if (existing.enabled) {
        await plugins.update({ name: pluginSpec });
    } else {
        await plugins.enable({ names: [pluginSpec] });
    }
    const { skills: discovered } = await skills.discover({ projectPaths: [] });
    for (const skill of discovered) {
        if (skill.source === 'plugin' && requiredCommands.has(skill.commandName) && skill.userInvocable && !skill.enabled) {
            await skills.config.setSkillDisabled({ name: skill.name, disabled: false });
        }
    }
}

export async function requireSetup(checkSetup) {
    const { ready } = await checkSetup();
    if (!ready) {
        throw new WorkbenchError('SETUP_REQUIRED', 'Sign in to GitHub Copilot and enable the required Matt Pocock skills before opening a project.');
    }
}
