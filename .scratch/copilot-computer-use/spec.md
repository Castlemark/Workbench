# Experimental Copilot desktop computer use

Status: ready-for-agent

## Problem Statement

Workbench's former selected-window tools were useful for one-off requests but didn't offer the multi-step desktop interactions available through GitHub's Copilot computer-use plugin. The plugin does not offer the same consent and cancellation guarantees as the former tools.

## Solution

Add a default-off Windows x64 and macOS arm64 experiment for local Workbench-hosted sessions, including the VS Code side tab. Workbench acquires the plugin through an explicit, authorized download. Remove the legacy desktop tools and keep the isolated browser unchanged. Desktop computer use is unavailable unless the plugin is available and the chat opts in.

## User Stories

1. As an experiment participant, I want to opt in after seeing the limitations, so that I can decide whether to try the plugin.
2. As a Windows x64 user, I want a Download button in Settings, so that I can install the compatible plugin without using another host's cache.
3. As a macOS arm64 user, I want the same consented download and separate profile/chat controls, so that I can opt in without weakening the existing approval flow.
4. As a user, I want clear feedback when the plugin is unavailable, blocked, or invalid, so that I don't mistake it for working desktop access.
5. As a user, I want to try supported inspection, screenshots, and interaction on disposable apps, so that I can evaluate the experiment.
6. As a user, I want to know what Workbench's Stop and disable controls do and don't guarantee, so that I don't rely on them as proof that the desktop helper has stopped.
7. As a user, I want desktop computer use to have one implementation so I know which consent model applies.

## Implementation Decisions

- Settings shows a profile-wide activation switch after Windows plugin verification, without a launch flag. Reading profile status may register the verified built-in without changing profile enablement or starting a chat. Installation does not enable the plugin. Profile activation may affect other Copilot sessions and is not an application grant. Workbench also remembers the chat switch as a default for new and cold-reopened workflow chats, superseding the earlier requirement to opt in on each cold reopen. The default is off until explicitly enabled, applies when the chat is idle, and does not apply to generated workflow turns or project setup. Profile disablement closes affected live chats and requests cancellation without erasing the Workbench default. Do not equate disablement with helper quiescence.
- Superseding manual-only chat permissions, the selected permission mode applies with desktop use on or off. The per-chat switch reconnects an idle chat in either direction and preserves its history and selected permission mode. The plugin's app-access requests still require a separate user response.
- Workbench displays supported structured requests from the desktop plugin in the opted-in chat. It does not need a separately verified app identifier to display the plugin's wording. Submit the selected response or decline; the plugin decides what access follows. Workbench does not promise a window-only or one-action grant. Unsupported request formats are declined.
- Use only supported SDK surfaces. Reuse shared permission and lifecycle wiring where the SDK supports it. The plugin/runtime owns any application prompts, grants, revocation, and protected-target behavior it provides. Workbench does not promise application-scope enforcement, Workbench-only saved grants, grant isolation from other hosts, or independent protected-target enforcement. Disclose these limitations before activation; never turn a general chat permission into an application grant. Honor known policy denials and keep tools unavailable when Workbench cannot determine whether managed policy permits the experiment.
- Stop and session release request cancellation and invalidate any pending Workbench-owned approval. Do not claim that acknowledgement means the helper stopped or that a plugin-owned prompt can no longer act. Denial, cancellation, and policy blocks never trigger legacy fallback.
- Start with Workbench-managed download, not bundling. Reuse the existing prerequisite consent and progress flow. Settings shows a Download button when a compatible authorized source is configured and the plugin is absent. Replace the button with installed setup guidance once verification succeeds; installing does not activate the plugin. Never download in the background. Pin the SDK/runtime/plugin tuple and verify archive integrity per target. Windows also verifies Authenticode; macOS verifies the SHA-256 pin and cached tree without a Workbench native-signature or notarization gate, and preserves the publisher's archive unchanged. macOS may still apply its own launch and privacy checks. Keep tools unavailable and give a visible reason if a source is not authorized, or assets are missing, invalid, or incompatible. No public pin, first-party precedent, or runtime-package copy is proof of authorization. Do not copy from another host's cache, use private RPCs, or invoke the helper directly. Specify update and rollback before enabling real assets.
- Build and test with controlled fixtures while the asset route is unresolved. Do not fetch, bundle, or expose the real plugin without authorization for that route and target. A proven target can be evaluated independently; the other stays unavailable until its own gates pass. This does not claim two-platform parity.

## Testing Decisions

- Use the Agent Hub fake-client seam and fixture assets to verify opt-in, permission and policy handling, invalid or unavailable assets, cancellation requests, late Workbench-owned approvals, and disablement. Retain the browser origin and session-isolation regressions. Fixture success does not prove plugin behavior.
- Record approved Windows checks against disposable applications, including observations of supported actions, policy, plugin-owned prompts and grants, Stop/release, and disablement. The maintainer chose the existing signed-in profile rather than an isolated one. Record unexpected app access or actions after Stop without inferring native-helper shutdown from UI behavior. Do not enable a target with observed unauthorized access, ignored known policy denial, or late actions after Workbench invalidates its own approval.
- Preserve the Windows pin and development evidence in [tickets 03](issues/03-save-and-revoke-application-grants.md) and [04](issues/04-complete-desktop-interactions-and-screenshots.md). [Ticket 05](issues/05-verify-packaged-replacement.md) records the maintainer's packaged Windows smoke check, not full packaged qualification.

## Out of Scope

- Production rollout or a claim of VS Code parity; Workbench-managed saved application grants; retrospectively revoking live plugin grants; guaranteed helper quiescence after Stop.
- Integrated browser changes, remote/cloud sessions, Linux, and other architectures.
- Remaining packaged qualification, macOS live-use and packaged qualification, and measuring cancellation latency. This supersedes the earlier requirement to finish those checks for this feature; existing verification and safety requirements are unchanged.

## Further Notes

The maintainer superseded the decision to retain legacy accessibility and standalone window capture. Their removal does not expand the plugin's availability or imply parity with the former selected-window approval model. The [feasibility report](supported-plugin-path.md) remains the evidence baseline for the original guarantees. [Ticket 03](issues/03-save-and-revoke-application-grants.md) records authorization for direct download, local caching, and SDK loading; bundling remains out of scope.
