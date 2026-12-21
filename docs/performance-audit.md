# Workbench performance audit

Windows audit of `f9d699f` (2026-12-10). This is an opportunity list, not a
set of proposed product changes. **Measured** means a trace or controlled
probe showed the cost on this machine; **source evidence** means the work
is present, but its user-visible cost has not been established. A fixture
result is not a production latency estimate.

## What to do first

1. **Split Git panel display refresh from mutation-grade freshness.**
   A fresh full snapshot took about 240 ms even in a tiny clean fixture and
   about 800 ms in a fixture with 2,480 small untracked files. The open Git
   panel can request it every three seconds. Keep strict freshness checks
   for confirming and executing operations; make observation cheaper.
2. **Stop re-reading and re-rendering an unchanged Dashboard.** Share a
   project-scoped, change-aware projection between views. Revalidate
   external tracker edits and branch changes; a dashboard JSON revision
   alone is not enough.
3. **Address visible idle animation load as a separate UX decision.**
   Prior measurement isolated most visible idle CPU to two continuous
   animations. Retain the current motion until a genuinely equivalent
   alternative is measured, or explicitly decide to make the pulse finite.
4. **Keep the permission slide and avoid refitting on its height ticks.**
   The [visible chat profiles](#visible-chat-profiles) separate this cost
   from the question and finish trays' ordinary layout work.
5. **Bound remaining long-chat costs.** Reuse unchanged rendered Markdown
   nodes during streaming. Further work should measure history open/page
   and parser cost without undoing frame batching or the final flush.

## Measurements

Windows, Node 22.23.5, Git 2.56.0.windows.3; Electron renderer tests use
Electron 45.6.1. Samples are wall time unless stated. Some probes overlapped
the test suites; use these to establish scale, not hard thresholds or precise
before/after comparisons.

| Synthetic fixture | Unchanged tracker scan, median (7) | Full Git snapshot, clean / all tracker files untracked, median (5 each) |
| --- | ---: | ---: |
| 1 workflow, 20 tickets | 3.4 ms | 244 / 240 ms |
| 40 workflows, 800 tickets | 32.4 ms | 251 / 403 ms |
| 80 workflows, 2,400 tickets | 79.4 ms | 233 / 802 ms |

The tracker probe called `scanProjectWorkflows`; the Git probe called
`createRepositoryControl().snapshot()`. Both checked result counts. The
Git fixtures were otherwise tiny, and the clean samples ignored `.scratch`
through the temporary repository's local exclude file. These measurements
do not include HTTP, DOM, or the cost of a large committed Git index.

- **Side-tab startup:** actual Workbench, each run with a fresh temporary
  Electron profile and no Copilot session. From process spawn to loopback
  readiness: **373–393 ms** with no project and **526–550 ms** with a tiny
  remembered repository (three each). Internal time from server started to
  startup complete was **4–6 ms** without a project and **164–179 ms** with
  one. The loopback page responded successfully in all runs. This is host
  startup, **not** desktop first paint or VS Code webview paint.
- **Markdown only:** the production parser took **0.86 / 2.99 / 12.30 ms**
  at roughly **2 / 11 / 56 KiB** respectively (median of five batches of
  20 successively extended renders). No DOM, paint, transport or model time
  is included. This establishes that full reparse can be material even
  after coalescing; the corpus is synthetic.
- **Existing Windows idle experiment:** [runtime CPU audit](runtime-cpu-audit.md)
  measured visible ready-dashboard CPU around **29% of one logical core**,
  dropping to **0.85%** when both loops were paused; hidden idle was near
  zero. Offscreen loop pausing is already shipped. The attempted equivalent
  shadow-layer changes did not produce identical pixels or a persuasive CPU
  win. The audit's streaming probe used a hidden window, so its CPU savings
  are not foreground estimates.
- **Prior Git History work, already shipped:** the user trace after graph
  reuse showed open-click stalls falling from **219–239 ms to 34–40 ms**
  and collapse draw events improving from **3 to 11–18**. Subsequent
  changes reuse browser-reported height, parallelize Git reads, and start
  the reveal before the response. The paired command benchmark went from
  **110 to 78 ms** median; neither trace measured the final combination.
  Re-capture rather than treating those older timings as current.
- **10,000-commit renderer fixture:** the [Git graph journey](../scripts/renderer-git-graph.mjs)
  reported **51.2 ms** cumulatively to append the remaining synthetic
  pages after the first page, with a slowest append of **1.9 ms** and
  **20** mounted rows after the first page. It verifies graph topology,
  paging and keyboard selection. It bypasses the repository Git reads
  and is not a user-visible timing for opening History.

## Visible chat profiles

Follow-up on `206e63a`, using the Windows Electron
[chat fixture](../scripts/renderer-check.mjs) in side-tab configuration
with its window shown (448 × 496 CSS pixels, device pixel ratio 1.875). The mock hub
published isolated events over the normal session stream; no real model
was involved. Chromium tracing counted renderer-main-thread `Layout`
events, including their JS stacks. We marked the tray's open-state change
and animation settlement separately. The finish tray is the one inside
chat, not the separate workflow-completion dialog.

To re-run the comparison, start at the fixture's first chat attachment.
Replay permission request/completion, question request/resolution, and
session idle/turn start events in a busy session, allowing each transition
to settle before the next. Keep the viewport, zoom, motion preference and
starting transcript fixed, and repeat both with and without tracing when
comparing streaming frame gaps. These samples cover one narrow viewport,
not the desktop host or a real agent run.

**Permission opening.** In a control / skip-refits / restored comparison,
the middle arm skipped only the list observer's fitting calls while
`data-sliding` was set. It kept the slide and the initial and settled fits.
Across three runs:

| Permission opening | Control layouts | Skip-refits layouts | Restored layouts | Layouts attributed to fitter, control → skip → restored |
| --- | ---: | ---: | ---: | ---: |
| Short file preview | 127–148 | 73–74 | 158–161 | 49–64 → 7 → 70–72 |
| Long shell preview | 162–166 | 74–75 | 161–165 | 71–74 → 5 → 71–74 |

These are counts over a fixed 520 ms observation window, not per-frame
counts. The long-preview slide still settled about 236–244 ms after the
trigger and already drew regularly when opening in the control. This
shows a reduction in layout work, not a consistent speedup in animation
duration. Action reachability during a real resize, card replacement
partway through the slide, and narrow pinned actions still need checks
before adopting the change.

Permission closes did not call the fitter: 65–66 layout events with full
motion, versus 4–5 with reduced motion. The long-preview close had a
31–33 ms worst compositor draw gap despite a p95 near 10.5 ms. It is
worth checking the close path independently if that stutter is noticeable.

**Questions and finish.** Their opening and closing still performed layout
with motion enabled, but neither called the permission fitter. Closing
either request type could also trigger reads from transcript scroll-follow
as the resolved row moved into the transcript. The reduced-motion control
removed the slide:

| Tray | Motion on, layouts open / close | Reduced motion, layouts open / close | Motion on, p95 draw gap open / close |
| --- | ---: | ---: | ---: |
| Question | 64 / 69–71 | 5 / 4–5 | 8.7–8.8 / 9.4–10.4 ms |
| In-chat finish | 65–66 / 65–66 | 4–5 / 3 | 9.0–10.8 / 8.9–9.1 ms |

The finish tray set its open/closed state in under 1 ms in the fixture.
These results do not justify replacing the shared slide.

**Held answers.** In a separate run, a DOM click on each answer disabled
its controls within 0.5 ms of entering the click handler. With the mock
acknowledgment held for about 180 ms, the panel stayed open. After release,
both panels switched to closing in about 20 ms, then the slide settled
about 236–242 ms after release. Waiting for the acknowledgment and
animating the dismissal are separate phases; do not treat their sum as a
renderer stall or close the card before the response is accepted.

**Streaming.** The fixture sent 60 chunks per reply at a configured
20 ms interval, using repeated sections with headings, lists, links,
inline code and fenced code. Both replies had their exact final Markdown,
ordered rendered headings, and final marker checked. Instrumentation
timed the parser, `innerHTML` assignment, and the interval from handling
the latest delta in the batch to the end of the DOM write. The latter is
not proof that pixels were presented at that time. The trace also recorded
scroll-follow, block-size measurement and layout, which are outside the
parse and immediate DOM-write timings. `requestAnimationFrame` callback
gaps captured main-thread starvation even when compositor `DrawFrame`
events kept arriving.

| Across three runs | 6.9 KiB reply | 58.0 KiB reply |
| --- | ---: | ---: |
| Intermediate renders of 60 deltas | 60 | 46–47 |
| Parser p95 over the last quarter by size | 1.4–4.4 ms | 9.3–13.0 ms |
| Immediate DOM write p95 over the last quarter | 1.1–1.4 ms | 6.0–8.9 ms |
| Latest delta handler to DOM write p95 over the last quarter | 9.7–10.8 ms | 41.9–47.3 ms |
| Main-thread animation callback p95 gap over the stream | 20.7–20.8 ms | 62.6–69.5 ms |
| Longest main-thread animation callback gap | 20.9–22.2 ms | 90.3–97.3 ms |

With Chromium tracing disabled (two more runs), p95 callback gaps were
14–21 ms for the short reply and about 63 ms for the long reply. The long
reply's worst gap was 83–90 ms. Tracing changed some timings but did not
cause the stall.

**Follow-up implementation.** Tests of an 80 ms update interval reduced the
number of stalls but also reduced visible updates. Skipping repeated reply
height animations alone gave a smaller improvement than keeping unchanged
rendered blocks; adding it on top of block reuse did not materially improve
frame gaps. The implementation therefore keeps the original motion and frame
queue. Live replies at or above 8 Ki UTF-16 code units still use the full
Markdown parser and replace the rendered suffix starting at the first changed
node. Permission opening now skips its observer's slide-only height changes,
while fitting on width changes, new cards and settlement.

On the visible 58 KiB replay, four baseline samples had 63–83 ms p95
main-thread callback gaps (90–118 ms worst) and 41–48 DOM updates. Three
verification runs after the change had about 42 ms p95 gaps (49–63 ms
worst) and 57–58 updates, with the height animations still active. The
separate permission regression saw five `data-stacked` mutations while
opening, down from 43 on the initial test. These are local results, not
production latency estimates; parsing can still delay a frame.

To run the focused visible fixtures in PowerShell:

```powershell
$env:WORKBENCH_CHAT_STREAM_PROBE = '1'
npm.cmd run test:renderer -- chat
$env:WORKBENCH_CHAT_STREAM_PROBE = 'permission'
npm.cmd run test:renderer -- chat
Remove-Item Env:\WORKBENCH_CHAT_STREAM_PROBE
```

The streaming probe reports callback and DOM-update gaps and checks rendered
output and both scroll-follow states. It deliberately has no default timing
gate because refresh rate and machine load differ. Set
`WORKBENCH_CHAT_STREAM_BUDGET` in milliseconds to check a local p95 limit.

After timing the stream, the probe adds 600 completed tools interleaved
with replies and checks the restyle count for one more Markdown update.
Keep the session meter selector specific and the grouped title condition
on the title itself: broad descendants after `:has()` caused Chromium to
recalculate styles for historical tool icons and titles on every update.

## Follow-up: idle chat, Git panel, and scrollbar

A 25.6-second Windows DevTools capture on December 11 showed about
15 seconds of renderer layout and six seconds of style recalculation.
In an input-free 850 ms segment Chromium still ran 73 layouts. The
capture also exposed eight Git column-sizing bursts (about 40 ms per
refresh on average) and a 44 ms scrollbar pointer handler.

- **Idle chat:** With the same populated fixture shown, the idle pickaxe
  and three sleeping glyphs were the only continuous animations. Full
  motion, reduced motion, then full motion again gave 361, 2–3, and
  360–361 layout passes per three seconds. Moving the tool and glyphs
  onto HTML layers reduced full-motion samples to 2 layouts with all
  four loops still running. This reproduces the steady invalidation
  pattern, not the capture's exact layout duration.
- **Git sizing:** The open wide panel still accepts background snapshots
  and reflects branch changes. It no longer reapplies layout when
  repository availability is unchanged or when the scroll area's height
  alone changes. The fixture went from one separator update during a
  background snapshot to none.
- **Scrollbars:** Hit testing uses only the last mouse position per
  frame and skips box measurements for non-scrollable elements. In a
  12-move burst the fixture measured the scroll container once, down
  from 12 synchronous measurements, and no longer measured the child.
  A window exit cancels a queued hover update.

The Git layout journey covers both runtime presentations. Set
`WORKBENCH_CHAT_STREAM_PROBE=idle` and run the Electron `chat` journey to
repeat the visible full/reduced/restored motion comparison on a long
transcript.

### Follow-up scroll replay

The next DevTools capture recorded 202 style passes that each touched 6,609
elements. Their median was 27 ms and their p95 was 32 ms before layout or
paint. Of those passes, 177 started within 0.1 ms of a chat scroll update.
That timing locates the cost but does not identify what invalidated styles.

The first desktop replay used a 1707 x 928 CSS viewport at device pixel
ratio 1.5, about 8,500 document elements, an active history pager, and
native wheel gestures totaling 1,440 CSS pixels. It stayed clear of the
older-page load threshold. Control runs recorded one layout and about
33-35 ms of total style time. Disabling scrollbar style writes or pager
scroll callbacks did not consistently improve the result; the replay
did not reproduce the heavy restyles.

In a second capture with separate no-input and wheel-scrolling intervals,
the [motion visibility observer](../src/motion.mjs) scheduled work before
89 expensive restyles, accounting for 2.63 seconds of style time. The
no-input interval also showed separate repository snapshot and history
refresh spikes; those are not addressed by the chat change.

Adding 180 completed tool rows to the same desktop replay reproduced
the scroll churn. Each run recorded 100 offscreen attribute changes on
completed rows and 649-735 ms of style work. Checking only rows with
active motion reduced that to zero attribute changes and 38-44 ms of
style work; layout passes dropped from 18-19 to one. The replay checks
that running shimmer still pauses offscreen, resumes on return, and
loses the offscreen flag when the row finishes. These are fixture
measurements, not a confirmed speedup for the original session.

```powershell
$env:WORKBENCH_CHAT_STREAM_PROBE = 'scroll'
npm.cmd run test:renderer -- chat
Remove-Item Env:\WORKBENCH_CHAT_STREAM_PROBE
```

## Opportunities by subsystem

### Dashboard, workflows and tracker

| Priority / evidence | Opportunity | How to verify and what to preserve |
| --- | --- | --- |
| High / measured scaling | [Tracker discovery and parsing](../src/project-workflows.mjs#L105) rereads specs/maps and numbered tickets. [State projection](../src/store.mjs#L220) and work-item mutations also use tracker data. Cache parsed entries and derived projections by checkout and file version, deduplicate concurrent readers, and keep bounded read concurrency. Watchers can mark data dirty, but should not be the only freshness mechanism. | Count reads, parses, projection builds and poll time for unchanged, externally edited, renamed and deleted documents at 20/800/2,400 tickets. Keep symlink checks, locking, atomic writes, and transaction recovery. |
| High / source evidence | [Visible 3 s refresh](../src/client.mjs#L1187) unconditionally [applies accepted snapshots and renders](../src/client.mjs#L1123). Add a version of the externally derived data and an unchanged response, and reconcile changed regions instead of repainting the full view. Share acquisition across desktop and side-tab readers. Do not equate state JSON revision with filesystem or branch version. | Measure requests, response bytes, JS time, DOM mutations and external edit-to-visible latency for one/two views. Verify selection, unsaved edits, manual refresh and project switch. |
| High / measured visible idle CPU | The ready [card shadow pulse and SVG pickaxe](../src/activity.css#L92) run continuously. Prototype a finite attention cue with a persistent static ready state, or an equivalent prepainted effect whose movement does not repaint the card. Other [activity loops](../src/activity.css#L48) are lower-confidence candidates; profile independently. | Compare visible ready/idle/running states with equal viewport, theme, device scale and motion settings. Report process CPU and pixel/phase parity; preserve existing offscreen/reduced-motion behavior. |
| Medium / source evidence | [Branch label lookup](../src/git.mjs#L56), [repository setup checks](../src/project-skill-setup.mjs#L38), and [remembered selection reads](../src/main.mjs#L373) are independent inputs to dashboard state. Share or version them rather than running an unchanged branch subprocess and preference/skill-file reads every poll. | Count process executions and file reads across views; test external checkout, detached HEAD and edited skill files. Keep these out of destructive-action decisions. |
| Medium / source evidence | [Selected-session activity](../src/client.mjs#L1197) polls every 1.5 s, and the [ownership path](../src/store.mjs#L656) reopens saved state. Consider a targeted, authenticated activity subscription or versioned adaptive polling with terminal-state fallback; skip identical renderer updates. | Measure idle vs running session request volume and badge latency. Preserve restart and offline behavior, ownership validation and final status. |
| Medium / source evidence | [Connector routing](../src/graph-routing.mjs#L108) scores segments against already-routed paths and can try many alternatives. Keep the existing graph reuse; benchmark dense dependency graphs before caching obstruction/routing data or limiting candidate work. [Scrollable legacy lists](../src/graph.mjs#L840) still mount all ticket entries. Power users may benefit from paging or selective mounting. | Measure build, update, hover and scroll at realistic node/edge counts and dense worst cases. Preserve crossing/layout rules, focus and access to every ticket. |
| Lower / source evidence | [Wayfinder locked workflows](../src/project-workflows.mjs#L247) look up one folder through a whole-tracker scan. A shared parser plus target-specific read could shorten lock hold and completion/claim latency. [Workflow and roadmap Git delivery](../src/git.mjs#L74) contain serial validation and network stages; instrument before fusing redundant reads. | Separate lock wait, local checks and remote time; run concurrent edits/claim recovery. Do not drop stale-state, atomicity or remote confirmation checks. |

### Git panel, history and previews

| Priority / evidence | Opportunity | How to verify and what to preserve |
| --- | --- | --- |
| High / measured scaling | [Full snapshot](../src/repository-control.mjs#L985) resolves Git directories, runs two status commands plus refs/stash/remote lookups, reads the index listing, and [hashes changed content](../src/repository-control.mjs#L1061). [Open-panel background refresh](../src/git-panel.mjs#L71) uses that path. First separate display-only and authoritative snapshots; then test a single porcelain-v2 pass with fixture parity and shared metadata reads. | Count commands, bytes hashed and clean/dirty latency with visible panel, including same-size edits, submodules, rename/conflict, sparse and linked worktrees. Display freshness must not authorize stale operations. |
| High / source evidence | [Files listing](../src/repository-control.mjs#L405) wraps several Git commands in full snapshot/revalidation; [diff/content](../src/repository-control.mjs#L327) can repeat full freshness work for a single file (untracked diff can nest it). Benchmark a narrower read-scoped identity and reuse within one request, rather than weakening checks globally. | Measure command/byte counts for opening several files in large clean and dirty repos. Preserve path/identity checks, contents changing during read, index changes and the existing output limits. |
| Medium / source evidence | [History paging](../src/repository-control.mjs#L454) rebuilds history identity and uses `--skip` at larger offsets. Test a bounded page/ordered-ID cache keyed by the existing history identity. For stable identity, profile the downstream [graph row/edge generation](../src/git-history-graph.mjs#L301), which visits loaded commits on rebuild, even though mounted rows are bounded. Candidate: index edges by visible interval or cache render geometry separately from selection. | Time page 1 and deep pages on 10k/100k commits, with branchy long edges and reflog/ref/shallow changes; preserve topological order, frontier continuity and stale cursors. Existing virtual row cap and animated row reuse are not new work. |
| Medium / source evidence | [Commit annotations](../src/repository-control.mjs#L160) revalidate history and perform tag ancestry and stash work after details. Time each stage, reuse unchanged, verified metadata when valid, and consider demand-loading expensive annotations if the product permits it. [Commit children](../src/git-history.mjs#L410) walk the loaded graph; maintain a parent-to-children index only if this shows up in open traces. | Compare click to subject, details and annotations separately. Keep the latest-selection guard, annotated tags, stashes, shallow behavior and validation on checkout/ref change. |
| Medium / source evidence | [Git Files tree](../src/git-files.mjs#L18) builds a whole path model for each changed listing even though mounting is paged. [Changes rows](../src/git-changes.mjs#L116) also warrant large-list profiling. Cache tree topology by repository version and update statuses separately; virtualize only if measured. | Compare 1k/10k/100k paths, one changed file vs bulk rename, repeated expansion, focus and tree scroll. Account for parse, transfer and render separately. |
| Lower / source evidence | [Working comparison](../src/repository-control.mjs#L307) stages data in an isolated index/object directory and recomputes when a file is opened; [archive](../src/repository-control.mjs#L543) and remote actions have heavyweight validation. Count redundant operations and consider bounded reuse of immutable comparison results, not sharing mutable scratch indexes across mismatched snapshots. | Compare repeat diff/comparison and archive timings; verify sparse behavior, temporary file cleanup, cancellation, stale checks and no changes to the real index. Keep leases and network-safety checks. |

### Chat, requests, agent runtime and media

| Priority / evidence | Opportunity | How to verify and what to preserve |
| --- | --- | --- |
| High / measured permission opening | [Permission layout fitting](../src/chat-requests.mjs#L26) switches horizontal/stacked states and reads geometry after each write. Skipping refits caused by the slide removes most of the extra layouts relative to the question tray. | Verify real width changes, rapid replacement, and accessible/pinned actions on narrow windows; keep full and reduced motion behavior. |
| High / measured main-thread stalls | [Transcript Markdown](../src/chat-transcript.mjs#L537) still reparses accumulated text and replaces rendered content on each flushed frame. Try a bounded intermediate update cadence before building a streaming parser; Markdown definitions, list nesting and unfinished fences complicate safe incremental rendering. | Use the visible mixed-format fixture, separating parse, DOM, layout and frame timing; verify final flush, ordering, exact final HTML, citations, pinned/unpinned scroll, and collapsed reasoning. |
| High for long sessions / source evidence | [Saved history reads](../src/agent-hub.mjs#L65), [page boundaries](../src/agent-hub.mjs#L1627) and [renderer replay](../src/chat-session.mjs#L9) can traverse or materialize large journals. Consider a validated sparse index plus bounded reads, then staged replay or viewport-limited mounting if the frontend is still expensive; normalize only what is needed without losing context. | Use synthetic 1k/10k/100k-event journals. Measure first useful paint, older-page latency, heap and reconnect/network bytes; test append, rotate, truncate, interrupted turns, subagents, attachments, and no duplicates or cursor gaps. |
| Medium / source evidence | [Chat timestamp sweep](../src/chat-transcript.mjs#L163) runs every five seconds in a visible document even for retained closed chat DOM. Start with scoping it to open/visible transcripts and refresh on reopen. Track memory from detached/retained transcript state, [normalizer maps](../src/agent-events.mjs#L260) and caches across many sessions; trim on proven lifetime boundaries. | Count scans/formatting and measure retained heap with long chat open, closed and reopened. Preserve correct relative/exact timestamps and history. |
| Medium / source evidence | [SSE publisher](../src/server.mjs#L113) serializes and writes each event; `response.write()` backpressure is not used to throttle a slow reader. Measure slow consumers; consider ordered bounded queues or disconnect/replay from a durable cursor on overload. Ordinary heartbeat traffic is not a major hotspot. | Stall one client under a high-rate fake stream and measure peak buffered bytes, healthy-client delivery, reconnect and exact event order. Never silently drop terminal, permission or question events. |
| Medium / source evidence | [Attachment selection](../src/chat-attachments.mjs#L52), [agent send](../src/agent-hub.mjs#L832), and [HTTP request buffering](../src/server.mjs#L84) can carry binary and base64 copies of the same content. [Media cache](../src/chat-media-store.mjs#L22) already has byte/count limits but can scan alias entries and keep media on disk until session removal. Prefer fewer copies and bounded eviction only after profiling uploads/replay at the limits. | Measure peak RSS/heap and large upload latency at file and batch limits. Preserve SDK input, MIME checks, consent, attachment availability, and cleanup. |
| Medium / source evidence | [Edit previews](../src/agent-turn-edits.mjs#L91) snapshot files and compute diffs for active turns; parsing, overlap checks and frontend diff rendering can scale with many edits. [Open diff preview](../src/preview.mjs#L450) can replace all shown nodes on refresh. Avoid unchanged reads/rebuilds and benchmark a worker only if measured CPU blocks interaction. | Record a synthetic multi-file edit/revert turn; preserve previews, change counts, authorization, exact overlap/revert handling and existing caps. |
| Lower / source evidence | [Document preview loader](../src/document-content.mjs#L68) coalesces in-flight requests but repeated opens can reload and rerender the same Markdown. Consider a small cache keyed by content version and options; otherwise avoid repeated view rebuilding for unchanged results. | Compare warm preview opens and external edits, including source links and handoff filtering. Keep project identity, content freshness and preview/full-document differences. |
| Medium / source evidence | Split [chat/agent attach timings](../src/chat.mjs#L1872) into connect, history, send acceptance and first visible token. Use scripted events to compare Workbench overhead independently of real model speed. Avoid prewarming Copilot sessions by default if it adds idle processes or retains session state. | Compare cold/warm mock attach and first paint; use opt-in real-model tests only if a model comparison is still wanted. |

### Startup, desktop shell, browser, local models and integrations

| Priority / evidence | Opportunity | How to verify and what to preserve |
| --- | --- | --- |
| Medium / measured startup phases | [Desktop bootstrap](../src/main.mjs#L521) waits for activation on startup; [project preparation](../src/main.mjs#L295) canonicalizes the path, reads Jira configuration, recovers setup, and initializes storage before loading the project. Attribute that 164–179 ms post-server window before deferring work. Independently time readiness of the UI shell, state and controls. | Repeat cold/warm desktop and side-tab startup on a real-sized synthetic project. Use existing startup diagnostics plus first useful frame and inputs-ready marks; preserve project recovery, error dialogs and locking. |
| Medium / source evidence | [Desktop scrollbar hover](../src/desktop-scrollbar.mjs#L28) reads scroll geometry/styles along the event path on mouse moves. Dragging the [Git panel divider](../src/git-panel-layout.mjs#L166) also updates the layout on pointer moves. Check whether a busy renderer pays for repeated layouts between paints; if so, coalesce to one update per frame and avoid remeasuring stable gutters. | Trace ordinary cursor motion, scroll and held drag over a dense dashboard/transcript. Preserve true scrollbar hit areas, the last drag position, native and forced-color affordances, and keyboard resize. |
| Medium / source evidence | [Static imports and icon manifest generation](../src/server.mjs#L11), [computer-use release metadata](../src/main.mjs#L178), [page assembly/assets](../src/server.mjs#L339), and [CSS imports](../src/style.css#L1) add startup work. Profile import time and the waterfall; defer optional services and consider caching packaged **static** asset bytes or bundling the critical path. Keep dynamic/tokenized HTML and authenticated responses out of a public cache. | Compare request/module counts and first useful frame, especially in the side tab. Check development reload, packaged assets, error/fallback behavior and token scope. |
| Medium / source evidence | [Setup runtime](../src/main.mjs#L116) starts/stops a Copilot client per setup check; [home focus](../src/home.mjs#L75) can trigger rechecks. Single-flight overlapping reads and cache a successful inspection briefly, explicitly invalidated after sign-in/install. [Project list](../src/projects.mjs#L20) probes every remembered checkout with a synchronous existence call; use bounded async checks if many or slow paths produce stalls. | Measure warm focus, many projects, missing/remote drives and first setup control readiness. Keep sign-in outcome and missing-path reporting fresh; don't persist stale credentials/state. |
| Lower / source evidence | [Update discovery](../src/desktop-update-notifications.mjs#L26) already runs off the awaited startup path, but scans every release page. Consider conditional requests or a lightweight, platform-specific manifest if catalogs grow. [Side-tab recovery](../src/side-tab.mjs#L11) fetches and parses full HTML during reconnect; a small version/health response or backoff could avoid that work. | Measure transfer, request count and recovery time with slow/offline updates and a restarted loopback host. Preserve highest compatible release semantics and authenticated/token rotation behavior. |
| Medium for affected users / source evidence | [Computer-use install verification](../src/computer-use-release.mjs#L169) inspects archives, rechecks extracted files and performs signature probes; [settings acquisition](../src/settings.mjs#L147) polls progress. Profile peak memory, signature process count and repeated inspections; stream/batch work where equivalent or push progress. Do not cache away verification or change consent. | Test nominal/max-sized signed fixture, cancellation, tampering and repeated status. Measure elapsed phases and peak RSS; keep fail-closed behavior and cleanup. |
| Medium for affected users / source evidence | [Dictation](../src/nemotron-dictation.mjs#L55) caches model startup but can create concurrent local audio sessions; measure contention and consider a per-model queue or limit. [Browser tools](../src/agent-browser.mjs#L101) gate origin and serialize per-session actions; profile large DOM/screenshot costs and bound output or time where needed. | Compare cold, warm and two concurrent recordings, stalled browser pages and large permitted DOMs, measuring memory, cancellation and useful output. Keep permissions, origin and privacy rules. |

### Language analysis and development throughput

| Priority / evidence | Opportunity | How to verify and what to preserve |
| --- | --- | --- |
| Medium / source evidence | [Language discovery](../src/language-discovery.mjs#L101) walks the project; [TypeScript analysis](../src/typescript-diagnostics.mjs#L183) creates a service for each analysis. Reuse a scope/project graph or language service only if warm-cost measurement justifies it, with versioned snapshots and bounded lifetime. Consider a worker if CPU profiling shows the main process blocked. | Cold/warm diagnostics, navigation and references on small/large configured, inferred and mixed projects. Verify saved source/config/reference changes and omitted/truncated result semantics. |
| Medium / source evidence | [.NET helper](../src/roslyn-diagnostics.mjs#L110) already caches compiled helper bytes. Separate SDK discovery, helper cache validation, process materialization/startup, workspace loading and analysis. Cache only safe toolchain facts first; consider a pinned worker only if repeated handshakes dominate. | Measure cold/warm SDK checks and repeated navigation on representative solutions. Preserve checksum/toolchain isolation, cancellation, saved assets, and separate restore/build approval promised by the [ADR](adr/0001-editor-independent-language-analysis.md). |
| Lower / source evidence | [Renderer suite](../scripts/renderer-suite.mjs) launches one Electron process per journey; [CI verification](../.github/workflows/verify.yml) runs the full Windows renderer job and OS-specific Node tests. Time journeys first, then consider sharding slow jobs or fixture setup reuse that doesn't leak browser state. [Packaging](../electron-builder.cjs) ships unbundled files; measure package bytes/count and startup before evaluating bundling or selective ASAR. | Track critical-path CI time, compute cost, flakes and reproducibility on both OSes. Keep the current isolation if reuse trades time for nondeterminism, and leave SDK/native assets unpacked where required. |

## Guardrails and references

Analyze a local Chromium DevTools export without sharing the trace:

```sh
node scripts/analyze-renderer-trace.mjs path-to-capture.json.gz
```

Use the original, one-event-per-line DevTools export (`.json` or `.json.gz`).
The command prints numeric aggregates per renderer main thread, not raw
event payloads. Layout and restyle totals count overlapping intervals once;
task and callback durations can include that same work and are not additive.
For each frame and interaction ID, the report takes the largest recorded
input-to-presentation duration and the longest single event-processing span
independently. These are not a breakdown that sums to the presentation time.

- Measure a visible, foreground renderer for frame delivery; record p50/p95
  interaction timings, longest gaps, style/layout/paint, idle CPU normalized
  to one core, and heap/RSS after repeated open-close cycles. Separate renderer,
  main, GPU-process CPU and Git child time where possible. Use identical input,
  viewport, refresh rate and motion settings. Profile locally; traces may
  include project paths or content.
- Use [Electron's performance checklist](https://www.electronjs.org/docs/latest/tutorial/performance)
  for startup/main/renderer attribution and
  [Chrome's animation guidance](https://web.dev/articles/animations-guide)
  for transform/opacity experiments; these are techniques, not evidence that
  a particular Workbench animation is composited.
- [Node's file watching caveats](https://nodejs.org/api/fs.html#fswatchfilename-options-listener)
  matter if a filesystem watcher becomes an invalidation hint. Git's
  [porcelain status](https://git-scm.com/docs/git-status) is a useful candidate
  for consolidating status reads, and [batch object reads](https://git-scm.com/docs/git-cat-file)
  are worth considering only after traces confirm repeated immutable object
  queries. Neither is a substitute for repository freshness checks.
- Workbench's [side-tab monitor](../src/side-tab.mjs) runs on the loopback
  page; do not assume Workbench owns a VS Code extension webview or its
  retention policy. The [VS Code webview lifecycle](https://code.visualstudio.com/api/extension-guides/webview)
  is relevant only where that host owns the page.
- Safeguards are not free work to delete: preserve Git freshness/leases,
  authentication and consent, external edit detection, reconnect order,
  and reduced motion. Capture independent traces before changing shared
  behavior.

## Baseline test observations

- `npm test` printed one failure in the
  [2 MiB Git diff limit test](../test/repository-control.test.mjs#L1615):
  Windows reported `EBUSY` in the fixture removal hook, including when
  rerun alone. Both runs were stopped after they failed to exit. There was
  no diff-limit assertion failure in the output. The fixture
  [registers directory removal before closing the HTTP server](../test/repository-control.test.mjs#L13);
  close the server first and make cleanup bounded and independently
  observable before relying on this test for regression gates. The owner
  of the directory lock was not established.
- `npm run test:renderer` failed the
  [chat graph resize assertion](../scripts/renderer-check.mjs#L4304)
  twice, including in the targeted rerun.
  Other journeys through the 10,000-commit Git graph proof passed, as
  did desktop Git panel lifecycle and Files/preview. The suite stopped
  producing results during the remaining Git panel journeys and was
  terminated. The targeted `npm run test:renderer -- chat git-history`
  run verified real Git History in both desktop and side-tab runtimes.
  The chat fixture reported **13–15 ms** of replay for **54 synthetic
  events** before its assertion failed; that is not a long-chat result.

## Scope and gaps

Reviewed production entry points and performance-sensitive paths across
renderer/HTML/CSS, workflows/storage, HTTP, Git, agent/session/media,
language adapters, Electron, side tab, integrations, tests and packaging.
Vendor code was treated as a dependency, not reviewed line by line. No
application code or configuration changed. No live Copilot turns, model
downloads or real project mutations were needed. No packaged/macOS/Linux
benchmarks, genuine permission/complete frame traces, or long-running soak
were performed; those are explicitly proposed follow-ups, not findings.
