# Copilot computer use: supported plugin path

**Decision (2026-12-02): NO-GO for both Windows x64 and macOS arm64.** The public SDK supports registering trusted built-ins and exposes general plugin enablement and session controls. The sources reviewed do not establish the computer-use-specific consent, policy, and cancellation guarantees Workbench needs, or an authorized way for Workbench to obtain the exact signed assets. Keep [ticket 01](issues/01-verify-supported-plugin-path.md) claimed, downstream work gated, and the existing desktop tools and isolated browser unchanged. No partial rollout.

## Versions and evidence

| Target | Documented or source-backed | Previously observed | Not verified in Workbench |
|---|---|---|---|
| Windows x64 (`win32-x64`) | Workbench locks the SDK and its target package at **1.0.34**. The SDK tag is the **1.0.112** runtime snapshot, protocol **3**. VS Code pins plugin **0.1.102** for this target. [Lockfile][lock], [SDK snapshot][sdk], [protocol][protocol], [VS Code pin][loader] | The [handoff](handoff.md#what-we-know) records SDK **1.0.34**, reported runtime **1.0.112** (protocol **3**) and plugin **0.1.97**. In a fresh temporary profile it was absent by default; passing the existing runtime plugin directory to `builtinPluginDirectories` made `client.rpc.plugins.list()` report a disabled built-in. | Activation, actual tool exposure, all consent/policy/lifecycle gates, signed bytes, and clean packaged use. No evidence that **0.1.102** works with **1.0.34 / 1.0.112**. |
| macOS arm64 (`darwin-arm64`) | Same SDK lock and runtime snapshot; VS Code pins plugin **0.1.102** for this target. GitHub documents macOS Accessibility and Screen Recording prerequisites for its own surfaces. [Lockfile][lock], [SDK snapshot][sdk], [VS Code pin][loader], [GitHub computer use][concept] | None recorded. | Actual runtime/plugin versions in a running Workbench install, registration, activation, OS permission setup, all consent/policy/lifecycle gates, signed bytes, and clean packaged use. |

This was a public docs, source, and release-metadata review. The earlier Windows observation was not repeated. No plugins were activated, no desktop actions were run, and no binaries were fetched. No tests or implementation changes were needed.

## Supported interfaces and missing guarantees

| Release gate | Documented SDK or first-party precedent | What still needs to be established on both targets |
|---|---|---|
| Activation and tool exposure | The [SDK plugin guide][dirs] and [tagged client options][opts] document `builtinPluginDirectories` as a trusted client-startup registration boundary, distinct from ordinary plugin directories. The tagged SDK exposes [client enable/disable for new sessions][clientplugin] and [session enable/disable subject to retained managed policy][sessionplugin]. GitHub documents interactive `/computer on`, `/computer off`, and `/computer show` for the [CLI][cli]. VS Code's newer SDK integration [registers a built-in][vsregistration], [checks policy and requests activation][vsactivation], and [enables the plugin and reloads live chats][vsenable]. | A supported embedded contract for the exact version tuple: default-off even with existing host state, explicit Workbench activation, when tools and skills become available, and removing them from live sessions on disable. Neither registration nor a generic enable/disable return value proves this or proves that in-flight work stopped. |
| Application identity and scope | SDK 1.0.34 exposes [permission and elicitation handlers][permission] and a [generic elicitation context][elicitation] (session, message, optional schema/source/mode/URL). VS Code [wires structured elicitation][vslauncher]; GitHub describes application approvals on its [first-party surfaces][concept]. | A supported, stable application identifier before any read, capture, or mutation; a documented prompt and decision schema; and runtime enforcement for the approved app across its windows, including focus changes, modals, closed targets, and window discovery without inspecting unrelated apps. An MCP server name, display label, or general chat permission mode is not application authorization. Denial or dismissal must take no action. |
| Workbench-only grants and revocation | GitHub [documents][concept] session and saved approvals, sharing saved approvals between its CLI and app. Removing a saved approval there affects future sessions, not a live run. | A supported way to prevent ambient or inherited grants, keep saved grants exclusively under Workbench control, offer only Workbench decisions, and enforce future-session revocation and session-only expiry on release/resume. Not established by hiding an option in the prompt or by OS permission setup. |
| Managed policy and protected targets | The [managed-settings reference][policy] documents `features.computerUse`; GitHub says enterprise restrictions and deny rules take precedence in its [computer-use surfaces][concept]. VS Code checks resolved settings in its [activation code][vsactivation]. The SDK 1.0.34 [host-supplied `ManagedSettings` type][managed] is permissions-only, not a way to inject that feature key. | A supported way to obtain and enforce effective policy for the correct account, with no tool exposure or capture/mutation when blocked, including with existing grants. The reviewed public contract also does not specify which protected targets are rejected or guarantee rejection before work in an embedded host. |
| Stop, release and disable | SDK 1.0.34 [`abort()` and `disconnect()`][lifecycle] request session abort and detach respectively; detach allows later resume. The [CLI docs][cli] describe double Esc for interrupting desktop use. | An acknowledgement tied to the desktop worker: no actions after Stop, release, or disable is acknowledged; pending approvals invalidated; late answers cannot restart work. Session abort/detach or closing a Workbench prompt alone is not proof of helper quiescence. |

## Distribution: a pin exists, authorization does not follow

The [publisher's release metadata][release] lists these assets for **v0.1.102** (release not marked immutable). Both metadata digests match the pins in the [VS Code loader snapshot][loader]. This is a match between published values, not a digest calculated from the archives.

| Target | Release ZIP (asset ID) | Published SHA-256 |
|---|---|---|
| Windows x64 | `computer-use-v0.1.102-win32-x64.zip` (`814165548`) | `04445664837ddb1ccfe1d32484ab54b28cbb24bfb4e4a72d1cda569e9c9564ad` |
| macOS arm64 | `computer-use-v0.1.102-darwin-arm64.zip` (`814140392`) | `ebdde6d8af9afb866fd351032c139376827260cd20f1669687f5a86f247b3e07` |

The loader downloads the pinned archive, checks SHA-256 before extraction, and stages the install before publishing it. Its comments explain why VS Code preserves GitHub's signatures instead of bundling and re-signing: the macOS helper checks signing identity and may be shared with other Copilot hosts. That is first-party design evidence, not verification of the Windows or macOS signer, notarization, or installed files. It does not show that lowering the plugin pin downgrades a shared macOS helper. [Pin, signing rationale, and installer][loader]

**No authorized Workbench path established.** The [tagged plugin license][license] states all rights reserved and the [tagged README][readme] supplies no Workbench integration or use terms. Public release metadata, the VS Code loader's own license, generic SDK plugin docs, and the old Windows runtime-package observation do not establish that Workbench may redistribute these assets, retrieve and cache them on behalf of its users, or use the embedded copy. This is a finding about missing evidence, not a legal conclusion about what the license prohibits. Do not copy from another host's cache, invoke the helper directly, or treat a public URL or a matching digest as authorization.

### Update and rollback, conditional on approval

Prefer publisher-hosted retrieval if explicitly authorized for Workbench and both targets; consider bundling only if separately authorized and signing can preserve publisher signatures. Pin one reviewed SDK/runtime/plugin tuple, with per-target source, SHA-256, expected publisher signing identity, and supported helper compatibility. Before exposure, validate archive bytes and native signatures (Windows publisher/Authenticode; macOS signing identity and notarization as required), safely stage and atomically publish to a Workbench-owned versioned cache, and verify cached content before reuse. Missing, invalid, revoked, or incompatible assets leave the tools unavailable with a visible reason. Never use a floating latest URL or fall back to another host's cache.

Promote new pins only after both targets pass review and clean-build acceptance. For rollback, stop active desktop work before changing versions, and switch only to a previously approved and revalidated pin if the effective helper/runtime tuple is supported and the rollback does not overwrite or re-sign a shared helper. If helper compatibility or cancellation cannot be established, leave desktop computer use off instead. Preserve Workbench preferences and saved grants separately from the cached assets; never retry a denied, cancelled, or policy-blocked action through legacy tools. These are proposed rules, not properties demonstrated by either asset. [Spec](spec.md#implementation-decisions), [VS Code installer and shared-helper rationale][loader]

## What would turn this into a go

1. **GitHub SDK and computer-use owners:** Provide a supported public contract for the exact embedded runtime/plugin tuple, covering all gates above, including grant isolation and desktop-worker cancellation.
2. **Workbench maintainers and the asset rights holder:** Establish documented authorization for the chosen retrieval or redistribution method on both targets and identify publisher signing expectations. This review did not contact either vendor.
3. **Workbench release owners:** With separate approval for live checks, use isolated profiles and disposable fixtures with two windows from one app and a separate app. Run the [spec acceptance matrix](spec.md#testing-decisions) in development and clean packaged installs on both targets and both Workbench surfaces. Record exact versions, signature verification, absent/invalid asset behavior, per-gate results and observed stop latency. Verify the isolated browser is unchanged and keep the accessibility and screenshot retirement gates separate.

[lock]: ../../package-lock.json
[sdk]: https://github.com/microsoft/copilot-sdk/commit/adf1da2c6db766f96ae6be36f3224e61ede010c4
[protocol]: https://github.com/microsoft/copilot-sdk/blob/v1.0.34/sdk-protocol-version.json
[dirs]: https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/plugin-directories#trusted-host-bundled-plugin-directories
[opts]: https://github.com/microsoft/copilot-sdk/blob/v1.0.34/nodejs/src/types.ts#L536-L542
[clientplugin]: https://github.com/microsoft/copilot-sdk/blob/v1.0.34/nodejs/src/generated/rpc.ts#L51218-L51232
[sessionplugin]: https://github.com/microsoft/copilot-sdk/blob/v1.0.34/nodejs/src/generated/rpc.ts#L54801-L54814
[permission]: https://github.com/microsoft/copilot-sdk/blob/v1.0.34/nodejs/src/types.ts#L1700-L1747
[elicitation]: https://github.com/microsoft/copilot-sdk/blob/v1.0.34/nodejs/src/types.ts#L1333-L1357
[managed]: https://github.com/microsoft/copilot-sdk/blob/v1.0.34/nodejs/src/types.ts#L2960-L2970
[lifecycle]: https://github.com/microsoft/copilot-sdk/blob/v1.0.34/nodejs/src/session.ts#L3122-L3190
[cli]: https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/computer-use
[concept]: https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/computer-use
[policy]: https://docs.github.com/en/copilot/reference/enterprise-administrators/enterprise-managed-settings#featurescomputeruse
[loader]: https://github.com/microsoft/vscode/blob/9ae533a5ef3a6d11228aa7534e09f21b9373c917/src/vs/platform/agentHost/node/copilot/copilotComputerUsePlugin.ts
[vsactivation]: https://github.com/microsoft/vscode/blob/9ae533a5ef3a6d11228aa7534e09f21b9373c917/src/vs/platform/agentHost/node/copilot/copilotComputerUseActivationTool.ts
[vsenable]: https://github.com/microsoft/vscode/blob/9ae533a5ef3a6d11228aa7534e09f21b9373c917/src/vs/platform/agentHost/node/copilot/copilotAgent.ts#L1752-L1774
[vsregistration]: https://github.com/microsoft/vscode/blob/9ae533a5ef3a6d11228aa7534e09f21b9373c917/src/vs/platform/agentHost/node/copilot/copilotAgent.ts#L5740-L5753
[vslauncher]: https://github.com/microsoft/vscode/blob/9ae533a5ef3a6d11228aa7534e09f21b9373c917/src/vs/platform/agentHost/node/copilot/copilotSessionLauncher.ts#L1981-L1985
[release]: https://api.github.com/repos/github/computer-use-plugin/releases/tags/v0.1.102
[license]: https://github.com/github/computer-use-plugin/blob/v0.1.102/LICENSE
[readme]: https://github.com/github/computer-use-plugin/blob/v0.1.102/README.md
