# Workbench desktop updates

Status: ready-for-agent

## Revised scope: notifications only

This decision supersedes self-update on all platforms, including conditional macOS self-update. The original spec below is retained for historical context, not as implementation requirements.

- Standalone packaged Workbench checks official GitHub Releases once at launch without blocking startup. Offer the newest published stable version newer than the running version with a compatible download: Windows x64 installer or ZIP, macOS Apple Silicon DMG, or Linux x64 AppImage.
- At launch, offer “Open release” and “Remind me later.” Esc, closing, and deferral dismiss the prompt until the next launch, while retaining the offer in Settings. A manual check does not open a dialog; it shows up-to-date or retryable failure, or sets the warning color and top-left update badge on the Settings button and replaces the check action with “Open release.”
- “Open release” opens the official release in the default browser. Workbench never downloads, verifies, stages, or installs a package, never restarts for an update, and makes no signing or packaging changes. Browser, side-tab, and development builds do not check for desktop updates.
- Verify with simulated GitHub releases through the notification interface and an Electron renderer journey for launch, deferral, badge, and opening the release. Previous upgrade tests and signing blockers do not gate this scope.

## Original spec (superseded)

## Problem Statement

Workbench desktop users have to discover new versions on GitHub, choose the correct download, and replace or reinstall the app themselves. It is easy to miss releases or grab an asset for the wrong distribution. Updating should not unexpectedly interrupt a work session or risk leaving the user without a working copy.

## Solution

Standalone packaged Workbench checks its official GitHub Releases in the background at launch. When it finds an **available update**, it offers to install it or remind the user next launch. Users can also check from Settings. An update found there is indicated on the header's Settings button, but opens the update dialog only when requested. Installation requires consent, shows download progress, and uses the existing quit safeguards before a restart. If macOS self-update cannot be proven under current signing constraints, Workbench still notifies macOS users and links to the official release.

## User Stories

1. As a desktop user, I want Workbench to check at launch, so that I do not have to watch GitHub Releases.
2. As a desktop user, I want Workbench to open without waiting for GitHub, so that a slow or offline connection does not delay my work.
3. As a desktop user, I want only newer stable releases offered, so that I am not moved to a prerelease or an older version.
4. As a desktop user, I want the offer to match my platform, architecture, and distribution, so that I do not mistake an incompatible release for an available update.
5. As a desktop user, I want a launch dialog with install and defer actions, so that I decide when to update.
6. As a desktop user, I want “Remind me later,” Esc, and closing the dialog to leave my current version running, so that I can get back to work immediately.
7. As a desktop user, I want a deferred update to remain in Settings without another automatic popup in the same launch, so that I can return to it on my terms.
8. As a returning desktop user, I want a deferred update to be offered again on the next launch if it is still available, so that I do not forget it.
9. As a desktop user, I want a “Check for updates” action in Settings, so that I can check without relaunching.
10. As a desktop user, I want a manual check to show an available update without opening a popup, so that I can choose when to view it.
11. As a desktop user, I want the Settings button to use warning colors and a small update icon in its top-left corner, so that I can recognize an available update without relying on color alone.
12. As a desktop user, I want “Update now” to replace “Check for updates” when an update is available, so that I can reopen the same consent dialog.
13. As a desktop user, I want to distinguish “You're up to date” from “Couldn't check for updates” and be able to retry a failed manual check, so that a connection failure does not look like a current installation.
14. As a desktop user, I want release checks to run without downloading an update package, so that I control when it consumes bandwidth.
15. As a desktop user, I want visible progress after confirming, so that I know the download is underway.
16. As a desktop user, I want Workbench to verify the downloaded package before applying it, so that a corrupted download cannot replace my installation.
17. As a desktop user, I want Workbench to apply a verified update and restart as needed without a second installation confirmation, so that confirmation is enough to complete the update.
18. As a desktop user with active agent sessions, I want the usual quit warning, so that I can protect work in progress.
19. As a desktop user who cancels the quit warning, I want the update to remain unapplied, so that my decision is respected.
20. As a desktop user, I want a failed download, verification, or installation to leave the previous version usable and allow retry, so that a failed update does not require a manual reinstall.
21. As a Windows installer user, I want my per-user installation updated in place, so that I can continue using it without switching distributions.
22. As a Windows portable ZIP user, I want Workbench to update in the folder I extracted it to without converting it to an installer, so that it remains portable.
23. As a Windows portable ZIP user, I want the updater to preserve files it does not own, so that updating does not delete anything I stored alongside Workbench.
24. As a Linux AppImage user, I want Workbench to update the AppImage distribution I launched, so that I can keep using that distribution.
25. As a macOS user, I want a proven self-update path that respects Gatekeeper or, if that cannot ship yet, a notification with an “Open release” action, so that I still learn about new versions and can get the correct DMG.
26. As a browser, VS Code side-tab, or development user, I want no desktop update prompt or action, so that I am not offered an update that cannot apply to the way I run Workbench.
27. As a release maintainer, I want update assets and their metadata to be available together and tested from a prior update-capable build, so that users are not offered an upgrade we have not shown can work.

## Implementation Decisions

- Keep release selection, download, verification, application, and recovery behind a desktop-owned updater interface. The UI presents state and sends user intent; it does not choose package URLs or launch installers. Launch and manual checks use the same release selection rules.
- Use only the official Castlemark/Workbench GitHub Releases, published stable versions strictly newer than the running build, and the matching distribution's assets. A check may fetch release metadata, but never downloads an update package. Do not equate transport or metadata errors with a successful check that found no available update.
- Reuse the Settings popover, existing warning colors, shared dialog and motion patterns, and the desktop quit flow. Keep update consent and progress separate from workflow dialogs and agent prerequisite downloads. Dismissing an offer is launch-scoped, not a persistent skip for that version.
- Verify the selected download against its release checksum before applying it. A checksum delivered with the release detects corruption but is not independent publisher authentication. No separate signature requirement was agreed; do not disable or bypass OS trust enforcement.
- Make the apply and restart path honor the existing active-session quit safeguard. Canceling the warning must not apply the update or cause it to apply on a later ordinary quit. Report recoverable download, verification, and apply failures and keep the previous version usable.
- Support Windows x64 per-user NSIS, Windows x64 portable ZIP, and Linux x64 AppImage. Evaluate electron-updater for NSIS and AppImage; library choice is not settled. Reliably distinguish installed and portable Windows copies. Provide a portable replacement and recovery path that preserves the extracted location and files not owned by Workbench.
- Retain ad-hoc signing for macOS ARM64. Research public examples and verify a reliable baseline-to-next upgrade on macOS without bypassing Gatekeeper before enabling self-update. If no viable path is found, release the other distributions' self-updaters without waiting; macOS checks for a newer stable release with a matching DMG, notifies, and offers “Open release” instead of “Update now.” In that mode, the launch notification can open the official release or be deferred; a manual check only updates Settings.
- Publish any required updater metadata and matching assets together through the existing desktop release process. The precise artifact layout and package-specific recovery mechanism remain implementation decisions.

## Testing Decisions

- Test observable behavior through the highest practical seam. Do not assert private state, internal call order, or library internals. Keep normal automated tests independent of live GitHub and real installs.
- Use one updater interface with simulated releases and controlled package outcomes. Cover valid offers, strictly newer stable version selection, platform/architecture/distribution mismatch, offline and invalid metadata, no package download before consent, checksum rejection, and usable-current-version/retry behavior after failure. Verify installed and portable Windows builds do not select each other's packages.
- Extend the existing Electron renderer journey harness, following its Settings and dialog tests. Exercise launch vs. manual checks, header warning colors and icon placement, defer by button/Esc/close, repeat offer on relaunch, “Update now,” progress and errors, and unsupported runtimes. If macOS uses the fallback, verify the official release action never kicks off an in-app installation.
- Use two real packaged builds to validate upgrades on each self-updating distribution. Verify restart into the new version, active-session quit warning and cancellation, rejected corrupt payloads, and recovery from interrupted apply. For the ZIP, check the same extracted location remains usable and unowned files survive. Verify the AppImage/ZIP behavior when the destination is unwritable. Validate the macOS notification and release link if self-update is not enabled.

## Out of Scope

- Unattended downloads or installation, background polling beyond the launch check, and installation on an ordinary quit without the user's update consent.
- Prerelease channels, downgrade tooling, and new platforms, architectures, or distribution formats.
- Desktop update controls for source/development builds, browser views, or the VS Code side tab.
- Migrating portable users to an installer, deleting unowned portable files, or requiring new signing credentials or a separate signed update manifest in v1.

## Further Notes

- Users on versions without an updater need a one-time manual installation of an update-capable baseline.
- The current release workflow does not publish updater metadata. macOS currently ships an ad-hoc-signed DMG; that alone is not the standard Electron update payload. See [Electron's macOS updater requirements](https://www.electronjs.org/docs/latest/api/auto-updater#macos) and [electron-builder's update guide](https://github.com/electron-userland/electron-builder/blob/master/website/docs/features/auto-update.md).
- macOS feasibility is open. No updater or packaged upgrade was implemented or verified while shaping or writing this spec.
