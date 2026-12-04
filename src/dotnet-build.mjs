import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkbenchError } from './errors.mjs';
import { savedSource } from './language-discovery.mjs';

function spawnWindowsBuild(executable, args, cwd, options) {
    const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const source = fileURLToPath(new URL('./roslyn/WindowsBuildJob.cs', import.meta.url));
    // ProcessStartInfo on Windows PowerShell's .NET Framework accepts a single Windows command line.
    const commandLine = args.map(arg => `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&')}"`).join(' ');
    const script = `
        $ErrorActionPreference = 'Stop'
        $request = $env:WORKBENCH_BUILD_JOB | ConvertFrom-Json
        Remove-Item Env:WORKBENCH_BUILD_JOB
        Add-Type -LiteralPath $request.source
        exit [WindowsBuildJob]::Run($request.executable, $request.commandLine, $request.cwd)
    `;
    return spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
        ...options,
        cwd: path.dirname(powershell),
        env: { ...options.env, WORKBENCH_BUILD_JOB: JSON.stringify({ source, executable, commandLine, cwd }) }
    });
}

async function runMSBuild(tooling, project, target, env, signal) {
    signal.throwIfAborted();
    const windows = process.platform === 'win32';
    const executable = tooling.executable ?? 'dotnet';
    const cwd = path.dirname(project);
    const args = ['exec', path.join(tooling.sdk, 'MSBuild.dll'), project,
        `-target:${target}`, '-noAutoResponse', '-nodeReuse:false', '-nologo', '-verbosity:minimal',
        '-property:UseSharedCompilation=false'];
    const options = {
        cwd, env: { ...env, DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: 'true' },
        detached: !windows, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    };
    const child = windows ? spawnWindowsBuild(executable, args, cwd, options) : spawn(executable, args, options);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding('utf8');
        stream.on('data', text => { output = (output + text).slice(-4000); });
    }
    const cleanup = Promise.withResolvers();
    let stopping = false;
    let cleanupTimer;
    let stopError;
    let timedOut = false;
    const stop = () => {
        if (stopping || !child.pid) return;
        stopping = true;
        if (windows) {
            // Even a failed termination (or an exited launcher with live pipe handles)
            // must not keep the tool call or the app waiting for 'close'.
            cleanupTimer = setTimeout(() => {
                child.stdout.destroy();
                child.stderr.destroy();
                child.unref();
                cleanup.reject(new WorkbenchError('BUILD_CLEANUP_UNCONFIRMED',
                    `Could not confirm Windows ${target.toLowerCase()} cleanup. An MSBuild process may still be running.`));
            }, 1000);
        }
        try {
            if (windows) {
                if (child.exitCode === null && child.signalCode === null && !child.kill())
                    stopError ??= new Error('Windows did not terminate the build launcher.');
            } else {
                try { process.kill(-child.pid, 'SIGKILL'); }
                catch (error) { if (error.code !== 'ESRCH') throw error; }
            }
        } catch (error) {
            stopError = error;
        }
    };
    const closed = new Promise((resolve, reject) => {
        child.on('error', error => {
            if (windows && stopping) stopError ??= error;
            else reject(error);
        });
        child.once('close', resolve);
    });
    const timer = setTimeout(() => { timedOut = true; stop(); }, 45_000);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    try {
        const code = await (windows ? Promise.race([closed, cleanup.promise]) : closed);
        if (stopError && code !== 0) throw new Error(`Could not stop the MSBuild process tree: ${stopError.message}`);
        if (timedOut) throw new Error('MSBuild timed out.');
        signal.throwIfAborted();
        if (code !== 0) {
            if (target === 'Restore') {
                // Restore logs can include private feed URLs or project task output.
                const errors = [...new Set([...output.matchAll(/\berror ((?:NU|MSB|NETSDK)\d{4})\b/gi)].map(match => match[1]))];
                throw new Error(`MSBuild Restore failed${errors.length ? ` (${errors.join(', ')})` : ''}. Run dotnet restore locally for full output.`);
            }
            throw new Error(output.trim() || `MSBuild exited with status ${code}.`);
        }
    } finally {
        clearTimeout(timer);
        clearTimeout(cleanupTimer);
        signal.removeEventListener('abort', stop);
    }
}

export async function buildDotnet(tooling, root, candidate, { env, download, signal }) {
    const build = { target: candidate };
    const unavailable = reason => ({ outcome: 'unavailable', build, reason });
    if (!download) return unavailable('.NET build approval requires an interactive chat.');
    try {
        await download({
            action: 'build',
            title: 'Run .NET build',
            reason: `Build ${candidate} without automatic restore? MSBuild can run project and dependency code with your account’s access, including writing files. Approve only if you trust this scope and allow its tasks to access the network, including downloading packages.`,
            source: 'Project and imported MSBuild tasks (network destinations are not restricted)'
        }, async ({ signal: buildSignal, progress }) => {
            const activeSignal = signal ? AbortSignal.any([signal, buildSignal]) : buildSignal;
            activeSignal.throwIfAborted();
            if (!await savedSource(root, candidate)) throw new Error('The selected .NET scope changed while chat was waiting.');
            const project = path.join(root, candidate);
            progress('building');
            try {
                // Invoke only Build, not the dotnet CLI's implicit Restore or an MSBuild response file.
                await runMSBuild(tooling, project, 'Build', env, activeSignal);
            } catch (error) {
                if (error.code === 'BUILD_CLEANUP_UNCONFIRMED') throw error;
                activeSignal.throwIfAborted();
                const output = error.message;
                const assets = /\bNETSDK(?:1004|1005|1047|1064)\b/.test(output)
                    ? 'Build assets are missing or incomplete. Restore the selected scope separately before building. ' : '';
                throw new Error(`${assets}${output.slice(0, 4000)}`);
            }
        });
        return { outcome: 'complete', build };
    } catch (error) {
        return unavailable(`.NET build could not finish: ${error.message}`);
    }
}

export async function restoreDotnet(tooling, root, candidate, { env, download, signal }, verify) {
    if (!download) throw new Error('.NET restore approval requires an interactive chat.');
    return download({
        action: 'restore',
        title: 'Restore project dependencies',
        reason: `Restore ${candidate} without building? MSBuild can run project and imported restore tasks with your account’s access. Restore can contact configured feeds and write project restore files. Approve only if you trust this scope.`,
        source: 'Project configuration and NuGet feeds (network destinations are not restricted)'
    }, async ({ signal: restoreSignal, progress }) => {
        const activeSignal = signal ? AbortSignal.any([signal, restoreSignal]) : restoreSignal;
        activeSignal.throwIfAborted();
        if (!await savedSource(root, candidate)) throw new Error('The selected .NET scope changed while chat was waiting.');
        progress('restoring');
        await runMSBuild(tooling, path.join(root, candidate), 'Restore', env, activeSignal);
        progress('verifying');
        return verify(activeSignal);
    });
}
