# Workbench

Workbench guides agents and users through engineering workflows in local projects.

## Workflows

**Guided workflow**:
A prescribed sequence of steps for shaping and delivering a work item.

**Workflow catalog**:
The available ways to start work in Workbench, including guided workflows and Freestyle.

**Freestyle workflow**:
A Work queue item with one resumable agent conversation and no prescribed workflow steps.

**Wayfinder workflow**:
A guided workflow for finding a clear route to a destination by resolving decisions, rather than doing the destination work.

**Roadmap item**:
A proposed piece of work in the active project's roadmap, with a name and context that can seed a new workflow.

## Language analysis

**Language adapter**:
A Workbench capability that answers language-aware questions about a project's saved source.
_Avoid_: Plugin (for the built-in adapters)

**Analysis scope**:
The files and projects included in a language analysis result. It can cover less than the active Workbench project if some of its source could not be analyzed.

## Desktop updates

**Available update**:
A published, stable Workbench release that is newer than the running version and has a desktop download for the current platform and architecture.

**Deferred update**:
An available update whose launch notification the user dismissed. The release remains available in Settings and can be offered again on the next launch.

## Desktop computer use

**Desktop computer use**:
Copilot's ability to inspect and interact with desktop applications. It is separate from Workbench's isolated browser capability.

**Application grant**:
Permission for Copilot to access one desktop application through desktop computer use. It can cover multiple windows of that application, but does not authorize another application.

**Saved application grant**:
An application grant the user explicitly keeps for future sessions and can revoke.

**Selected-window approval**:
Permission for one requested desktop action in a window the user chooses. It does not authorize a sibling window or subsequent actions.

## Repository control

**Git panel**:
Workbench's repository-control surface, combining a commit graph of history and branches with a file tree of current repository files and pending changes.
_Avoid_: Git tree (ambiguous between history and files)

**Git action**:
A request from the Git panel to change repository state. Preparing or
confirming the request does not mean the repository has accepted it.

**Git operation**:
An accepted Git action that Workbench tracks through completion.
