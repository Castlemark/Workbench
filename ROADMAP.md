# Workbench roadmap

## Select Copilot Fusion effort

Let users choose among the Copilot Fusion Standard, High, and Max routing
tiers offered to their account. Workbench currently selects the first
available tier and disables the effort picker for Fusion.

Treat Fusion tiers separately from individual models' reasoning effort.
Preserve the selection when starting, switching, and resuming sessions,
and verify unavailable tiers and existing model settings in both desktop
and side-tab runtimes.

## Virtualize long chat transcripts

Keep only the visible rows and a buffer above and below them mounted. Unmount
rows as they move far offscreen and restore them as the reader scrolls back,
without jumping the scroll position or losing expanded summaries.

[History pagination](architecture.md#chat) already fetches older pages ahead of
the reader, but keeps fetched rows mounted. Virtualization would limit renderer
work and DOM memory as the transcript grows. It would not change how much
history the server retains or how much the Copilot SDK reads on resume.

As a smaller first step, evaluate skipping layout for offscreen rows while
keeping them mounted. In a redacted desktop replay with about 1,470 summaries,
a CSS containment trial reduced summary unfold layout from roughly 100-170 ms
to 14-21 ms. Verify scroll anchoring, keyboard focus, and history paging before
shipping it.

## Split dashboard state into multiple files

Separate the dashboard's `state.json` into smaller files organized by concern.

## Refactor attachment previews

Refactor attachment previews in both the chat transcript and the chat
composer. Let users open a preview without leaving chat.

## Add quick messages to the chat composer

Offer shortcuts for commonly used messages. Selecting one inserts it into
the composer for editing or sending without submitting it automatically.

## Manage queued chat messages during an active turn

While the agent is working, let users edit, remove, or send a queued message
immediately to steer the active turn, like in VS Code. If the user does
nothing, keep the current behavior: wait until the active turn ends before
sending the message.

## Render Markdown in the chat composer

Add Markdown rendering to the chat composer and verify whether Mermaid
diagrams render correctly in the chat transcript.

## Check for dependency updates

Let Workbench check for newer versions of its dependencies, including the
Copilot SDK and Matt Pocock skills, and report available updates.

## Migrate the language adapter to TypeScript 7+

Replace the JavaScript language-service API integration with a supported
TypeScript 7+ integration. Preserve saved-file diagnostics, definitions,
references, symbol inspection, file symbols, and result pagination in both
desktop and side-tab runtimes.

Verify the adapter against real JavaScript and TypeScript projects before
removing the Dependabot hold on TypeScript 7 and later.

## Add MCP servers from Workbench

Let users add MCP servers from the Workbench UI without editing Copilot CLI
configuration by hand. Save them through the Copilot CLI configuration that
Workbench already uses, and show their connection status and available tools
in **Session Info → MCP integrations**.

## Add a session control side panel

Let users browse, manage, and delete older sessions from a side panel.

## Notify users about work updates

Use native OS notifications and an app icon status indicator to show when
agent work finishes or needs attention, even when Workbench is not in focus.

## Add overnight mode

Let users edit per-project instructions describing how the agent should work
while they sleep. When overnight mode is active, make those instructions
available to the agent and enable Autopilot mode.

## Add a bugfixing workflow

Add a guided workflow for reproducing a reported bug, diagnosing its cause,
and verifying the fix with a regression test where practical.

## Suggest a branch name when starting a workflow

When a workflow asks for a branch name, suggest a valid name based on the
work item title. Let users edit it before confirming.

## Offer an optional retrospective before workflow completion

Let users run the retro skill as a final step before completing a workflow.
Users can skip the retrospective and complete the workflow as usual.

## Offer to commit unrelated changes before workflow delivery

When unrelated changes would block workflow completion, ask whether the user
wants to commit them and proceed with the selected merge or pull request,
instead of immediately failing. Let the user review the changes and explicitly
confirm the commit; preserve them and stop delivery if they decline or the
commit fails.

## Custom workflows

Let users define workflows alongside the built-in ones: choose the steps,
assign a skill to each step, and define transitions, including branches and
loops.

As a first step, move Workbench-generated skill requests and completion
summary prompts into editable templates. Keep dynamic values such as the
workflow branch, work item context, and prior outcomes available to the
templates. This lets users change what Workbench asks the agent to do without
editing JavaScript or changing which steps run.

Keep tracker conventions and delivery rules unchanged in the first version.
Making those configurable would be a separate decision because they affect
how Workbench tracks progress and delivers completed work.

## Verify prepared Git action plans with action-specific evidence

**Survey recommendation:** Worth exploring. **Dependencies:** Local Git
fixtures can stand in for remote repositories.

**Files:** `src\repository-control.mjs:602-843`, `src\repository-remotes.mjs`,
`src\repository-push.mjs`, and `test\repository-control.test.mjs:285,498,561`.

**Shipped:** Repository control owns terminal record updates and lease
cleanup, and uses the same planner for preparation and revalidation.

Remote fetch and branch push now compare action-specific freshness evidence.
Other families retain whole-plan comparison until their evidence is covered.
Preserve distinct outcomes and reconciliation rules.

**Deletion test:** Removing the action runners would push real Git behavior
into dispatch. Removing repeated settlement plumbing makes dispatch simpler
without moving that behavior. This improves lease locality and gives each
caller leverage from consistent operation record behavior.

**Verification and limits:** Test through repository control using existing
local Git fixtures. Retain linked-worktree lease coverage, push partial
success, stale remote configuration, and branch conflict recovery. Do not
add another Git adapter, redesign action planning, or change freshness,
confirmation, or archive policy.

## Route Improve architecture findings through the roadmap

After presenting the architecture report, ask the user which findings, if
any, to add to the project's roadmap. Record only the selected findings and
create `ROADMAP.md` if the project does not already have a roadmap.

Keep Improve architecture focused on surveying and shaping the design.
Defer implementation of the findings to separate feature workflows started
from the roadmap.

## Make unchanged Dashboard refreshes actually no-op

**Survey recommendation:** Strong · source evidence.

**Files:** [Work queue rendering](src/client.mjs#L692),
[active view retention](src/client.mjs#L798),
[snapshot application](src/client.mjs#L1131),
[background polling](src/client.mjs#L1195), and
[Dashboard refresh module](src/dashboard-refresh.mjs#L1).

**Before — writes survive row reuse:** 3 s poll → Apply snapshot → Queue and active view.

**After — only changed work reaches views:** Dashboard refresh module:
Freshness · changed work · publish.

**Problem.** The Work queue already retains rows; the active view already
retains graph/context. But accepted polls still update Chat tickets and walk
the Dashboard, and the active view serializes comparison keys. Extending
keyed-node reuse alone will not remove the unchanged work.

**Solution.** Deepen the existing refresh module around meaningful changes.
Start with no-op publication and independent changed regions; measure
acquisition separately before adding any shared tracker projection cache.
Do not treat the saved revision as a version of external tracker files or
Git refs.

**Depth test.** Delete the region-specific no-op rules once the refresh
module owns them; the same checks should not reappear at the callers.
Locality: one stale-update owner. Leverage: manual/background callers use
the same acceptance rules, not the same UX.

**Verify.** Count renders, DOM mutations and responses across repeats and
external edits, branch changes, setup and draft protection; check both
desktop and side tab. Keep manual feedback and faster session-activity
updates distinct.

## Retain Git Files branches, not just their expanded state

**Survey recommendation:** Strong · source evidence, measure scale.

**Files:** [Git Files tree](src/git-files.mjs#L18),
[paging](src/git-files.mjs#L106), [focus recovery](src/git-files.mjs#L128),
[listing refresh](src/git-files.mjs#L137),
[Git Changes](src/git-changes.mjs#L70), and
[Git History graph](src/git-history-graph.mjs#L268).

**Before — discard and recover:** Changed version → Replace tree → Recover focus.

**After — preserve identities:** Git Files tree module:
Paths · disclosure · pages · focus.

**Problem.** A new listing rebuilds the tree and recovers focus by scanning
the replacement nodes. Paging also rebuilds siblings. Git Changes and the
Work queue already keep stable rows.

**Solution.** Transfer stable-key reconciliation to Git Files, within the
existing checkout seam. Keep hierarchical directory/page state here. Share
a keyed operation only if two implementations need the same ordering and
removal semantics; do not share a virtual row renderer with History.

**Depth test.** Focus should stay on the same node when its path and role
survive; remove the compensating focus scan for retained nodes. Locality:
intentional focus transfer remains with deletion, pagination and checkout
changes.

**Verify.** Synthetic 1k/10k paths, one changed file vs bulk rename, paged
subtrees, node identity, preview selection and keyboard focus. Separate
acquisition time from rendering time.

## Coalesce pointer-driven Git column resizing at its existing seam

**Survey recommendation:** Strong · source evidence.

**Files:** [Git panel layout](src/git-panel-layout.mjs#L106),
[shared resize binder](src/git-panel-layout.mjs#L188),
[Git History graph](src/git-history-graph.mjs#L180), and
[desktop scrollbar](src/desktop-scrollbar.mjs#L60).

**Before — each pointer move:** Moves × N → Measure + write × N.

**After — latest input each frame:** Column resize module:
Pointer capture · frame work · final flush.

**Problem.** One shared binder drives the panel and History, but calls
resize on every captured pointer move; the panel immediately reads all
active column widths and writes the result. Native scrollbar hover already
coalesces pointer samples.

**Solution.** Deepen the existing resize binder, not a global scheduler.
Centralize frame and capture settlement; let the two callers keep their
different min-width, delta and persistence rules.

**Depth test.** Both callers gain batching without learning how to cancel
or flush frames. Locality: release, cancel and disabled-layout handling
tested at one interface.

**Verify.** At most one read/write batch per frame while moving; last valid
position applied on normal release; clamp/reverse, lost capture and layout
changes; keyboard arrow and Home/End behavior unchanged.

## Avoid repeating language discovery in one analysis request

**Survey recommendation:** Strong · narrow scope, source evidence.

**Files:** [Language tool](src/language-tool.mjs#L129-L142),
[language discovery](src/language-discovery.mjs#L97-L122), and
[ADR 0001](docs/adr/0001-editor-independent-language-analysis.md).

**Before — one request, repeated walks:** Detect languages → Discover .NET scope again.

**After — reuse only adequate results:** Language discovery module:
Request-scoped · explicit completeness.

**Problem.** Project-wide .NET analysis can do an initial language discovery
followed by a second recursive walk. The fast languages-only result does
not necessarily contain the complete Analysis scope.

**Solution.** Reuse complete discovery where already obtained, or arrange
one full walk when .NET is known and needed; keep the fast mixed-language
check where it can end the request. No cross-request cache until
invalidation and payoff are demonstrated.

**Depth test.** Callers should not have to infer whether the earlier walk
was complete. The two language adapters keep discovery and analysis
semantics promised by ADR 0001; saved source and omissions remain explicit.

**Verify.** Count walks for mixed/single/explicit language requests;
compare project candidates, Analysis scope, partial results and
authorization behavior.
