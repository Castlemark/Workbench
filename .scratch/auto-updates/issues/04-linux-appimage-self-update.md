# 04: Self-update the Linux x64 AppImage

Status: ready-for-agent

**What to build:** Let Linux x64 AppImage users update and restart into a newer AppImage through the shared Workbench update flow.

**Blocked by:** 01

- [ ] Offer the matching AppImage only when running the supported AppImage distribution. Reuse the shared Settings, deferral, consent, progress, checksum verification, and quit safeguards from 01.
- [ ] Evaluate `electron-updater` for AppImage. Publish matching update assets and any required metadata together through the release workflow.
- [ ] Show a real AppImage baseline-to-next upgrade and verify the restarted app is the new version. Canceling the quit warning leaves the update unapplied.
- [ ] Cover corruption, interruption during apply, and an unwritable destination. The prior version stays usable and Workbench reports failure with a route to retry rather than claiming success.
