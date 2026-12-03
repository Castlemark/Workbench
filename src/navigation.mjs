import { readTarget } from './link-target.mjs';

const stateKey = 'workbenchNavigation';

export function createNavigation(browser, render) {
    let traversing = false;
    let returningHome = false;
    const depth = () => {
        const value = browser.history.state?.[stateKey]?.depth;
        return Number.isSafeInteger(value) && value >= 0 ? value : 0;
    };
    const state = value => ({ ...browser.history.state, [stateKey]: { depth: value } });

    function show(content) {
        render(new URL(browser.location.href), content);
    }

    function replaceHome() {
        browser.history.replaceState(state(0), '', '/');
        returningHome = false;
        traversing = false;
        show();
    }

    function home() {
        if (traversing) {
            return;
        }
        if (depth() > 0) {
            returningHome = true;
            traversing = true;
            browser.history.go(-depth());
        } else {
            replaceHome();
        }
    }

    browser.history.replaceState(state(browser.location.pathname === '/' ? 0 : depth()), '', browser.location.href);
    browser.addEventListener('popstate', () => {
        traversing = false;
        if (returningHome) {
            replaceHome();
        } else {
            show();
        }
    });
    show();

    return {
        open(href, content) {
            const url = new URL(href, browser.location.href);
            if (url.origin !== browser.location.origin || !readTarget(url)) {
                return false;
            }
            if (traversing) {
                return true;
            }
            if (url.pathname === '/') {
                home();
            } else if (url.href !== browser.location.href) {
                browser.history.pushState(state(depth() + 1), '', url.href);
                show(content);
            }
            return true;
        },
        back() {
            if (traversing) {
                return;
            }
            if (depth() > 0) {
                traversing = true;
                browser.history.back();
            } else {
                replaceHome();
            }
        }
    };
}
