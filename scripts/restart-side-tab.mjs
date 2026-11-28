import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import electron from 'electron';

const root = fileURLToPath(new URL('../', import.meta.url));
const executable = typeof electron === 'string' ? electron : process.execPath;
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(executable, [root, '--restart-side-tab', ...process.argv.slice(2)], {
    cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe']
});
const output = createInterface({ input: child.stdout });
const errors = createInterface({ input: child.stderr });
errors.on('line', line => console.error(line));
let timer;
try {
    await Promise.race([
        new Promise(resolve => output.on('line', line => {
            if (/^Workbench: http:\/\/127\.0\.0\.1:\d+\/$/.test(line)) {
                console.log(`Open Workbench in the VS Code integrated browser: ${line.slice('Workbench: '.length)}`);
                resolve();
            } else {
                console.log(line);
            }
        })),
        once(child, 'exit').then(([code]) => {
            throw new Error(`Workbench exited before its side tab was ready (${code ?? 'terminated'}).`);
        }),
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Timed out waiting for the Workbench side tab.')), 45000);
        })
    ]);
} catch (error) {
    child.kill();
    console.error(error.message);
    process.exitCode = 1;
} finally {
    clearTimeout(timer);
    output.close();
    errors.close();
    child.stdout.unref();
    child.stderr.unref();
    child.unref();
}
