import { motionAllowed } from './motion.mjs';

export function installGitPanel(request) {
    const panel = document.querySelector('#git-panel');
    const dashboard = document.querySelector('#dashboard');
    const trigger = document.querySelector('#project-branch');
    const heading = document.querySelector('#git-heading');
    const refresh = document.querySelector('#git-refresh');
    const maximize = document.querySelector('#git-maximize');
    const status = document.querySelector('#git-status');
    const details = document.querySelector('#git-details');
    const narrow = matchMedia('(max-width: 999px)');
    let generation = 0;
    let transition = 0;
    let expanded = false;

    function layout() {
        dashboard.toggleAttribute('data-git-open', !panel.hidden);
        const full = !panel.hidden && (expanded || narrow.matches);
        dashboard.toggleAttribute('data-git-expanded', full);
        dashboard.querySelector('.workspace').inert = full;
        maximize.hidden = narrow.matches;
        maximize.setAttribute('aria-label', expanded ? 'Restore' : 'Maximize');
        maximize.title = expanded ? 'Restore' : 'Maximize';
        maximize.setAttribute('aria-pressed', String(expanded));
    }

    async function load() {
        const id = ++generation;
        refresh.disabled = true;
        panel.setAttribute('aria-busy', 'true');
        status.textContent = 'Reading repository...';
        try {
            const snapshot = await request('repository');
            if (id !== generation || panel.hidden) return;
            details.hidden = snapshot.state !== 'available';
            status.textContent = snapshot.state === 'available' ? 'Repository ready.' : snapshot.message;
            if (snapshot.state === 'available') {
                document.querySelector('#git-checkout').textContent = snapshot.checkout;
                document.querySelector('#git-common-directory').textContent = snapshot.commonDirectory;
                const { head } = snapshot;
                document.querySelector('#git-head').textContent = head.kind === 'unborn'
                    ? `${head.branch} (no commits yet)` : head.kind === 'detached' ? `Detached HEAD at ${head.oid}` : head.branch;
                document.querySelector('#project-branch-name').textContent = head.branch ?? 'Detached HEAD';
                document.querySelector('#git-operation').textContent = snapshot.activeOperation ?? 'None';
            }
        } catch (error) {
            if (id !== generation || panel.hidden) return;
            details.hidden = true;
            status.textContent = `Could not read repository: ${error.message} Use Refresh to retry.`;
        } finally {
            if (id === generation) {
                refresh.disabled = false;
                panel.removeAttribute('aria-busy');
            }
        }
    }

    function close({ focus = true } = {}) {
        generation++;
        const id = ++transition;
        if (focus) trigger.focus({ preventScroll: true });
        const finish = () => {
            panel.hidden = true;
            delete panel.dataset.leaving;
            trigger.setAttribute('aria-expanded', 'false');
            trigger.setAttribute('aria-label', 'Open Git panel');
            panel.removeAttribute('aria-busy');
            refresh.disabled = false;
            layout();
        };
        if (motionAllowed() && !panel.hidden) {
            panel.dataset.leaving = '';
            const animations = panel.getAnimations();
            void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
                if (id === transition && panel.hasAttribute('data-leaving')) finish();
            });
        } else finish();
    }

    trigger.addEventListener('click', () => {
        if (!panel.hidden && !panel.hasAttribute('data-leaving')) return close();
        transition++;
        delete panel.dataset.leaving;
        panel.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        trigger.setAttribute('aria-label', 'Close Git panel');
        layout();
        heading.focus({ preventScroll: true });
        void load();
    });
    document.querySelector('#git-close').addEventListener('click', () => close());
    panel.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
        event.preventDefault();
        close();
    });
    maximize.addEventListener('click', () => {
        expanded = !expanded;
        layout();
    });
    refresh.addEventListener('click', () => { void load(); });
    narrow.addEventListener('change', layout);
    document.addEventListener('workbench:navigate', () => close({ focus: false }));
}
