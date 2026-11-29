# VS Code agent actions Workbench does not expose

Inventory as of November 28, 2026. Scope: VS Code's built-in agent actions
and host features, plus the GitHub and .NET integrations visible in the
compared VS Code setup. Arbitrary extensions and personal MCP servers do not
have a fixed inventory. The [Copilot harness](https://code.visualstudio.com/docs/agents/run/agent-harnesses.md)
and the deprecated Local harness expose different tools; the
[tools reference](https://code.visualstudio.com/docs/agents/reference/tools-reference.md)
uses Local-harness names, not a Copilot SDK compatibility list.

## What Workbench already has

[Workbench chat](user-guide.md#agent-chat) supports pasted or dropped screenshots
as attachments, questions, plan approval, permissions, model and agent
selection, subagent status, session replay and compaction, and transcript diff
previews. It is not missing ordinary file, search, shell, or Git actions
available through its Copilot runtime. Its [session setup](src/agent-hub.mjs#L495)
enables configuration discovery and registers built-in browser, desktop,
and paired VS Code tools. Workbench uses the Copilot SDK's bundled
runtime by default, not the `copilot` executable on PATH. The runtime can
discover supported CLI configuration and MCP tools; it does not inherit
actions that run inside the VS Code extension host. **Session Info → MCP
integrations** shows what the current session discovered and which MCP
tools are offered to the agent.
The [side tab](src/main.mjs#L13) hosts the interface; it does not give the
Workbench agent control of VS Code's browser or desktop tools.

## 1. Browser actions

VS Code's [integrated browser tools](https://code.visualstudio.com/docs/agents/run/browser-tools.md)
are built in, enabled by default, and subject to policy. Workbench covers
these actions on an approved loopback origin in a separate browser:

| Action | VS Code tools |
|---|---|
| Open and navigate pages | `openBrowserPage`, `navigatePage` |
| Read page structure and content | `readPage` |
| Capture the viewport or a specific element | `screenshotPage` |
| Interact with elements | `clickElement`, `hoverElement`, `dragElement`, `typeInPage` |
| Respond to browser dialogs | `handleDialog` |

Still absent: arbitrary `runPlaywrightCode` scripts, sharing an existing
browser tab, and **Add to Chat** for element markup, screenshots, comments,
and console logs. Sharing an existing tab can expose its signed-in state; it
is different from handing the agent a screenshot. The separate Chrome/Edge
browser-use plugin is **Preview** and the integrated browser's remote proxy
is **Experimental**. Neither is the built-in screenshot action above.

## 2. Desktop computer use

[VS Code tools](https://code.visualstudio.com/docs/agents/run/tools.md) and
[GitHub's computer-use documentation](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/computer-use)
describe desktop control for local Copilot sessions on Windows and macOS:

- Discover and select application windows, inspect controls and text through
  the OS accessibility tree, and take screenshots when visual context is needed.
- Click controls, enter or edit text, press keys, scroll, and drag in supported
  applications. Work across windows or apps, in the background where supported.
- Turn desktop use on or off and authorize individual applications. VS Code
  calls the feature **Experimental**; GitHub calls it **public preview**.
  It is off by default, subject to policy and OS permissions, and is not
  available for remote or cloud sessions in VS Code.

Workbench supports selected-window screenshots and, on Windows, visible
accessibility controls, control invocation, setting editable values, and
vertical scrolling. Selection is per action, with separate approval for
mutations. It does not send desktop keypresses or pointer drags, remember
per-app grants, or offer desktop accessibility control on macOS. GitHub
also exposes computer use through Copilot CLI; availability depends on the
runtime and environment.

## 3. Editor and workspace actions

These are editor-backed actions, not merely things a shell command can do.
The [tools reference](https://code.visualstudio.com/docs/agents/reference/tools-reference.md)
and [tool configuration docs](https://code.visualstudio.com/docs/agents/run/tools.md)
describe the host surfaces; availability varies by harness and extension.

| VS Code host capability | Workbench gap |
|---|---|
| Read Problems diagnostics and find symbol usages | Supported in a [paired local VS Code window](user-guide.md#pair-a-vs-code-window) |
| Semantic codebase search and editor context such as active selection or symbol | The bridge reads the active file and selection and opens files at a position; it does not expose the VS Code workspace index |
| Read the selected terminal text or last editor-terminal command | No access to VS Code terminal state; ordinary shell execution is separate |
| Create and run editor tasks, inspect test failures, and work with editor run/debug configurations | No VS Code task, test-controller, or debug bridge |
| Edit notebook cells, inspect cell outputs, and execute cells | No notebook kernel or editor integration |
| Scaffold a new workspace from editor context, query project setup, invoke editor commands, look up the VS Code API, and manage extensions | No VS Code command or extensions bridge; the Workbench project picker is separate |
| Read SCM changes, review agent edits, and [restore checkpoints](https://code.visualstudio.com/docs/agents/guides/get-agent-back-on-track) in supported sessions | Workbench opens captured chat diff hunks in the paired VS Code diff editor; it does not expose the SCM review surface or checkpoint restore |
| Select available tools by harness, manage MCP servers, plugins and connectors, and use extension-provided tools | Workbench relies on runtime configuration discovery rather than offering the VS Code customization editor or the extension tool API |

## 4. Sessions and automation

The [Agents window](https://code.visualstudio.com/docs/agents/run/agents-window.md),
[session manager](https://code.visualstudio.com/docs/agents/run/sessions/manage-sessions.md),
and [cross-session tools](https://code.visualstudio.com/docs/agents/run/tools.md)
add a host-level layer beyond Workbench's work-item chat and runtime subagents:

- Create, inspect, and message separate sessions from an agent; monitor
  parallel sessions across projects and review their changes side by side.
- Choose branch or isolated worktree execution in the session UI, hand off to
  supported execution environments, and track eligible cloud or PR sessions.
  Workbench skills can use Git worktrees, but that is not host-managed
  per-session isolation.
- Organize, rename, archive or restore sessions independently of a workflow
  step, retain drafts, and manage session-scoped results and references.
- Create, list, run, manage, or delete reusable
  [automations](https://code.visualstudio.com/docs/agents/run/automations.md),
  review run history, schedule local or cloud runs, and use supported
  repository events as cloud triggers. Workbench has no equivalent scheduler.

## 5. GitHub and .NET integrations

These are not universal VS Code core actions; availability depends on the
installed [GitHub Pull Requests extension](https://marketplace.visualstudio.com/items?itemName=GitHub.vscode-pull-request-github),
[GitHub MCP server](https://github.com/github/github-mcp-server), or
[.NET Install Tool](https://marketplace.visualstudio.com/items?itemName=ms-dotnettools.vscode-dotnet-runtime).
The compared VS Code setup exposes actions in these categories that Workbench
does not provide as first-class chat integrations:

- **GitHub navigation and search:** repositories, code, users, labels, issues,
  PRs, notifications, branches, commits and files; Copilot Spaces where
  configured.
- **PR and CI review:** open a PR view, inspect changes/reviews/checks and
  Actions runs or job logs, and manage review comments (add, reply, resolve,
  delete). A configured MCP server may supply some of these in Workbench;
  that does not create an integrated review UI.
- **.NET tooling:** discover SDK and runtime versions and paths, inspect
  settings, recommend versions, and manage installations. Runtime shell
  commands can cover some tasks without providing the extension integration.

## Suggested order

1. **Browser screenshots first:** start with a selected local page or element,
   an explicit scope, and no desktop access. This addresses the original
   screenshot request.
2. **Browser inspection and control next:** add navigation, page structure and
   bounded interaction before allowing general scripts or existing signed-in tabs.
3. **Desktop computer use separately:** validate existing Copilot runtime
   support before building a bridge. Retain OS and per-app approval, and
   distinguish capture from actions that change an app.
4. **Prefer targeted integrations:** use MCP for GitHub when appropriate,
   and add editor context or session orchestration only where Workbench needs
   the host-specific experience.
