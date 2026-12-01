# 02: Prove macOS self-update feasibility

Status: resolved
Type: research

Historical research only. Its result does not gate [05: Notify desktop users and link to the release](05-macos-release-notification.md) under the revised notifications-only scope.

**What to build:** Establish whether an Apple Silicon Workbench user can self-update under current ad-hoc signing and normal Gatekeeper behavior. Record the evidence and recommendation for the conditional macOS path in the [approved spec](../spec.md).

**Blocked by:** None (can start immediately).

- [ ] Research public examples and primary platform/updater documentation. Identify candidate mechanisms, required release artifacts, and signing or installation constraints.
- [ ] To recommend enabling self-update, demonstrate a reproducible upgrade between representative ad-hoc-signed Workbench packages on Apple Silicon under normal Gatekeeper enforcement. A source build or an upgrade that requires bypassing OS trust checks is not sufficient.
- [ ] Record the tested environment, artifacts, results, limitations, and a clear viable/not-proven recommendation. If evidence or test access is insufficient, record what is missing and keep the manual fallback.
- [ ] Do not enable a production updater in this ticket. Its outcome does not gate the manual fallback or Windows/Linux delivery.

## Answer

**Not proven. Keep the macOS notification and “Open release” fallback in
[05](05-macos-release-notification.md). Do not enable
[06](06-macos-conditional-self-update.md); Windows and Linux do not wait.**
The stock Electron path has a concrete signing-identity obstacle under current
packaging. That is not a finding that every conceivable ad-hoc update mechanism
is impossible.

### Evidence

- **Current release inputs:** [Workbench packaging](../../../package.json) uses
  app ID `com.castlemark.workbench`, ARM64 DMG only, signing identity `"-"` and
  `hardenedRuntime: false`. The [release workflow](../../../.github/workflows/release-desktop.yml)
  packages macOS on `macos-15` and publishes `Workbench-<version>-mac-arm64.dmg`,
  not a macOS update ZIP, feed or checksum manifest. The
  [release docs](../../../CONTRIBUTING.md#release-the-desktop-app) explicitly
  describe the app as ad-hoc signed, not Developer ID signed or notarized.
- **Gatekeeper and updater verification are different checks.** Apple's
  [Gatekeeper guide](https://support.apple.com/guide/security/gatekeeper-and-runtime-protection-sec5599b66df/web)
  describes the default policy for downloaded apps: identified developer,
  notarization and integrity. Apple's [notarization requirements](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)
  require Developer ID rather than an ad-hoc signature, and Hardened Runtime
  for app and command-line targets. A release checksum detects corruption; it
  supplies neither Apple distribution trust nor publisher authentication
  independent of the release. The manual fallback is notification and a link
  to the existing distribution, not a way to make that DMG pass Gatekeeper.
- **Electron `autoUpdater` / Squirrel.Mac:** Keep the DMG for first install;
  add an ARM64 ZIP containing the signed `.app` and an HTTPS update feed
  (server JSON or static JSON) pointing to that ZIP with its checksum and
  size. Workbench must check release metadata separately: Electron's
  `checkForUpdates()` downloads when an update is found, which is too early
  for a check before consent. Run from a writable installed location, not the
  mounted DMG. [Electron 45.5.0 API](https://github.com/electron/electron/blob/v45.5.0/docs/api/auto-updater.md#macos);
  [pinned Squirrel server and ZIP format](https://github.com/Squirrel/Squirrel.Mac/blob/fffea30e4a339a7f7d69a3391314b72548d209bd/README.md#server-support).
  The [Workbench lockfile](../../../package-lock.json) resolves Electron
  45.5.0, whose [DEPS](https://github.com/electron/electron/blob/v45.5.0/DEPS)
  pins the Squirrel.Mac revision examined here.
  At that pin, [SQRLUpdater](https://github.com/Squirrel/Squirrel.Mac/blob/fffea30e4a339a7f7d69a3391314b72548d209bd/Squirrel/SQRLUpdater.m)
  rejects read-only volumes and verifies the next bundle against the running
  app's signature requirement. [SQRLCodeSignature](https://github.com/Squirrel/Squirrel.Mac/blob/fffea30e4a339a7f7d69a3391314b72548d209bd/Squirrel/SQRLCodeSignature.m)
  obtains the designated requirement and validates the incoming bundle against
  it; [ShipIt](https://github.com/Squirrel/Squirrel.Mac/blob/fffea30e4a339a7f7d69a3391314b72548d209bd/Squirrel/SQRLInstaller.m)
  also verifies against the installed target. [Apple TN3127](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements#Designated-requirement)
  says the ad-hoc designated requirement is tied to that version of the code.
  A changed build is therefore expected to fail this stock check even with a
  matching bundle ID and checksum. The ShipIt source also clears quarantine
  on its staged copy of the incoming bundle; a successful relaunch
  alone would not demonstrate that Gatekeeper accepted an ad-hoc download.
- **`electron-updater` / electron-builder:** Use the DMG for manual
  installation, plus an ARM64 update ZIP and matching `latest-mac.yml` with
  version, file and checksum metadata. Its
  [MacUpdater source](https://github.com/electron-userland/electron-builder/blob/master/packages/electron-updater/src/MacUpdater.ts)
  selects a ZIP and hands it to Electron's native updater, so changing the
  metadata or downloader does not fix the Squirrel identity check. The
  [builder guide](https://github.com/electron-userland/electron-builder/blob/master/website/docs/features/auto-update.md)
  documents the ZIP requirement. In any later experiment, verify that
  preparing an update cannot cause it to apply on ordinary quit after the
  user cancels Workbench's quit safeguard.
- **Sparkle or a custom replacement helper:** [Sparkle](https://sparkle-project.org/documentation/)
  can use a DMG or ZIP and an HTTPS appcast; its update archive is signed
  with an EdDSA key whose public counterpart ships in the baseline. This
  supplies continuity at the updater layer but not Apple notarization or
  Gatekeeper acceptance. Integrating a native framework and introducing
  update signing would go beyond the current spec's agreed scope. A custom
  helper would need a full signed bundle (ZIP or DMG), release checksum,
  trustworthy preflight of the staged bundle, a writable destination, and
  rollback; it may not strip quarantine or otherwise avoid OS trust checks.
  Replacing files successfully is not evidence that the new app can launch
  under normal policy.

### Public examples

- Microsoft documents Apple Silicon DMG installation into Applications and
  auto-update for [VS Code](https://code.visualstudio.com/docs/setup/mac#updates);
  its [Darwin updater](https://github.com/microsoft/vscode/blob/main/src/vs/platform/update/electron-main/updateService.darwin.ts)
  calls Electron's `autoUpdater`. This is a comparable distribution and
  updater, not an example of a proven ad-hoc-to-ad-hoc upgrade.
- [Ungoogled Chromium's macOS packaging](https://github.com/ungoogled-software/ungoogled-chromium-macos#readme)
  distinguishes its Developer ID/notarized distribution from its ad-hoc build
  option. The latter is evidence that ad-hoc packaging is possible, not
  evidence of Gatekeeper-compatible self-update. No primary-source example
  reviewed demonstrated the required ad-hoc-to-ad-hoc upgrade.

### Verification still required

**Run record (2026-12-01):** Windows host; inspected Workbench's release
configuration and public primary sources. No Apple Silicon environment or
representative packaged baseline/next pair was available for a runtime trial.
No macOS binaries were built, installed, assessed or upgraded; hence no
observed Gatekeeper or ShipIt result, artifact digest, or restart result.
No source-build substitute, publishing, remote CI run or production code/test
change was made.

1. On a clean Apple Silicon Mac (or clean ARM64 macOS VM on Apple hardware),
   record model/architecture, macOS version/build, default Gatekeeper policy,
   install path and account privileges. Package an update-capable baseline DMG
   and a genuinely changed next ARM64 `.app`, both with the current Workbench
   ad-hoc configuration. Record the source commits, versions, package names
   and hashes, and the candidate feed/checksum. Use a representative HTTPS
   download that retains provenance, not a locally launched build. See
   [Apple DTS's Gatekeeper test guidance](https://developer.apple.com/forums/thread/130560)
   on fresh systems, quarantining downloads and diagnostic assessments.
2. Download the baseline normally, copy it from the DMG into writable
   Applications, and launch it normally. If it is blocked absent an
   exception, record that and stop the clean-install case. Separately test
   the upgrade for a representative existing Workbench user if such an
   installation is available; disclose how the baseline was installed and
   keep default enforcement for the upgrade. Do not grant a new trust
   exception, clear quarantine, disable Gatekeeper or weaken updater
   verification to get a pass.
3. Capture each bundle's `codesign` validation and designated requirement;
   check the next bundle against the baseline requirement for Squirrel.
   Record provenance, `syspolicy_check distribution` diagnostics on macOS 14+
   and the actual Gatekeeper launch result separately from updater logs.
   After consent, verify in-place replacement and restart into the new
   version with user data intact. Repeat from a clean baseline and verify
   that a corrupt payload, canceled quit, interrupted apply or unwritable
   destination leaves the prior version usable; canceled quit must not
   apply the update on a later ordinary exit. A standalone signature check,
   a local file swap or a launch without meaningful OS policy assessment
   does not meet the ticket's proof requirement.
