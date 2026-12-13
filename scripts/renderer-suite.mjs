import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const chatProbes = new Map([
    ['chat-transitions', 'transitions'],
    ['chat-summary-layout', 'summary-layout']
]);
const available = ['setup', 'dashboard', 'roadmap', 'freestyle', 'chat', ...chatProbes.keys(), 'appearance', 'links', 'completion',
    'skill-recommendations', 'update-notifications', 'computer-use-download', 'computer-use-release',
    'wayfinder-research', 'wayfinder-parallel', 'wayfinder-single', 'wayfinder-routing', 'wayfinder-finish', 'git-graph', 'git-panel', 'git-history'];
const journeys = process.argv.length > 2 ? process.argv.slice(2) : available;
const timeout = Number(process.env.WORKBENCH_RENDERER_JOURNEY_TIMEOUT_MS ?? 6 * 60_000);
if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2 ** 31 - 1) {
    throw new Error('WORKBENCH_RENDERER_JOURNEY_TIMEOUT_MS must be a positive timer interval.');
}
for (const name of journeys) {
    if (!available.includes(name)) throw new Error(`Unknown renderer journey: ${name}. Choose ${available.join(', ')}.`);
}
for (const name of journeys) {
    const probe = chatProbes.get(name);
    const script = ['wayfinder-research', 'wayfinder-finish', 'git-graph', 'git-panel', 'git-history'].includes(name)
        ? `./renderer-${name}.mjs` : './renderer-check.mjs';
    const profile = mkdtempSync(join(tmpdir(), 'workbench-renderer-profile-'));
    let result;
    let cleanupError;
    try {
        result = spawnSync(electron, [
            fileURLToPath(new URL(script, import.meta.url)), probe ? 'chat' : name,
            '--force-device-scale-factor=1', `--user-data-dir=${profile}`
        ], {
            stdio: 'inherit', timeout, killSignal: 'SIGKILL',
            env: probe ? { ...process.env, WORKBENCH_CHAT_STREAM_PROBE: probe } : process.env
        });
    } finally {
        try {
            rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (error) {
            cleanupError = error;
        }
    }
    const timedOut = result.error?.code === 'ETIMEDOUT';
    if (result.error || result.status !== 0 || cleanupError) {
        if (result.error || result.status !== 0) {
            console.error(timedOut ? `Renderer journey timed out after ${timeout} ms: ${name}`
                : `Renderer journey failed: ${name}${result.signal ? ` (${result.signal})` : ''}`);
        }
        if (cleanupError) console.error(`Could not remove renderer profile: ${cleanupError.message}`);
        console.error(`Replay: npm run test:renderer -- ${name}`);
    }
    if (result.error && !timedOut) throw result.error;
    if (result.status !== 0 || cleanupError) process.exitCode = result.status || 1;
}
