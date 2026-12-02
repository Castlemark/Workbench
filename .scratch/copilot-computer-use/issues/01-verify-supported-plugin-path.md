# 01: Verify Workbench-managed acquisition with fixtures

**What to build:** In Settings, let an eligible user explicitly download a pinned fixture through the shared prerequisite consent and progress flow. Replace the Download button with installed setup guidance after verification. Keep real plugin retrieval and registration disabled.

**Blocked by:** None (can start immediately)

**Status:** claimed

**Worktree:** `C:\Users\Marc\Git\workbench-computer-use-download`

- [ ] Exercise the acquisition path with synthetic assets for Windows x64 and macOS arm64, without fetching or executing the real plugin.
- [ ] Download requires user initiation and consent. Cancellation or a failed download does not show installed guidance. Installation does not activate desktop computer use.
- [ ] Verify integrity, compatibility, and the expected publisher identity before anything is eligible for registration. Report why acquisition is unavailable or failed.
- [ ] Fail closed for a missing authorized source. Do not register an arbitrary local directory or use another host's cache.
- [ ] Reuse the [feasibility report](../supported-plugin-path.md) as evidence. Its no-go for the original parity guarantees does not block this fixture work.

Parent: [Revised spec](../spec.md)
