# Experimental Copilot desktop computer use

Status: ready-for-agent

## Problem Statement

Workbench's selected-window tools are useful for one-off requests but don't offer the multi-step desktop interactions available through GitHub's Copilot computer-use plugin. The supported SDK surfaces do not establish all the consent and cancellation guarantees Workbench would need to replace those tools.

## Solution

Add a default-off experiment for local Workbench-hosted sessions on Windows x64 and macOS arm64, including the VS Code side tab. Workbench should acquire the plugin through an explicit, authorized download. Build and verify the acquisition and host wiring with fixtures while authorization for the real assets is pending. Keep the existing desktop tools and isolated browser unchanged.

## User Stories

1. As an experiment participant, I want to opt in after seeing the limitations, so that I can decide whether to try the plugin.
2. As a Windows x64 or macOS arm64 user, I want a Download button in Settings, so that I can install the compatible plugin without using another host's cache.
3. As a user, I want clear feedback when the plugin is unavailable, blocked, or invalid, so that I don't mistake it for working desktop access.
4. As a user, I want to try supported inspection, screenshots, and interaction on disposable apps, so that I can evaluate the experiment.
5. As a user, I want to know what Workbench's Stop and disable controls do and don't guarantee, so that I don't rely on them as proof that the desktop helper has stopped.
6. As a user who needs selected-window approval, I want the existing tools to remain available under their existing rules.

## Implementation Decisions

- Require explicit Workbench opt-in before registering or exposing the plugin in an experimental session. Activation is not an application grant. Disabling prevents new use through Workbench and requests cancellation of active work. If the supported SDK cannot remove the plugin from a live session, close or recreate the experimental session before reporting disablement complete. Do not equate host-side disablement with helper quiescence.
- Use only supported SDK surfaces. Reuse shared permission and lifecycle wiring where the SDK supports it. The plugin/runtime owns any application prompts, grants, revocation, and protected-target behavior it provides. Workbench does not promise application-scope enforcement, Workbench-only saved grants, grant isolation from other hosts, or independent protected-target enforcement. Disclose these limitations before activation; never turn a general chat permission into an application grant. Honor known policy denials and keep tools unavailable when Workbench cannot determine whether managed policy permits the experiment.
- Stop and session release request cancellation and invalidate any pending Workbench-owned approval. Do not claim that acknowledgement means the helper stopped or that a plugin-owned prompt can no longer act. Denial, cancellation, and policy blocks never trigger legacy fallback.
- Start with Workbench-managed download, not bundling. Reuse the existing prerequisite consent and progress flow. Settings shows a Download button when a compatible authorized source is configured and the plugin is absent. Replace the button with installed setup guidance once verification succeeds; installing does not activate the plugin. Never download in the background. Use a reviewed, pinned SDK/runtime/plugin tuple, per-target integrity verification, and publisher signing requirements. Keep tools unavailable and give a visible reason if a source is not authorized, or assets are missing, invalid, or incompatible. No public pin, first-party precedent, or runtime-package copy is proof of authorization. Do not copy from another host's cache, use private RPCs, or invoke the helper directly. Specify update and rollback before enabling real assets.
- Build and test with controlled fixtures while the asset route is unresolved. Do not fetch, bundle, or expose the real plugin without authorization for that route and target. A proven target can be evaluated independently; the other stays unavailable until its own gates pass. This does not claim two-platform parity.

## Testing Decisions

- Use the Agent Hub fake-client seam and fixture assets to verify opt-in, permission and policy handling, invalid or unavailable assets, cancellation requests, late Workbench-owned approvals, and disablement. Retain the browser origin and session-isolation regressions. Fixture success does not prove plugin behavior.
- Before enabling real assets on a target, run approved checks in an isolated profile against disposable applications, including two windows of one app and a separate app. Exercise the supported actions, policy denial, plugin-owned prompts and grants, Stop/release, and disablement. Record exactly what was observed, including latency and any unexpected app access or actions after Stop. Do not enable a target with observed unauthorized access, ignored known policy denial, or late actions after Workbench invalidates its own approval.
- Record SDK, runtime, plugin, platform, and build versions. For each enabled target, verify development and clean packaged behavior in both local Workbench surfaces, without relying on VS Code's cache.

## Out of Scope

- Production rollout or a claim of VS Code parity; Workbench-managed saved application grants; retrospectively revoking live plugin grants; guaranteed helper quiescence after Stop.
- Removal of legacy accessibility or standalone window capture, integrated browser changes, remote/cloud sessions, Linux, and other architectures.

## Further Notes

This revision supersedes the earlier production-parity and legacy-retirement plan. The [feasibility report](supported-plugin-path.md) remains the evidence baseline for the original guarantees. [Ticket 03](issues/03-save-and-revoke-application-grants.md) records the maintainer's confirmation of authorization for direct download, local caching, and SDK loading; bundling remains out of scope. Windows registration alone did not establish activation, safe action execution, or packaged compatibility.
