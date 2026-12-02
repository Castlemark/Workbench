# 03: Authorize and pin Workbench's real asset source

**What to build:** Establish a Workbench-managed download path for the real plugin. Track eligibility separately for each target. Bundling is deferred.

**Blocked by:** None (authorization can proceed alongside fixture work)

**Status:** claimed

**Worktree:** `C:\Users\Marc\Git\workbench-computer-use-real-source`

- [x] Document authorization from the rights holder or applicable terms for the exact route and target. Public availability or first-party use alone is not authorization.
- [ ] Record compatible SDK, runtime, and plugin versions, trusted source, per-target digests, expected publisher signing identity, and update and rollback behavior.
- [ ] Do not fetch or bundle any real plugin before authorization applies to that route and target. Any later download requires explicit user consent.
- [ ] Keep unauthorized or unverified targets unavailable. Workbench-managed saved application grants are out of scope.

Parent: [Revised spec](../spec.md)

## Comments

**2026-12-02 — Authorization scope reported by the Workbench maintainer.** The maintainer confirmed that GitHub gave permission for Workbench to initiate a user-approved download directly from GitHub Releases, cache the unmodified signed assets locally, and load them through the Copilot SDK on Windows x64 and macOS arm64. This is the maintainer's account of GitHub's confirmation, not a public license grant. Bundling and redistribution are not part of this route.

Both `v0.1.102` archives matched the SHA-256 pins in the [feasibility report](../supported-plugin-path.md#distribution-a-pin-exists-authorization-does-not-follow). Windows Authenticode returned `Valid` for both executables with signer `GitHub, Inc.` (observed certificate thumbprint `0D436DED65496AF567A836DB58FFC920A8BB34B3`). macOS native signature and notarization verification remain outstanding. Neither asset was executed or installed; temporary copies were removed. The compatible SDK/runtime/plugin tuple and real-asset update and rollback behavior are still open. Keep both targets unavailable in Workbench until their verification gates pass.

**Update and rollback plan (not yet implemented).** Treat SDK, runtime, plugin version, archive digest, and publisher verification rules as one reviewed pin per target. Publish verified installs atomically into versioned Workbench storage. A new pin requires the same consent and verification as the first install; never switch a live experimental session to it. Disable the experiment and close affected Workbench sessions before switching versions. Roll back only to a previously approved and reverified tuple that remains compatible with the installed runtime and any shared native helper. If helper compatibility cannot be established, leave the feature off; do not overwrite or re-sign another host's helper. Preserve the user's preferences separately from installed versions.

**Windows registration-only probe.** With SDK `1.0.34` (runtime snapshot `1.0.112`, negotiated protocol `3`), the verified `v0.1.102` Windows asset registered through `builtinPluginDirectories` and was listed as `source: "builtin"`, `enabled: false`. The probe used a fresh temporary profile with logged-in-user authentication disabled; it created no session, sent no model prompt, and did not activate computer use or issue desktop actions. The SDK was stopped and temporary files removed. This establishes registration for the current pin, not activation or policy enforcement.

**Compatibility references.** [The SDK exposes effective policy resolution](https://github.com/microsoft/copilot-sdk/blob/v1.0.34/nodejs/src/generated/rpc.ts#L50439-L50460) and [the retained session policy snapshot](https://github.com/microsoft/copilot-sdk/blob/v1.0.34/nodejs/src/generated/rpc.ts#L54752-L54758). Neither proves runtime enforcement. The same VS Code revision that [pins plugin `v0.1.102`](https://github.com/microsoft/vscode/blob/9ae533a5ef3a6d11228aa7534e09f21b9373c917/src/vs/platform/agentHost/node/copilot/copilotComputerUsePlugin.ts) uses [SDK `2.0.6-preview.0`](https://github.com/microsoft/vscode/blob/9ae533a5ef3a6d11228aa7534e09f21b9373c917/package.json#L119), a fallback candidate if the current SDK fails qualification, not a reason to upgrade preemptively. macOS still requires an asset-specific signer expectation and native verification.

**Windows acquisition implementation (not execution qualification).** Shared Settings offers the [exact Windows x64 release ZIP](https://github.com/github/computer-use-plugin/releases/download/v0.1.102/computer-use-v0.1.102-win32-x64.zip) for the bundled SDK `1.0.34` / runtime `1.0.112`. It pins the release size (3,031,275 bytes), SHA-256 `04445664837ddb1ccfe1d32484ab54b28cbb24bfb4e4a72d1cda569e9c9564ad`, and requires Windows Authenticode `Valid`, publisher `GitHub, Inc.`, and certificate thumbprint `0D436DED65496AF567A836DB58FFC920A8BB34B3` for both executables. Download requires explicit consent; at most one HTTPS redirect to GitHub's release asset host is allowed. No runtime-package or other-host plugin copy is used.

The bounded ZIP reader ([yauzl](https://github.com/thejoshwolfe/yauzl), MIT) is used instead of copying VS Code's installer or invoking an OS extractor. Workbench stages regular files, verifies both executables without executing them, and publishes by rename under its user-data `computer-use-releases` directory. The cache key includes target, SDK, runtime, plugin version and archive digest. Status rechecks the pinned original ZIP, exact extracted tree and signer; a damaged entry is unavailable and is not repaired automatically. To retry, close Workbench and remove the affected version directory, then consent again. These checks detect modified cache contents; they are not an OS security boundary against a concurrent writer with access to Workbench's profile.

A new reviewed pin uses a new directory when the tuple or digest changes and needs fresh consent if absent; old entries are never selected as fallback. No rollback selector, session switching, or shared helper update exists. Future execution or rollback must separately clear qualification, managed policy, and helper compatibility; leave execution off otherwise. Validation here uses controlled ZIP, download and signer fixtures in the Settings API and both renderer surfaces. It does not repeat the real-asset or registration probes, validate a clean packaged install, or establish consent, policy enforcement, Stop behavior, or safe desktop actions. macOS acquisition remains unavailable.
