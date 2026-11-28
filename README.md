# ![Workbench](assets/workbench-logo.svg)

**A desktop dashboard for running engineering workflows with GitHub Copilot.**

Turn a feature, optimization, simplification, or architecture task into a clickable
workflow. Each step opens a Copilot chat in your local repository, and you decide
when the work is ready to move on.

[Quick start](#quick-start) · [VS Code side tab](#run-in-a-vs-code-side-tab) ·
[Editor bridge](#pair-a-vs-code-window) · [Workflows](#workflows) ·
[Development](#development) · [MIT License](LICENSE)

## What you can do

- **Run guided workflows** based on Matt Pocock / AI Hero skills, from shaping the
  work through implementation and review.
- **Pick up existing work** from specs and numbered tickets. Track progress,
  record decisions, and copy a handoff prompt when someone else takes over.
- **Work with Copilot in context** using in-app chat, attachments, permission
  controls, and diff previews. Bring your configured MCP servers to the session.
- **Use VS Code alongside Workbench.** Run the dashboard in the integrated browser
  or pair the optional editor bridge for diagnostics, references, and read-only diffs.

## Quick start

| Requirement | Details |
| --- | --- |
| OS | macOS or Windows (x64 or ARM64) |
| Tools | Node.js 22.12 or newer and Git on `PATH` |
| Account | GitHub account with Copilot access; Workbench uses your Copilot CLI sign-in |

From the Workbench source directory:

```sh
npm ci
npm start
```

1. On the home screen, sign in to GitHub and install or repair the Matt Pocock
   skills if prompted.
2. Select **Choose repository** to open a local Git checkout.
3. Pick a workflow card and open its highlighted step to start a chat.

> **Windows:** Use `npm.cmd` if PowerShell blocks the `npm.ps1` shim.

### Run in a VS Code side tab

Run `npm start -- --side-tab` and open the printed
localhost URL in the integrated browser. This runs the regular Workbench with
your usual profile, without opening a desktop window. Workbench exits a few
seconds after the last side tab closes. Refreshing or switching projects
keeps it running. You can also stop it with Ctrl+C; repeat the launch command
to open a new side tab after Workbench exits.

In the VS Code **Agents** window for the Workbench source folder, choose
**Restart Workbench side tab** from the top-bar Run menu. Pin the task there
to run it directly with Play. It gracefully closes a running Workbench and
starts a fresh one at `http://127.0.0.1:47631/`. The first time, select the URL
printed in the task terminal to open it in the integrated browser; the Agents
task runner does not open a new browser tab itself. Leave that tab open and it
will reconnect on subsequent task runs. If an instance from an older build is
running, close it (or close its side tabs) before the first task run.
On Windows, the task uses the Node runtime bundled with Electron, so it
works even when `node` is not on the Agents terminal's `PATH`.

### First-run troubleshooting

Sign-in opens your browser through Copilot CLI. If the CLI is missing, Workbench
offers a download link. Workbench rechecks setup after each action and whenever
the home screen regains focus. Refreshing during sign-in cancels the pending
approval; returning to the Workbench window leaves it in progress.

The dashboard opens at the same local address after you choose a repository.
A spinner shows while Workbench waits for the folder picker or opens a project.
From a project dashboard, choose **Home screen** in the header project picker
to return without removing the project from your list.
If opening a repository fails, you can retry or choose another one. Hover over
or tab to the warning below the button to see the error details, including
the error code when available.

## Projects

The **Project** selector in the header lists every repository you have added. Pick
one to switch to it, or use **Add project…** (⌘O on macOS, Ctrl+O on Windows)
to add a git repository. Remove a project with ×; its files are not touched,
and the current project cannot be removed. The list and the last opened project are
saved in the Electron user-data folder (`prefs.json`). The app reopens the last
project if it still exists; otherwise it shows the home screen with the missing
path and any other remembered projects, so you can choose what to open.
Switching while an agent is busy asks for confirmation, because live sessions are
released (their chat history is kept). **File › Reveal Project** opens the current
checkout.

The workflow and chat dropdowns use Workbench-styled menus with keyboard navigation.

### Optional Jira links

To turn issue keys such as `ABC-123` into links in work item notes and outcomes,
set the Jira base URL from the root of that project's Git repository:

```sh
git config --local workbench.jiraUrl https://jira.example.com
```

Use the base URL, including any deployment path, but omit `/browse/`, credentials,
query strings, and fragments. Reopen the project to apply the change. The setting
stays in local Git config; Workbench does not copy it to the dashboard artifact
or contact Jira to look up tickets. Without it, issue keys stay plain text.
To turn links off, run `git config --local --unset workbench.jiraUrl` and reopen
the project.

### Testing grounds

`workbench-testing-grounds` is an optional, separate fixture repository for
trying the app without touching a real project. It contains eleven `TEST NN` workflows
covering every workflow type and stage (fresh, mid-spec, tickets in progress,
review, fix loop, completed, closed, delivery uncertain). Its specs and tickets
contain `### Step: <id>` test scripts, and its `AGENTS.md` tells agents to output
exactly what each script asks for instead of running the real skill. Run
`npm run reset-fixtures` there to restore the fixtures after a test run.

## Agent chat

Clicking the highlighted step opens a modal chat. Use the Enter-key button with
the skill name to start the step; the same icon sends follow-up messages. The
first message is the step's skill request; an optional note is appended below it.
The chat supports:

- **Attachments**: file picker, paste, or drag & drop (up to 10 files, 10 MB
  each). Images are sent inline; other files are copied to the app's attachments
  folder and attached by path.
- **Agent screenshots and browsing**: ask the agent to open a local HTTP(S)
  page, then capture the viewport or a named element. The native approval
  prompt grants access to one origin in a separate, unsigned-in browser.
  The agent can also read, navigate, click, hover, drag, type, and handle
  JavaScript dialogs there. Close the browser to revoke access. For a desktop
  screenshot, use the native window chooser; only the selected window's image
  is sent to Copilot. On Windows, the agent can also inspect visible
  accessibility controls, invoke a supported control, set an editable
  value, or scroll. You select the window for every action and separately
  confirm changes to controls. This does not send global desktop input,
  run arbitrary browser scripts, or share existing browser tabs.
- **Agent profile**: the default agent or any custom agent the repository exposes.
- **Mode**: Interactive, Plan, or Autopilot.
- **Permissions**: Manual (approve each tool request in the chat), Assisted (the runtime's judge model reviews each request; the workbench approves the ones it judges safe and shows the rest as cards with the judge's reason), or Allow all.
- **Model and effort**: choose **Standard** (the model's default), **High**, or
  **Max**. High and Max are only offered when the selected model supports them.
  The effort picker shows the selected icon, or a circle with a slash when
  the model doesn't expose manual effort levels (for example, **Auto**).
- **Session Info**: click the context percentage beside Send to see reported
  credits, the context window and response buffer, and the token breakdown.
  The runtime counts messages and tool results together. Cost is marked
  partial or unavailable when the runtime doesn't report a complete total.
  When the agent is idle, **Compact Conversation** requests a summary to free
  up context.
- **MCP integrations**: in **Session Info → MCP integrations**, see the
  current session's servers, their connection status, and the tools offered
  to the agent. Use **Refresh MCP status** after a server finishes connecting.
  To add a server, configure it in Copilot CLI (user-level configuration is
  in `~/.copilot/mcp-config.json` by default), then start a new Workbench
  session. Workbench's bundled runtime discovers supported configuration;
  tool calls use the chat's permission mode. Workbench does not install
  MCP servers, provide an MCP sign-in screen, or import VS Code extensions.
- **VS Code**: pair a local VS Code window to let the agent read Problems
  diagnostics, find references at a file position, read the active file path and
  selection, or open a file at a line. Each file with captured changes in the
  chat diff preview also has **Open in VS Code**, which opens a read-only
  comparison of the captured hunks, not the current working tree.
- **Subagents**: a live widget lists delegated agents with status animations and
  elapsed time.

Permission requests and agent questions appear as cards in the chat. The chat
streams messages, tool activity, and the agent's current intent, and replays its
history after a reload. Picker choices are remembered between launches.
When Copilot links an ask-user tool call to a question, the question replaces
the tool row. Answered questions fold into one summary with the answer; opening
it shows the original prompt and response, with a one-line **Choices** preview
that expands into the full list.
On reopen, Workbench can also restore a selected choice from the saved ask-user
tool call and its result.
**Thinking** foldables show summaries supplied by the model for the main agent
and delegated agents. Workbench requests summaries when supported; older turns
or models that did not supply one have nothing to show.
Readable Thinking stored on assistant messages is also restored when replaying
history; opaque/encrypted reasoning is not displayed.
Consecutive tool and Thinking rows share a compact block with dividers, and
each row still opens independently. Completed file edits show filenames and,
when a diff is available, added and removed line counts. Open the row to see
the changes under each filename, or click the counts for a preview.
Multi-file summaries show counts beside each filename and a total on the right;
single-file summaries show only the total. Each file's counts preview just that
file's changes.
Expanded summary bodies share padding, borders, and backgrounds, with 10 px
above and below their content and a shared 260 px scroll cap. Expanded rows
inside groups use the same 8 px side insets as standalone rows. A chevron shows
whether a summary is open, including nested **Choices** and **Full plan**.
Disclosures open and close with a short slide unless reduced motion is enabled.
Summary icons
identify their type (Thinking, reading, searching, edits, commands, skills,
agents, questions, plans, and permissions). Permission summaries distinguish
file reads and edits, shell commands, URLs, MCP tools, and memory; failed
summaries retain a red X.
Plain tool and permission output and skill request previews wrap long lines;
diffs keep horizontal scrolling to preserve code alignment. A grouped row
without preview text shows its tool title.
Long summary titles truncate with an ellipsis instead of overflowing the row.
Hover over a tool preview to read its full text, including in grouped rows.

Each work item keeps the session ID of its latest step. When a previous session
exists, the start dialog reads **Continue your session from <step>, or** (hover
for details) followed by a **Start new session** button, which asks for
confirmation; the previous session is deleted only when you start the skill, and
you can switch back before starting.
Continuing shows the existing transcript before starting, with a divider after
each previous step. Choosing a new session clears this preview; switching back
to continuing restores it.
Keep early feature planning in one session through
ticket creation so the agent retains context. **View last chat** reopens the
latest session read-only, as does **View previous chat**. Only starting the selected
next step or reopening its active session enables chat interaction. Read-only chats
still show the transcript and session info, but do not allow messages, attachments,
settings changes, request responses, compaction, stopping, or step completion.
The dashboard never
commits, pushes, or opens PRs on its own; prompts require your approval for those.

The skills must be available to the Copilot CLI (for example through the
`mattpocock-skills` plugin). If a skill is unavailable, the agent is instructed to
report it rather than substitute another workflow. Verify `grill-with-docs`,
`to-spec`, `to-tickets`, `implement`, `implement-spec`, and
`improve-codebase-architecture` are available.

### Pair a VS Code window

Install [Workbench Editor Bridge](https://marketplace.visualstudio.com/items?itemName=castlemark.workbench-editor-bridge)
from the VS Code Marketplace, or run:

```sh
code --install-extension castlemark.workbench-editor-bridge
```

Open your project in a trusted local VS Code window and run **Workbench: Copy Pairing Code** from
the Command Palette and approve the folder. On the Workbench home screen,
select **Set up Workbench → Pair VS Code**, paste the code, then open the
same folder as a project. This step is optional. If the project is already
open, use **Session Info → VS Code → Pair VS Code** instead. Never paste
the code into the chat.
The agent can then use `control_vscode`. The bridge never returns an entire
file: the active-editor action returns its project-relative path and up to
4,000 characters of selected text. The diff action opens the hunk excerpts
shown in chat, including the truncation label when applicable.

Pairing stays in memory. Use **Disconnect** in Workbench or **Workbench:
Revoke Pairing** in VS Code to stop access. Closing the paired VS Code
window, changing its workspace folders, or changing Workbench projects
also disconnects it. Remote and untrusted VS Code workspaces are not supported.
The extension runs in your local VS Code installation with the profile,
settings, and enabled extensions of the paired window. Loading it in a new
window does not create an isolated VS Code profile.

## Dashboard

Pick a workflow card or press **+** to open the **New work item** popup. Enter a
title and context, and create the item; it is selected automatically. The **Pick
your path** section starts collapsed and can be expanded from its heading.

Step headers show live session activity or guidance for the next available steps.
**Agent working** animates the pickaxe striking the rock, with a small recoil and
sparks. The animation stops when the session leaves that state and stays static
when reduced motion is enabled.

### Discover existing project workflows

Opening the app, pressing **Refresh**, and the visible-page refresh loop scan
`.scratch/<effort>/spec.md` (or `map.md` when there is no spec) and numbered
`issues/NN-*.md` tickets. All work appears together under **Open workflows** and
**Completed & closed workflows**,
with the same charts, skill buttons, and confirmation controls regardless of
where it started. Tracker statuses and tickets are available under the work item's
context and outcomes. **Open workflows** starts expanded; its **+** button (or a
workflow card) opens the **New work item** popup, which closes once the item is
created or when dismissed with its close button. **Completed & closed workflows**
also starts expanded. Each list folds independently.

Completion requires the spec/map **and every ticket** to have `Status: done`.
Plain and bold status labels are supported in the document header. Missing
statuses or tickets leave completion unconfirmed. All tickets done with an open
spec is still open; a done spec with unfinished tickets is also open.

Discovered work defaults to the feature workflow. An optional header
`Workflow: feature`, `optimization`, `simplification`, or `architecture` selects
another graph; an unsupported value reports a scan error. Initial progress uses:

- Spec without tickets: slice the work.
- Any unfinished tickets: implement one ticket (following its dependencies).
- All tickets done but spec/map still open: code review.
- Spec/map and all tickets done: complete.
- Map without tickets: the workflow's first step; a map is not an approved spec.

Earlier nodes are labeled **From artifacts**, not recorded as confirmed skill
runs. No review acceptance or actual skill execution is inferred. Unchosen
alternative branches stay disabled. Before invocation, external tracker edits
update the initial chart automatically without writing dashboard state.

The first explicit skill invocation persists the inferred starting path and the
work item's stable source identity in the dashboard artifact. It then uses the
same durable, explicit confirmations as created work. Later tracker edits update
ticket details but never override an invoked step or a manually chosen path.
Existing created items whose context contains the exact source path are linked
instead of duplicated, retaining their own confirmed progress.

Discovery never edits tracker files or dispatches skills automatically.
Filesystem scan failures are reported visibly.
Only immediate tracker directories and regular Markdown files are scanned;
symbolic links are not followed.

### Ticket status and closing work

For open, completed, and closed items, one node expands into a
compact ticket panel showing linked titles and statuses on single-line rows, plus
done / won't-do counts. Long lists scroll independently; the skill button itself keeps
the same current-step gating. Unlinked items show **No linked tickets yet**.
Created tickets appear on **Slice the work** until implementation starts.
Invocation, recorded implementation history, or in-progress/done tracker tickets
move the panel to the selected `implement` or `implement-spec` node. Merely
unlocking an implementation node does not move it. Later steps retain the chosen
path, including artifact-inferred progress.
Ticket titles in the chart and context details open a read-only document in the same tab with
rendered Markdown. The **Write the spec** node also offers **Open spec**, even when
its skill button is disabled. Tickets and specs use the same read-only viewer
through the authenticated same-origin API. Relative Markdown links open other
tracked documents in the viewer. Raw HTML is escaped, unsafe link schemes are
rejected, and embedded resources remain blocked by the content security policy.
Request tokens are never put in ticket links.

All links use the same tab by default; modified clicks retain the browser's normal
new-tab behavior. Documents have a **Back** button that follows the actual document
chain back to the dashboard. The header logo and title jump straight to the
dashboard's existing history entry, without inserting another home page into the
back stack. Direct document links and reloads work too; Back falls back to the
dashboard when no earlier Workbench page is known. The dashboard stays mounted
while reading documents, retaining the selected workflow and unsaved form input.

Hovering any ticket, spec, or map link (or focusing it with the keyboard) opens a
floating read-only preview after a short delay, in both the dashboard and the
viewer. Move the pointer into the preview to scroll it; it closes when the pointer
leaves or on Escape. The fullscreen icon in the preview's top-right corner opens the previewed document in the same tab,
just like clicking its link. Previews close on navigation and are cached for 15 seconds.

### Context and outcomes

Every active item shows a summary under its title. For tracked work it has a
single combined workflow-and-ticket progress bar: each workflow stage has equal
weight, with implementation subdivided by ticket status. Completed tickets fill
only the implementation stage, not pending review. The stage names, current step,
ticket counts, next ready ticket(s), and spec or map status appear below.
Before a branch is chosen, the bar uses the shortest remaining route to acceptance;
it adjusts when another route is selected. Repeated ticket runs count once,
review/fix loops keep review pending, and closing does not complete unfinished stages.
**Copy handoff prompt** copies a resume
prompt for a new session or teammate: the current step and skill, tracker,
ready/waiting frontier, confirmed outcomes, notes, and safety instructions. If
clipboard access is blocked, the prompt is shown selected in a dialog.

**Work item context & outcomes** contains:

- **Notes & decisions**: editable Markdown notes saved to the work item.
  Discovered items are saved to the dashboard when first edited. Scanned
  `.scratch` document paths open the viewer (with hover preview), commit SHAs
  link to the repository's web commit page when available, and external
  references can be added as Markdown links. Notes can still be edited after
  closing.
- **Ticket frontier**: tickets grouped as in progress, ready, waiting, done, and
  won't do. Waiting tickets name their unfinished blockers, which are read from
  `**Blocked by:**` header lines. `needs-triage` and `needs-info` tickets also
  wait. `/implement` picks the first ready ticket.
- **Outcome timeline**: artifact-inferred steps and confirmed transitions with
  their timestamp, notes, and optional verification evidence.
- **Git activity**: loaded only when expanded. It shows the branch, up to eight
  recent commits and an uncommitted-change count. These cover the tracker folder
  plus `Assets/`, `Packages/`, `Submodules/`, `ProjectSettings/`, `Docs/`, and
  `.github/` paths mentioned in the spec, tickets, notes, or outcomes.
  Git runs read-only with literal pathspecs and a 5 second timeout.

The graph grows to its full height, leaving vertical scrolling to the dashboard.
It retains horizontal scrolling for wide workflows. Tighter column spacing reduces
chart width without changing the skill buttons or text sizes.

Markdown rendering uses the vendored, standalone browser ES module from
`markdown-it` 15.0.3 (MIT), with its license in `vendor/markdown-it.LICENSE`.
Source: `https://registry.npmjs.org/markdown-it/-/markdown-it-15.0.3.tgz`.
The package was verified against registry SHA-512 integrity
`+Az7Ojz3iRGu8KYMvJ6xVhvrxP3eE+vEtJX75Ow88XBpcQNV/0lGX5ZynIIBftREo4DC2jsveAMDaeltmm8QvQ==`.
No CDN or runtime installation is needed.

The viewer supports CommonMark syntax plus GFM-style tables, strikethrough,
URL/email autolinks, and task lists. Task markers `[ ]`, `[x]`, and `[X]` in
list items become disabled semantic checkboxes; viewing a document never edits it.
Nested, ordered, quoted, and loose task lists are supported. Literal markers in
paragraphs/code and malformed markers such as `[]` remain text, as specified by
[GFM task lists](https://github.github.com/gfm/#task-list-items-extension-).
Table alignment is rendered through stylesheet classes rather than inline styles
so it works under the viewer's content security policy.

The renderer tests cover the [CommonMark/GFM syntax categories](https://github.github.com/gfm/):
headings, thematic breaks, paragraphs, line breaks, code blocks/spans, block quotes,
lists, emphasis, escapes/entities, links/references, autolinks, images, tables,
strikethrough, and task lists. Raw HTML is intentionally escaped and image fetching
is intentionally blocked by CSP; tests preserve these restrictions rather than
claiming unrestricted GFM conformance. GitHub platform extras such as Mermaid,
math, and footnotes are not part of this supported syntax.

The red destructive **Close** toggle button beside the title, inside each list item
and in the active workflow heading, opens an in-app confirmation dialog. **Cancel**
has initial focus; Cancel or Escape dismisses it without writes. Only confirming
**Close workflow** submits the close request. Then the
local server automatically changes its spec/map and every numbered ticket,
including already-done tickets, to `Status: won't do`. It does not send an agent
prompt. Header labels, line endings, and document bodies are preserved; a missing
header status is added. An unlinked dashboard item closes without creating files.
Closing preserves graph history, disables skill execution, and moves the item to
**Completed & closed workflows**, labeled **Closed**, not successfully completed.
Closing is one-way in this UI. It disconnects the item's live agent session and
declines any pending permission request or question; the session history is kept.
Closed items show the button pressed and disabled.

File changes are preflighted and staged before replacement, with per-file atomic
renames. If a replacement or dashboard save fails, the server attempts to restore
the original tracker contents without overwriting subsequent external edits.
Any incomplete rollback is included in the error. A process crash during a
multi-file update can still require manual recovery; this is not a filesystem-wide
transaction. Refresh tracker files before retrying.

A failed close leaves an error badge beside the workflow name. Hover or focus it
to read the error; the page also reports the failure. Close errors are saved in
the dashboard artifact when storage is available and cleared by a successful
retry. Connection, busy-state, and storage failures also get an immediate local
badge even when the server cannot save one. Duplicate header statuses are
rejected rather than guessed. No files outside the linked tracker are accepted,
and symbolic links are refused when updating files.

## Workflows

| Workflow | Paths / skills |
| --- | --- |
| Create a feature | `grill-with-docs` → `to-spec` → `to-tickets` → implementation choice → `mattpocock-skills:code-review` |
| Optimize performance | `diagnosing-bugs` (baseline/profile only) → `grilling` (approach/target) → small change: `tdd` (optimize/measure), OR larger change: `to-spec` → `to-tickets` → implementation choice. Both merge into code review. |
| Simplify code | `codebase-design` (identify leverage) → `grilling` (scope) → small change: `tdd` (behavior-preserving refactor), OR larger change: `to-spec` → `to-tickets` → implementation choice. Both merge into code review. |
| Improve architecture | `improve-codebase-architecture` → `grill-with-docs` → `to-spec` → `to-tickets` → implementation choice → `mattpocock-skills:code-review` |

Every **implementation choice** branches to either:

- `implement`: exactly one unblocked ticket per invocation. Confirm **More tickets**
  to follow its self-loop, or attest **All tickets implemented** to proceed to review.
- `implement-spec`: orchestrate the entire ticket graph; no ticket self-loop.
  It merges into the same review node.

Every **code review** branches to **Accepted** (workflow complete), or **Findings to
fix** → `tdd` → **Re-review**. Review runs can repeat until accepted. These are
alternative paths, not parallel prerequisites: only the chosen path is unlocked.
The chart uses rounded, colored connectors with solid, rounded triangular
arrowheads to show each path, including merges and the ticket self-loop. Thicker
green arrows mark confirmed transitions, and the skill buttons are tinted to
match each workflow's accent. Scroll inside the chart to see all paths.

These are deliberately explicit review gates, even when implementation skills
perform an internal review. Optimization and simplification compose existing skills;
they are not names of new skills. Each request stops at its step boundary. It
requires separate user approval before commits, pushes, publishing, or PR creation.
`implement-spec` normally uses integration branches, worktrees, commits, and merges;
its prompt requires approval for those operations rather than bypassing that policy.

## Progress and persistence

Progress is stored in the repository artifact
`.github/workbench-dashboard/state.json` in the selected repository.
It is created on first open, is not ignored, and can be versioned. It is not private
storage: do not put credentials, personal information, or secrets in work-item
context. App preferences and chat attachments live in the Electron user-data folder.

Work items have UUID identities independent of panel IDs. Each stores its workflow,
context, current node, confirmed transition history, delivery status, and latest message ID.
Each step is finished inside its chat popup: while the step is in progress, a
finish bar under the conversation offers **Complete step**. Its **More** toggle
adds outcome notes, spec/ticket/test references, and optional verification
evidence: tests run, test run IDs or build links, and screenshots. Each
confirmed transition stores its own notes, evidence, and `confirmedAt` time.
Later skill prompts and the handoff prompt include them, so subsequent steps or
new sessions can recover the decisions. Early feature planning should stay in the
same session through ticket creation.

Only the current node is invokable; completed, artifact-inferred, future, and unchosen nodes are disabled.
Completed and artifact-inferred nodes are gray with checkmarks and distinct status labels.
An explicit loop can reopen a previously completed node for another invocation.
While a step's session is in progress, its node sits inside a larger session box
whose title summarizes the agent's latest activity (intent, tool, message, or
pending question). A pickaxe in the box's corner swings while the agent works.
Clicking the node reopens the chat.

Completing a single-successor step advances to its next step and closes the
popup. At a fork, completing the step closes the popup and highlights the
available next steps in the chart (marked **Choose**); clicking one takes that
path and opens its chat to start the skill. When review may finish the workflow,
the end node becomes a **Finish** button that asks for confirmation. No path is
chosen automatically at a fork, and a pending choice survives restarts. Delivery
does not prove a skill ran successfully. Check the chat and verify the result
before completing the step. Unavailable skills and failed work should not be
completed.

The version 2 state format records each confirmed `{stepId, nextStepId}` transition
in order, including repeated runs. Optional `confirmedAt`, `notes`, and `evidence`
(`tests`, `testRuns`, `screenshots`) fields are validated when present. Older
entries without them stay valid. Version 1 linear artifacts are validated and
migrated on open/write without discarding outcomes, current delivery status, or
completed work. Old optimization/simplification items retain their direct path;
old ticketed items retain the one-ticket implementation path. Migration does not
send skills or invent completion of newly added optional paths.

If delivery fails or the app stops during dispatch, progress is not advanced
and no automatic retry occurs. Check the chat first: a request might
already have been accepted. Use **Allow retry** only when safe, or confirm after
verifying successful completion. Interrupted `sending` steps require outcome notes.

Writes use an exclusive adjacent `state.json.lock` directory, revision checks, and
unique temporary files atomically renamed within the same directory. Opening the
app only reads an existing dashboard. Writers wait up to two seconds for another
writer's lock, then report a busy or stale-state error rather than overwriting work.
An interrupted process may leave a lock: ensure no app is writing, then remove
only that empty lock directory. Corrupt or unsupported state is reported without
being overwritten; repair it or restore a known-good version. Preserve the format
marker, version, item identities, and revision when editing the artifact manually.
Do not manually edit while the app is writing.

Rejected HTTP requests (missing token or foreign origin, invalid input, conflicts,
unknown documents) are answered to their caller only; the app log reports just
unexpected server failures. Inspect `state.json` directly rather than sending raw HTTP
requests, which need the page's request token.

## Development

```sh
npm test                       # store, server, and agent-hub tests (node --test)
node --check src/main.mjs
```

Tests use isolated temporary directories and fake Copilot clients; no project
files outside the test fixtures are changed, and no real agent requests are made.
The full suite requires permission to create
symbolic links; on Windows, use Developer Mode or an elevated test shell if
permitted. They cover all four flows, delivery failures,
explicit confirmation, stale/concurrent writes, invalid storage,
alternative/merged paths, repeatable ticket and review cycles, version 1
migration, tracker discovery and closing, the same-origin HTTP interface, and the
agent hub (catalog, settings, attachments, permissions, questions, subagent
events, and snapshots), and the project list (remembering, validation, switching,
and removal).

The app binds its HTTP server to `127.0.0.1` with a per-launch token. It uses
an ephemeral port by default and a fixed port for the Agents restart task.
Packaging for colleagues (for example with electron-builder and code signing)
is not set up yet.

See the [architecture](architecture.md) and [agent action coverage](vscode-agent-actions.md)
for implementation details.

### Release the VS Code extension

The [publish workflow](.github/workflows/publish-extension.yml) runs automatically
on pushes to `main` that change `vscode-extension/`. Changes outside that folder
alone do not trigger it. Bump the version in the
[extension manifest](vscode-extension/package.json) to release an update;
versions already on the Marketplace are skipped. The workflow can also be run
manually from `main`.

## License

Workbench is available under the [MIT License](LICENSE). The vendored Markdown
renderer retains its [own license notice](src/vendor/markdown-it.LICENSE).
