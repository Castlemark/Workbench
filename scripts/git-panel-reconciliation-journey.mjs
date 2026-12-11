import assert from 'node:assert/strict';
import { createGitPanelFixture } from './git-panel-fixture.mjs';

export async function runChangesReconciliation(desktopWindow) {
    const fixture = await createGitPanelFixture(desktopWindow);
    let preparation, execution, heldRead;
    try {
        fixture.response = { ...fixture.response, version: 'reconciliation',
            changes: [{ index: ' ', worktree: 'M', path: 'reconcile.txt' }] };
        await fixture.openPanel();
        await fixture.until(`document.querySelector('#git-unstaged [data-git-diff="reconcile.txt"]')
            && !document.querySelector('#git-panel').hasAttribute('aria-busy')`);
        await fixture.evaluate(`(() => {
            const fetch = window.fetch;
            window.repositoryResponses = 0;
            window.repositoryRequests = 0;
            window.gitExecuteRequests = 0;
            window.gitExecuteResponses = 0;
            window.gitPrepareResponses = 0;
            window.observedHeads = [];
            new MutationObserver(() => window.observedHeads.push(document.querySelector('#git-head').textContent))
                .observe(document.querySelector('#git-head'), { childList: true });
            window.fetch = async (...args) => {
                if (args[0] === '/api/repository') window.repositoryRequests++;
                if (args[0] === '/api/repository/execute') window.gitExecuteRequests++;
                const response = await fetch(...args);
                const counter = {
                    '/api/repository': 'repositoryResponses',
                    '/api/repository/prepare': 'gitPrepareResponses',
                    '/api/repository/execute': 'gitExecuteResponses'
                }[args[0]];
                if (counter) {
                    const json = response.json.bind(response);
                    response.json = async () => {
                        const result = await json();
                        setTimeout(() => window[counter]++, 0);
                        return result;
                    };
                }
                return response;
            };
        })()`);

        fixture.openError = 'Fixture application unavailable';
        await fixture.evaluate(`document.querySelector('#git-unstaged .git-file-external').click()`);
        await fixture.until(`document.querySelector('#git-error-dialog[open] #git-error-message')?.textContent.includes('Fixture application unavailable')`);
        fixture.openError = undefined;

        const pollStarted = Promise.withResolvers();
        const poll = Promise.withResolvers();
        heldRead = poll;
        fixture.delayedRead = { started: pollStarted.resolve, result: poll.promise };
        const priorResponses = await fixture.evaluate(`window.repositoryResponses`);
        await pollStarted.promise;
        poll.resolve(fixture.response);
        heldRead = undefined;
        await fixture.until(`window.repositoryResponses > ${priorResponses}`);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-error-dialog[open] #git-error-message')?.textContent
            .includes('Fixture application unavailable')`), 'An unchanged background poll preserves transient errors');
        await fixture.evaluate(`document.querySelector('#git-error-close').click()`);
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`!document.querySelector('#git-panel').hasAttribute('aria-busy')
            && !document.querySelector('#git-error-dialog').open`);

        const abandoned = Promise.withResolvers();
        preparation = Promise.withResolvers();
        fixture.preparationGate = { started: abandoned.resolve, result: preparation.promise };
        await fixture.evaluate(`document.querySelector('#git-unstaged [data-git-action="stage"]').click()`);
        await abandoned.promise;
        await fixture.evaluate(`void Object.defineProperty(document, 'hidden', { configurable: true, value: true });
            document.querySelector('#git-close').click();
            document.querySelector('#project-branch').click()`);
        await fixture.until(`!document.querySelector('#git-unstaged [data-git-action="stage"]').disabled`);
        preparation.resolve();
        preparation = undefined;
        await fixture.until(`window.gitPrepareResponses === 1`);
        assert.ok(await fixture.evaluate(`window.gitExecuteRequests === 0 && !document.querySelector('dialog[open]')
            && !document.querySelector('[data-git-progress]')`), 'The dismissed preparation cannot dispatch or restore feedback');

        const dispatch = Promise.withResolvers();
        execution = Promise.withResolvers();
        fixture.executionGate = { started: dispatch.resolve, result: execution.promise };
        await fixture.evaluate(`document.querySelector('#git-unstaged [data-git-action="stage"]').click()`);
        await dispatch.promise;

        const reopened = Promise.withResolvers();
        heldRead = Promise.withResolvers();
        const preAction = { ...fixture.response,
            head: { kind: 'branch', branch: 'stale-reopen', oid: 'old' } };
        fixture.delayedRead = { started: reopened.resolve, result: heldRead.promise };
        await fixture.evaluate(`void Object.defineProperty(document, 'hidden', { configurable: true, value: true });
            document.querySelector('#git-close').click();
            document.querySelector('#project-branch').click()`);
        await reopened.promise;
        const readsBeforeExecute = fixture.repositoryReads;
        const requestsBeforeExecute = await fixture.evaluate(`window.repositoryRequests`);
        fixture.completeAction();
        execution.resolve();
        execution = undefined;
        await fixture.until(`window.repositoryRequests > ${requestsBeforeExecute}`);
        const responsesBeforeStale = await fixture.evaluate(`window.repositoryResponses`);
        heldRead.resolve(preAction);
        heldRead = undefined;
        await fixture.until(`window.repositoryResponses >= ${responsesBeforeStale + 2}
            && document.querySelector('#git-staged [data-git-diff="reconcile.txt"]')
            && !document.querySelector('#git-panel').hasAttribute('aria-busy')`);
        assert.ok(fixture.repositoryReads > readsBeforeExecute,
            'Accepted action immediately triggers a fresh read after close and reopen');
        assert.equal(await fixture.evaluate(`document.querySelector('#git-unstaged [data-git-diff="reconcile.txt"]')`), null);
        assert.ok(await fixture.evaluate(`document.querySelector('#git-staged [data-git-diff="reconcile.txt"]')
            && !document.querySelector('#git-unstaged [data-git-diff="reconcile.txt"]')
            && window.gitExecuteRequests === 1 && !document.querySelector('dialog[open]')
            && !window.observedHeads.includes('stale-reopen')`),
        'The older reopen read never replaces the accepted action result');

        fixture.response = { ...fixture.response, version: 'fetch-remotes',
            pushOptions: { remotes: ['origin'], upstreams: [] } };
        await fixture.evaluate(`document.querySelector('#git-refresh').click()`);
        await fixture.until(`!document.querySelector('#git-fetch-remotes').disabled`);
        for (const otherCheckout of [false, true]) {
            const fetchDispatched = Promise.withResolvers();
            execution = Promise.withResolvers();
            fixture.executionGate = { started: fetchDispatched.resolve, result: execution.promise };
            const executeBefore = await fixture.evaluate(`window.gitExecuteResponses`);
            await fixture.evaluate(`document.querySelector('#git-fetch-remotes').click()`);
            await fetchDispatched.promise;
            await fixture.until(`document.querySelector('#git-progress-dialog[open]')?.textContent.includes('Fetch remotes')`);
            fixture.completeAction('Old fetch failure');
            if (otherCheckout) fixture.response = { ...fixture.response, checkout: `${fixture.root}-other`, operation: undefined,
                head: { kind: 'branch', branch: 'other-checkout', oid: 'other' } };
            await fixture.evaluate(`document.querySelector('#git-close').click(); document.querySelector('#project-branch').click()`);
            await fixture.until(`!document.querySelector('#git-panel').hasAttribute('aria-busy')
                && document.querySelector('#git-checkout').textContent === ${JSON.stringify(fixture.response.checkout)}`);
            assert.equal(await fixture.evaluate(`document.querySelector('dialog[open]')`), null,
                'Reopening does not show the dismissed fetch progress or failure');
            const requestsBeforeReply = await fixture.evaluate(`window.repositoryRequests`);
            execution.resolve();
            execution = undefined;
            await fixture.until(`window.gitExecuteResponses === ${executeBefore + 1}
                && !document.querySelector('#git-fetch-remotes').disabled`);
            assert.ok(await fixture.evaluate(`!document.querySelector('dialog[open]')
                && window.repositoryRequests ${otherCheckout ? '===' : '>'} ${requestsBeforeReply}`),
            otherCheckout ? 'A response from another checkout does not refresh this view'
                : 'The old fetch response triggers a fresh read but does not restore feedback');
        }
        assert.equal(await fixture.evaluate(`window.gitExecuteRequests`), 3, 'Each action dispatches once');
    } finally {
        preparation?.resolve();
        execution?.resolve();
        heldRead?.resolve(fixture.response);
        await fixture.close();
    }
}
