import assert from 'node:assert/strict';
import { createGitPanelFixture } from './git-panel-fixture.mjs';

export async function runChangesReconciliation(desktopWindow) {
    const fixture = await createGitPanelFixture(desktopWindow);
    let preparation, heldRead;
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
            window.observedHeads = [];
            new MutationObserver(() => window.observedHeads.push(document.querySelector('#git-head').textContent))
                .observe(document.querySelector('#git-head'), { childList: true });
            window.fetch = async (...args) => {
                if (args[0] === '/api/repository') window.repositoryRequests++;
                const response = await fetch(...args);
                if (args[0] === '/api/repository') {
                    const json = response.json.bind(response);
                    response.json = async () => {
                        const result = await json();
                        setTimeout(() => window.repositoryResponses++, 0);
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
            && document.querySelector('#git-operation-status').textContent === ''`);

        const preparing = Promise.withResolvers();
        preparation = Promise.withResolvers();
        fixture.preparationGate = { started: preparing.resolve, result: preparation.promise };
        await fixture.evaluate(`document.querySelector('#git-unstaged [data-git-action="stage"]').click()`);
        await preparing.promise;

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
        fixture.operationStarted = Promise.withResolvers();
        preparation.resolve();
        preparation = undefined;
        await fixture.operationStarted.promise;
        fixture.completeAction();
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
            && !window.observedHeads.includes('stale-reopen')`),
        'The older reopen read never replaces the accepted action result');
    } finally {
        preparation?.resolve();
        heldRead?.resolve(fixture.response);
        await fixture.close();
    }
}
