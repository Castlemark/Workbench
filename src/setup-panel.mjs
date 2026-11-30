export function createSetupPanel(panel, request, { inProject = false, onChange, onConnectionError } = {}) {
    const $ = selector => panel.querySelector(selector);
    const setupHeading = $('#welcome-setup-heading');
    const setupDescription = $('#welcome-setup-description');
    const setupInstructions = setupDescription.textContent;
    const signIn = $('#welcome-sign-in');
    const installSkills = $('#welcome-install-skills');
    const cliDownload = $('#welcome-cli-download');
    const copilotStatus = $('#welcome-copilot-status');
    const finishSignIn = 'Finish signing in in your browser\u2026';
    let ready = false;
    let checkingSetup = false;
    let setupAction;
    let setupVersion = 0;
    let signInPoll;

    function updateState() {
        const heading = inProject ? 'Copilot setup' : ready ? 'Workbench is ready' : 'Set up Workbench';
        if (setupHeading.textContent !== heading) {
            setupHeading.textContent = heading;
            setupDescription.textContent = !inProject && ready ? 'You can now open a project and start a workflow.' : setupInstructions;
        }
        onChange?.(ready);
    }

    function pollSignIn(version) {
        signInPoll = setTimeout(async () => {
            try {
                const { pending } = await request('setup/sign-in');
                if (version === setupVersion) {
                    if (pending) {
                        pollSignIn(version);
                    } else {
                        void refreshSetup();
                    }
                }
            } catch {
                if (version === setupVersion) {
                    void refreshSetup();
                }
            }
        }, 1500);
    }

    async function refreshSetup(action) {
        if (setupAction || (!action && checkingSetup)) {
            return;
        }
        clearTimeout(signInPoll);
        const version = ++setupVersion;
        checkingSetup = true;
        setupAction = action;
        const skillsStatus = $('#welcome-skills-status');
        const missingSkillsDetails = $('#welcome-missing-skills');
        const setupError = $('#welcome-setup-error');
        if (action) {
            ready = false;
            updateState();
            signIn.disabled = installSkills.disabled = true;
            setupError.hidden = true;
            if (action === 'sign-in') {
                cliDownload.hidden = true;
                signIn.hidden = true;
                copilotStatus.dataset.status = 'pending';
                copilotStatus.textContent = finishSignIn;
            } else if (action === 'install-skills') {
                skillsStatus.textContent = 'Installing or repairing Matt Pocock skills\u2026';
            }
        }
        try {
            const setup = action ? await request(`setup/${action}`, {}) : await request('setup');
            if (version !== setupVersion) {
                return;
            }
            ready = setup.ready;
            const { authenticated, missingSkills } = setup;
            const { pending, error } = setup.signIn ?? {};
            const skillsReady = missingSkills.length === 0;
            copilotStatus.dataset.status = pending ? 'pending' : authenticated ? 'complete' : 'incomplete';
            skillsStatus.dataset.status = skillsReady ? 'complete' : 'incomplete';
            copilotStatus.textContent = pending
                ? finishSignIn
                : authenticated
                ? 'Copilot signed in'
                : 'Copilot not signed in';
            skillsStatus.textContent = skillsReady ? 'Matt Pocock skills ready' : 'Matt Pocock skills missing';
            missingSkillsDetails.textContent = `Missing or disabled: ${missingSkills.join(', ')}.`;
            missingSkillsDetails.hidden = skillsReady;
            signIn.hidden = pending || authenticated;
            installSkills.disabled = Boolean(pending);
            installSkills.hidden = skillsReady;
            setupError.hidden = authenticated || !error;
            if (error && !authenticated) {
                setupError.textContent = `Sign-in failed: ${error.message}`;
            }
            cliDownload.hidden = authenticated || error?.code !== 'CLI_NOT_FOUND';
            if (pending) {
                pollSignIn(version);
            }
        } catch (error) {
            if (version !== setupVersion) {
                return;
            }
            if (!action && ready && error.code === 'NETWORK_ERROR' && onConnectionError) {
                onConnectionError(error);
                return;
            }
            ready = false;
            if (action === 'sign-in') {
                signIn.hidden = false;
                copilotStatus.dataset.status = 'incomplete';
                copilotStatus.textContent = 'Copilot not signed in';
            }
            installSkills.disabled = copilotStatus.dataset.status === 'pending';
            setupError.textContent = `${action === 'sign-in' ? 'Sign-in failed' : action === 'cancel-sign-in' ? 'Could not cancel sign-in' : action === 'install-skills' ? 'Skills setup failed' : 'Setup check failed'}: ${error.message}`;
            setupError.hidden = false;
        } finally {
            if (version === setupVersion) {
                checkingSetup = false;
                setupAction = undefined;
                signIn.disabled = false;
                updateState();
            }
        }
    }

    signIn.onclick = () => void refreshSetup('sign-in');
    installSkills.onclick = () => void refreshSetup('install-skills');
    return {
        refresh: refreshSetup,
        recheck() {
            ready = false;
            updateState();
            void refreshSetup();
        }
    };
}
