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
project. The browser favicon, desktop window, and desktop builds share the
[Workbench icon PNG](assets/workbench-icon.png). Export the
[editable SVG](assets/workbench-icon.svg) at 256 × 256 with a transparent background
when updating the PNG.

## Release the desktop app

In GitHub, go to **Actions > Release Workbench Desktop > Run workflow**.
Select `main` and enter a stable version higher than the current one, such as
`0.2.0` (without the `v`). The version appears in the Actions run name and
release title. If you enter an optional release name, it appears alongside the
version in both places. When verification and all three builds pass, the
[release workflow](.github/workflows/release-desktop.yml) commits the version
in the desktop manifest and lockfile, pushes that commit and its `v` tag
together, then publishes a GitHub Release with:

- Windows x64 setup `.exe` (installs for the current user without administrator access).
- Windows x64 portable ZIP (extract before launching `Workbench.exe`).
- macOS DMG for Apple Silicon (ARM64).
- Linux x64 AppImage (make it executable before launching).

The changelog lists non-merge commits since the previous desktop version tag,
including direct pushes to `main`. The first release lists all non-merge commits.

Windows packages are unsigned and macOS packages are ad-hoc signed, not
Developer ID signed or notarized. OS trust warnings may apply.
The workflow uses the GitHub Actions token; repository and branch or tag rules
must allow it to write the release commit and tag. If `main` advances during
the builds, the push fails without overwriting the newer commits. Dispatch
again from the updated branch. If publishing fails **after** the tag is pushed,
use the workflow's build artifacts to finish the draft (or create a release for
the existing tag) rather than bumping the version again.

To package locally without publishing, run `npm ci` and then `npm run package`
on the target OS. Output goes to `dist/`.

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
