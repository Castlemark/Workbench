# Integrate computer-use Copilot plugin

## Delivered

- **Windows x64 and macOS arm64 experiment, off by default.** Settings offers an explicit, authorized download of the pinned plugin. Workbench verifies archive integrity on both targets and Windows publisher identity; it does not verify the macOS native signature or notarization. Installation does not activate the plugin. See the [spec](../spec.md) and [acquisition evidence](03-save-and-revoke-application-grants.md).
- **Separate controls.** Copilot profile activation is distinct from the saved workflow-chat default and permission mode. Idle chats reconnect under the same session ID. The plugin owns application grants; Workbench presents supported prompts and forwards the user's response.
- **Legacy desktop tools removed.** The isolated browser remains available. Screenshot tool results and sent attachments share preview and download UI. The follow-up refactor consolidated reconnects, media loading, and switch styling (`c34addd`).

## Verification

- **Automated:** Focused Node suites covering Agent Hub, acquisition, browser isolation, and media passed. The Electron Chat, Setup, computer-use download, and release journeys passed with fixtures.
- **Live Windows:** The tracker records a declined and an approved Kate read, Notepad capture and text entry/selection, and Firefox keyboard scrolling. The maintainer also confirmed live screenshot preview/download, dedicated scroll, drag, paste, and qualitative Stop/release behavior. Some edge cases were confirmed as a group without individual observations. See [ticket 04](04-complete-desktop-interactions-and-screenshots.md).
- **Packaged smoke test:** The maintainer confirmed the experiment in the packaged Windows desktop app and local VS Code side tab. Full qualification was deferred, and the final refactor was not retested with the live packaged plugin. See [ticket 05](05-verify-packaged-replacement.md).

## Known caveats

- **Open review findings:** Generated **Continue session** can inherit desktop access; a passive completion observer can apply the saved default; and reconnecting for a generated turn can close an open isolated browser. The user also observed that the saved toggle stayed Off after the opening skill turn until a manual message was sent. Automatic restoration when the chat becomes idle was proposed, not implemented.
- **Limits:** Firefox did not expose its address bar as an editable target. macOS live-use and packaged qualification remain open. Cancellation timing was not measured, Stop does not guarantee native-helper shutdown, and the experiment does not claim production readiness or VS Code parity.
