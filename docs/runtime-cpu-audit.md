# Workbench runtime CPU audit

This audit combines a source review with a controlled Windows idle baseline.
The source findings below describe how often work runs and what it scales
with; only the idle dashboard has been measured.

## Ready dashboard: composited animation

The ready card now fades a fixed-width halo behind its static shadow and
rotates the pickaxe handle and head as one HTML layer over the static rock.
Both loops keep their 2.4-second duration and easing. The halo fades instead
of changing width; other card states retain their existing motion. The two
loops still pause offscreen and follow Workbench and OS reduced-motion settings.

On Windows, a visible Electron dashboard fixture compared the original
styles, the new styles, and the original styles restored, with both
loops running throughout. CPU samples were 12 seconds; each trace was
3.5 seconds. Percentages are relative to one logical core.

| Variant | Electron CPU | Paint / layout events | Draw events | p95 / longest draw gap |
| --- | ---: | ---: | ---: | ---: |
| Original | 43.4% | 836 / 418 | 418 | 8.5 / 9.3 ms |
| Composited halo and tool | 18.8% | 0 / 0 | 418 | 8.8 / 9.4 ms |
| Original restored | 43.4% | 836 / 418 | 418 | 8.7 / 9.6 ms |

In the preceding four-variant run, the halo alone removed the observed
paint events, but layout events continued at frame cadence until the
tool also moved to an HTML layer. These results are for the fixture on
this machine, not a threshold or a claim that other dashboard states are
paint-free.

## Measured idle baseline

The probe ran the actual dashboard renderer, local server, and store in an
isolated Electron window, without agents or renderer tests. The checkout
had one tracker workflow and nine tickets. A separate synthetic Git repo
had 40 workflows and 800 tickets. CPU percentages are cumulative CPU time
across the probe's Electron processes divided by elapsed time: 100% is one
logical core, not the entire machine. The GPU-process numbers are CPU time,
not GPU utilization. Git subprocess CPU and the existing Workbench instance
were not counted.

| 21-second sample | State requests | Median request | Main CPU time | Renderer CPU time | GPU-process CPU time | Total, one core |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Checkout, visible | 7 | 43.9 ms | 73 ms | 1,583 ms | 5,039 ms | 31.9% |
| Checkout, hidden | 0 | - | 28 ms | 17 ms | 8 ms | 0.25% |
| Synthetic tracker, visible | 7 | 84.3 ms | 935 ms | 1,910 ms | 6,085 ms | 42.6% |
| Synthetic tracker, hidden | 0 | - | 8 ms | 20 ms | 8 ms | 0.17% |

In the same visible checkout window, temporarily pausing CSS animations
reduced Electron CPU from **29.6% to 0.85%** of one core. Removing the
override brought it back to **29.2%**. Each 21-second sample completed seven
dashboard requests with median latency between 42 and 44 ms. Thus polling
continued while most idle CPU work disappeared. No selected delivered
session was present, so the 1.5-second activity poll was not exercised.

The ready dashboard had two continuous animations: the next-step shadow
pulse and the ready pickaxe. In a separate set of 12-second samples, pausing
just the pulse reduced CPU from 27.6% to 19.0%; pausing just the pickaxe
left it at 27.6%. Restoring both returned it to 28.3%. Neither single pause
reproduced the near-idle result from pausing both.
[Animation rules](../src/activity.css#L47),
[shadow keyframes](../src/activity.css#L89).

This isolates the idle load in the tested window. It does not show what
caused a past fan spike or quantify active chat and test runs.

### Optimizing the existing animation without changing the motion

- **Hardware acceleration was active.** The initial Electron status looked
  like a software fallback, but after `gpu-info-update` it reported both GPU
  compositing and rasterization enabled. The adapter was NVIDIA via
  ANGLE/D3D11. The early reading does not explain the sampled CPU load.
  [Electron GPU status API](https://www.electronjs.org/docs/latest/api/app#appgetgpufeaturestatus).
- **The card still repaints while it pulses.** A 3.3-second Chromium trace
  recorded 790 paint events and 790 raster tasks, with paint events attributed
  to the session card and the document. The pulse animates `box-shadow`,
  which requires painting; a composited transform or opacity update can
  reuse already-painted pixels. The trace counts describe repeated work,
  not how much of the process CPU each operation explains.
  [Pulse keyframes](../src/activity.css#L89),
  [Chromium animation guidance](https://web.dev/articles/animations-guide#avoid-properties-that-trigger-layout-or-paint).
- **Layer hints alone did not remove the load.** In one sequence of
  12-second samples with both original animations still looping, the
  baseline was 27.6% of one logical core. Adding `will-change: transform`
  to the SVG tool was 29.3%; hinting both the tool and the card was 25.8%;
  removing both hints was 27.9%. Each sample had four state requests.
  These short samples do not establish a worthwhile improvement.

### Shared shadow optimization trial

The trial kept the original keyframes, easing, and loop durations for
both `up-next-pulse` and `candidate-glow`. It compared an independent
shadow layer and a layer hint on the original element, using the real
dashboard renderer in ready and choosing states. Each 12-second sample
had four state requests.

| State and variant | Original CPU | Variant CPU | Restored CPU |
| --- | ---: | ---: | ---: |
| Ready, independent shadow layer | 27.4% | 25.6% | 31.0% |
| Choosing, independent shadow layer | 45.7% | 42.9% | 46.1% |
| Ready, hint on original element | 28.1% | 27.5% | 29.2% |
| Choosing, hint on original element | 43.2% | 43.4% | 45.8% |

Neither variant produced pixel-identical captures at the four sampled
animation phases. The separate layer changed up to 170 pixels in the ready
capture and 1,188 in the choosing capture (about 1.03 million pixels each).
It also continued to animate `box-shadow`, so it did not remove the need
to repaint. The short CPU samples do not justify trading away visual
equivalence. Neither variant was applied to the application.

### Offscreen animation and transcript changes

The workflow graph now pauses loops outside the visible scroll area and
resumes them from the same phase. In a separate probe, the ready card
stayed at the same offscreen position for all three 15-second samples.
Electron used **0.43%** of one logical core with the pause enabled, **8.02%**
with both animations forced to run, and **0.49%** after restoring the pause.
Each sample completed five state polls. This measures offscreen motion
only; the visible animations were not changed.

Transcript resize updates now measure affected rows before starting their
animations. Scroll-follow reads the scroll metrics before writing and
skips the write when already at the bottom. The renderer journeys verify
pinned and unpinned behavior; the CPU effect was not measured separately.

### Repeatable renderer probe

Run the existing dashboard and chat renderer fixtures with motion profiling
enabled. In PowerShell:

```powershell
$env:WORKBENCH_MOTION_PROFILE = '1'
npm.cmd run test:renderer -- dashboard chat
Remove-Item Env:\WORKBENCH_MOTION_PROFILE
```

The `Motion profile` records include elapsed time and Electron process CPU
as percentages of one logical core. They cover visible and offscreen dashboard
idle, offscreen chat shimmer paused and forced to run, and a synthetic
reply stream. The streaming sample reports DOM mutations as a proxy for
message rendering, not Markdown parse time. Compare runs on the same
machine and window settings; these are not CI thresholds or production
session measurements.

In one run, pausing a single offscreen chat shimmer did not reduce total
Electron CPU measurably (2.3% paused versus 2.1% forced to run). The 120-chunk
streaming fixture took 1.87 seconds before render coalescing and 1.90 seconds
after. Average renderer CPU went from 71.4% to 3.7% of one logical core, and
message DOM mutations fell from 243 to 5. The fixture uses a hidden Electron
window, so its animation-frame cadence and savings are not representative of
a visible window. The chat tests also verify that the final reply renders
without waiting for a frame, scroll-follow is preserved, and closing chat
discards pending renders.

Live reasoning in the main transcript now uses the same frame queue.
Collapsed blocks render only the summary; opening a block renders the
latest body. The renderer test verifies these boundaries directly.
Reasoning CPU savings have not been measured separately.

## What runs while idle

| Priority | Path | Frequency and cost |
| --- | --- | --- |
| 1 | Dashboard state refresh | Every **3 seconds per visible dashboard**, including when nothing changed: read and validate dashboard JSON, enumerate `.scratch`, read each spec/map and numbered ticket, build the projection, and spawn `git branch --show-current`. The response also checks repository setup and loads the saved workflow selection. A request already in flight prevents overlapping refreshes in that renderer, but not across multiple visible views. Cost grows with tracker size. [Timer](../src/client.mjs#L844), [refresh guard](../src/dashboard-refresh.mjs#L9), [store](../src/store.mjs#L189), [tracker scan](../src/project-workflows.mjs#L61), [Git subprocess](../src/git.mjs#L8), [server response](../src/server.mjs#L274), [setup checks](../src/project-skill-setup.mjs#L38), [selection](../src/main.mjs#L270) |
| 2 | Dashboard and ticket graph rendering | Each accepted snapshot calls the renderer even if the revision and contents are unchanged. The queue walks all items and recalculates progress; catalog and active graph checks let them reuse DOM. When chat is open, its ticket graph also compares dependency structure and recomputes ticket statuses; nodes are reused when the structure is unchanged. [Apply](../src/client.mjs#L782), [queue](../src/client.mjs#L487), [active graph reuse](../src/client.mjs#L593), [chat refresh](../src/chat.mjs#L2157), [ticket graph](../src/graph.mjs#L402) |
| 3 | Selected session activity | Every **1.5 seconds** while visible and the selected work item has a delivered session, even if the session is idle. The server checks ownership by rereading dashboard state and queries activity; live lookup builds a projection of every live session before selecting one. The first uncached non-live lookup can read and walk saved history, but successful lookups are cached. The renderer repaints activity after each response. [Timer and guard](../src/client.mjs#L846), [endpoint](../src/server.mjs#L305), [ownership check](../src/store.mjs#L656), [activity lookup](../src/agent-hub.mjs#L1282) |
| 4 | Chat timestamps | Every **5 seconds** in a visible document, query all mounted chat timestamps, parse their dates, and recompute relative labels. Only changed labels are written, but the scan includes mounted transcript nodes even if their dialog is closed. Cost grows with the number of timestamps retained in the DOM. [Timestamp loop](../src/chat-transcript.mjs#L62), [chat teardown](../src/chat.mjs#L2790) |

The chat event-stream heartbeat is a short keep-alive write every 15 seconds
per open stream, not a tracker scan. The one-second subagent timer runs while
the working indicator has active subagents, not on a normal idle dashboard.
[Heartbeat](../src/server.mjs#L247), [subagent timer](../src/chat.mjs#L440).

## What can spike CPU during use

- **Streaming replies:** each assistant delta extends the accumulated message
  and renders its full Markdown again, replacing the markup and checking
  scroll position. Long replies with many small deltas repeat the most work.
  Transcript motion can add geometry reads and frame-by-frame scroll-follow
  while the transcript is pinned. [Delta handler](../src/chat-transcript.mjs#L729),
  [Markdown rendering](../src/chat-transcript.mjs#L319),
  [motion and scroll-follow](../src/chat-transcript.mjs#L119).
- **Opening or scrolling a long chat:** synchronous snapshot replay renders
  the events in a page; older history prefetch runs as the reader approaches the
  oldest loaded rows. The server scans history to find safe page boundaries.
  This is tied to opening or reading a chat, not a recurring idle scan.
  [Replay](../src/chat-session.mjs#L9), [prefetch](../src/chat.mjs#L1980),
  [page boundaries](../src/agent-hub.mjs#L992).
- **Language analysis:** the JavaScript/TypeScript adapter creates a language
  service when handling analysis requests. This can be expensive in large
  projects, but the adapter is invoked on demand, not by dashboard polling.
  [Tool handler](../src/language-tool.mjs#L39),
  [language service creation](../src/typescript-diagnostics.mjs#L176).

## What to change or measure next

1. Keep the existing shadow animations. Do not copy the tested layer
   changes to other animations. If profiling continues, isolate the moving
   pickaxe from the static SVG artwork and check for a measurable benefit
   without changing the appearance, timing, or looping.
2. Measure tracker scanning and Git separately if large repositories still
   show meaningful idle load after the motion change. Avoiding unchanged
   snapshots and reusing unchanged tracker parses are candidates. A dashboard
   revision alone is insufficient: tickets and the checked-out branch can
   change outside Workbench.
3. Measure the streaming improvement in a visible window, separately from
   long chat opening. The existing streaming probe is useful as a controlled
   comparison, not a foreground CPU estimate.
