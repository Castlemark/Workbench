# 01: Self-update the Windows x64 installer

Status: claimed
Worktree: C:\Users\Marc\Git\workbench-update-01

**What to build:** Let users of the per-user Windows x64 installer discover and apply an available update without leaving Workbench. Use this distribution to prove the shared check, consent, progress, and restart flow in the [approved spec](../spec.md).

**Blocked by:** None (can start immediately).

- [ ] Standalone packaged Workbench checks official GitHub Releases once at launch without delaying startup. Only a strictly newer published stable release with the matching installer is offered. Portable, development, browser, and VS Code side-tab runs do not select or apply the installer update.
- [ ] The launch check opens a consent dialog for an available update; failed launch checks stay quiet. "Remind me later," Esc, and closing all dismiss the dialog for this launch, keep the offer in Settings, and allow another prompt next launch.
- [ ] A manual check distinguishes up-to-date from failure with retry. On success with an available update, it uses existing warning colors plus a small update icon in the top-left of the Settings header button and replaces the check action with "Update now." Only clicking that action opens the dialog.
- [ ] No package downloads before consent. After consent, show progress, verify the release checksum, then apply and restart as needed. Reuse normal quit safeguards; canceling the active-session warning leaves the update unapplied, including on an ordinary quit later.
- [ ] Download, verification, and apply failures leave the previous version usable and allow retry. Do not bypass OS trust enforcement.
- [ ] Evaluate `electron-updater` for NSIS without assuming it meets the failure and quit requirements. Produce matching metadata and installer assets together through the release workflow.
- [ ] Exercise the shared updater interface with simulated releases and the existing Electron renderer harness for the user journey. Show a real per-user baseline-to-next upgrade, including quit cancellation, corrupt payload rejection, and interrupted apply recovery.
