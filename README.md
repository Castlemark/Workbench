# ![Workbench](assets/workbench-logo.svg)

**A desktop dashboard for running engineering workflows with GitHub Copilot.**

Workbench guides you from shaping an idea through implementation and review in
your local Git repository. Each step opens a Copilot chat. You review the result
and decide when to move on.

- Start a feature, performance, simplification, or architecture workflow based
  on Matt Pocock / AI Hero skills.
- Pick up an existing spec and tickets, track progress, and hand off work with
  the decisions and context intact.
- Run Workbench as a desktop app or in a VS Code side tab.

![Workbench dashboard showing a work queue, ticket progress, and the current step in a feature workflow](assets/workbench-dashboard.png)

![Workbench chat showing parallel tickets converging on a verification task, plus color-coded activity bubbles with grouped file reads, searches, edits, and tests](assets/workbench-chat.png)

## Quick start

You need macOS on Apple Silicon or Windows (x64 or ARM64), Node.js 22.12 or newer, Git on your
`PATH`, and a GitHub account with Copilot access.

From your Workbench clone:

```sh
npm ci
npm start
```

In Workbench, sign in to GitHub, install the skills if prompted, and choose a
local Git repository. Pick a workflow and open its highlighted step to start.

On Windows, use `npm.cmd` if PowerShell blocks `npm.ps1`.

## Learn more

- [User guide](user-guide.md): workflows, chat, and managing projects.
- [VS Code side tab](user-guide.md#run-in-a-vs-code-side-tab): an alternative to the desktop window.
- [Contributing](CONTRIBUTING.md): run the tests and find your way around the code.

Workbench is available under the [MIT License](LICENSE).
