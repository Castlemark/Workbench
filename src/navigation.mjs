import { readTarget, targetHref } from './link-target.mjs';

const stateKey = 'workbenchNavigation';

export function createNavigation(browser, { load, openWeb, render, fail, restore }) {
    let pending;
    let traversal;
    let route;
    const depth = () => {
        const value = browser.history.state?.[stateKey]?.depth;
        return Number.isSafeInteger(value) && value >= 0 ? value : 0;
    };
    const state = value => ({ ...browser.history.state, [stateKey]: { depth: value } });
    const home = { kind: 'home' };
    let origin;

    function show(target, result) {
        pending = null;
        const previous = route;
        route = { target, origin };
        render(route, result);
        if (target.kind === 'home' && previous && previous.target.kind !== 'home') restore(previous.origin);
        if (!result && (target.kind === 'document' || target.kind === 'file')) {
            const current = route;
            void load(target).then(outcome => {
                if (route === current) render(current, outcome);
            });
        }
    }

    function readLocation() {
        const url = new URL(browser.location.href);
        return url.pathname === '/' ? home : readTarget(url) ?? { kind: 'unsupported', reason: 'path' };
    }

    function goHome() {
        browser.history.replaceState(state(0), '', '/');
        show(home);
    }

    browser.history.replaceState(state(browser.location.pathname === '/' ? 0 : depth()), '', browser.location.href);
    browser.addEventListener('popstate', () => {
        const toHome = traversal === 'home';
        traversal = null;
        if (toHome) goHome();
        else show(readLocation());
    });
    show(readLocation());

    async function run(action, complete, context) {
        if (traversal) return;
        const current = { context };
        pending = current;
        const result = await action();
        if (pending !== current) return;
        pending = null;
        if (!context || context.active()) complete(result);
    }

    function travel(steps, destination) {
        pending = null;
        if (traversal) return;
        if (!steps) goHome();
        else {
            traversal = destination;
            browser.history.go(-steps);
        }
    }

    return {
        open(target, context) {
            if (target.kind === 'home') return travel(depth(), 'home');
            if (target.kind === 'blocked' || target.kind === 'unsupported') {
                pending = null;
                return fail({ status: target.kind, reason: target.reason }, context);
            }
            if (target.kind === 'web') {
                return run(async () => {
                    try {
                        await openWeb(target.url);
                    } catch (error) {
                        return { status: 'browser', message: error.message };
                    }
                }, outcome => { if (outcome) fail(outcome, context); }, context);
            }
            return run(() => load(target), result => {
                if (result.status !== 'ready') return fail(result, context);
                const url = new URL(targetHref(target), browser.location.href);
                if (route.target.kind === 'home') origin = context;
                if (url.href !== browser.location.href) browser.history.pushState(state(depth() + 1), '', url.href);
                show(target, result);
            }, context);
        },
        cancel(owner) {
            if (!owner || pending?.context?.owner === owner || pending?.context?.popover === owner) pending = null;
        },
        back() { travel(Math.min(1, depth()), 'back'); }
    };
}
