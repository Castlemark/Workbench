export async function activateProject({ prepare, beforeCommit, commit, reportError }) {
    const next = await prepare();
    try {
        await beforeCommit();
        commit(next);
    } catch (error) {
        await next.dispose().catch(reportError);
        throw error;
    }
}
