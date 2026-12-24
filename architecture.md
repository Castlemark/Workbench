# Architecture

## Decisions

- [Editor-independent language analysis](docs/adr/0001-editor-independent-language-analysis.md)

## Reuse

Similar behavior should share one implementation when its callers need the
same rules. The [agent workflow](AGENTS.md#reuse-before-implementing) governs
when to ask the user before choosing an approach.

Search by behavior as well as by name. Check related screens, helpers,
styles, and tests for an existing implementation. Compare inputs, outputs,
state transitions, and error handling before recommending reuse. Prefer
calling the existing implementation as-is, then extending it at the shared
point if the difference fits. Recommend a separate implementation when the
rules genuinely differ or sharing would force unrelated callers to change.

### External reuse

Before starting a substantial implementation, research current Copilot SDK
capabilities and compatible plugins, as well as open-source libraries or
similar projects. Use current online documentation and source repositories
where useful. Compare promising options against the feature's requirements,
Workbench compatibility, maintenance, and licensing. Briefly summarize what
you checked and why you recommend reuse or an in-house implementation before
writing code.

## Runtime parity

Use the same feature behavior in development and packaged builds, including
the desktop window and VS Code side tab. Prefer shared server and renderer
paths. Gate a feature on the capability it needs, not the build type.
If a capability requires different behavior, document the reason and test
both paths.

Keep the desktop app on the latest [stable Electron release](https://releases.electronjs.org/)
after desktop verification passes. Electron has no separate LTS channel;
use the Node.js and Chromium versions it bundles rather than upgrading either
runtime separately or shipping an Electron prerelease. [Dependabot](.github/dependabot.yml)
checks for Electron updates weekly and for GitHub Actions updates monthly.
Review update pull requests before merging.

Release notifications use the same local update service and authenticated
Settings routes in every runtime. The server checks GitHub once per launch
and streams update state to the renderer. The platform and architecture
determine whether there is a compatible download, not how Workbench launched.
Chat and update streams share server-side write and subscription cleanup.
A project switch ends both streams; late events are ignored, and any
subscription that finishes opening after closure is still removed. The
side-tab presence connection stays separate so it can track tab lifetime
across project switches.

### Verification parity

Local, pull request, and release verification use the same test runners.
The runners own failure diagnostics because they can capture state before
teardown. Diagnostics should make failures replayable without changing
assertions, retrying failed tests, or masking a nonzero exit.

See [Validate changes](CONTRIBUTING.md#validate-changes) for verification
commands and replay instructions.

### Keyboard focus

Workbench uses one 1 px inset focus outline, including on the chat composer.
It uses the theme's orange palette rather than the workflow accent, and the
system highlight color in forced-colors mode. For compound controls such as
the composer text field and custom switches, draw the indicator on the visible
container instead of duplicating it on the underlying input.

Desktop computer use Settings reuses the [.NET prerequisite decision
lifecycle](src/prerequisite-download.mjs) and [progress card](src/download-card.mjs)
without attaching a chat session. Both surfaces can acquire the pinned Windows
x64 or macOS arm64 release only after consent. Both verify the archive digest
and exact cached tree; Windows also verifies Authenticode, while Workbench does
not verify the macOS native signature or notarization. The macOS archive is
preserved unchanged and its Unix executable modes are retained. Installation
does not activate the plugin. macOS live-use and packaged qualification remain
unverified.
The [source and cache rules](.scratch/copilot-computer-use/issues/03-save-and-revoke-application-grants.md)
record the pin, update and rollback boundaries.

The test harness supplies a separate acquisition adapter with a synthetic asset
and signing key. That adapter verifies the pinned tuple, digest and fixture signature before publishing it to
the separate fixture cache. The Agent Hub test seam requires a fake SDK factory, an explicit
allow from the injected policy fixture, and a fresh Settings opt-in. Verified
fixtures use the SDK's per-session plugin-directory option only with the fake
client. Stop, release and disable close fixture chats through the shared
session lifecycle, invalidating Workbench-owned approvals and requesting SDK
abort; detached fixture chats are not resumed. Fixture testing does not verify
real native signatures, application consent or native-helper shutdown.

The verified Windows release uses the SDK's built-in plugin path. Both
renderers share the authenticated chat opt-in route. An idle workflow chat
can reconnect with the same session ID after profile opt-in and policy checks.
The chat's permission mode still applies to tool calls; the plugin's app
requests require a separate response. The chat switch saves a Workbench default
independently of Copilot profile enablement. New or cold-reopened workflow chats
apply it when idle, after the same availability and policy checks as a manual
toggle. Generated workflow turns and project setup do not inherit that default.
Settings and chat use the same native switch appearance with separate row and
toolbar layouts. In a narrow composer, Mode and Permissions remain separate
icon triggers for their shared picker.
The Agent Hub replaces an idle chat connection through the same transition in
both directions. Only the current connection can deliver events or desktop
requests. The chat reports active access separately from the saved default.

## Git panel

The shared renderer composes Changes, Files/preview, and History behind
`installGitPanel`. The layout module owns presentation state (open/closing,
manual or preview-triggered maximization, browsing, and preview visibility).
It derives active columns, default tracks, resize handles, focus return, and
disclosure behavior together. Column widths are session-only; only panel
visibility is saved per project. Panel-local CSS tokens define geometry,
and shared heading, surface, and action-group styles keep columns aligned.
CSS resolves compact mode; the layout module reads that mode to synchronize
focus, disclosure state, and accessible resize handles.
The outer frame never scrolls; each content region owns its scroll position.
History tags use the shared ref badge with a blue tag icon segment and the
unprefixed tag name. The menu matches annotated tags by their peeled commit,
while tag mutations use the original tag object. The menu offers details, push,
deletion, ZIP export, and copying the tag name. The push and delete dialogs
center each checkbox together with its label. Remote deletion is opt-in,
and remote deletion and replacement use leases against observed object IDs.
Delete Tag starts from the initial dialog without a second confirmation.
A normal tag push starts from the destination picker without a second
confirmation; force pushes still require confirmation. ZIP
export saves a pinned commit through the host's save dialog, outside the
checkout, and publishes the completed file without overwriting a destination.
Add Tag defaults to Annotated with an optional message. Push is off by
default; enabling it selects one remote for a non-force push after local
creation. A failed push leaves the local tag available for a separate retry.
Enabled panel buttons share the Changes file-action highlight on hover and
keyboard focus. Primary and selected buttons retain their base color under the
highlight; Git dialogs keep their own button styles.

The refresh module owns repository-read invalidation and operation polling.
Repository control settles prepared Git actions and releases their lease in
one path. Action-specific code verifies outcomes and reconciles failures;
it does not release the lease.
Background display reads share one in-flight snapshot per project. They still
read Git status, refs, and operation state, but unchanged index and changed-path
metadata can reuse the last exact version for up to 30 seconds. Opening the
panel, manual refresh, operation polling, bounded reads, and action preparation
and execution do not use that cache.
Observed snapshots briefly retry Git's specific `.git/config` permission
error, which can occur during config replacement. Persistent errors are
reported normally; mutations are never retried by this read path.
The private submission module owns preparation, confirmation, dispatch
freshness, and reconciliation for Changes, History, and Fetch Remotes.
Closing before dispatch invalidates the action; closing after dispatch only
dismisses its feedback. An accepted or unusable execute reply for the visible
checkout requests a fresh snapshot through the refresh module without
restoring the old dialog. A lost reply never causes a resend: a snapshot may
show the requested repository state, but it does not identify the request
without a matching operation ID. A failed or unavailable read prevents
dispatch of prepared actions but is not evidence of a checkout switch.
If reconciliation fails after a lost reply, the still-open view warns that
the outcome is uncertain.
Changes owns its commit draft and inline indicators.
History and Fetch Remotes show a shared, non-dismissible progress dialog after
dispatch. It closes when the matching operation settles, or as unverifiable
when the snapshot does not match and operation polling cannot continue.
Archive progress lasts until its request returns. A matching repository
failure opens the dismissible Git error dialog only in the view that received
the operation ID. Snapshot-only failures appear in the existing repository
status, not as request outcomes. Changes retains its own progress indicators.
Files and preview retain their own generation checks for independent reads.
Shared status predicates describe Git semantics in both the renderer and
repository control; they do not replace server input validation.

Repository control checks freshness before and after bounded reads and again
under the common-directory operation lease before executing a prepared action.
The lease lasts until the Git process finishes, even after the execute request
returns. Keep endpoint-specific symlink, encoding, size, and executable checks.
Do not turn those checks into a permissive generic file reader.

History applies metadata, commits, and retained selection in one graph update.
Branch selection and glob filters scope the Git ancestry walk; continuation
tokens are bound to that scope. Find searches the loaded messages and metadata
and reports whether older pages remain. Graph and column settings live in
Workbench preferences keyed by the canonical common Git directory.
The checked-out HEAD's first-parent chain anchors lane zero. If a branch filter
excludes HEAD, the first selected branch anchors it; other scopes fall back to
the first available ref or loaded commit. Other first-parent paths use reusable
side lanes, allocated from the top of the loaded history so the graph packs
toward the anchor, keeping the anchor chain continuous through merges. A path
whose parent is not loaded yet keeps its lane to the bottom of the page; a
merge's unloaded side parent shows as a short dashed stub. Cross-lane
edges depart toward higher-index lanes and join toward lower-index lanes.
The History toolbar uses a searchable multi-select branch dropdown with selected
branches first and a Show All reset. History's footer joins pagination, HEAD,
and stash navigation into a segmented control with independently focusable buttons.
The footer uses the panel's bottom inset as its gap above the controls.
The picker is centered in wide, expanded
History, with actions at the right edge. The picker and menu size to the widest
available branch name in wide, expanded History, within the available space.
The centered picker reserves equal space on both sides based on the action
group's actual width.
In restored or narrow layouts, the picker and actions share one row, with the same gaps between action buttons
as in maximized History. Only the results scroll.
The Show Remote Branches toolbar toggle hides remote-tracking tips and badges from
the view without fetching or changing refs, and its setting is saved per
repository. The sticky headings and selected-row background extend to the
graph's inner edge and scroll horizontally with the graph. While expanded, drag
a heading divider or use its arrow keys to resize
the column. Restoring the side panel resets the widths without changing which
columns are shown.
The History Find bar expands and collapses using shared fold timing. Inline
revision details and file previews fade as they collapse; reduced motion
applies each visibility change immediately.
Imperative graph updates are synchronous; scroll and resize rendering is
coalesced per animation frame and skipped when the visible row range is unchanged.
Lane assignment and long edges remain independent of viewport rendering.
Revision inspection uses immutable commit IDs and first-parent changed-file
lists. The inline detail reveals the selected subject when it opens, without
waiting for metadata and changed files to load concurrently. Filling the
panel does not replay the reveal. The renderer loads tag and stash annotations
separately. Annotation reads revalidate checkout and history identity without
scanning the index or hashing working-tree files. Comparisons distinguish another
commit, the index, and the working tree, including non-ignored untracked files.
Historical content and diffs
reuse the file preview and its 1 MiB and 2 MiB limits; changed-file listings
are bounded at 16 MiB. Repository text remains untrusted, and revision reads
are invalidated when the checkout or observed repository state changes.
Working-tree comparisons build an isolated temporary Git index and object
directory, so staged deletions, additions and renames do not distort the
working-tree result or modify the checkout's actual index and object store.
Sparse-checkout entries that are not materialized use the real index as an
explicitly labeled fallback instead of being reported as working-tree deletions.

## UI colors

The shared roles in [base.css](src/base.css) define surface levels, text,
and status colors. Reuse an existing role where it has the same purpose.
Keep success, warning, error, and info distinct.
**Appearance** defaults to Dark and can be set to Light or System. **Contrast**
is independent and defaults to following the system. The saved options are
rendered into each page before styles load, and native Windows forced colors
take precedence over the app's high-contrast palette.
The [chat transcript palette](src/chat.css) uses shared theme roles with local
tints for each summary kind. Check labels, outcomes, and icons against the
actual summary surface in both appearances, both contrast settings, and
forced colors. Icons and labels remain the non-color cues for kind and outcome.

## Popup styling

Use a native `<dialog>` for modal forms and confirmations, or a native
popover for anchored menus. For a compact action dialog, use **Create Branch**
as the visual reference ([markup](src/index.html), [styles](src/git-panel.css)).
Reuse the neutral dialog, heading, and action button styles from
[workspace.css](src/workspace.css) and [base.css](src/base.css). The Git
dialog is a reference, not a component that unrelated popups should depend on.

- Center the title and actions. Use a regular-weight 16px title in compact
  action dialogs, with stronger emphasis reserved for the selected target
  when it appears in the title.
- Use an even inset around the content and the same spacing between the
  title and the first field. Create Branch uses 17px. Put labels and controls
  in aligned columns, with control edges lining up across rows. Match
  checkbox corners to the text fields; the reference uses 24px checkboxes
  and the shared input radius. Keep primary, cancel, and destructive actions
  visually distinct using the existing button styles.
- Use theme roles for surfaces, text, borders, and control states. Keep
  the shared `:focus-visible` outline instead of adding a popup-specific
  focus ring, and preserve readable states in forced colors.
- Use `closedby="any"` on dismissible modal dialogs and native light
  dismissal on ordinary menus. Outside click and Escape should cancel,
  not submit, and return focus to the invoking control when it still exists.
  Fullscreen views and explicitly locked dialogs are not light-dismissed.
- Reuse the top-layer entrance and exit transitions in [base.css](src/base.css).
  Native dialogs also fade their backdrop. Anchored previews can use
  `surface-fade` to keep the anchor edge still. Reduced motion skips these
  transitions; fullscreen views and inline chat are not popups.

## UI motion

The **Reduce motion** switch defaults to off, which follows the system. The
saved preference applies to every Workbench view without overriding an OS
request to reduce motion. CSS and JavaScript use the same effective rule.

Use motion to show what changed when UI appears, expands, collapses, or changes
state. Reuse an existing animation for the same interaction, including its
timing and easing (for example, the fold transitions in [base.css](src/base.css)).
If none fits, add a short animation suited to the transition. Verify that
`prefers-reduced-motion` shows the same state and feedback without nonessential
motion.
The Home screen project card and Settings panel use static stripes while
unavailable, then share the diagonal wipe when setup or loading finishes.
Use the shared `surface-reveal` and `surface-dismiss` styles for directional
surface transitions. Use [the block-size helper](src/motion.mjs) when switching
between two measured layouts; native disclosures and state-driven grid
transitions stay in CSS.
The ready and idle pickaxe effects animate HTML layers containing static SVG
artwork, so the continuous motion does not reflow the drawing on every frame.
In chat, observe visibility only for running tool summaries and active
subagents. Completed rows in the transcript have no motion to pause.
Tool and reasoning disclosures inside transcripts take their final size
immediately. Opening reuses the surface fade and slide on one stable body,
so adding output to an open disclosure doesn't replay the reveal. Closing
hides the body immediately, and the chevron animates both ways. Live tool
batches update the transcript without stack-height animation and coalesce
bottom following per transcript.

Run general renderer journeys with reduced motion by default and assert
observable behavior: Git actions show and clear a busy state, closing a diff
hides it and updates its expanded state, and oversized chat requests scroll
within their height cap. Do not assert that a spinner or fade is running at a
particular instant, inspect intermediate animation frames, or infer scrolling
from scrollbar width. Overlay scrollbars need not take up layout space.

Keep a small set of dedicated motion tests that explicitly control motion
preferences rather than inheriting the runner's settings. Verify that reduced
motion applies state changes immediately and that interrupted transitions leave
controls usable, restore focus where expected, and settle into the correct
final state. Review purely cosmetic motion manually.

The Git history graph keeps its mounted rows and SVG elements across viewport
resizes and inline detail height changes, as long as they still cover the
visible range. It updates their positions from the detail's observed border-box
size. The Git panel and graph use observed column sizes for resize handle
values, rather than forcing layout after changing widths.

The workflow graph pauses looping motion outside the visible scroll area and
resumes the same animation when it returns. Both ticket views pair status text
with icons; only in-progress tickets spin, with a static ring in reduced
motion. Chat tool summaries and running
subagent rows use the same visibility check, including inside preview
transcripts. The moving glow paints behind the text sweep on running summaries
and task names, and a clipped base color keeps the letters visible throughout.
These pauses affect presentation, not agent activity. Transcript
resize animation transactions measure their rows before starting the animations.
Consecutive live tool updates share a frame transaction across main chat,
subagent previews, and completion observers; other stream events flush that
batch first to preserve event order. Group previews and stack timestamps
refresh once per affected group or stack in that transaction. Each transcript
independently samples bottom-follow intent before mutation and follows once
after the updates. Pending requests measure affected transcript rows before
changing the panel. They inspect the slide after the live card has moved into
the transcript, and skip animation inspection entirely in reduced motion.
Live reply and reasoning chunks accumulate immediately and batch rendering by
animation frame on every transcript. Streamed text grows without block-size
animation; each batch samples scroll intent once and pins to the bottom once
after the update, without per-frame animation scroll-follow. Discrete changes
such as tool summaries and pending requests still animate. Plan summaries
with a full-plan disclosure mark that spacing state on the summary itself;
using `:has()` to style its last child caused transcript-wide style invalidation
on unrelated Markdown appends. Pending permission cards also mark whether
they have details directly, so their responsive grid does not invalidate
unrelated transcript elements. Assistant replies mark their first and last
Markdown branches for margin trimming rather than using descendant position
selectors, which could restyle historical replies during tool updates.
Collapsed reasoning updates its summary but
defers Markdown for the body until it opens. Final reply and reasoning events
render immediately in a transcript batch so one event samples and applies
bottom pinning once per transcript. Final events and turn end flush
pending content without waiting for a frame. Closing or rebuilding a
transcript does not discard another feed's queued renders. History replay
remains synchronous. New transcript performance optimizations belong in the
shared renderer and must be tested across chat variants, not added as
surface-specific opt-ins.

Backward workflow arrows run below cards within their horizontal span, so
an expanded ticket list elsewhere does not push a review loop down.
Ticket and workflow connectors share card-avoiding routing, with separate
ports and lanes where practical to keep dependencies distinguishable. The
router prefers fewer crossings and can connect on different card sides.
Aligned connectors use straight lanes when available, and bends leave space
before arrowheads. Hovering a ticket or focusing its link highlights its direct
connections; unrelated connections fade, without motion in reduced-motion mode.
Attachment previews use the transcript disclosure. An opened image preview
reserves its frame before loading the bytes, so decoding does not resize the row.

Scrollbars on the desktop and in the VS Code side tab share one implementation.
They keep their native gutters and drag behavior; tracks have a subtle background with rounded ends
and thumbs become fully opaque during scrolling
or interaction with the scrollbar and settle at one-third opacity when idle. Reduced motion skips the
fade, and forced colors keep the native appearance. Thumbs stay visible if the
shared scrollbar module has not loaded. Scrollable content stays unmasked.
Popover bodies and the chat's attached request body scroll separately from
their frames and backgrounds.
Workflow lists balance their gutters within the Work queue padding. Autocomplete matches its vertical padding to the gutter width.

Chat autocomplete and workflow previews share the preview panel and speech
bubble wedge styles. Autocomplete keeps its options scrollable inside the
panel so its wedge remains visible and points back to the draft.
Subagent previews keep the side chosen at opening and grow toward that
viewport edge. Once they reach it, only the transcript scrolls.

### Chevrons

Choose the pattern by what the control does. Before adding or changing a
chevron, inspect a similar control and reuse its position relative to the label,
closed and open directions, and transition:

- **Leading disclosure** (chat transcript rows): before the label, points right
  when collapsed and down when expanded.
- **Trailing disclosure** (workflow summary and subagent list): after the label,
  points down when collapsed and up when expanded. History's Branches dropdown
  keeps this direction and uses the same motion-aware transition.
- **Picker trigger** (project picker): in the trailing slot, points up when
  closed and flips down while the popover is open. The project and chat settings
  popovers share a short fade and slide toward or away from their trigger.

Reuse the matching implementation in [base.css](src/base.css) rather than
adding a standalone rotation. Check both states and the transition between them.

## Repository skill setup

The [repository setup controller](src/project-skill-setup.mjs) checks for nonempty
issue-tracker and domain documents. An unconfigured repository uses the existing
chat inline and blocks workflow creation and skill starts at the server. Setup
uses its own session, not a workflow step. Workbench reserves its ID in the
local app profile before dispatch. Reopening the project recovers that session
even if the documents already exist. Finishing verifies the documents and
deletes the idle session before clearing the reservation and revealing the
dashboard. Setup accepts the same attachment request size as workflow chat.
The document check is independent of tracker discovery.

## Workflow step state

The [store](src/store.mjs) owns durable step progress. It saves the delivery
attempt before sending a skill and records completion only after explicit user
confirmation. Both completion routes share the same validation, mutation, and
session release. Confirm takes a path; Complete defers the path choice when
there is more than one.

Dashboard reads combine [saved state](src/dashboard-storage.mjs) and
[tracker scans](src/project-workflows.mjs) using a [read projection](src/dashboard-projection.mjs).
Scans overlap independent tracker folders with bounded concurrency, preserve
ordering, and rediscover directories and file metadata on each poll. Concurrent
background requests for the active project share a read. They reuse unchanged
parsed files for up to 30 seconds, and return a small unchanged response only
when the entire dashboard payload (including branch and setup state) matches.
Periodic background reads use this path; initial and manual reads and mutations
read tracker contents directly. The renderer discards responses invalidated by
a mutation or a draft being edited and skips unchanged background renders. Queue
rows and the active graph survive unrelated state changes. Activity uses its
own single-flight refresh and applies results only to the selected session.
The [graph model](src/graph.mjs)
supplies geometry, branch availability, and step state separately from live agent activity.
The [shared graph router](src/graph-routing.mjs) routes both workflow and ticket
connectors around cards. Workflow edges can specify `sourceSide` and `targetSide`
and port offsets to position their connectors while sharing the same router.
Wayfinder's chart branches leave from the top and bottom; review paths leave
decision cards on the left and return to the chart's top and bottom respectively.
The switch paths connect the decision cards' bottom and top in separate lanes.
Both finish paths leave the right side and turn once into the completion card.
Ticket connectors covering the same number of columns are routed in order of
increasing vertical span, so short links can stay direct while longer links
can use alternate card sides. The ticket graph retains its layout across
status-only updates and reroutes when ticket identities or dependencies change.

Delivery holds a per-work lock from checkpoint to acknowledgment. Each write
takes the dashboard lock separately. The acknowledgment checks the checkpoint
and updates the latest saved state so it preserves writes to other work items.
An interrupted checkpoint records the intended session and a unique attempt
ID carried by the skill request. On explicit completion, Workbench can
confirm delivery from that exact saved request without resending it. If no
match is available (including older checkpoints), user verification notes
are still required.

### State format and recovery

The version 2 state artifact records confirmed `{stepId, nextStepId}` transitions
in order, including repeated runs. Optional `confirmedAt`, `notes`, and `evidence`
(`tests`, `testRuns`, `screenshots`) fields are validated when present. Version 1
linear artifacts migrate without discarding outcomes, delivery status, or
completed work. Optimization and simplification items retain their direct path,
and ticketed items retain the one-ticket path. Migration does not invoke skills
or invent confirmed transitions.

Writes use revision checks, an adjacent `state.json.lock` directory, and the
same [atomic replacement helper](src/atomic-file.mjs) as application and .NET
scope preferences. The helper owns and cleans up its unique staging file in the
destination directory. On Windows it briefly retries a blocked rename without
rewriting the staged contents or removing the destination. Callers own
validation and locking. The delivery lock is
`state.json.delivery-<work-id hash>.lock`. Inspect the saved state directly when
debugging. If repairing an artifact manually with Workbench closed, preserve its
format marker, version, item identities, and revision.

### Ticket implementation

[Workbench's implementation prompts](src/workflows.mjs) own ticket scheduling
and worktree policy for branch-backed workflows. Whole-spec runs reassess
unblocked tickets as changes land and use separate worktrees for safe concurrent
work. Single-ticket and sequential work use the workflow checkout. This is
guidance sent to the implementing agent, not a Workbench scheduler.

### Workflow completion

Final acceptance with a linked tracker holds that same per-work lock while the
last session writes a Markdown summary in the ticket directory. The agent hub
temporarily changes the session permission mode without changing preferences.
The store verifies the file before committing acceptance and publishes only
its path in dashboard state; the renderer loads it through the document route.
The dashboard summary starts expanded and uses the shared disclosure animation
and the same trailing chevron as the subagent list.
It matches the work summary card's background and padding, uses compact typography,
and hides the leading Markdown H1 so the work title is not repeated. The saved
document is unchanged.

For a branch-backed workflow, both finish actions commit completion records
after acceptance. **Finish only** stops after the local commit; the configured
delivery action can fast-forward locally or, when explicitly confirmed, push only
the workflow branch to `origin` without force and open GitHub's compare form.
A later commit or delivery failure leaves acceptance intact. The
[completion coordinator](src/workflow-completion.mjs) tracks the remaining
phase. Retry a failed PR in the dialog or resume from the completed item
without repeating successful phases. If a submitted finish request has an
unknown outcome, the dashboard also offers recovery once a refresh confirms
acceptance. The finish routes report `saved` or `rejected` in the
`X-Workbench-Acceptance` response header, so an interrupted response body does
not hide that outcome. Acceptance is recorded when the dashboard file is
replaced, before lock cleanup or snapshot construction can fail.
A failed connection before submission or an explicit
rejection does not enable recovery. If no response arrives, a refresh can
confirm completion but cannot identify which dashboard completed the workflow.
Recovery state lives in the current dashboard and is lost on reload.
If a failed cleanup leaves a delivery lock behind, it still blocks branch
delivery. Follow the [lock recovery guidance](user-guide.md#progress-and-persistence)
before attempting delivery; do not repeat final acceptance.

[Step delivery rules](src/step-state.mjs) are shared by the store, dashboard,
graph, and chat. Live session activity is separate: an acknowledged step can
have an idle or stopped session without changing workflow progress. The
[session finish policy](src/session-status.mjs) chooses Continue for a stopped
chat, Complete for an eligible idle chat, or neither while the chat is still
connecting or waiting for input. [Chat action availability](src/chat.mjs)
uses that policy for buttons, slash commands, and action handlers.

## Local server and document rendering

Workbench binds its HTTP server to `127.0.0.1` with a per-launch token. It uses
an ephemeral port by default and a fixed port for the VS Code Agents restart
task. Request rejections are reported to the caller; unexpected server errors
also appear in the app log.
JSON writes declare their body limit beside their handler; reads declare the
exact or parameterized path they accept. Session routes check ownership.
Streaming and audio retain their own transport rules, and static assets are
served from an explicit allowlist.

The browser uses the [vendored Markdown renderer](src/vendor/markdown-it.mjs)
with no CDN or runtime installation. It is the standalone ES module from
[markdown-it 15.0.3](https://registry.npmjs.org/markdown-it/-/markdown-it-15.0.3.tgz)
and retains its [MIT notice](src/vendor/markdown-it.LICENSE). The package was
verified against SHA-512 integrity
`+Az7Ojz3iRGu8KYMvJ6xVhvrxP3eE+vEtJX75Ow88XBpcQNV/0lGX5ZynIIBftREo4DC2jsveAMDaeltmm8QvQ==`.

Renderer tests cover supported CommonMark and GFM syntax, not unrestricted
GitHub rendering. Raw HTML is escaped, the content security policy blocks
remote image fetching, and table alignment uses stylesheet classes rather than
inline styles. Markdown typography is independent of card padding and color.
The ticket page and dashboard cards opt into a surface; chat and previews
control their own spacing and scrolling.
Prefer `@media` rules over CSS `if(media(...))` in the renderer, and keep the [screen-only table header/footer override](src/workspace.css) covering any new tables: Chromium can accumulate functional media-query results during style recalculation and stall window resizing.

The [link destination module](src/link-target.mjs) resolves Markdown links and
reads the same canonical viewer URLs for chat, previews, and document
navigation. Explicit tracker paths resolve from the project root with either
slash style, including root-relative paths in viewer `source` routes.
Absolute viewer `file` routes remain absolute. Other relative citations
resolve from the containing document, or from the project
root in agent replies. Both input adapters reject malformed URL encoding and
send decoded paths and selectors through the same destination validation
before requesting document content.

The [document loader](src/document-content.mjs) shares in-flight reads between
previews and the viewer; each surface renders its own DOM and a later
activation reads fresh content. The authenticated server still decides which
tracker documents and local files can be read. Source previews and full views
accept regular local UTF-8 files up to 10 MB without requiring Git membership.
Relative paths start in the project; absolute paths may refer to other local
folders. Chat Markdown images use the same authenticated preview path checks
and size limit, with PNG, JPEG, GIF or WebP extension and signature checks
instead of UTF-8 validation. Attachment autocomplete and attachment reads still require project
working-tree membership. The
[navigation module](src/navigation.mjs) commits a viewer history entry only
after a current activation succeeds. Modified or middle activations of
internal links retain normal browser behavior; external HTTP(S) activations
use the authenticated default-browser action instead.
Electron also uses the same protocol policy and compares exact origins for
navigation that did not originate from a renderer link.

Anchored previews share hover timing, ownership, and dismissal. Escape closes
the topmost anchored preview in the active surface, and previews fade without
moving their anchors (or appear instantly with reduced motion). Document
previews and tooltips use manual top-layer popovers hosted in the anchor's
active dialog or popover. Use the same approach for anchored overlays that
must extend beyond a scrollable modal or popover: merely appending a fixed
element to that surface can still clip it. Keep ownership, focus restoration,
Escape handling and cleanup tied to the originating surface.
Document preview placement stays in JavaScript: when neither side fits,
it chooses the side with more room and caps the preview height to fit.
See [Popup styling](#popup-styling) for shared dismissal and motion rules.
Dismissing or reanchoring a document preview
invalidates both its pending content and any pending fullscreen open. The
viewer keeps Back outside the document scroller. When opened from modal chat,
it renders above the chat so Back preserves the session, draft, transcript,
and invoking link.
Back can also focus a replacement link in the same workflow graph and step
after a redraw; the graph owns that lookup. The link outcome dialog animates its frame, while only its
message and issue draft scroll. Its actions stay visible.
Blocked and missing destinations do not offer an issue draft. A valid citation
to a heading or line that no longer exists still opens the document and shows
a notice. Unsupported formats offer a previewable draft built from a
synthetic example, not link or transcript data.

## Language analysis

The agent hub registers one permission-checked custom tool,
[`workbench_language`](src/language-tool.mjs), for new and resumed sessions.
The host reads adapter opt-ins on every call; Settings and project hubs share
the app-wide opt-ins in `language-adapters.json` in Workbench's data directory.
The server exposes them under `GET /api/settings` as `languageAdapters` and
updates them with `POST /api/settings/language-adapters` (`adapter`, `enabled`).
Both opt-ins default to off. The Settings keys are `javascriptTypescript`
and `dotnet`. Settings serializes opt-in saves and reloads, keeps both
switches disabled while either is pending, and restores the last confirmed
values after a failed save.

The tool accepts an `operation`, project-relative `file`, and optional
`language` (`"javascript-typescript"` or `"dotnet"`). For `diagnostics`, omit
`file` to analyze the project and specify `language` in mixed-language
projects even if only one adapter is enabled. `.cs` files route to .NET.
For both adapters, `definition`, `references`, and `inspect` require
`file` and one-based `line` and UTF-16 `column`; `file-symbols` only requires
`file`.
The handler returns JSON text with `outcome`, `scope`, `diagnostics`,
`omittedFiles`, `omittedProjects`, `truncated`, and an optional `reason`.
The [language tool](src/language-tool.mjs) owns language routing and normalizes
results from both adapters. Its `languageResult` helper caps diagnostic,
omission, and navigation lists and marks a completed analysis partial when
coverage is incomplete. The tool passes the same cap to the .NET adapter so
Roslyn can truncate diagnostic and navigation lists before sending them across
the subprocess seam. Truncated analysis can return a single-use `nextCursor`
for `continue`. Cursors expire after five minutes and are scoped to the chat
and original query. Each continuation reruns analysis of saved files and
returns the next 100 entries per list, or up to 500 on a single page with
approval through the pending-request panel. Continuations don't start builds,
restore packages, or request a new .NET analysis scope. `scope` is null
if analysis couldn't start; otherwise it describes the adapter language,
requested `file` (null for project-wide), scope `kind`, configuration
`projects`, and analyzed `fileCount`. Diagnostics use project-relative file
paths and one-based positions, or null fields for unlocated issues.
Treat empty diagnostics as definitive only for a complete result in its stated
scope. A disabled adapter or missing toolchain is unavailable; an unknown
language or action is unsupported. Navigation adds `definitions`, `references`,
`symbol`, or `symbols`, respectively. Definitions and references return
`{file, line, column}` locations; references exclude declaration locations.
Inspection returns a location, `kind`, `display` (type or signature) and
`documentation`, or `null` if there is no symbol. File symbols return a flat
list of locations with `name` and `kind`. A complete empty navigation result
only covers the reported scope.

The [JavaScript/TypeScript adapter](src/typescript-diagnostics.mjs) discovers
`tsconfig.json`, `jsconfig.json` and their project references and constructs
fresh TypeScript language services over disk snapshots. It reports configured,
inferred, or mixed scope. For a file request, explicit config roots take precedence over programs that
import the file. The adapter checks loaded program membership before analyzing
the file; a file excluded by its enclosing config is reported as omitted
rather than analyzed with inferred settings. Project-wide diagnostics use
loaded program membership to select files instead of checking the full
source scan against each program. Navigation uses the applicable configured
program or an inferred program of unconfigured JS/TS sources, not a search
across independent configurations.
The adapter does not emit, load project plugins, read editor buffers, or
install dependencies.

The [.NET adapter](src/roslyn-diagnostics.mjs) selects the sole candidate,
if any. Candidates include `.sln`/`.slnx` files and `.csproj` files not
listed in any readable, recognized solution. Malformed solutions do not hide
project choices. With multiple candidates, the adapter reuses a saved choice
only if it is still a candidate.
Otherwise the initiating tool call waits on a choice-only input card in the
attached chat. Dismissing or cancelling returns unavailable without saving a
choice. The adapter checks the selected path again before saving it in
Workbench's data directory under `dotnet-scopes`, keyed by Workbench project.
[`discoverLanguages`](src/language-discovery.mjs) provides the candidate paths
independently of selection or Settings; `discoverRoslynSdk` checks the SDK
selected by an installed `dotnet` host outside the project. It checks eligible
hosts on PATH until one provides a compatible SDK, probing from a temporary
directory using only the version, roll-forward, and prerelease settings from
`global.json`. Project-controlled SDK search paths are rejected. Cancelling
the tool call interrupts local and cached SDK discovery.
If none is compatible, the
[prerequisite resolver](src/dotnet-prerequisite.mjs) checks the Workbench
managed SDK before offering Microsoft's .NET 10 SDK archive. The resolver
uses only Microsoft's fixed release feed and archive URLs, rejects redirects,
checks the published SHA-512 before extracting, and checks that Roslyn can run
before publishing the SDK under Workbench's data directory. It does not run
system installers. Unsupported platforms or SDK selections get manual
installation instructions; the managed SDK only honors exact .NET 10 version
pins and does not use project-provided SDK search paths.

The [agent hub](src/agent-hub.mjs) provides
`runDownload(invocation, {title, reason, source}, perform)` for adapter-owned
network operations. It never uses the session permission mode as consent.
Only one explicit approval runs `perform({signal, progress})`; it must honor
cancellation and finish verification and any reload before returning. Report
`downloading`, `installing` (or `restoring`), and `verifying` through `progress`.
The card stays in the existing request area while work is pending and folds
into the transcript when settled. Once Cancel appears, progress updates keep
the same button and keyboard focus. Decline, cancel, or failure rejects the
operation so its adapter can return an appropriate analysis outcome.
Scope choices, downloads, restores, and builds share request registration
and settlement while keeping their own consent rules. Their cards share the
pending-request panel and its reveal and resize motion. Long scope paths
and approval actions wrap within the panel. Stopping a session dismisses
pending questions and plans without treating them as answers or rejections.
When Stop closes a desktop-enabled chat, cancelled operations record their
cancellation before the chat detaches.

The [bundled helper](src/roslyn/Diagnostics.cs) uses SDK-local Roslyn to
populate a fresh C# workspace from evaluated MSBuild items, local reference
packs, and saved source. Only Workbench's helper is compiled, outside the
active project. Its binary is cached in Workbench's data directory, keyed by
the bundled source bytes and the selected SDK's compiler and reference inputs.
Cache entries are published atomically and checked for corruption before use.
Project evaluation and source reads still run on every request; no project
data is cached. Project evaluation does not execute MSBuild targets, run
analyzers or source generators, restore packages, or build. It also ignores
generated NuGet imports. It derives framework compatibility defines from the
evaluated SDK framework list without running targets. Unsupported project
configurations and missing reference packs are omitted, not reported as clean.
When the adapter detects analyzer or generator inputs that it cannot run, it
reports partial results rather than treating missing generated source as
definitive.

The adapter reads the project's saved NuGet compile assets (formats 3 and 4)
and checks them against the evaluated project and lock file. It does not
maintain a second package graph or cache. Without usable assets, it offers
a separately approved Restore action for the selected scope, including in
Allow all. The [MSBuild runner](src/dotnet-build.mjs) runs only the Restore
target, using the project's configuration and package feeds. This can run
project tasks, contact the network, and write the project's usual restore
files. After approval, Roslyn rechecks the saved assets. Declining or failing
restore still returns any usable analysis. Restore can be verified even when
an unrelated problem prevents Roslyn from loading a project.

Analysis uses validated compile references without running package build
targets, content processing, or analyzers; the presence of those inputs makes
analysis partial. Local DLL references use the project's evaluated `HintPath`
and must be local, non-linked DLLs. Missing references are reported by
project, assembly, and expected path (if configured). Fix the installation
or project configuration and rerun analysis; Workbench does not substitute a
different DLL path or edit the project.

The explicit `.NET` `build` operation accepts no file or position and uses
the selected solution or project. After scope and SDK selection, the
[MSBuild runner](src/dotnet-build.mjs) shares approval handling, cancellation,
scope revalidation, and target execution across Build and Restore. The actions
still require separate one-off chat approvals and report results separately.
Build follows the session's tool permission mode and requires its one-off
approval even in Allow all. The build
approval reuses `runDownload`: MSBuild can execute project and dependency
code, write files, and download packages from destinations Workbench cannot
restrict. Unrestricted network access by custom MSBuild tasks is an accepted
risk; enforcing network restrictions during the build is out of scope. This
does not authorize Workbench-managed SDK or package downloads, which still
require separate consent. Workbench invokes only the selected SDK's
`Build` target, with no implicit restore or automatic MSBuild response files.
It does not attempt a full restore on failure. Build results include
`build.target`; success is `complete`, and failure is `unavailable` with
MSBuild output in `reason` when available. Cancellation stops the active
build tree (Windows) or process group (Unix); this is not containment for
tasks that deliberately detach. Diagnostics and navigation never run project
build targets.

The [Roslyn navigation helper](src/roslyn/SymbolNavigation.cs) uses the same
workspace. Definition returns only saved source locations; references can
span the loaded projects and exclude declarations. File symbols list named
declarations from the requested file. Navigation lists are capped at 100
entries and an empty partial result is inconclusive.

## Chat

The [session feed](src/chat-session.mjs) owns connections, snapshot replay,
and teardown for live chat, history previews, and completion observers. The
active project's Copilot client warms in the background without delaying the
dashboard or resuming sessions. Chat shares that startup, and the client stops
when the project closes or Workbench quits. Chat connects independently of the
picker catalog and fetches pricing when
its disclosure is opened. On slow attaches, the feed can show recent SDK
messages while pending requests and settings are still loading. This preview
does not enable controls or include requests; the authoritative snapshot
replaces it. Replay batches request-panel updates, skips scroll-follow checks,
and scrolls once at the end.

[Composer history](src/chat-input-history.mjs) reads confirmed user turns from
the session feed, not rendered rows. It shares prompt interpretation with the
transcript. Refreshing the same conversation keeps the draft and temporary
edits; switching conversations discards history. Recall replaces text without
opening suggestions, moving focus, animating, or restoring attachments.
Chat snapshots send the newest history page, with boundaries between settled
turns so a long individual turn stays intact. The newest page targets roughly
100 events, not 100 messages. Older pages are fetched through the same
session ownership checks and prepended without replaying the live view.
After the first render, chat fetches one older page and keeps fetching one at
a time when the reader is within five viewport heights of the oldest loaded
messages. The transcript renderer owns scroll writes for prepend, live output,
and viewport resizing. Prepending preserves the visible anchor and cancels any
in-flight follow animation; failures offer a manual retry.
Completion observers still receive full snapshots. Paging reduces transfer
and renderer work; initial SDK attach still reads and normalizes history.
Renderer User Timing entries prefixed `workbench.chat` expose DOM timings and
a frame-based paint estimate, plus attach stage durations in replay details.
The chat session controller in that module owns connection readiness, submission
and recovery state, and tracks outgoing messages until their turns appear in
the transcript. A transcript acknowledgment can confirm a send whose HTTP
result was lost, without affecting a different chat's draft.
Skill-start feedback also survives snapshot replay and is replaced when the
matching generated request appears, not when the session connects.
Modal chat, inline setup, and Freestyle use the same mounted chat without
reparenting it. The chat shell owns inline versus modal presentation and focus.
The workspace provides the inline dimensions and stacks the queue above chat
at narrow widths. Inline headers wrap according to their own available width.
The mounted chat and replaceable workflow content occupy separate slots.
Connection progress and retry actions sit above the transcript, outside the
composer, without collapsing already visible history. Dashboard refreshes keep
a selected Freestyle chat mounted without reopening or replaying its entrance.
Workflow accents apply to chat chrome, not the
shared transcript palette. At creation or cold resume, Freestyle and guided chats choose
the saved desktop profile if it is available and permitted. An unavailable
profile leaves the chat on the standard connection with a reason shown in chat.
An already connected chat does not switch profiles just because it is opened
or sent another message. Setup and automatic summaries use the standard
profile; explicit desktop toggles and policy changes can still reconnect or
close a desktop connection.

A Freestyle Work queue item has no workflow step state. Its first explicit
send reserves the Copilot session ID in dashboard storage
under the per-item delivery lock after preparing the SDK request and before
issuing it. The project and hub must still own the request after reservation;
otherwise creation is skipped and the unused reservation is cleared. Chat
settings stay fixed until first-send initialization or recovery resolves.
A pending permission change in a live chat does not carry into a new composer;
only confirmed permission settings can carry over. Freestyle confirms the
initial mode before sending the first prompt or saving the default. If Copilot
declines after creating the session, Workbench keeps the saved link and reports
the mode Copilot returned. Guided Continue saves the default only after live
configuration succeeds. Live permission updates must be confirmed by Copilot.
The hub preserves the confirmed mode across model updates, and a failed model
request in the renderer rolls back only its own settings.
A permission refusal before dispatch is a definite rejection, not an
uncertain delivery. Guided Continue stays ready to retry; Freestyle keeps the
saved link and reconnects without leaving an unconfirmed turn. Both keep the
unsent draft and attachments.
An exit during preparation leaves the item unstarted; once the
ID is durably reserved, a crash may be indistinguishable from an SDK request
with a lost result, so the ID is preserved. Later
sends use that ID, even after an uncertain delivery. Reopen and first-send
recovery read the link under that same lock before attaching. Freestyle uses
an owner-marked delivery lock distinct from guided step locks. It can reclaim
the lock after its local owner process exits; a live or unverified owner is
left alone. A busy or interrupted network lookup offers a retry independently
of catalog errors, without attaching early. A slash draft waits for pending skill discovery
before the first send, and a resolved skill uses the same expansion as in an
open session. After a first-turn skill or permission rejection, explicitly
retrying the unchanged draft still invokes the selected skill. A text-only
command cannot start a conversation.
Before dispatching the first prompt, Workbench checks that the
project and session are still active. If either closed after SDK creation was
requested, the saved link stays intact. Recovery
reconnects the transcript with the pending turn ID intact. The chat session
controller keeps saved-link lookup, uncertain-turn recovery, and a failed
transcript connection distinct so each retry repeats only its own operation.
A confirmed Start fresh checks for in-flight sends and a busy live session
in the shared Agent Hub, including requests from another window. It deletes
the old Copilot conversation before clearing the item's link. An already
missing conversation can be unlinked; other deletion errors leave the link
in place so the user can retry.
A matching message
clears the provisional turn; otherwise the user can dismiss it and keep the
draft even if attach fails after showing provisional history. Recovery never
resends automatically. Only a definite creation rejection
clears a fresh reservation so the item can start on retry. Unlike guided step delivery, Freestyle does
not create, switch, or enforce a Git branch.
[Pending request paging](src/chat-requests.mjs) and
[composer attachments](src/chat-attachments.mjs) have separate interfaces.
The [transcript
renderer](src/chat-transcript.mjs) owns message rendering, summary grouping,
resolved request placement and runtime-ID associations, and scroll following.
Grouping uses row metadata; the text and labels in the DOM are presentation.
Live transcript batches update group membership in event order, then refresh
each surviving tool group heading once before measuring motion and following
the scroll position.
Generated requests are identified only by metadata carried by the persisted
Copilot turn ID. Unmarked messages are ordinary text, regardless of wording.
[Runtime event normalization](src/agent-events.mjs) keeps
supported SDK events, delegated admission, and replay visibility in one policy
table, separate from the hub's session lifecycle. Workbench-generated events
can also replay without an SDK policy entry. Concurrent
attachments wait for the same initialized session. The hub replays history
and then applies buffered live events without adding overlapping IDs twice.
Saved turn order takes precedence over overlapping live events. An unfinished
saved turn only restores Busy if its start was also observed live.

The composer uses container queries to expose secondary controls through the
combined picker on narrow layouts. Suggestions are in flow so they cannot
cover the finish actions. The [activity styles](src/activity.css) read the
pickaxe's own animation state and show a static equivalent under reduced motion.

When opening the next step, chat clears any inherited agent profile that is
not in the picker catalog without showing a composer error. The user can
choose another profile or start without one.

### Summaries

[`src/chat-transcript.mjs`](src/chat-transcript.mjs) renders summaries as native `details`/`summary`
disclosures. Tool activity, Thinking, file edits, and resolved question,
permission, and plan cards share the same transcript layout.
[`src/style.css`](src/style.css) defines the shared styles. Sent **Skill
requests** use their own right-aligned bubble with a folded step and skill
preview. The user's note and attachments stay visible in a separate bubble.
Resume and workflow summary requests reuse the same disclosure to keep the
full prompt available without filling the transcript.
Ordinary messages are also right-aligned and never fold. Both bubble types
have the same single-line height and a small speech-bubble tail at the
bottom-right corner. The pre-send preview stays in the chat's start
area; both skill previews reuse the disclosure and panel styles.

Agent replies remain unfolded, left-aligned Markdown. They use the full
transcript width without a background, border, or tail.
Long live replies still parse the full accumulated text, but keep the unchanged
prefix of rendered nodes and replace only the changed suffix. This preserves
correctness when later Markdown changes an earlier block, without rebuilding
every unchanged block on each update. Final replies still render immediately.

**Grouping and replay**

The [chat transcript](src/chat-transcript.mjs) renders message, tool, and
delegated events and owns their row identities and read-only previews. Chat
still manages the session and handles requests that need a live answer.
When a completed subagent receives a follow-up, its existing row becomes
active again. Its idle or completion notification, or an explicit matching
`read_agent` idle/completed result requested during that turn, ends that
activity. The parent chat becoming idle alone does not end a resumed subagent
turn, and a read started before the follow-up cannot end the newer turn.
When the SDK resumes an interrupted session without retained work, running
subagents from its previous lifetime are marked cancelled during replay.

Older history renders into its own view before its rows are prepended, without
replacing the active view. The transcript owns bottom-following; preview
placement only positions the panel, and history prepending preserves the
reader's anchor separately.

- Consecutive summary rows share a `.chat-summary-stack` with dividers. Within
  a stack, completed rows with the same tool kind, title, and outcome tone can
  group. The parent shows a count and a combined preview; each child still
  opens independently. Successful local lookups can also share a heading with
  a count badge for each action type. Mixed groups keep each child's icon and
  title; other groups omit the title when there is a preview. Matching
  permission links take precedence over shell execution links, which take
  precedence over adjacent grouping. Scroll-to-item alignment leaves space
  for bubble tails within the transcript.
- Pending requests share a full-width panel attached above the composer, outside
  the scrolling transcript. The panel slides open for the first request and
  closed after the last; paging or resolving an intermediate request does not
  replay the slide or discard draft inputs. If an answer brings up a request
  of a different height, only the panel height animates. The animation clips
  the scroll area instead of resizing it, so only oversized requests need a
  scrollbar. Permission previews use whichever button orientation makes the
  row shorter, favoring the wider preview when heights match. During the slide,
  only inline-size changes trigger observer-driven refitting; refit again when
  the slide settles to account for the final available height.
  Resolved cards fold into summaries at their original transcript positions.
  An agent question makes the first choice containing "recommended"
  (case-insensitive) its primary button without changing focus or submission.
  With no match, the question keeps its usual button styles.
  A question replaces its
  related ask-user tool row only when runtime IDs link them, never by matching
  prompt text. On replay, [`src/agent-hub.mjs`](src/agent-hub.mjs) can reconstruct
  that question and answer when the saved result matches an original choice
  from the same tool call. An unrecognized result remains ordinary tool output.
- Tool rows appear as soon as they start. Within a summary stack, a finished
  dependent action sits directly below the permission decisions linked to its
  tool-call ID, even if a decision arrives late. An indented tree branch
  connects the rows, but each still opens independently. A complete pair
  folds into a disclosure showing both icons; consecutive matches by request
  and action type and outcome tone share a disclosure counted by action.
  The disclosure uses the request tint except for patch, file search, and shell
  command pairs, which use the action tint. A permission row shared by multiple calls
  cannot join a pair group. Unlinked rows keep their event order and normal
  grouping and break a run of pairs.
- Delegated tool permissions use the owning chat's interactive cards, not the
  read-only subagent preview. On reconnect, Workbench restores only requests
  the Copilot SDK still reports as pending.
- Main-agent intent events update a temporary response bubble that is not
  restored on replay. Saved narration and final replies render as ordinary
  assistant messages in their original transcript order.
- Thinking displays readable summaries supplied by the model, not opaque or
  encrypted reasoning. Its muted color distinguishes it from tool output.

**Disclosure and panel styles**

- Agent summary stacks have a bottom-left speech-bubble tail, mirroring the
  bottom-right tail on user bubbles. Both sides share a width limit of
  39.6 rem or 96.8% of the transcript, whichever is smaller. Agent stacks align
  left and use that full width. User bubbles align right and fit their content
  when folded. Skill and resume requests grow to the width limit as they unfold,
  using the same timing as the vertical slide.
  The outer border changes tint at each summary row;
  internal dividers stay neutral. The tail outline follows the final row and
  its fill matches that row when folded or the stack background when open.
  Tails sit outside the box
  without changing its size. Their bases align with the bubble border, and
  their tips use a 2 px rounding radius. The 15 px tall tail gives the
  curve more room to blend into the bubble's vertical edge. The fill bridges
  the join, but the wedge outline stops at the bubble edge.
  Inner dividers and expanded panels keep their shapes.
- Standard single-line headers are 28 px tall, except for sent skill and resume requests,
  which match ordinary user messages. All disclosures share a
  chevron that indicates state, a hover highlight, and a visible keyboard
  focus outline. Native keyboard toggling is preserved. The 220 ms slide is
  disabled when reduced motion is requested.
- Expanded `.chat-summary-detail` panels use an 8 px side inset relative to
  their own row, including rows inside groups. Panels share a dark background,
  a border, 8 px corners, 10 px inner padding, and a 260 px scroll cap. Trim
  extra spacing at the first and last content edges rather than removing
  spacing between content blocks. Assistant replies also trim outer Markdown
  margins so their spacing follows the shared transcript row gap. The group
  wrapper holds rows, not output; it does not add its own padding or scroll area.
  Subagent **Dispatch details** use the same summary insertion and output panel.
- Expanded prose uses 12 px text with a 1.6 line height. **Choices** and
  **Full plan** use the same bold header style in resolved cards, with a
  compact 6 px gap to nearby content. Folded **Choices** shows a single
  ellipsized line; opening it replaces the preview with a wrapping list in
  the same muted style. The answer follows `Answer:` inline.
- The chat ticket graph shares the dashboard graph's node styles, connectors,
  and viewport. Tracker dependencies determine its layout; dashboard
  refreshes update ticket status and worktree text without replacing nodes.
  By default the expanded Tickets section uses at most one-third of the chat's
  height. Drag its lower edge or use the resize handle's arrow keys to change
  its height between 15% and 90% for this session. Home and End select the
  limits. The graph stops growing once all tickets fit; taller graphs scroll inside.
  The transcript extends behind the ticket graph's lower corners and the
  upper corners of the composer, finish panel, or pending-request panel.
  Questions and permission prompts share the pending-request panel.
  In a crowded chat, attached panels scroll internally before taking the
  transcript's remaining space, including during their reveal animations.
  Analyzing floats above the transcript without a background, including when
  it shares the transparent delegated-task summary. The task list opens at its
  final height and uses the same opacity and slide reveal as transcript
  disclosures. It keeps its own background. Trailing scroll space updates once
  per toggle without inheriting through the transcript, keeping the latest
  message reachable when the list is open.
  The transcript has no fade.
  Ticket links preview their source document. The status can preview a matching
  subagent using explicit ticket paths from dispatch events in that chat,
  not inferred matches against assignment prose.
- Long folded titles and plain previews ellipsize. Tool preview tooltips show
  the full preview text, even when a group abbreviates it for display.
  File-edit headers can wrap across filenames while individual filenames
  truncate; line counts open a diff preview independently of the row.
- Raw tool output, permission details, and skill previews retain monospace
  text and wrap long lines. Resolved permission output aligns with its heading
  and scrolls with the outer panel rather than in a second vertical scroller.
  Diff lines keep horizontal scrolling to preserve code alignment.
