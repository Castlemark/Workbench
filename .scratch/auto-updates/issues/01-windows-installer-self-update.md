# 01: Self-update the Windows x64 installer

Status: wontfix
Worktree: C:\Users\Marc\Git\workbench-update-01

Superseded by [05: Notify desktop users and link to the release](05-macos-release-notification.md). This ticket does not block notification work. Keep the unmerged candidate for reference only.

## Original scope (superseded)

**What to build:** Let users of the per-user Windows x64 installer discover and apply an available update without leaving Workbench. Use this distribution to prove the shared check, consent, progress, and restart flow in the [approved spec](../spec.md).

- [ ] Standalone packaged Workbench checks official GitHub Releases once at launch without delaying startup. Only a strictly newer published stable release with the matching installer is offered. Portable, development, browser, and VS Code side-tab runs do not select or apply the installer update.
- [ ] The launch check opens a consent dialog for an available update; failed launch checks stay quiet. "Remind me later," Esc, and closing all dismiss the dialog for this launch, keep the offer in Settings, and allow another prompt next launch.
- [ ] A manual check distinguishes up-to-date from failure with retry. On success with an available update, it uses existing warning colors plus a small update icon in the top-left of the Settings header button and replaces the check action with "Update now." Only clicking that action opens the dialog.
- [ ] No package downloads before consent. After consent, show progress, verify the release checksum, then apply and restart as needed. Reuse normal quit safeguards; canceling the active-session warning leaves the update unapplied, including on an ordinary quit later.
- [ ] Download, verification, and apply failures leave the previous version usable and allow retry. Do not bypass OS trust enforcement.
- [ ] Evaluate `electron-updater` for NSIS without assuming it meets the failure and quit requirements. Produce matching metadata and installer assets together through the release workflow.
- [ ] Exercise the shared updater interface with simulated releases and the existing Electron renderer harness for the user journey. Show a real per-user baseline-to-next upgrade, including quit cancellation, corrupt payload rejection, and interrupted apply recovery.

## Comments

- Superseded by notifications-only scope for all platforms. Do not merge the installer candidate. The retained worktree contains unmerged work.

- Packaged validation on the approved Windows test PC proved temporary per-user installation, corrupt download rejection, cancellation at the native quit warning followed by ordinary quit, and that interrupted staging left the baseline usable. Completing staging and activating it manually launched the next version. The test install and profile were removed.
- Automatic baseline-to-next upgrade remains blocked. The Windows shell stalled before starting the locally built installer marked as downloaded from the Internet. The same locally built installer without that mark staged successfully; this narrows the failure to the Windows trust-handling path but does not establish a specific denial or prompt. Do not remove the mark or bypass trust checks to make the test pass.
- A follow-up handoff in the interactive Windows session timed out after 45 seconds without producing a staged executable. The user watched the desktop and saw no security dialog. The accessible Code Integrity and AppLocker logs had no matching event; the SmartScreen debug log was unavailable or disabled. The fixture was removed. A legitimately signed installer fixture remains an untested way to distinguish publisher trust from a shell-launch issue.
- A comparison with the official VS Code x64 User Setup installer (valid Microsoft Authenticode signature and Internet zone mark) started in about three seconds through the same PowerShell handoff in help-only mode. No software was installed and the temporary copy was removed. This rules out a general inability to launch Internet-marked installers through that handoff, but it does not isolate signing: both the installer engine and publisher differ. The next comparison needs the same Workbench installer signed by a trusted publisher.
- The candidate and timeout handling are committed on `feature/auto-updates-ticket-01` at `2905090`, not merged. The recorded worktree is retained because it contains unmerged work.
