# 04: Evaluate real desktop interactions on an authorized target

**What to build:** Demonstrate supported desktop actions within an isolated, unreleased experimental session and record what the real plugin actually enforces.

**Blocked by:** 02, 03 (authorization for the target under test)

**Status:** ready-for-agent

- [ ] With approval for live checks, use an isolated profile, two windows of one disposable app, and a separate disposable app.
- [ ] Exercise window discovery, inspection, screenshots, and supported pointer, text, key, and scroll actions. Record actual behavior for plugin-owned grants, deny/dismiss, policy, protected targets, focus changes, modals, and closed targets.
- [ ] Observe Stop, release, disablement, and late responses. Record latency and any actions after acknowledgement; do not claim guarantees beyond what the SDK establishes.
- [ ] Fail the target if unauthorized access, ignored known policy denial, or late actions after Workbench invalidates its own approval are observed.

Parent: [Revised spec](../spec.md)
