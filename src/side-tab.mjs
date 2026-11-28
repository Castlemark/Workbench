const token = document.querySelector('meta[name="workbench-token"]').content;
let connection;
let probe;
let recovering = false;

function stopRecovery() {
    clearTimeout(probe);
    recovering = false;
}

function recover(current) {
    if (recovering) return;
    recovering = true;
    const deadline = Date.now() + 30000;
    async function check() {
        try {
            const response = await fetch('/', { cache: 'no-store', signal: AbortSignal.timeout(1500) });
            if (response.ok) {
                const html = await response.text();
                const next = /name="workbench-token" content="([a-f0-9]{64})"/.exec(html)?.[1];
                if (recovering && current === connection && next && next !== token && html.includes('src="/side-tab.mjs"')) {
                    location.reload();
                    return;
                }
            }
        } catch (error) {
            // A restart temporarily leaves the loopback address unavailable.
            if (!['TypeError', 'TimeoutError'].includes(error.name)) console.warn('Workbench reconnect failed:', error);
        }
        if (recovering && current === connection && Date.now() < deadline) {
            probe = setTimeout(check, 750);
        }
    }
    probe = setTimeout(check, 750);
}

function connect() {
    const current = connection = new EventSource(`/api/side-tab/events?token=${encodeURIComponent(token)}`);
    current.addEventListener('open', stopRecovery);
    current.addEventListener('error', () => recover(current));
}

connect();
window.addEventListener('pagehide', () => {
    stopRecovery();
    connection.close();
    connection = undefined;
});
window.addEventListener('pageshow', event => {
    if (event.persisted) {
        connect();
    }
});
