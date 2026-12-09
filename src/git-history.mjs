import { mountGraph } from './git-history-graph.mjs';

export function installGitHistory(request) {
    const section = document.querySelector('#git-history-group');
    const viewport = document.querySelector('#git-history');
    const status = document.querySelector('#git-history-status');
    const selection = document.querySelector('#git-history-selection');
    const more = document.querySelector('#git-history-more');
    const retry = document.querySelector('#git-history-retry');
    let page;
    let checkout;
    let generation = 0;
    let loading = false;
    let refreshQueued;
    const graph = mountGraph(viewport, { onSelect(commit) {
        selection.textContent = `${commit.subject || '(no subject)'} — ${commit.id} · ${commit.author ?? ''} ${commit.date ?? ''}`;
    }, onSelectWorking() {
        selection.textContent = '';
        document.querySelector('#git-changes-group').open = true;
        document.querySelector('#git-message').focus();
    } });
    function showPage() {
        status.textContent = page.complete ? graph.size ? `${graph.size} commits. All history loaded.` : 'No commits yet.'
            : `${graph.size} commits loaded. Older history available.`;
        more.hidden = page.complete;
        more.disabled = false;
        retry.hidden = true;
    }
    async function read({ older = false, force = false } = {}) {
        if (!checkout) return;
        if (loading) {
            if (!older) refreshQueued = { force: force || refreshQueued?.force === true };
            return;
        }
        const id = generation;
        loading = true;
        more.disabled = true;
        section.setAttribute('aria-busy', 'true');
        try {
            const query = older ? `?${new URLSearchParams(page.next)}` : '';
            let next = await request(`repository/history${query}`);
            if (id !== generation) return;
            if (next.checkout !== checkout) throw new Error('Repository changed. Reopen the panel.');
            if (older) {
                graph.update({ metadata: next, append: next.commits });
            } else if (force || next.version !== page?.version) {
                const previousSelection = graph.selectedId;
                const workingSelected = graph.isWorkingSelected;
                const hadSelection = selection.textContent !== '';
                const previousScroll = viewport.scrollTop;
                const previousLeft = viewport.scrollLeft;
                const previousSize = graph.size;
                const commits = [...next.commits];
                while (next.next && commits.length < previousSize) {
                    next = await request(`repository/history?${new URLSearchParams(next.next)}`);
                    if (id !== generation) return;
                    if (next.checkout !== checkout) throw new Error('Repository changed. Reopen the panel.');
                    commits.push(...next.commits);
                }
                const retained = previousSelection && commits.some(commit => commit.id === previousSelection);
                viewport.scrollTop = retained ? previousScroll : 0;
                viewport.scrollLeft = previousLeft;
                graph.update({ reset: true, metadata: next, append: commits,
                    ...(retained ? { select: previousSelection } : workingSelected ? { selectWorking: true } : {}) });
                if (page) {
                    selection.textContent = hadSelection && !retained
                        ? 'Selected commit is no longer in the reloaded page. Load older history to find it, or select another commit.'
                        : selection.textContent;
                    status.textContent = 'History changed. Pagination restarted.';
                }
            } else {
                return;
            }
            const restarted = !older && page && next.version !== page.version;
            page = next;
            showPage();
            if (restarted) status.textContent += ' History changed; pagination restarted.';
        } catch (error) {
            if (id !== generation) return;
            status.textContent = `History incomplete: ${error.message}`;
            retry.hidden = false;
            more.disabled = true;
        } finally {
            if (id === generation) {
                loading = false;
                section.removeAttribute('aria-busy');
                if (page && retry.hidden) more.disabled = false;
                if (refreshQueued) {
                    const queued = refreshQueued;
                    refreshQueued = undefined;
                    void read(queued);
                }
            }
        }
    }
    more.addEventListener('click', () => { if (page?.next) void read({ older: true }); });
    retry.addEventListener('click', () => { void read({ force: true }); });
    return {
        refresh(snapshot) {
            if (snapshot?.state !== 'available') {
                section.hidden = true;
                generation++;
                loading = false;
                refreshQueued = undefined;
                section.removeAttribute('aria-busy');
                return;
            }
            section.hidden = false;
            const workingChanges = snapshot.changes?.length ?? 0;
            if (checkout !== snapshot.checkout) {
                generation++;
                loading = false;
                refreshQueued = undefined;
                checkout = snapshot.checkout;
                page = undefined;
                graph.update({ reset: true, workingChanges });
                selection.textContent = '';
                status.textContent = 'Loading history...';
            } else {
                graph.workingChanges(workingChanges);
            }
            void read();
        },
        close() {
            generation++;
            loading = false;
            refreshQueued = undefined;
            section.removeAttribute('aria-busy');
        }
    };
}
