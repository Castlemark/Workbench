# 04: Complete desktop interactions and screenshots

**What to build:** Let users carry out multi-step desktop tasks within an approved application, including switching between its windows and taking screenshots.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] Demonstrate discovery and selection without inspecting unapproved applications, inspection of visible controls and text, and screenshots confined to the granted application.
- [ ] Demonstrate supported click, drag, keypress, text entry/edit, control invocation, setting editable values, and scrolling, including the legacy vertical-scroll use case.
- [ ] Ordinary reads and mutations across sibling windows of a granted application do not require legacy per-action prompts. Focus changes, modals, and closed targets never redirect access into an unrelated application or a protected target.
- [ ] Exercise the action flow with a session-only grant on a disposable fixture with two visibly distinct windows from one app and a separate foreground app. Keep the isolated browser capability unchanged.

Parent: [Approved spec](../spec.md)
