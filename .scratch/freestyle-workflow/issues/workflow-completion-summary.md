# Freestyle workflow completion

## Delivered

- **Title-only creation:** Freestyle opens an empty inline chat beside the Work queue. There are no prescribed steps, progress graph, Finish action, or automatic Git branch changes. The existing repository setup gate still applies.
- **One resumable conversation:** The first explicit message starts the session. Reopening uses the saved conversation; if it is unavailable, Workbench reports the error without replacing it. Recovery never resends automatically.
- **Shared chat controls:** Freestyle uses existing settings, permissions, attachments, skills, transcript, and Stop. A definite first-send permission refusal preserves the draft and attachments; explicitly retrying an unchanged draft still invokes the selected skill.
- **Tracker:** [Spec](../spec.md) · [Creation and chat](01-create-and-chat-in-freestyle.md) · [Reopening](02-reopen-freestyle-conversations.md). Both tickets are resolved.

## Verification

- **Automated:** The full Node suite passed during feature integration. Later targeted Node and authenticated HTTP checks with a fake agent passed. Freestyle, Setup, and Chat renderer journeys passed after the final fix; Dashboard also passed in the preceding fix round.
- **Windows smoke checks:** Development and unsigned packaged hosts passed unsent create-and-reopen checks through the desktop UI and side-tab HTTP.
- **Final review:** No confirmed v1 blockers at `b76d016` on `feature/freestyle`. The review was read-only and did not rerun tests.

## Caveats

- **Not verified live:** The VS Code preview timed out; live VS Code, live Copilot turns, and the installer were not verified. The VS Code and Copilot gap was accepted and is documented in [ticket 02](02-reopen-freestyle-conversations.md).
- **Scope deviation:** The approved Guided Continue fix saves the shared permission default only after Copilot accepts the change and leaves the step ready on refusal. The final review treated this as non-blocking.
- **Deferred:** Direct attach without a supported Workbench reproduction, raw `/usage` in an unsent composer, and retry after a truncated response.
