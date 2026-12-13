export function agentReads(hub, board, searchParams, readSession) {
    return {
        '/api/agent/catalog': () => hub.catalog({ includePricing: searchParams.get('pricing') !== 'deferred' }),
        '/api/agent/history': async () => hub.olderHistory(await readSession(), searchParams.get('before')),
        '/api/agent/skills': async () => hub.listSkills(searchParams.has('sessionId') ? await readSession() : undefined),
        '/api/agent/commands': async () => hub.listCommands(await readSession()),
        '/api/agent/info': async () => hub.sessionInfo(await readSession()),
        '/api/agent/mcp': async () => hub.mcpInfo(await readSession()),
        '/api/agent/activity': async () => {
            if (searchParams.has('sessionId')) {
                const sessionId = await readSession();
                const status = await hub.activityFor(sessionId);
                return status ? { [sessionId]: status } : {};
            }
            const entries = Object.entries(hub.activity());
            const owned = await Promise.all(entries.map(([sessionId]) => board.ownsSession(sessionId)));
            return Object.fromEntries(entries.filter((_, index) => owned[index]));
        }
    };
}
