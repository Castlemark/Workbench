import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const diagnostics = new URL('./node-test-diagnostics.mjs', import.meta.url);
const timeout = Number(process.env.WORKBENCH_TEST_WORKER_TIMEOUT_MS ?? 12 * 60_000);
if (!Number.isInteger(timeout) || timeout < 1 || timeout > 2 ** 31 - 1) {
    throw new Error('WORKBENCH_TEST_WORKER_TIMEOUT_MS must be a positive timer duration in milliseconds.');
}
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
delete env.WORKBENCH_TEST_WORKER_WATCHED;
env.WORKBENCH_TEST_DEADLINE = String(Date.now() + timeout);
const args = process.argv.slice(2);
const files = args.length ? args : readdirSync('test', { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.mjs'))
    .map(entry => join('test', entry.name));
if (!files.length) throw new Error('No Node test files found in test.');
const result = spawnSync(process.execPath, [
    '--import', diagnostics.href,
    '--test', '--test-reporter', 'spec', '--test-reporter-destination', 'stdout',
    '--test-reporter', diagnostics.href, '--test-reporter-destination', 'stderr',
    ...files
], { stdio: 'inherit', env });
if (result.error) throw result.error;
if (result.signal) console.error(`Node test runner terminated by ${result.signal}.`);
process.exitCode = result.status ?? 1;
