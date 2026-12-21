# Workbench user guide

New to Workbench? Start with the [quick start](README.md#quick-start).

- [Setup and troubleshooting](#setup)
- [Projects](#projects)
- [Agent chat](#agent-chat)
- [Dashboard](#dashboard)
- [Workflows](#workflows)
- [Progress and persistence](#progress-and-persistence)

## Setup

When a repository does not yet have `docs/agents/issue-tracker.md` and
`docs/agents/domain.md`, Workbench opens a setup chat that fills the dashboard's
work area and disables workflow creation. Send the **setup-matt-pocock-skills** request, answer
the agent's questions, and review its changes. Select **Finish setup** to verify
the files, delete the setup session, and unlock workflows. This configures
future skill runs; it does not import existing ticket-only directories.

The desktop app asks before quitting if a Copilot session is running or waiting for
approval. Choose **Keep Workbench open** to continue the run. Quitting keeps
the saved chat, but the current run may not resume.
The desktop header stays above the scrollable page. Drag its exposed empty
space to move the window, even while the chat popup is open.
The window controls are native; on Windows and Linux, press Alt to show the
application menu.
The desktop app starts at 120% zoom. Use **Settings** in the header or
**View** → **Zoom In** or **Zoom Out** to adjust it without changing VS Code.
The Settings panel also shows the Workbench version and dictation availability,
and lets you manage Copilot setup without leaving your project.
The **Desktop computer use** download and setup controls are in that same
Copilot setup section. After the Windows plugin is verified, use the separate
switch to enable it for your Copilot profile. Installing it does not turn it on.
The profile switch can affect other Copilot sessions and does not grant access
to any app. Turning it off closes affected Workbench chats and requests
cancellation, but does not confirm that the native helper has stopped.
In an idle workflow chat, use the switch beside the desktop icon to turn
desktop computer use on or off without losing the transcript. The selected
chat permission mode still applies to tool calls.
Workbench remembers this choice for new and reopened workflow chats, even after
restart. The Copilot profile switch and managed policy still control whether
the plugin is available. The saved choice does not apply to project setup or
automatically generated workflow turns.
When the plugin asks for access, Workbench shows the plugin's prompt and choices.
The plugin determines what access a response grants; Workbench cannot verify
that it is limited to the named window or to a single action. Decline if the
prompt does not describe the access you intend.

To ask an agent for JavaScript or TypeScript diagnostics, turn on
**JavaScript / TypeScript** under **Settings** → **Language analysis**. It is off
by default and works in both the desktop app and the VS Code side tab. Ask
in chat to check a saved file or the whole project; name JavaScript/TypeScript
for a project-wide check in a mixed-language repository. Analysis follows
the chat's permission mode and uses bundled tooling without downloads. It
honors project configuration and ignores unsaved edits. Without a project
configuration, inferred analysis uses best-effort compiler defaults and
excludes Git-ignored files from automatic source selection. A partial result can
omit files or projects even when it reports no diagnostics. Captured diff previews
do not depend on this setting.

If a JavaScript/TypeScript or .NET analysis result is truncated, the agent can
fetch more results in pages of 100 per list. It can also ask in the pending
requests panel for up to 500 per list on one page. Choosing **Keep standard
page** lets the agent continue with the normal limit. Start a new analysis if
saved files or project configuration change between pages.

In the VS Code **Agents** window for the Workbench source folder, choose
**Launch Workbench desktop** from the top-bar Run menu. This runs `npm start`
from source, so run `npm ci` in the Workbench folder first. The Agents Run menu
can open the integrated terminal even when the task is configured not to reveal
it. To launch without opening the terminal panel, open the Workbench folder in
the regular VS Code editor window, then choose **Tasks: Run Task** →
**Launch Workbench desktop** from the Command Palette. If Workbench is already
running in a side tab, the task shuts down that instance before opening the
desktop window. If an agent run is active, Workbench asks whether to switch;
choosing **Keep Workbench open** leaves that run and the side tab alone.

### Run in a VS Code side tab

Run `npm start -- --side-tab` and open the printed
localhost URL in the integrated browser. This runs the regular Workbench with
your usual profile, without opening a desktop window. After the last side tab
closes, Workbench waits five seconds for a reconnect before shutting down
without a confirmation dialog. Refreshing or switching projects keeps it running.
Close the browser editor with its tab's **×** (or **View: Close Editor** while
that editor is active). Hiding the side panel can leave the browser connected,
so it doesn't start the five-second timer. Closing the tab can interrupt active
work but does not send an explicit **Stop**.
You can also stop Workbench with Ctrl+C; repeat the launch command to open a new
side tab after it exits.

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

The desktop window appears after its first rendered frame is ready. If it stays
blank or does not appear, startup, navigation, and renderer-exit diagnostics for
the latest launch are saved in `startup-diagnostics.log` in Workbench's app data
folder (`%APPDATA%\Workbench` on Windows). Copy the log before relaunching;
each launch replaces it.

Temporary chat timing diagnostics also appear in this log as `chat.delivery`
entries. They distinguish request preparation and SDK acceptance from transcript
receipt, DOM rendering, and a frame-based paint estimate. Browser runtimes expose
the renderer checkpoints in the console and `workbench.chat.delivery` User Timing
measurements. These entries contain timing metadata, not prompts or credentials.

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

### Desktop updates

Workbench checks GitHub Releases at launch in the desktop app and in the
browser / VS Code side tab, including when launched from source. Checks compare
the running version number, not the age of the source checkout. Choose **Open release**
to download and install a newer version yourself, or **Remind me later** to
dismiss the notice until your next launch. You can also **Check for updates**
in Settings. When an update is available, the Settings button shows an
update badge and Settings offers **Open release**. Workbench never downloads
or installs an update for you.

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

Click the **Git** branch button in the header to open the **Git panel** on the right.
The button stays highlighted while the panel is open and shines when the branch
changes or you refresh Git, unless reduced motion is enabled.
Workbench remembers whether the Git panel is open per project and restores it
in side-panel mode when the project is reopened. Maximization and panel contents
are not restored when reopening the project. Returning from a fullscreen file
in the same tab keeps the Git panel open if it was already open.
When maximized on a wide window, Changes occupies a left column and History
fills the remaining space. Narrow windows keep the stacked layout.
When files have uncommitted changes, History shows a working-tree row linked to
HEAD; selecting it opens Changes. An unborn branch shows the row without a link.
Pull and Push icons sit beside **Commit staged** in one action group. They are
placeholders and remain disabled until those operations are implemented.
Right-click a commit in **History** to create a branch from it or to check it out
in detached HEAD mode. The create dialog lets you check out the new branch immediately;
checking out a commit directly always asks for confirmation. Right-click a branch label to check it out, rename it
(local branches only), or delete it. If a label combines local and remote
branches, right-click its remote portion to target the remote branch. Double-click
a branch label to check it out, or use **Shift+F10** on a focused commit to open
its actions and choose one of its branches. Checking out a
remote-tracking branch creates a local tracking branch without fetching.
Replacing or deleting a branch requires confirmation. Remote deletion contacts
the selected remote and refuses to remove a branch that has moved since the
last locally observed tip.

Right-click a commit or branch label in **History** and choose **Merge into
Current Branch** to merge its selected tip. Choose **no fast-forward** with
**No commit** to review the merge before recording it; a fast-forward does
not stop for **No commit**. **Squash** leaves the result staged for a separate
commit. A commit's menu also offers **Cherry Pick** and **Revert**. For a merge
commit, choose the parent to use as the baseline. These actions use the same
dialog layout as **Create Branch**.

History also offers **Rebase** and **Reset** on branch labels and commits, and
**Drop Commit** on commits. Rebase and drop require a checked-out branch and no
tracked edits. **Ignore date** gives replayed commits a new author date in a
non-interactive rebase. For an **Interactive** rebase, reorder the entries,
choose Pick, Drop, Reword, Squash or Fixup, and enter any new messages before
confirming. Workbench supports linear plans of up to 100 commits; use Git
externally for more complex plans.
**Drop Commit** requires a non-root, non-merge commit with one merge-free
path to the current tip and no divergent descendants reachable from other refs.

Reset moves the current branch to the selected commit.
**Soft** keeps the index and working files, **Mixed** resets the index but
keeps working files, and **Hard** replaces the index and tracked working files.
Review the repository, target and selected effect in the dialog; clicking
**Reset** confirms and starts the action without a second prompt.

Hover over **Staged** or **Unstaged**, or focus the group with the keyboard,
to reveal its stash icon. Use it to save only that group.
Both accept an optional message. **Stash Unstaged Changes** also offers
**Include untracked**, off by default. When staged edits exist, the unstaged
stash uses the index as its baseline. Reapplying it without that baseline can
conflict; creating a branch from it starts at the saved baseline.
In **History**, a stash appears as one row on a side lane connected to its
base. Select it to inspect its files; right-click it to apply, pop, drop,
or create a branch from it. **Restore index** attempts to restore the staged
state as well as working-file changes. Pop and branch creation remove the
stash only on success. Drop warns that it removes the stash without restoring
anything. After you submit the action dialog, there is no second confirmation.

In **Changes**, the discard button on an unstaged tracked file restores its
working copy from the index without changing its staged content. **Unstage all**
clears staged changes without altering working files. On a staged file,
**Reset all tracked changes** restores that file's staged and working copies
to HEAD. On an untracked file, **Clean** permanently deletes that file.
Workbench asks for confirmation before discarding, resetting, or cleaning a file.

**Push** in Changes publishes the current branch; right-click a local branch
badge in History to push that branch instead. The dialog selects its upstream
when configured, or lets you choose remotes and destination branch names.
**Set as upstream** appears only when the branch has no upstream and you select
exactly one destination. Pushing elsewhere doesn't change an existing upstream.
Commit never pushes.
Workbench uses only the first configured push URL for each selected remote.
Normal pushes refuse diverged history. **Force with lease** warns that it can
replace remote history. Git checks the saved tracking tip during the push;
Workbench does not query the remote tip beforehand. The Push arrow animates
while a push runs, or stays highlighted with reduced motion. Successful pushes
leave no status message. Failures and uncertain outcomes still show destination
details; inspect those destinations before retrying.
**Force Push…** is a separate option that skips the lease. The confirmation
lists the destination branches and warns that the push can overwrite commits
others pushed. Prefer **Force with lease** when rewriting branch history.

Select the **Fetch from Remotes** cloud-download icon beside **History** to fetch from configured remotes
immediately. Fetch can update remote-tracking history if it was rewritten on
the remote, but it never prunes branches or tags. The icon animates while fetching
(or stays highlighted with reduced motion). Only failures or uncertain outcomes
open a dialog. To change remote configuration or prune refs, use Git outside
Workbench.

Right-click a branch badge in **History** to copy its displayed name or select
or unselect it in the **Branches** dropdown without switching branches.
Right-click a remote branch badge in **History**. If exactly one local branch
tracks it and that branch is not the current branch, **Fetch into _branch_**
starts a fast-forward-only fetch without a dialog. Use **Fetch into another
branch…** to choose a different destination, or **Fetch into Local Branch…**
when there is no unambiguous tracking branch. Fetch never switches branches
and refuses to update branches checked out in any worktree. **Force Fetch**
always requires confirming both branch tips.

Choose **Pull…** in **Changes**, or **Pull Branch…** on a remote branch badge,
to fetch and merge. The Changes dialog preselects the current branch's upstream
when it's available in the source list; otherwise, choose a source manually.
Choose normal, no-fast-forward, or squash mode.
Pulling into another local branch requires explicitly choosing **Check out before
pulling**. If checkout succeeds but pull fails, you stay on the selected branch.
Pull never auto-stashes. Staged or unstaged edits do not disable Pull, but Git
can refuse checkout or merge if it cannot preserve them.

Failed or uncertain Git actions and file-opening errors in **Changes** appear
in dismissible dialogs. Progress and recovery controls stay in the panel.

If Git stops with conflicts, **Changes** lists the affected files. Resolve them
outside Workbench, stage the files, then choose **Continue**. **Abort** and,
when Git supports it, **Skip** require confirmation. The controls reflect the
checkout's Git state when you reopen the panel. If Git leaves conflicts without
a resumable operation (as can happen with squash or a no-commit cherry-pick),
Workbench shows the files but does not offer unsupported recovery commands.
Stash conflicts also have no native Continue or Abort; check the stash list
and resolve the affected files before trying another stash action.

The label retains **Detached HEAD or Git unavailable** when the dashboard cannot
read a branch name, or **Repository** when it has no branch information yet.
Opening the panel distinguishes those states.
The panel identifies the selected project's enclosing checkout, shared Git
directory, branch or detached/unborn HEAD, and any Git recovery operation.
Missing Git and non-repositories have explicit unavailable states; **Refresh**
re-reads local repository state and retries failed reads without network access.

The side panel is 480 pixels wide. **Maximize** fills the dashboard beneath
the header; **Restore** returns to side mode. Windows narrower than 1,000 pixels
use the expanded layout automatically. Close with the header branch, **Close**,
or Escape from inside the panel; focus returns to the header branch without
changing the active workflow.

**Staged** and **Unstaged** list pending whole-file changes. A file with newer
unstaged edits appears in both lists; **Commit staged** records only the index,
not those newer edits. Use **Stage**/**Unstage** on a file, or **Stage all** and
**Unstage all**. Per-file external-open and Stage/Unstage actions appear on hover or
keyboard focus; touch devices keep them visible. While staging or unstaging, the
button's icon pulses inward or outward; reduced motion uses a static highlighted icon.
Renames appear as their deleted and added paths. Untracked and
conflicted files have explicit labels. Resolving a conflict still requires an
external editor; unresolved conflicts cannot be unstaged, and ordinary commits
are blocked during a Git recovery operation.

Enter a nonempty commit message, then choose **Commit staged**. Commit never
pushes, amends or creates an empty commit. Git's configured author identity,
hooks and signing still apply; failures keep the draft. The last submitted
message is also retained for a failed or running commit when reopening that
checkout in a fresh project view during this Workbench process. Progress and the last
operation's outcome survive closing the panel or switching projects during this
Workbench process. Reopen the original checkout to see the result. A failed
read can be retried with **Refresh**; after an uncertain mutation, inspect Git
status and history before attempting it again.

Actions are prepared against the displayed snapshot and revalidated before
execution. Another Workbench Git operation in the same repository (including
linked worktrees) blocks mutations; this does not lock out external Git tools.
Changed-file freshness checks are limited to 64 MiB total, with an explicit error
above that limit; use Git externally for those changes. Other Git actions are not
available yet.

The file-tree button beside **Refresh** toggles **Files**. In maximized wide
layouts, columns appear in this order: Changes, Files (when enabled),
Content/Diff (when open), History. Changes and History remain visible.
Drag the dividers or focus one and use the arrow keys to resize adjacent columns.
Column headings stay open in maximized wide layouts; Staged, Unstaged and
individual folders can still be folded. The preview header stays visible while
its content scrolls. Changes and History scroll independently; the outer Git
panel does not scroll. Repository details appear only when maximized. Restoring
the side-panel size also closes an open preview.
In side mode, Files replaces Changes/History. **Files** lists tracked and non-ignored untracked checkout
files, including hidden files; submodules are shown without browsing their contents.
Untracked nested Git repositories are excluded, matching VS Code's Source Control view.
The tree uses Material Icon Theme icons and Git status letters and colors.
Hierarchy guides appear while hovering or focusing the tree; the selected or
focused item's parent guide is highlighted, as is a focused expanded folder's guide.
Changes shows each staged or unstaged status separately; Files favors the
working-tree status when a file has both, and marks conflicts with `!`.
Select a file for a read-only preview, or select a filename in Staged or Unstaged to
inspect that side's diff. A preview maximizes the panel and appears beside
the current view; close it to restore the previous side-panel size. On narrow
windows the preview replaces the current view until closed. **Open in default
application** uses the desktop host's default application, which may not be an
editor; the side tab reports when that host action is unavailable. Workbench
does not currently provide a separate editor integration. Clicking a changed filename opens its staged or unstaged diff;
the external-open icon opens the file in the default application.
Previews are limited to 1 MiB and Git diffs to 2 MiB; binary, non-UTF-8,
unavailable and oversized content reports an explicit message. File previews
do not follow symbolic links.

**History** shows commit relationships, HEAD, local and remote refs, tags and
saved stashes in compact rows, with commit labels one lane past the graph.
Select a row to expand its metadata, message, refs and changed
files directly below it. In wide History views, commit details appear on the left
and changed files, previews and comparisons on the right. In side-panel mode or
when History is narrow, the files move below the commit details, separated by a
horizontal rule. Graph lanes continue beside the expanded details.
Changed files use the same flat rows, file icons, status badges, and compact
hover or keyboard-focus actions as Changes, without staging controls or line counts.
Commit details show the full hash, parents, author, committer and date above the
commit message.
Right-click a commit row (or press **Shift+F10** on it) to copy its full hash
or subject without opening its details.
Select a parent hash to open that commit in the same graph. Workbench loads
older history as needed.
Click the same commit again (or press Enter or Space on its row) to collapse it.
Select a commit, then **Ctrl-click** (**Cmd-click** on macOS) another commit or
the **Uncommitted Changes** row to compare it with the selected commit. The
comparison does not change the checkout. Changed files open read-only
revision content or diffs inline,
without opening a separate preview column.
Select the same file row again to collapse its diff.
Sparse-checkout files absent from the working tree are labeled when their
comparison uses index content instead. Use the arrow keys, Home and End to
navigate loaded commits. **Load older commits**
adds 250 rows at a time without a fixed history cutoff. Scroll horizontally
when the graph or ref labels exceed the panel width. Curved connections and
distinct lane colors make parallel histories easier to follow; topology remains
visible when the operating system overrides colors. A local branch and its
configured remote-tracking branch share one label when they point to the same
commit; divergent branches and remote HEAD aliases remain separate. The hollow
graph circle marks the working tree when dirty, or HEAD when clean. A separate
circle beside the labels marks the checked-out commit, including detached HEAD.

The open panel refreshes local state on the same visible-window three-second
timer as the branch label. Loaded history, selection and scroll are retained
when possible. Ref or shallow-history changes restart pagination, with an
explanation if the selected commit is absent. Failed or incomplete reads stay
explicit; use **Reload history** to retry. Reloading history does not fetch from remotes.

The workflow and chat dropdowns support keyboard navigation. Foldable sections
animate by default and switch instantly when reduced motion is enabled.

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
trying the app without touching a real project. It contains `TEST NN` workflows
covering every workflow type and stage (fresh, mid-spec, tickets in progress,
review, fix loop, completed, closed, delivery uncertain). Its specs and tickets
contain `### Step: <id>` test scripts, and its `AGENTS.md` tells agents to output
exactly what each script asks for instead of running the real skill. Run
`npm run reset-fixtures` there to restore the fixtures after a test run.

## Agent chat

Clicking the highlighted step opens a modal chat. Use the Enter-key button with
the skill name to start the step; the same icon sends follow-up messages. The
first message is the step's skill request. Attachments are available before
starting. For `/grill-me` and `/grill-with-docs`, you can also type or dictate a
note before starting; it is sent with the skill request, not as a separate
message. For other skills, the message field and microphone are available
after the step starts. Hover over or focus a file-and-line link in an agent
reply to preview the cited line or range and its surroundings. Open the link
to read the full project file with the citation highlighted. Plain file links
and Markdown heading links also work, including links between viewed Markdown
documents. Absolute paths and local file URLs can preview and open UTF-8 text
files up to 10 MB anywhere on this computer, including Copilot session reports.
Hovering or focusing a link can display private text without a prompt.
Network paths, symbolic links and Git metadata are blocked. Attachment
autocomplete remains limited to the project. Web links open in your default browser.
For an unsupported format, including links in work notes and direct viewer
URLs, Workbench explains the link type and previews the issue title and body.
In a short window, the details scroll while the actions stay visible.
**Open issue on GitHub** opens that draft in your browser
without submitting it. The draft includes a synthetic example rather than the
original link or chat text.
Blocked links and missing files have separate messages and do not offer to
open an issue.
Back or Escape returns you to the chat without discarding your draft. Escape
closes the focused panel, starting with any open preview. Dismissing a preview
also cancels its pending full-document open. Reopen a dismissed
Freestyle chat from its queue item or **Open chat**.
Slash and project file suggestions open above the message field without moving
the draft. The chat supports:

- **Slash autocomplete**: type `/` at the start of a draft to browse available
  actions, Copilot commands, and enabled skills. Type to filter, use Up and Down
  to move, and press Enter to insert without running. The inserted entry shows
  its category icon in place of `/`. Submit the draft to run the selection.
  Actions such as `/attach` and `/stop` use the matching Workbench
  controls. Open sessions offer `/context`, `/usage`, `/rename NAME`, and
  `/research TOPIC` where supported. Before starting a step, a note is treated
  as text and cannot override the assigned skill.
  The **Recommended for language adapters** group shows skills already available
  in the current session, such as `/analyzing-dotnet-performance` when .NET
  analysis is enabled in **Settings**. Disabling the adapter moves the skill
  back to the normal list. Recommendations do not install or run skills.
- **.NET builds**: explicitly ask the agent to build the selected .NET solution
  or project. Diagnostics and navigation never build. Workbench does not run
  restore for a build; if build assets are missing, restore the scope separately
  in a trusted environment. Approve the build card only if you trust the
  project's MSBuild tasks to run code, write files, and use the network
  (including downloading packages). Workbench does not restrict those tasks'
  network access. Build approval is required even in Allow all and does not
  approve Workbench-managed SDK or package downloads.
- **Project file autocomplete**: type `<` in the message field and search by
  filename or project-relative path. Use Up and Down to move, Enter or click to
  attach the selected file without sending, and Escape to dismiss. Search covers
  tracked files and unignored new files in the active project. The same
  attachment limits apply as with **+**.
- **Inline images**: chat displays local PNG, JPEG, GIF and WebP images
  embedded in Markdown, including in tables (up to 10 MB each). Relative
  paths start at the project root. Absolute local paths and Git-ignored
  files work too. Workbench does not fetch remote images.
- **Quote a reply**: select text in an assistant reply or its expanded
  thinking to open **Quote** and **Copy**. Quote appends a Markdown block
  quote to your draft and puts the cursor below it without sending.
  Copy remains available in read-only chats.
- **Recall sent messages**: press Up at the start of the message field to
  browse older messages, or Down at the end to move forward and return to
  your draft. Alt+Up and Alt+Down also work. Up places the cursor at the
  start, Down at the end. Nonempty edits stay with each entry while you
  browse. Clearing a recalled message doesn't erase its last saved edit.
  Recall uses the current conversation's loaded messages, even after
  reopening, and skips consecutive duplicates. Only text is recalled,
  not attachments. When suggestions are open, arrows navigate those instead.
  Older conversations may show and recall full workflow prompts if they
  were saved without a marker identifying them as generated.
- **Immediate message feedback**: messages and their attachments appear as soon
  as you send them, then the confirmed transcript replaces the pending copy.
  If delivery fails or can't be confirmed, the draft stays in the composer.
- **Attachment previews**: expand a sent attachment to preview a supported
  image, Markdown, or plain-text file. Other files are available for download
  when Workbench still has their bytes. Expand a screenshot's tool result to
  preview or download the image if Copilot returned it. Older results may no
  longer have downloadable bytes. Markdown previews don't load remote images
  or activate links.
- **Agent activity**: a swinging pickaxe marks the main agent's current activity.
- **Stopped sessions**: **Stop** interrupts the current turn without undoing changes. Reopening the chat restores **Stopped** when the session history records a stop or shows that shutdown cancelled delegated work after the owning turn ended. **Continue session** immediately sends a resume request in the same session, asking the agent to restart cancelled subagents if applicable. Text and voice input are unavailable until the resume request is sent and the session is no longer stopped. Expand **Session resumed** in the transcript to read the prompt.
  The workflow chart checks the saved stop before you open the chat. The chat
  shows **Connecting** until the session sends its current status.
  Expand the delegated-task count to see running assignments and their current
  work. The list and transcript show the assignment rather than the runtime
  name or type. Finished or interrupted assignments leave the list; their status and
  available output remain in the launch summary's preview. They reappear in the
  list only if they start again. Hover over a running assignment, or focus it
  and press Enter, to open a read-only preview with the same messages, thinking summaries,
  grouped tool results, and activity indicator as the main chat. The transcript
  shows foldable summaries for launches, messages sent to subagents, and reads
  of their replies. Hover over an individual launch summary to open the same
  preview. Running summaries and delegated-task labels have a text shine with
  a soft light that circles behind it. The working indicator uses the same
  soft light without the text shine. Running launches also show a spinner.
  Summaries regroup by state without changing launch order. Matched
  dispatch results stay in the subagent preview. Delegated permissions and
  questions that need your response still appear in the owning chat; their
  history does not clutter the main transcript.
- **Pending requests**: a full-width panel slides out of the message box for the
  first pending permission, question, or plan and stays attached while you scroll.
  Use the chevrons to switch without losing draft answers or feedback. The panel
  stays open between requests and slides back into the message box after the last.
  While requests are pending, respond in the panel. The main message box,
  dictation, and attachments are disabled without clearing your draft.
  In a question's custom answer field, press Enter to send your answer or
  Shift+Enter to add a new line.
  Answer and plan feedback fields grow with their text, up to three times
  their starting height, then scroll. The panel grows with the field until
  it reaches its own height limit. The transcript fits the space left by the
  visible controls as they open, resize, or close. The Read-only badge does
  not reduce the transcript viewport.
  When answering brings up a taller or shorter request, only the height animates.
  Permission buttons use the shorter layout, giving the preview more width when
  both layouts take the same height. If the request is too tall for the panel,
  its buttons stay visible while you scroll through the details. Long command
  tokens wrap within the panel.
  Permission requests highlight **Allow for this session** when offered, otherwise
  **Allow once**. Approval always requires an explicit action.
- **Skill startup feedback**: sending a workflow skill shows its request in
  the chat immediately. Once Copilot accepts it, **Complete step** stays hidden
  while the turn is queued or running. If startup fails, the draft and attachments are kept;
  when delivery can't be confirmed, use **Check session** before retrying.
- **Attachments**: file picker, paste, or drag & drop (up to 10 files, 10 MB
  each). Images are sent inline; other files are copied to the app's attachments
  folder and attached by path.
- **Voice dictation (Windows and Apple silicon Macs)**: select the microphone
  beside Send and confirm the one-time Nemotron 3.5 speech model download. Once
  installed, select the microphone, allow access, speak, then select it again
  to stop (30 seconds maximum). Foundry Local transcribes on your device, even
  offline. Workbench inserts the text into the draft without submitting it or
  saving or uploading the audio.
- **Agent screenshots and browsing**: ask the agent to open a local HTTP(S)
  page, then capture the viewport or a named element. The native approval
  prompt grants access to one origin in a separate, unsigned-in browser.
  The agent can also read, navigate, click, hover, drag, type, and handle
  JavaScript dialogs there. Close the browser to revoke access. This browser
  does not share existing tabs. Desktop screenshots and interactions require
  the separate, default-off Copilot desktop computer-use experiment on Windows x64.
- **Agent profile**: the default agent or any custom agent the repository exposes.
  An existing session's missing profile is labeled **unavailable** and cannot be selected as a new choice.
- **Mode**: Interactive, Plan, or Autopilot.
- **Permissions**: Manual (approve each tool request in the chat), Assisted (the runtime's judge model reviews each request; the workbench approves the ones it judges safe and shows the rest as cards with the judge's reason), or Allow all. Workbench remembers your choice for new and reopened workflow chats, including after restart. This does not grant desktop app access.
- **Model and effort**: choose **Standard** (clears any effort override and uses
  the model's default), **High**, or
  **Max**. High and Max are only offered when the selected model supports them.
  The combined model and effort menu shows a segmented selector with tooltips
  for each effort level. For models with two context sizes, a second selector
  switches between the standard and extended context windows. Expand **Pricing details**
  to see the rates Copilot reports for the selected size. The toolbar shows the selected effort icon, or a circle
  with a slash when the model doesn't expose manual effort levels (for example, **Auto**).
  The model list shows active Copilot discounts and retirement notices when reported.
  When available for your account, **Copilot Fusion** appears first and picks or combines models for your task.
  Automatic Wayfinder research does not change the saved model for new chats.
  Select the current model row to open its displayed effort and context settings.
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
- **Subagents**: a live widget lists delegated agents with status animations and
  elapsed time.

Permission requests and agent questions appear as cards in the chat. The chat
streams messages, tool activity, and the agent's current intent, and replays its
history after a reload. New messages and summaries ease into place, including
when a summary joins an existing bubble. History replay and reduced-motion mode
skip these animations. Picker choices are remembered between launches.
Hover or focus a message or summary bubble to reveal its relative timestamp
beneath it. A summary bubble shows the latest completion inside it, even when
summaries finish out of order. Hover or focus the timestamp itself to see its
exact local time and date.
Press Escape or click outside a popup to dismiss it. While chat is open,
scrolling stays inside chat rather than moving the dashboard behind it.
When Copilot links an ask-user tool call to a question, the question replaces
the tool row. An answered question folds into a summary with its answer.
Consecutive answered questions share a **Questions** group; expand it to open
each prompt and answer independently. The one-line **Choices** preview expands
into the full list.
On reopen, Workbench can also restore a selected choice from the saved ask-user
tool call and its result.
**Thinking** rows preview the first line of the summary supplied by the model.
Expand the row to read the full text for the main agent or a delegated agent.
Workbench requests summaries when supported; older turns
or models that did not supply one have nothing to show.
Readable Thinking stored on assistant messages is also restored when replaying
history; opaque/encrypted reasoning is not displayed.
Copilot's temporary status appears as response text while a turn runs and
disappears when the turn ends. Saved assistant narration stays visible as
ordinary response text between the surrounding tool summaries, in its original order.
Consecutive summary rows share a single bubble with dividers, even when they
cover different kinds of activity. Each row still opens independently. A linked permission–action pair folds into
one summary with both icons. Consecutive matching pairs share a summary counted
by action. Their headings preview only the actions' commands, paths, or other
available details, without repeating identical text. The summary uses the request
color unless the pair is a file edit with a patch, a read request with a search,
or a shell request with a shell command; those use the action color. Expand it to see each request
and its indented action; both rows still open independently. Completed file
edits show a filename or a count of changed files on one line, with total
added and removed lines when a diff is available. Open the row to see changes
under each filename, or click the line totals to open the diff preview.
The chat header's **+/−** button shows the net change from the main agent's
built-in file edits for the current request. It updates as each edit tool finishes,
and later reverts reduce the counts. It does not count proposed edits, shell
writes, or subagent edits. The total resets on the next request. If Workbench
cannot capture a confirmed edit (for example, a binary or oversized file),
the header reports that the net diff is unavailable; individual tool results
remain in the transcript.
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
diffs keep horizontal scrolling to preserve code alignment. A PowerShell output
read previews the first line of the associated command, when known.
Consecutive successful reads from the same PowerShell execution appear
inside the command's expanded summary. Other reads can still fold with
adjacent reads of the same type and outcome without implying a shared
command. Failed reads never fold into successful command summaries. A grouped
row without preview text shows its tool title. Consecutive successful local
searches, listings, and file views can share a summary such as
**Search ×2 + View ×1**, with a count badge for each type. Expand it
to see the original actions in transcript order. This is a count, not a claim
that a view used a particular search result. Only consecutive matching finished
summaries group. The transcript order, not the order they finish, determines
which rows group and how they appear when expanded. Consecutive edit permission
requests with the same outcome group as **Edit files**, with each path retained
in its expanded row. A patch appears when it starts; its finished row moves
after its linked edit permission decisions in the same summary stack, when
Copilot supplies the tool-call ID.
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
latest session as a read-only transcript with a **Closed** status and lock icon,
as does **View previous chat**. The chat popup uses the available window height
with a small margin above and below. It fades and slides in and out unless
reduced motion is enabled. Closing the popup itself does not change session
status. Only starting the selected next step or reopening its active session
enables chat interaction.
Step prompts tell the agent to commit approved, in-scope changes locally on the
workflow branch under the chat's permission mode. They do not authorize pushes,
publishing, or PR creation; delivery is a separate action.
**Write the spec** shows the full proposal in chat for review. After approval,
the final reply notes what changed and links to the saved spec without repeating it.

The skills must be available to the Copilot CLI (for example through the
`mattpocock-skills` plugin). If a skill is unavailable, the agent is instructed to
report it rather than substitute another workflow. Verify `grill-with-docs`,
`to-spec`, `to-tickets`, `implement`, `implement-spec`, and
`improve-codebase-architecture` are available.

## Dashboard

Use the **×** at the right edge of a dashboard error banner to dismiss the
message. This does not retry the action or change the workflow state.

The dashboard and its header use the full window width, with responsive padding.
The Work queue itself does not scroll. **Open workflows** grows from the top
up to half the available list space. **Completed & closed workflows** grows
from the bottom and can use the space the open section leaves. Both headings
stay visible, and each list scrolls only when its cards no longer fit.

Pick a workflow card or press **+** to open the **New work item** popup. For a
guided workflow, enter a title and context; the new item is selected automatically.
The **Pick your path** section starts collapsed and can be expanded from its heading.
Hover or focus a guided workflow card to preview its graph; scroll the preview
to inspect branches and loops. Press Escape to dismiss it. Freestyle has no graph.
For **Freestyle**, enter only a title. The new item opens an empty chat beside the
Work queue, with no progress graph or Finish action. The first message starts the
conversation; select the item again to resume it, even after restarting Workbench.
If the saved conversation is unavailable, choose **Retry connection** to try again
without changing it. The Freestyle chat header always shows **Start fresh**.
You can use it once a conversation exists and no turn or request is active.
Confirm to keep the queue item but begin a new conversation.
Workbench keeps your unsent draft and attachments
and permanently deletes the previous conversation. Your next send starts the new
conversation; nothing is sent automatically. Stopping a turn leaves the item open. Freestyle does not create,
switch, or require a Git branch.
On reload or reopen, Workbench restores the last open workflow you selected in
that repository. Viewing a completed or closed workflow doesn't replace it. If
the remembered workflow is no longer open, Workbench uses the usual default.

### Start from the roadmap

Expand **Project roadmap** in the new-work dialog to see items from the project's nearest
`ROADMAP.md`. Workbench searches nonignored project files, preferring fewer directory levels
and then the alphabetically first path. Dependency directories are excluded. An eligible root roadmap
takes precedence. In a roadmap with a `## Planned` section, its `###` headings are items;
otherwise `##` headings are items. Choose an
item to preview it and prefill an editable guided-workflow
draft. Clearing the selection keeps the draft. Creating it removes that section
and commits it together with the dashboard update on the current named branch.
Both target files must be clean; unrelated edits and staging are left alone.
If Git or a usable named branch is unavailable, the roadmap remains readable
and manual creation remains available.

Workbench serializes dashboard writers and checks for external edits before
replacing or restoring either file. Other editors and Git processes do not use
that lock: checks and file replacement are not an atomic compare-and-swap, so
an edit in the remaining gap can still be overwritten or included in a commit.
Avoid editing either target or changing Git state while creation runs. If a
failure reports a recovery blocker, inspect the files and Git status before
retrying.

Step headers show live session activity or guidance for the next available steps.
**Agent working** animates the pickaxe striking the rock, with a small recoil and
sparks. The animation stops when the session leaves that state and stays static
when reduced motion is enabled.

### Discover existing project workflows

Opening the app, clicking **Refresh dashboard** beside the project picker, and the visible-page refresh loop scan
`.scratch/<effort>/spec.md` (or `map.md` when there is no spec) and numbered
`issues/NN-*.md` tickets. On a manual refresh, the icon makes at least one turn
and keeps spinning until the check finishes. Background checks do not animate
the icon. With reduced motion, only the status message is shown, including
if an unfinished action or edit blocks the check. All work appears together under **Open workflows** and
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
- Any unfinished tickets: slicing is complete; choose an implementation path.
- All tickets done but spec/map still open: code review.
- Spec/map and all tickets done: complete.
- Map without tickets: the workflow's first step; a map is not an approved spec.

Earlier nodes are labeled **From artifacts**, not recorded as confirmed skill
runs. When artifacts show that a step is complete but don't determine which
branch comes next, Workbench offers the outgoing paths without invoking the
completed step again. No review acceptance or actual skill execution is
inferred. Until a path is chosen or a skill is invoked, external tracker edits
update the initial chart automatically without writing dashboard state.

The first explicit path selection or skill invocation persists inferred progress
and the work item's stable source identity in the dashboard artifact. It then uses the
same durable, explicit confirmations as created work. Later tracker edits update
ticket details but never override an invoked step or a manually chosen path.
When a step creates a spec or map, the agent proposes its folder in the handoff.
Workbench shows the **Tracker folder** field when it needs a selection.
The picker excludes folders already linked to another workflow. To use another
workflow's tracker as background, reference it in the notes without linking it.
After **Grill with docs**, it only shows the field if Workbench has discovered
an available spec or map in the proposed folder, or has found a tracker for
the current workflow. A planned path alone does not require confirmation.
If a folder is already selected, use **More** to review or change it.
Completing the step saves the selected folder on the workflow. Workbench reads
its spec, map, and numbered tickets from there.
Existing workflows without a saved folder still link by their source or
original context. A single exact source reference in confirmed spec or ticket
notes can also recover the link without changing the workflow's progress.

Discovery never edits tracker files or dispatches skills automatically.
Filesystem scan failures are reported visibly.
Only immediate tracker directories and regular Markdown files are scanned;
symbolic links are not followed.

### Ticket status and closing work

For open, completed, and closed items, one node expands into a
compact ticket panel showing linked titles and statuses on single-line rows, plus
a created-ticket count on **Slice the work** or done / won't-do counts on implementation.
Long lists scroll independently; the skill button itself keeps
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
leaves, when you click outside, or on Escape. The fullscreen icon in the preview's top-right corner opens the previewed document in the same tab,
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

The viewer supports CommonMark syntax plus GFM-style tables, strikethrough,
URL/email autolinks, and task lists. Task markers `[ ]`, `[x]`, and `[X]` in
list items become disabled semantic checkboxes; viewing a document never edits it.
Nested, ordered, quoted, and loose task lists are supported. Literal markers in
paragraphs/code and malformed markers such as `[]` remain text, as specified by
[GFM task lists](https://github.github.com/gfm/#task-list-items-extension-).
GitHub platform extras such as Mermaid, math, and footnotes are not supported.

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
| Find a way (Experimental) | Chart a destination, resolve one or independent decisions, and hand off a clear route. |

### Wayfinder decision saves

Charting links the map as soon as Workbench receives its tracker folder, even
when no research is dispatched. If needed, choose the tracker folder when
confirming charting. Workbench flags missing, duplicate, or empty required map sections;
correct them before finishing. A clear route without a map requires explicit
confirmation that no map or decision tickets are needed.
New automatic research sessions use the chart's current **Permissions** setting.
If Copilot cannot apply that setting, Workbench reports the failed dispatch and
leaves the research unresolved. Changing the setting does not affect research
sessions that already started.
If an earlier chart was confirmed without its map linked, open its last chat,
choose **Restore chat**, select the tracker folder, and confirm the step again.

After confirming charting or a decision run, finish a mapped route only when
all in-scope decisions and fog are resolved and research has completed. The
local handoff links the map, resolved decisions, and research; it does not
implement the destination. An existing `issues/workflow-handoff.md` is never
overwritten: inspect and move it yourself before retrying. Abandoning marks
the map as won't do but preserves decision tickets and their answers.

After charting, choose the single-decision path or the independent-decisions
path. The parallel path starts a separate Workbench agent session for each
independent, ready, unclaimed ticket. You can discuss grilling, prototype, and
ready-for-human decisions with the agent in the decision chat; for a parallel
batch, open each ticket's agent chat. Agents must not invent your preferences.
When an agent needs your input, the decision prompt directs it to use
Workbench's question card for one question at a time, even if a skill
describes asking in plain text or grouped rounds.
To revise a proposal before confirming, ask the same decision chat to resubmit
the complete proposal. The latest successful submission replaces the earlier
one for that ticket, including any proposed changes to other tickets or fog.
Review all proposed results before confirming; Complete step approves each proposal, even
without a separate chat answer. After a confirmed
run, Workbench returns to the chart so you can repeat either path or switch.
Both decision paths are unavailable when no unblocked decision is ready; they
become available again when the tracker contains a ready decision.

Workbench claims a ready decision before starting its agent. The agent submits a
proposed result; review and explicitly confirm it before saving. For parallel
runs, each agent submits a result attributed to its
claimed ticket and session. A failed or interrupted batch stays unfinished;
successful results may be integrated while failed tickets remain unresolved.
After confirmation, Workbench makes a local commit on the workflow branch for
each saved decision: the map, the resolved ticket, and any tickets created or
changed by that decision. These are whole-file commits, including any existing
staged or unstaged edits in those files; unrelated files and staged changes
remain untouched. Workbench does not push these commits. Automatic charting
research is not committed by decision confirmation.

If Git cannot confirm the commit, the decision remains saved and Workbench
reports the affected files. Check the branch and Git history first, since the
commit may have succeeded even if its confirmation failed; then inspect Git
status and commit the tracker changes manually if needed. A failed attempt may
leave new files marked intent-to-add in the index. If no workflow branch is
recorded, Workbench does not choose one for you; commit manually on the intended
branch. A crash between saving and committing leaves the recovery journal for
inspection, so also check Git history before reconciling the journal.
Do not edit the same tracker files externally while Workbench is saving.
Workbench serializes its own tracker operations and checks for changes before
replacing files, but external editors do not participate in that coordination
and can race between a check and replacement. This is a bounded safeguard, not
a guarantee against concurrent external edits.

Wayfinder marks malformed dependency lists and duplicate ticket numbers as
blocked. Use `None`, comma-separated ticket numbers, or Markdown links to
numbered ticket files in the same issues folder in `Blocked by`. Fix the
indicated tracker metadata before working on those tickets or finishing the
route; other trackers keep their existing parsing rules.

An interrupted claim or save requires recovery, not an automatic retry. Stop
all sessions and close other Workbench instances using that tracker. The
Wayfinder start and resumed chat dialogs offer **Inspect tracker recovery**,
including the recorded state of each journaled file. It can clear a
journal only after confirmation and only when every file still matches its
recorded original contents. It can restore a single claim only when a new
session's delivery was definitely rejected and its owner and exact original
and claimed contents still match. Older, parallel, active, uncertain, or
changed claims require manual recovery. A stale lock also requires manual
inspection and removal after closing Workbench. Back up
the map, tickets, dashboard state and any
`.workbench-wayfinder-recovery.json` file. Inspect the recovery file's
`before` and `after` values and compare them with the current files and
dashboard progress; reconcile them manually without discarding other edits.
Only after recovery, remove the recovery file and any stale
`.workbench-wayfinder.lock` directory. A stale claim also requires reconciling
its `Claimed by` owner and the dashboard's `wayfinderClaim` before retrying.
If the correct state is unclear, leave the ticket unresolved.
For a parallel batch, inspect every entry in the work item's
`wayfinderParallelClaims` and `wayfinderParallelResults`: match each claimed
ticket's `Claimed by` owner and saved contents, and verify its session is no
longer active before changing either the ticket or dashboard state. Keep
unverified results unresolved. Do not retry a batch while any claim is active
or its ownership is uncertain; if a safe reconciliation is unclear, preserve
the claim and leave the ticket unresolved.
For a definite delivery rejection, after stopping all sessions and making the
backups, locate the dashboard work item whose `wayfinderClaim.owner` matches
the ticket's `Claimed by` line. Compare the ticket with the work item's
`wayfinderClaim.contents` and stop if it has otherwise changed.
Restore its previous open status from the backup (or use `needs-triage` if it
is unknown), remove its `Claimed by` line, and remove that work item's
`wayfinderClaim` and `error` fields. Preserve all other dashboard fields.
Reopen Workbench and check the ticket and work item before retrying.

When you first send a workflow skill, Workbench asks for a new branch name.
It creates and checks out that branch from your current branch, which becomes
the delivery destination. Names already in use locally or in known
remote-tracking branches are rejected. Commit or set aside unrelated changes beforehand.
Branch creation can carry over Workbench's unstaged dashboard state, but it
won't carry over other uncommitted changes. Keep the workflow branch checked
out while running skills and confirming steps. The dashboard reads tickets
from the current checkout, so another branch may show older statuses. On
the workflow branch, mark tickets `claimed` before work starts and `resolved`
after the implementation is integrated and verified there. Agents use the
workflow checkout for sequential tickets and reserve temporary worktrees for
parallel work. Where practical, they initialize SDK submodules and build in one
integration checkout, and keep review evidence outside temporary worktrees.
Before removal with `git worktree remove`, agents check that the worktree tip is
integrated, the checkout and its submodules have no local changes, and nothing
is using it. They check ignored files for anything worth preserving. If a check
fails or Git refuses removal, the handoff reports the path and reason as cleanup
pending, separate from implementation verification. Agents do not force removal
or delete worktree folders manually.

Every **implementation choice** branches to either:

- `implement`: exactly one unblocked ticket per invocation. Confirm **More tickets**
  to follow its self-loop, or attest **All tickets implemented** to proceed to review.
- `implement-spec`: orchestrate the entire ticket graph; no ticket self-loop.
  It merges into the same review node.

The chat's **Tickets** section shows the workflow's ticket dependencies and
tracker statuses. It opens by default during implementation and is hidden when
there are no tickets. When expanded, the section fits the graph up to half the
chat height, including its heading. Taller graphs scroll within that limit.
While implementing, status changes update as Workbench refreshes the tracker.
If a ticket has a `Worktree:` header, its node
shows that value; Workbench does not inspect or manage worktrees. Hover or focus
a ticket node to preview a current or finished subagent whose dispatch in this chat
included `Ticket: <repo-relative ticket Markdown path>`. Older dispatches become
available as their chat history loads.

Every **code review** branches to **Accepted** (workflow complete), or **Findings to
fix** → `tdd` → **Re-review**. Review runs can repeat until accepted. These are
alternative paths, not parallel prerequisites: only the chosen path is unlocked.

When finishing **Find a way**, optionally turn on **Propose roadmap entries**.
The last agent session proposes entries from the route and resolved decisions;
review and edit them before approving the selected finish action. Canceling the
review leaves the roadmap unchanged. Approval adds the entries to the nearest
`ROADMAP.md` (creating one at the project root if needed), under `Planned` when
that section exists, and commits the whole file, including existing edits, on
the workflow branch or the current named branch when no workflow branch exists.
Other staged files are not included. If saving or committing fails, the workflow
does not finish; if a commit cannot be confirmed after writing, inspect the
roadmap and Git history before retrying to avoid duplicate entries.

When you choose **Finish: Accepted** for a workflow with a linked tracker and a
last session, either finish action lets you watch the agent write
`issues/workflow-completion-summary.md` next to the tickets. Tool permissions
are set to Allow all only for this turn. After the file is saved, the workflow
is marked complete and shows the Markdown summary above the chart. If summary
generation fails, the workflow stays open so you can retry.
For workflows with a saved branch, both finish actions commit the summary
(if present) and the shared dashboard file, including other updates in that file
but no unrelated files. **Finish only** stays on the workflow branch and does
not push. Set the repository's default delivery method in **Settings > Workflow
delivery**. With **Push and open pull request**, the confirmation names the branch
and `origin`. **Finish, push, and open PR** commits locally, pushes only the workflow
branch without force, then opens GitHub's form. You still submit the PR yourself.
If PR delivery fails after the commit, use **Retry delivery** in the completion
dialog. If you dismiss it, use **Resume branch delivery** on the completed
item in the same dashboard. Neither action reruns the summary or commit.
**Merge directly** requires no staged or unstaged tracked changes after committing
completion records, then switches to the destination branch and fast-forwards it
without pushing. Unrelated untracked files are left untouched and uncommitted;
Git still refuses any switch or merge that would overwrite them. If the completion
commit itself failed, use **Resume branch delivery** to retry the commit, or
commit the records in Git before delivering manually. Reloading the dashboard
clears these retry controls.
If the completion endpoint is missing after an update, restart Workbench
itself; reloading the side tab does not restart its server.

The chart uses rounded, colored connectors with solid, rounded triangular
arrowheads to show each path, including merges and the ticket self-loop. Thicker
green arrows mark confirmed transitions, and the skill buttons are tinted to
match each workflow's accent. Contrasting dashes lead from the completed step
into the step that's ready to start, or preview each outgoing path when the
completed step asks you to pick one. Arrows stay still while a step is ongoing.
With reduced motion enabled, the dashes stay still. Turn on
**Settings > Reduce motion** to reduce motion in Workbench. When the switch is
off, Workbench follows your system setting. Scroll inside the chart to see
all paths.

These are deliberately explicit review gates, even when implementation skills
perform an internal review. Optimization and simplification compose existing skills;
they are not names of new skills. Each request stops at its step boundary.
After you approve the output of **Write the spec** or **Slice the work**, the
agent commits only that step's spec or tickets locally on the workflow branch.
Unrelated changes and dashboard progress stay out of that commit. You still
confirm the step separately in Workbench.
**Fix review findings** likewise asks the agent to commit verified fixes locally
before re-review. These commits follow the active chat permission mode. The
handoff records the commit SHA or reports what remains uncommitted and why.
Steps without a specific commit rule follow the same local-only default when
they produce user-approved changes within their scope. For example, shaping
can commit a glossary update or a decision record; a discussion with no file
changes skips the commit. Code review remains read-only. Implementation steps
use the same local commit policy: no separate chat approval is needed unless
the active permission mode requires it. Step prompts do not authorize pushing,
publishing, or opening a PR. The whole-spec step still asks for any required
approval for branch and merge operations.

## Progress and persistence

Progress is stored in the repository artifact
`.github/workbench-dashboard/state.json` in the selected repository.
It is created on first open, is not ignored, and can be versioned. It is not private
storage: do not put credentials, personal information, or secrets in work-item
context. App preferences and chat attachments live in the Electron user-data folder.

Work items have UUID identities independent of panel IDs. Each stores its workflow,
context, current node, confirmed transition history, delivery status, and latest message ID.
Each step is finished inside its chat popup: once the agent is idle and isn't
waiting for input, a bar attached above the message box offers **Complete step**.
The bar keeps the latest reply visible if you're already at the bottom of the chat.
**Complete step** shows a spinner while saving. Once confirmed, the bar becomes
a **Read-only** badge and the transcript stays open.
If you completed the step by mistake, select **Restore chat** on that badge.
You can also reopen the previous chat from the dashboard to restore it.
This reopens the same session and undoes the step completion and any path
choice, until the next step starts or the workflow closes. It does not undo
files, Git changes, or a tracker link saved during completion.
Each workflow skill is asked to draft handoff notes with anything a fresh
session needs: decisions, constraints, open questions, testing approach, and
links to existing artifacts. When you select **Complete step**, Workbench saves
the handoff without showing it in chat. You can edit or add notes for each
confirmed step in the dashboard's **Outcome timeline**. Use **More** in chat
to add your own notes or optional verification evidence before completing.
Later skill prompts
receive the accumulated record, not just the previous note. The outcome
timeline and copied handoff show the details in collapsed sections. If an
important decision is still only in chat, add it to the notes or continue the
same session rather than starting a fresh one.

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

If delivery fails or the app stops during dispatch, progress is not advanced
and no automatic retry occurs. Check the chat first: a request might
already have been accepted. Use **Allow retry** only when safe, or confirm after
verifying successful completion. Interrupted `sending` steps require outcome notes.

An interrupted process or failed cleanup may leave a lock directory. If an
operation is still active, wait for it to finish. For lock recovery, close all
Workbench instances using that dashboard and verify no operation still owns the
lock before inspecting and removing the specific leftover lock directory.
Removing a delivery lock does not clear the `sending` checkpoint: check whether
the skill ran before confirming completion or allowing a retry. If workflow
acceptance was already saved, do not repeat it or regenerate its summary.
**Resume branch delivery** is only available in the dashboard that attempted
completion, until it closes or reloads. After offline lock repair, commit any
pending completion records (the dashboard state and any completion summary) and
deliver the branch manually. Corrupt or unsupported
state is reported without being overwritten; repair it or restore a known-good
version. See the [state format](architecture.md#state-format-and-recovery) before
editing an artifact manually, and close Workbench first.
