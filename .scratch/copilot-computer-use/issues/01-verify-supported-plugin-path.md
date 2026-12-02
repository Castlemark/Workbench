# 01: Verify Workbench-managed acquisition with fixtures

**What to build:** In Settings, let an eligible user explicitly download a pinned fixture through the shared prerequisite consent and progress flow. Replace the Download button with installed setup guidance after verification. Keep real plugin retrieval and registration disabled.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Exercise the acquisition path with synthetic assets for Windows x64 and macOS arm64, without fetching or executing the real plugin.
- [x] Download requires user initiation and consent. Cancellation or a failed download does not show installed guidance. Installation does not activate desktop computer use.
- [x] Verify integrity, compatibility, and the expected publisher identity before anything is eligible for registration. Report why acquisition is unavailable or failed.
- [x] Fail closed for a missing authorized source. Do not register an arbitrary local directory or use another host's cache.
- [x] Reuse the [feasibility report](../supported-plugin-path.md) as evidence. Its no-go for the original parity guarantees does not block this fixture work.

Parent: [Revised spec](../spec.md)

## Answer

Landed in `b4b90769093567ec1c44dd9d25f7ce435746b554`. The Settings download flow and verification were exercised with synthetic assets for both targets; native signing, real assets, and activation remain unverified. The acquisition, Agent Hub, and browser tests passed on the workflow branch.
