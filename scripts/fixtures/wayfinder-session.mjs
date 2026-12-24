import { randomUUID } from 'node:crypto';

export function createWayfinderSessions(names) {
    const sessions = new Map();
    const skills = names.map(name => ({
        name, commandName: `mattpocock-skills:${name}`, enabled: true, userInvocable: true
    }));
    const client = {
        start: async () => {}, stop: async () => {}, deleteSession: async () => {},
        getAuthStatus: async () => ({ isAuthenticated: true }),
        listModels: async () => [{ id: 'auto', name: 'Auto', capabilities: { supports: {} } }],
        rpc: {
            models: { list: async () => ({ models: await client.listModels() }) },
            agents: { discover: async () => ({ agents: [] }) }
        },
        createSession: async config => {
            const session = {
                sessionId: config.sessionId, config, permissionMode: 'manual',
                send: async () => randomUUID(), abort: async () => {}, disconnect: async () => {},
                getEvents: async () => [],
                emit: (type, data) => config.onEvent({ id: randomUUID(), type,
                    timestamp: new Date().toISOString(), data }),
                rpc: {
                    skills: { list: async () => ({ skills }) },
                    commands: { invoke: async args => ({ kind: 'agent-prompt', prompt: args.input,
                        displayPrompt: `/${args.name}` }) },
                    metadata: { isProcessing: async () => ({ processing: false }),
                        getContextAttribution: async () => ({ contextAttribution: null }) },
                    usage: { getMetrics: async () => ({ aiCreditsStatus: 'unavailable', totalNanoAiu: 0 }) },
                    agent: { getCurrent: async () => ({ agent: null }) },
                    mode: { get: async () => 'interactive' },
                    permissions: { pendingRequests: async () => ({ items: [] }),
                        getMode: async () => ({ mode: session.permissionMode }),
                        setMode: async ({ mode }) => {
                            session.permissionMode = mode;
                            return { success: true, mode };
                        } }
                }
            };
            sessions.set(config.sessionId, session);
            return session;
        }
    };
    return { client, sessions };
}
