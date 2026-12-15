import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { release } from 'node:os';

const [suite, ...extra] = process.argv.slice(2);
const expectedNode = readFileSync(new URL('../.nvmrc', import.meta.url), 'utf8').trim();
const npm = process.env.npm_execpath;

if (extra.length || !['preflight', 'node', 'renderer'].includes(suite)) {
    console.error('Usage: npm run verify -- <preflight|node|renderer>');
    process.exit(1);
}
if (process.versions.node !== expectedNode) {
    console.error(`Verification requires Node ${expectedNode} from .nvmrc; found ${process.versions.node}.`);
    process.exit(1);
}
if (!npm) {
    console.error('Run verification with npm run verify.');
    process.exit(1);
}

function run(command, args, env = process.env) {
    const result = spawnSync(command, args, { stdio: 'inherit', env });
    if (result.error) throw result.error;
    if (result.signal) console.error(`${args.join(' ')} terminated by ${result.signal}.`);
    if (result.status !== 0) process.exit(result.status ?? 1);
}

const image = [process.env.ImageOS, process.env.ImageVersion].filter(Boolean).join(' ');
console.log(`Node ${process.versions.node}; OS ${process.platform} ${release()} (${process.arch})`);
if (suite === 'preflight') {
    run(process.execPath, [npm, 'test', '--', 'test/verification.test.mjs']);
    process.exit(0);
}
console.log(`Runner image: ${image || (process.env.GITHUB_ACTIONS === 'true' ? 'not reported' : 'local')}`);
run('git', ['--version']);
run(process.execPath, [npm, 'ci']);

if (suite === 'node') {
    if (process.platform === 'linux') run('bash', ['scripts/test-version-bump-pr.sh']);
    run(process.execPath, [npm, 'run', 'check:session-state']);
    run(process.execPath, [npm, 'test'], {
        ...process.env,
        WORKBENCH_REQUIRE_FILE_SYMLINKS: process.platform === 'linux' ? '1' : '0'
    });
} else {
    run(process.execPath, [npm, 'run', 'test:renderer']);
}
