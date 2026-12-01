# Auto-update functionality

## Delivered

- **Notifications only:** Packaged Workbench checks official GitHub Releases at launch and from Settings on Windows x64, macOS Apple Silicon, and Linux x64. It offers the newest stable release with a compatible, successfully uploaded, nonempty download.
- **Manual updates:** The launch notice can be deferred until the next launch. Settings retains an update badge and an **Open release** action that opens GitHub in the default browser. Workbench does not download, install, or restart for updates.
- **Implementation:** [Ticket 05](05-macos-release-notification.md) is resolved under the [revised spec](../spec.md#revised-scope-notifications-only). Commits: `112d18e` and `02e4643` on `feature/auto-updates`.

## Verification

- **Passed:** Five focused tests with simulated releases and the Electron `update-notifications` journey. The tests cover falling back to an older compatible release when newer uploads are unusable, and preserving the launch notice without its reveal animation under reduced motion.
- **Re-review:** No remaining findings against base `0f270f4`.

## Caveats

- **Not verified:** No fresh packaged smoke test was run for the notifications-only implementation.
- **Out of scope:** Self-update and signing changes were superseded. The old installer candidate remains unmerged and is not part of the delivered feature.
