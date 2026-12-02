import { requireValue } from './errors.mjs';

export function desktopPolicyBlock(snapshot) {
    if (snapshot?.settings?.features?.computerUse === false) return 'Managed policy blocks desktop computer use.';
    if (snapshot?.failClosed !== false || (!snapshot.settings && snapshot.source !== 'none')) {
        return 'Workbench could not determine managed policy for desktop computer use.';
    }
}

export function createComputerUseProfile(acquisition, withClient, createClient) {
    let tail = Promise.resolve();

    function run(action) {
        const next = tail.then(() => acquisition.withVerifiedPlugin((directory, version) =>
            withClient(directory, rpc => action(rpc, version, directory))));
        tail = next.catch(() => {});
        return next;
    }

    async function current(rpc, version) {
        const { plugins } = await rpc.plugins.list();
        const matches = plugins.filter(plugin => plugin.name === 'computer-use');
        requireValue(matches.length === 1 && matches[0].source === 'builtin' && matches[0].version === version &&
            typeof matches[0].enabled === 'boolean',
        'The verified desktop computer use plugin could not be identified unambiguously.', 'FORBIDDEN');
        return matches[0].enabled;
    }

    async function policyBlock(rpc) {
        const policy = await rpc.managedSettings.resolve({});
        if (!policy.account || policy.diagnostics?.length) {
            return 'Workbench could not determine managed policy for the signed-in Copilot profile.';
        }
        return desktopPolicyBlock(policy.resolved);
    }

    async function state() {
        try {
            return await run(async (rpc, version) => {
                const enabled = await current(rpc, version);
                try {
                    const reason = await policyBlock(rpc);
                    return { scope: 'profile', enabled, available: !reason, reason };
                } catch {
                    return { scope: 'profile', enabled, available: false, reason: 'Workbench could not resolve managed policy.' };
                }
            });
        } catch (error) {
            return { scope: 'profile', enabled: null, available: false, reason: error.message };
        }
    }

    function set(enabled) {
        return run(async (rpc, version, workingDirectory) => {
            const previous = await current(rpc, version);
            if (enabled) {
                const reason = await policyBlock(rpc);
                requireValue(!reason, reason, 'FORBIDDEN');
            }
            if (previous !== enabled) {
                await rpc.plugins[enabled ? 'enable' : 'disable']({ names: ['computer-use'], workingDirectory });
                requireValue(await current(rpc, version) === enabled, 'Copilot did not apply the requested profile change.');
            }
        });
    }

    async function openClient() {
        if (!createClient) return;
        const status = await state();
        if (!status.available || !status.enabled) return;
        return acquisition.withVerifiedPlugin(async (directory, version) => {
            const client = createClient(directory);
            let keep = false;
            try {
                await client.start();
                keep = await current(client.rpc, version) && !await policyBlock(client.rpc);
                return keep ? client : undefined;
            } finally {
                if (!keep) await client.stop();
            }
        });
    }

    return { state, set, openClient };
}
