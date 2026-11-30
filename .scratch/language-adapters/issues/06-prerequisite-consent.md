# 06: Approve and verify missing prerequisites in chat

**What to build:** When an enabled language adapter needs a missing prerequisite, let the user decide in the requesting chat whether Workbench can download it, see progress there, and get the original analysis result once the prerequisite is ready.

**Blocked by:** 02: Run Roslyn diagnostics for an unambiguous solution or project.

**Status:** resolved

- [ ] Compatible local or cached tooling needs no download prompt. If an external download is necessary, the chat identifies the prerequisite and why it is needed; nothing downloads without separate approval, even in Allow all.
- [ ] Approved non-admin downloads install only under the Workbench data directory. For system or elevated prerequisites, show manual instructions and never launch a system installer.
- [ ] The chat shows download, installation, and verification progress. The original call waits for verified success and any required adapter reload before resuming.
- [ ] Denial, cancellation, and failure return `unavailable` for the affected capability while other session capabilities remain usable.
- [ ] Tool/session and renderer tests simulate these outcomes without real network downloads or system changes.

## Comments

Implemented in `9b92127`. Session and renderer tests use simulated SDK downloads to verify approval, progress, cancellation, and readiness.
