# 05: Notify desktop users and link to the release

Status: resolved

**What to build:** Detect an available update on all supported packaged desktop platforms, notify the user, and open the official release on request. The [revised scope](../spec.md#revised-scope-notifications-only) supersedes the earlier macOS-only fallback and all self-update tickets.

**Blocked by:** None (installer work is out of scope).

- [x] Standalone packaged Workbench checks official GitHub Releases once at launch without blocking startup. Offer the newest published stable version newer than the running build with a compatible Windows x64 installer or ZIP, macOS Apple Silicon DMG, or Linux x64 AppImage. Development, browser, and VS Code side-tab builds do not check.
- [x] An available update opens a launch notification with "Open release" and "Remind me later." Closing, pressing Esc, or deferring dismisses the notice until the next launch without removing the Settings offer. A failed launch check stays quiet.
- [x] A manual "Check for updates" never opens the dialog. It distinguishes up-to-date from a retryable failure. If an update is available, the Settings header button uses warning colors and a small top-left update badge, and Settings replaces the check action with "Open release."
- [x] "Open release" opens the offered version's official GitHub release in the default browser. Workbench never downloads, verifies, stages, or installs the package, and never restarts for an update. No signing or packaging changes are needed.
- [x] Use simulated releases to verify version and asset selection, failure and retry, and supported builds. Use the Electron renderer journey for launch notification, deferral, badge, and the release action. A packaged baseline-to-next upgrade is not required.

## Answer

Implemented on `feature/auto-updates`. The four notification tests and the `update-notifications` Electron renderer journey passed with simulated releases. No fresh packaged smoke test was run; installation, signing, and upgrade verification are out of scope.
