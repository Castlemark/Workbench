# Workbench runtime CPU audit

This is a source audit, not a CPU profile. The rankings reflect how often work
runs and what it scales with. No renderer tests or load benchmarks were run.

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

## What to measure or change first

1. Compare one visible dashboard, a hidden dashboard, and Workbench closed,
   with tests stopped and no active agents. Use the same repository and repeat
   with a large tracker. Measure CPU time by process (Electron renderer, main
   process, Git children, Copilot), request count, and time spent in the tracker
   scan and snapshot render. This separates recurring app work from renderer
   tests or an active agent.
2. If polling is the main cost, first avoid sending and rendering unchanged
   snapshots, and reuse unchanged tracker parses. An unchanged dashboard
   revision alone is insufficient: tickets and the checked-out branch can
   change outside Workbench. Keep manual refresh and timely ticket updates
   during implementation.
3. If profiles point to active chat instead, coalesce Markdown delta renders
   to at most one per frame and verify that the final reply and scroll behavior
   stay the same. Treat timestamp scans and session activity polling as
   separate optimizations if they show up in the idle profile.
