# Contributing to Workbench

Follow the [quick start](README.md#quick-start) to run Workbench from source.
To understand a change before making it, start with the
[architecture notes](architecture.md), the [user guide](user-guide.md), or
the [editor integration coverage](vscode-agent-actions.md).
Repository conventions for coding agents are in [AGENTS.md](AGENTS.md).

## Validate changes

```sh
npm test
npm run test:renderer
```

The Node suite covers the store, HTTP interface, agent hub, and project list.
The Electron suite runs independent `setup`, `dashboard`, `chat`, and
`completion` journeys with fresh processes and stubbed Copilot sessions.
Run one journey with `npm run test:renderer -- chat`, for example.
Both suites use fixtures instead of real agent requests. On Windows, the two
file symlink cases report a skip if the OS denies symlink creation. Use
Developer Mode or an elevated test shell if permitted. The
[pull request check](.github/workflows/verify.yml) runs Node tests on Windows
and Linux, requires file symlinks on Linux, and runs Electron on Windows.

For manual testing, use the optional
[testing grounds repository](user-guide.md#testing-grounds) instead of a real
project. The browser favicon and desktop window icon share the
[Workbench mark](assets/workbench-icon.png). Desktop distribution packaging
and code signing are not set up.

## README goals

Keep the [README](README.md) a landing page for new users and prospective
contributors. It should answer what Workbench does, who it's for, how to start
the first workflow, and where to go next. Add or change README content only
when it improves one of those answers.

- Put feature walkthroughs, optional setup, and troubleshooting in the
  [user guide](user-guide.md).
- Put development, testing, and release procedures in this guide.
- Put implementation details and design decisions in
  [architecture.md](architecture.md).

Link to the owning document instead of duplicating its instructions.

## Release the VS Code extension

The [publish workflow](.github/workflows/publish-extension.yml) runs on pushes
to `main` that change `vscode-extension/`. Changes outside that folder alone
do not trigger it. Bump the version in the
[extension manifest](vscode-extension/package.json) to release an update;
versions already on the Marketplace are skipped. The workflow can also be run
manually from `main`.
