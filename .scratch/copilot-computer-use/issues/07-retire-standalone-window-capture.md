# 07: Retire standalone window capture

**What to build:** Remove standalone selected-window screenshots after the plugin's app-granted screenshots have passed on both supported targets.

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] Confirm recorded evidence that app-granted screenshots work on both supported targets and cannot capture an unrelated or protected app. One-off capture without a control grant and continued standalone capture on other platforms are not required.
- [ ] Remove only the obsolete screenshot registration and screenshot-specific wiring, tests, and docs. Keep any selected-window chooser still used by legacy accessibility and preserve shared chat and browser behavior.
- [ ] Verify standalone capture is no longer exposed and the isolated browser still supports its existing capture, consent, origin, and session-isolation behavior.

Parent: [Approved spec](../spec.md)
