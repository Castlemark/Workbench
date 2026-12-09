export async function openGitFile(request, path, { isCurrent = () => true, onError, onSuccess } = {}) {
    try {
        await request('repository/open', { path });
    } catch (error) {
        if (!isCurrent() && onError) return;
        if (!onError) throw error;
        onError(`Cannot open ${path}: ${error.message}`);
        return;
    }
    if (isCurrent()) onSuccess?.(`Opened ${path} in the default application.`);
}
