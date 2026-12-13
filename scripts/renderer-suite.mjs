import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const available = ['setup', 'dashboard', 'roadmap', 'freestyle', 'chat', 'appearance', 'links', 'completion',
    'skill-recommendations', 'update-notifications', 'computer-use-download', 'computer-use-release',
    'wayfinder-research', 'wayfinder-parallel', 'wayfinder-single', 'wayfinder-routing', 'wayfinder-finish', 'git-graph', 'git-panel', 'git-history'];
const journeys = process.argv.length > 2 ? process.argv.slice(2) : available;
for (const name of journeys) {
    if (!available.includes(name)) throw new Error(`Unknown renderer journey: ${name}. Choose ${available.join(', ')}.`);
}
for (const name of journeys) {
    const script = ['wayfinder-research', 'wayfinder-finish', 'git-graph', 'git-panel', 'git-history'].includes(name)
        ? `./renderer-${name}.mjs` : './renderer-check.mjs';
    const result = spawnSync(electron, [
        fileURLToPath(new URL(script, import.meta.url)), name, '--force-device-scale-factor=1'
    ], { stdio: 'inherit' });
    if (result.error || result.status !== 0) {
        console.error(`Renderer journey failed: ${name}${result.signal ? ` (${result.signal})` : ''}`);
        console.error(`Replay: npm run test:renderer -- ${name}`);
    }
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = result.status ?? 1;
}
