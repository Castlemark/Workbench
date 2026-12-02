# Integrate the Copilot computer-use plugin

Status: ready-for-agent

## Problem Statement

Workbench can capture a selected window and, on Windows, read accessible controls, invoke them, set values, and scroll. Users must select a window for each action and separately confirm mutations. That is useful for one-off requests, but users cannot ask Copilot to carry out the kinds of multi-step desktop tasks available in VS Code, and Workbench does not provide equivalent desktop control on macOS.

## Solution

Integrate GitHub's Copilot computer-use plugin for local Workbench-hosted sessions on Windows x64 and macOS arm64. Users explicitly enable desktop computer use, then decide which applications Copilot may inspect and control. They can grant access for the current session or save an application grant in Workbench for future sessions. Workbench's isolated browser remains separate and unchanged.

## User Stories

1. As a Windows x64 user, I want desktop computer use in Workbench, so that I can delegate supported desktop tasks without switching hosts.
2. As a macOS arm64 user, I want the same capability, so that I can delegate desktop tasks on my Mac.
3. As a VS Code side-tab user, I want the same access and controls in a local Workbench-hosted session, so that changing surfaces does not change consent.
4. As a Workbench contributor, I want equivalent behavior in development and packaged builds, so that I can verify what users receive.
5. As a user, I want desktop computer use off by default, so that Copilot cannot access the desktop before I opt in.
6. As a user, I want Workbench to remember my opt-in across restarts without granting any application access, so that setup and consent stay separate.
7. As a user, I want to turn desktop computer use off without erasing saved application grants, so that I can suspend the capability without losing my choices.
8. As a user, I want turning it off to stop active desktop use and hide its tools, so that the opt-out applies to work already underway.
9. As a user, I want an approval prompt that identifies the application and explains the scope of access, so that I know I am not just choosing a single window.
10. As a user, I want to deny or dismiss an approval prompt without any desktop read, capture, or mutation for that request, so that inaction never counts as consent.
11. As a user, I want to grant access for just the current session, so that a later session cannot silently reuse temporary access.
12. As a returning user, I want to explicitly save an application grant in Workbench, so that I can use a trusted application in later sessions without repeated prompts.
13. As a user of multiple Copilot hosts, I want grants from other hosts not to silently authorize access in Workbench, so that consent in one host does not carry over.
14. As a user, I want to see and revoke saved application grants, so that I can change which applications future sessions may access.
15. As a user revoking a grant, I want to know that revocation does not end a live run and that Stop does, so that I can choose the right control.
16. As a user, I want Copilot to find and select relevant desktop windows without inspecting unapproved applications, so that I can direct it to my task.
17. As a user, I want Copilot to read visible controls and text in an approved app, so that it can understand the current state.
18. As a user, I want Copilot to capture screenshots within the approved app, so that it can work with visual information.
19. As a user, I want Copilot to invoke controls and use supported pointer actions, including clicks and drags, so that it can navigate the app.
20. As a user, I want Copilot to type, edit text, set editable values, and press supported keys, so that it can complete form and text tasks.
21. As a user, I want Copilot to scroll supported views, including the existing vertical-scroll use case, so that it can reach content outside the visible area.
22. As a user, I want an application grant to cover ordinary reads and mutations across that app's windows without separate per-action prompts, so that multi-step work can proceed.
23. As a user, I want focus changes, modals, and closed targets never to redirect actions into a different application without its own grant, so that access stays where I approved it.
24. As an administrator, I want managed policy and protected-target restrictions to override opt-in and application grants, so that user consent cannot bypass those restrictions.
25. As a user, I want Stop and session release to invalidate pending approvals and prevent further desktop actions after acknowledgement, so that a late response cannot restart work.
26. As a user, I want a denied, cancelled, or policy-blocked request not to retry through the legacy tools, so that my decision applies to the whole request.
27. As a user on an unsupported host, I want the plugin unavailable, so that I am not offered functionality the host cannot provide safely.
28. As a user, I want a missing, invalid, or incompatible plugin to leave its tools unavailable and show why, so that a broken install cannot take desktop actions.
29. As a user of Workbench's isolated browser, I want its existing origin and session isolation unchanged, so that desktop grants do not change browser access.
30. As a maintainer, I want evidence that each legacy desktop tool has an adequate replacement before removing it, so that plugin registration alone cannot justify removal.

## Implementation Decisions

- Gate tool exposure on a supported local Workbench host, explicit Workbench activation, managed policy, and a verified compatible plugin. Apply the same rules in both Workbench surfaces and in development and packaged builds.
- Reuse the Agent Hub's shared permission prompt and Stop/session-release wiring where the supported SDK contract permits. Add application-grant controls rather than repurposing the legacy selected-window chooser. Keep activation separate from application grants and do not treat a general chat permission mode as an application grant.
- Support deny, session-only access, and explicitly saved Workbench access. Scope grants to the target application, not the plugin server or the foreground window. Session-only access does not silently carry into a later session, including after release and resume. Revocation of a saved application grant applies to future sessions; it does not stop a live run. Managed policy and protected-target restrictions override both grant types.
- On Stop, session release, or feature disablement, cancel outstanding desktop work and invalidate pending approvals. Do not retry denied, cancelled, or policy-blocked actions through legacy desktop tools.
- Use only supported SDK surfaces and pinned, verified assets whose distribution or retrieval is authorized for both targets. No private RPCs, direct helper invocation, or partial rollout as a workaround. Keep plugin tools unavailable on failure. Select the asset path and define update and rollback behavior once the supported options are known.
- Retire legacy Windows accessibility in the first plugin release only once the plugin covers read, invoke, set-value, and vertical scroll and passes the shared release gates under the agreed application-grant model. Evaluate screenshot retirement independently: app-granted screenshots on both supported targets suffice; one-off selected-window capture without control and continued standalone capture on other platforms are not required. Remove only desktop-specific wiring, tests, and docs made obsolete by verified replacements; preserve shared browser and chat behavior.

## Testing Decisions

- At the existing Agent Hub seam, use the injected fake Copilot client and preference test adapters. Drive session and permission behavior through the hub interface and assert visible tool availability, prompt outcomes, session lifecycle, and persisted choices rather than internal helper calls. Cover default-off and disablement, policy precedence, grant lifetime, denial and dismissal, revocation, and late responses after Stop or release. Follow the existing hub tests for replayable prompts, permission answers, and session lifecycle. Do not treat the fake as proof of runtime enforcement.
- Retain the existing browser module's consent, origin, and session-isolation regression tests. Verify desktop activation and grants do not widen browser access or change its lifecycle.
- For release acceptance, run the real plugin in isolated profiles and clean packaged installs on Windows x64 and macOS arm64. Check parity with development builds and both local Workbench surfaces. Use a disposable fixture with two visibly distinct windows from one app and a separate foreground app. Exercise the supported desktop actions, including legacy accessibility equivalents and app-granted screenshots; verify the sibling window is in scope but the unrelated app is not. Include focus changes, modal changes, and a target closing mid-request.
- With the real plugin, verify default-off, explicit activation, policy and protected-target denial even with a grant, no action on decline or dismissal, saved-grant reuse and revocation, and no inherited grants. Test Stop and session release with a pending prompt and a controlled multi-action run. No further desktop action may occur after acknowledgement and late answers must have no effect. Record observed latency; there is no fixed time threshold.
- In clean packaged builds, verify asset provenance and integrity, operation without VS Code's cache or private paths, and visible failure for missing, invalid, or incompatible assets. Record exact SDK, runtime, plugin, platform, and build versions and pass/fail evidence for each gate before rollout or retirement.

## Out of Scope

- VS Code's integrated browser and changes to Workbench's isolated browser capability.
- Remote or cloud sessions, Linux plugin support, and architectures other than Windows x64 and macOS arm64.
- Importing grants from other hosts, revoking live access via saved-grant removal, and requiring legacy per-mutation confirmation for ordinary actions already covered by an application grant.

## Further Notes

- The [original research handoff](handoff.md) records Windows registration with SDK 1.0.34, reported runtime 1.0.112, and plugin 0.1.97. The plugin appeared as a disabled built-in; no activation, desktop action, or packaged verification was performed. The two-platform scope, application grants, saved-grant requirements, and screenshot retirement gate in this spec supersede the corresponding proposals in that handoff.
- The [VS Code comparison](../../vscode-agent-actions.md#2-desktop-computer-use) describes the parity target; the first-party integration is a reference, not proof of Workbench compatibility or permission to distribute assets.
- Resolve release blockers first: verify a supported contract for activation, app identification and scope enforcement, Workbench-only saved grants and revocation, managed policy, and cancellation. Confirm authorized asset distribution or retrieval for both targets. If these cannot be demonstrated, do not release or retire the legacy tools. Tracker readiness means the work is specified, not that release is cleared.
