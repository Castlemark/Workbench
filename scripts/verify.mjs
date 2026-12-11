import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { release } from 'node:os';
import { fileURLToPath } from 'node:url';

const [suite, ...extra] = process.argv.slice(2);
const expectedNode = readFileSync(new URL('../.nvmrc', import.meta.url), 'utf8').trim();
const npm = process.env.npm_execpath;

if (extra.length || !['node', 'renderer'].includes(suite)) {
    console.error('Usage: npm run verify -- <node|renderer>');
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
console.log(`Runner image: ${image || (process.env.GITHUB_ACTIONS === 'true' ? 'not reported' : 'local')}`);
run('git', ['--version']);
run(process.execPath, [npm, 'ci']);

if (suite === 'node') {
    const trace = process.env.WORKBENCH_REPOSITORY_TEST_TRACE;
    const args = [npm, 'test'];
    if (trace === 'focused' || trace === 'full') {
        const reporter = new URL('./repository-test-trace.mjs', import.meta.url);
        args.push('--', '--test-reporter=spec', `--test-reporter=${reporter.href}`,
            '--test-reporter-destination=stdout', '--test-reporter-destination=stdout');
        if (trace === 'focused') args.push(fileURLToPath(new URL('../test/repository-control.test.mjs', import.meta.url)));
    }
    run(process.execPath, args, {
        ...process.env,
        WORKBENCH_REQUIRE_FILE_SYMLINKS: process.platform === 'linux' ? '1' : '0'
    });
} else {
    run(process.execPath, [npm, 'run', 'test:renderer']);
}
