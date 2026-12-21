export function createRequest(token) {
    return async (route, input, { blob = false, keepalive = false, background = false, stateVersion } = {}) => {
        const response = await fetch(`/api/${route}`, {
            keepalive,
            headers: { 'X-Workbench-Token': token, ...(input === undefined ? {} : { 'Content-Type': 'application/json' }),
                ...(background && { 'X-Workbench-Refresh': 'background' }),
                ...(stateVersion && { 'X-Workbench-State-Version': stateVersion }) },
            ...(input === undefined ? {} : { method: 'POST', body: JSON.stringify(input) })
        }).catch(cause => {
            throw Object.assign(new Error(cause.message, { cause }), { code: 'NETWORK_ERROR' });
        });
        if (response.ok && blob) return response.blob();
        const acceptance = response.headers.get('X-Workbench-Acceptance');
        const result = await response.json().catch(cause => {
            throw Object.assign(new Error(`Could not read the server response (${response.status}): ${cause.message}`, { cause }), {
                status: response.status, acceptance
            });
        });
        if (!response.ok) {
            throw Object.assign(new Error(result.error || `Request failed (${response.status}).`), {
                code: result.code, status: response.status, acceptance
            });
        }
        return result;
    };
}

export function loadDocument(request, source) {
    return request(`document?${new URLSearchParams({ source })}`);
}

export function loadProjectFile(request, file, { source = false, image = false } = {}) {
    const query = new URLSearchParams({ path: file });
    if (source) query.set('source', '1');
    if (image) query.set('image', '1');
    return request(`project-files/attachment?${query}`, undefined, { blob: true });
}
