# 03: Self-update the Windows x64 portable ZIP

Status: ready-for-agent

**What to build:** Let users update the Windows x64 portable ZIP from the shared Workbench update flow while keeping the same extracted folder and preserving files Workbench does not own.

**Blocked by:** 01

- [ ] Reliably distinguish portable and installer copies. Each only offers its own package and release checksum; the portable update never launches the installer or converts the copy to an installed one.
- [ ] Reuse launch/Settings discovery, deferral, consent, progress, verification, and quit safeguards from 01. Publish matching portable update assets and any required metadata together through the release workflow.
- [ ] After a successful restart, the same extracted location runs the new version and files not owned by Workbench remain intact.
- [ ] A corrupt payload, blocked write, or interruption during apply leaves the previous version usable or recoverable without a reinstall, preserves unowned files, and allows retry. Canceling the normal quit warning makes no changes to the installation.
- [ ] Cover distribution selection through the shared updater interface and demonstrate a real portable baseline-to-next upgrade plus recovery and unwritable-destination cases.
