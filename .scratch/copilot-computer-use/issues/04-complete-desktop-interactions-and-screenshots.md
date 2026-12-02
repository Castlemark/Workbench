# 04: Evaluate real desktop interactions on an authorized target

**What to build:** Demonstrate supported desktop actions in the Windows x64 experiment and record what the real plugin actually enforces.

**Blocked by:** 02, 03 (authorization for the target under test)

**Status:** resolved

- [x] Record approved checks using the existing signed-in profile, including same-app window scope and a separate app. The maintainer declined using an isolated profile.
- [x] Exercise window discovery, inspection, screenshots, and supported pointer, text, key, and scroll actions. Record the observed permission prompts, explicit decline, protected-target behavior, and focus changes.
- [x] Check live behavior for dismissing an app-access prompt without an explicit decline, managed-policy denial, an open modal, and a target window that closes before the action runs. The maintainer confirmed the four cases as a group.
- [x] Record qualitative observations of Stop, release, disablement, and late responses. Cancellation latency measurement is out of scope; do not claim guarantees beyond what the SDK establishes.

Fail the target if unauthorized access, ignored known policy denial, or late actions after Workbench invalidates its own approval are observed.

Parent: [Revised spec](../spec.md)

## Comments

**2026-12-02 — Windows policy preflight stopped before activation.** The user approved a limited, read-only check on their Windows account with a fresh Copilot profile and disposable data. On SDK `1.0.34`, `managedSettings.resolve` in the fresh unauthenticated profile returned no account and no effective settings. This is indeterminate policy, not an explicit denial or permission to activate. The SDK was stopped and the temporary profile removed. No plugin was registered or activated, and no desktop action occurred. Resume with a fresh profile authenticated to the intended Copilot account and verify effective policy before activation.

**Signed-in profile follow-up.** With the user's approval, `managedSettings.resolve` on the existing profile resolved an account and returned `source: "none"`, `failClosed: false`, no managed keys, and no diagnostics. The SDK describes omitted `settings` as no managed policy in force; this result is not an explicit denial or an application grant. No plugin was registered or enabled, no session was created, and no desktop data was read. The live check still needs session-scoped activation and a read confined to the agreed disposable window, without relying on any saved application grants in the existing profile.

**Activation scope blocker.** The installed SDK `1.0.34` declares that [`session.rpc.plugins.enable`](https://github.com/microsoft/copilot-sdk/blob/v1.0.34/nodejs/src/generated/rpc.ts) persists user-level enablement rather than creating a session-only override. The [session `pluginDirectories` option](https://github.com/microsoft/copilot-sdk/blob/v1.0.34/nodejs/src/types.ts) mounts ordinary plugins and has not been shown to preserve computer use's trusted built-in integration. Neither path was used on the existing profile. The controlled test needs an authenticated disposable profile or a supported session-only activation interface for the built-in plugin. A disposable profile still shares the desktop and does not by itself prove window confinement.

**Scope decision superseding the activation blocker above.** The maintainer accepted profile-wide enablement and subsequently removed the launch flag requirement. Settings can read and explicitly change the signed-in profile's plugin state after Windows asset verification. Installation still does not activate the plugin, and managed denial or unknown policy blocks enabling. The opt-in UI and Settings route were exercised with a fake SDK; no actual profile change or desktop action was performed. Real Workbench chat and live qualification remain open.

**Workflow chat opt-in.** Profile enablement alone does not grant desktop tools to a chat. Use the explicit action in an idle workflow chat to reconnect with its existing history and manual permissions. Validate this with the pinned Windows plugin and the disposable Kate window before qualifying any broader actions.

**Accepted limitation.** Workbench displays the plugin's structured request in the chat and sends the user's response back to the plugin. A verified app identifier is not required to display the request. Workbench does not independently verify the grant's scope, and submitting a response does not imply a one-time or window-only grant. Unknown request formats are declined. Live validation remains open.

**Workbench chat wiring.** Eligible new user chats use an owned SDK client to load the pinned built-in after profile and policy checks. They use manual permissions, omit legacy desktop tools to avoid fallback, and are closed on Workbench disablement. Ordinary chats and workflow-generated sessions are not intentionally given the Workbench-managed plugin. This wiring has fake-client coverage only; real plugin prompts, native scope, cancellation and packaged qualification are still unverified.

**2026-12-02 — Windows development evidence.** The signed-in Workbench workflow chat reported the built-in `computer-use` MCP server connected with both tools offered. The user selected Decline on the desktop application request; the plugin reported the Kate read declined and returned no window contents. A separate approved request returned the text from the disposable Kate window through accessibility, without screenshots, clicks, typing, or reading another application's contents. The journal showed turn aborts after rejections of the outer tool-call prompt, not after the observed application-card decline. This verifies the decline and approved text-read paths for that session, not grant scope, cancellation, or packaged behavior.

**Current scope supersedes the earlier chat wiring notes.** The per-chat toggle is explicit and available while idle. The selected permission mode still governs tool calls; structured application requests require a separate response. The live Kate checks preceded this permission-mode change. Stop and profile disablement with a pending application request still need live qualification; broader interaction checks and packaged testing remain open.

**2026-12-02 — Permission-mode comparison and Stop.** On the same signed-in profile, the user confirmed that Notepad and Logseq did not prompt in Allow all. With Manual selected, Logseq showed its own application-access card after Kate had previously been approved. This shows that the Kate approval did not suppress the Logseq prompt in Manual; it does not establish exact grant scope or exhaustively test either mode. The user pressed Stop with the Logseq card pending and unanswered. The session journal records a turn abort without a completed read, and the interrupted call returned no document text. Whether the old card was visibly cleared or could still be submitted was not observed. Profile disablement and native-helper shutdown remain unverified.

**2026-12-02 — Maintainer confirmation supersedes the pending UI checks above.** The maintainer confirmed that Stop and turning off Desktop computer use in Copilot Setup both behaved as expected while an app-access card was pending: the old request was no longer actionable, and reopening the chat after profile disablement did not expose the plugin. These are development observations of Workbench behavior, not evidence of native-helper shutdown or measured cancellation latency.

**2026-12-02 — Windows development interaction smoke test.** The maintainer confirmed the basic sequence worked as expected: window capture, a harmless click, entering known text into an unsaved field, a benign keystroke, and scrolling. The live tool results included a Notepad screenshot, typing and selecting only the added paragraph without saving, and a verified Page Down scroll in Firefox. Page Down verifies keyboard scrolling, not the dedicated scroll method. Firefox did not expose an editable address bar to the plugin, so typing a URL there was rejected and navigation was not completed. Screenshot capture is verified at the tool-result level; rendering a live plugin image in the Workbench transcript and packaged Windows behavior are not verified by this check.

**2026-12-02 — Subsequent Windows verification reported by the maintainer.** This supersedes the earlier open notes for the checks below. It does not establish a general native-helper shutdown guarantee.

- [x] Preview and download a live desktop-plugin screenshot from its Workbench tool result.
- [x] Check same-app window scope, protected targets, and native action behavior after Stop.

**Windows text input and selection: verified in Notepad.** The plugin appended the known paragraph without replacing existing text, then selected exactly the new paragraph without changing the document. The document was not saved. Firefox address-bar typing remains a separate limitation: Firefox did not expose the address bar as an editable target.

**2026-12-02 — Remaining Windows desktop interactions verified by the maintainer.** The maintainer reported that dedicated scroll, drag, and paste worked as expected. This closes the interaction smoke-test gap, not the separate Firefox address-bar limitation or the outstanding cancellation timing and session-release evidence.

Packaged Windows verification is recorded in [ticket 05](05-verify-packaged-replacement.md).

**2026-12-02 — Windows cancellation and session-release follow-up.** The maintainer reported that the requested Notepad checks for Stop and session release behaved as expected. This supersedes the earlier outstanding manual checks. No elapsed time or separate observations for the in-flight action and the pending approval card were supplied. This is a qualitative pass, not a measured cancellation result or a native-helper shutdown guarantee.

**Scope decision:** The maintainer deferred cancellation timing measurements. The qualitative evidence above stands; the experiment makes no timing or native-helper shutdown guarantee.

**2026-12-02 — Closure:** The maintainer confirmed that the four remaining Windows edge cases worked as expected. This is a maintainer-reported pass; individual observations were not provided. Ticket 04 is resolved for the Windows x64 experiment. The Firefox address-bar limitation and the deferred qualification work are unchanged.
