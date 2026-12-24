# Contributing to Workbench

Follow the [quick start](README.md#quick-start) to run Workbench from source.
To understand a change before making it, start with the
[architecture notes](architecture.md), the [user guide](user-guide.md), or
the [editor integration coverage](vscode-agent-actions.md).
Repository conventions for coding agents are in [AGENTS.md](AGENTS.md).

## Validate changes

To reproduce a [CI verification job](.github/workflows/verify.yml), start
from a clean checkout of the same commit, activate the exact Node version in
[`.nvmrc`](.nvmrc) with your version manager, and run the matching command.
On Windows, keep the checkout path short so tests have room for nested
fixture paths.

```sh
npm run verify -- node
npm run verify -- renderer
```

These are the commands GitHub Actions runs. Each prints the Node and Git
versions, OS, and runner image (when available), then runs `npm ci` before
its selected suite. The renderer runner uses one fixed display scale (100%);
journeys can still exercise app zoom. For quick iteration with dependencies
already installed, run either suite directly:

```sh
npm test
npm run test:renderer
```

The Node suite covers the store, HTTP interface, agent hub, and project list.
The Electron suite runs each journey with a fresh process, a temporary
Chromium profile, and stubbed Copilot sessions. The runner removes the profile
after each journey, including on failure. Desktop updates and computer-use
acquisition checks live in [renderer-release-journeys.mjs](scripts/renderer-release-journeys.mjs)
and use the same dashboard harness as the other journeys.
Run one journey with `npm run test:renderer -- chat`, for example.
On failure, the runner prints the journey's replay command. Electron also
reports the content size in device-independent pixels, display scale, and app
zoom at failure (or just before the fixture closed its window). For geometry
bugs, match these values at the failing step when replaying the journey.
For geometry waits that need more context, attach a numeric snapshot to
the wait. Collect it only on failure and report the measured values alongside
the failed condition, rather than dumping the DOM or taking a screenshot.
The standard Chat journey starts at an Electron content size of 728 × 678
device-independent pixels on both local and hosted runs. It still exercises
its scripted resizes and zoom changes without changing desktop resolution.
Use `npm run test:renderer -- dashboard roadmap` for desktop dashboard
checks and the roadmap picker.
Use `npm run test:renderer -- links` for link behavior. On an interactive desktop, `npm run test:browser-smoke` opens
a temporary local page in the system default browser and verifies it arrives.
Both suites use fixtures instead of real agent requests. On Windows, the two
file symlink cases report a skip if the OS denies symlink creation. Use
Developer Mode or an elevated test shell if permitted. The
verification workflow runs on every pull request and push to `main`, and can
be started manually from the Actions tab. It runs Node tests on Windows,
macOS and Linux and runs Electron on Windows and macOS. The shared Node verification command requires file symlinks on Linux.
The standard verification jobs have a 15-minute timeout, including during
release runs. Each platform's Node and Electron jobs finish independently so one
platform's failure doesn't hide another's result.
The Node runner gives its test workers a shared 12-minute deadline. If a
worker is still running and can process timers, it reports the last test
started, types of open resources, and a file-level `npm test -- <file>` replay
command before exiting with a failure. The outer CI timeout still covers
blocked event loops.
Renderer verification runs journeys serially and gives each Electron process
six minutes by default. A timeout names the journey and prints its replay
command. Set `WORKBENCH_RENDERER_JOURNEY_TIMEOUT_MS` to override the local
deadline.

The bundled TypeScript language adapter uses the JavaScript language-service
API. Dependabot holds TypeScript 7 and later because their default export no
longer provides that API; upgrading requires an adapter migration.

Prefer reduced motion for renderer journeys that check behavior. Assert what
users can observe (for example, Escape closes chat and reconnect preserves the
transcript), not exact CSS values, animation event counts, or intermediate
frames. Hidden Electron windows can deliver frames differently on CI, so those
assertions can fail even when the interaction works. Keep focused tests for
accessibility behavior such as reduced motion; review cosmetic animation
changes manually unless a specific user-visible regression warrants a test.
See [UI motion](architecture.md#ui-motion) for what belongs in a dedicated
motion test.

The default renderer suite (including CI) runs two dedicated Chat
regressions. Replay them with
`npm run test:renderer -- chat-transitions chat-summary-layout`.
The transition fixture reports frame gaps and
style/layout work separately for file-edit summary bursts, question
open/close, and keyboard toggling of grouped tool summaries and running
delegated tasks, in both full and reduced motion. It checks that a tool burst
doesn't restyle most of the transcript, that delegated tasks resize the
activity overlay only once per toggle, that summary toggles don't repeatedly
lay out the transcript, and that adding output to an open group doesn't replay
its reveal. Frame gaps are diagnostic,
not pass/fail thresholds. The summary layout journey checks mixed-summary
badge and preview geometry in narrow views.
Set `WORKBENCH_CHAT_STREAM_PROBE=1` and run `npm run test:renderer -- chat` to
measure streaming frame gaps and layout work in a long transcript, check that a Markdown append
doesn't restyle the entire transcript, and verify bottom pinning and scroll-up
behavior.

For manual testing, use the optional
[testing grounds repository](user-guide.md#testing-grounds) instead of a real
project. The browser favicon, desktop window, and Windows and Linux packages
share the [256 × 256 Workbench icon](assets/workbench-icon.png). macOS packaging
uses a [512 × 512 PNG](assets/workbench-icon-mac.png) to meet Electron Builder's
ICNS size requirement. Update both PNGs from the
[editable SVG](assets/workbench-icon.svg) with a transparent background.

`npm run test:renderer -- git-panel git-history git-graph` covers repository
control. The panel journey uses independently initialized persistence, Files,
Changes, and layout scenarios with one shared fixture. Keep new scenarios
independent of mutations performed by earlier scenarios; use observable focus,
visibility, scrolling, and non-overlap checks rather than incidental CSS values.
History retains its real-Git integration journey and the graph has a bounded
10,000-commit rendering/performance check.

### Verification preflight

Before pushing changes to the verification runner, diagnostics, or CI
wiring, activate the Node version in [`.nvmrc`](.nvmrc) and run
`npm run verify -- preflight` with dependencies already installed. This runs
only the verification regression tests; run the affected suite separately
when changing a journey or its fixture.

## Pull request fallback

Before starting PR creation, check for a write-capable GitHub tool or an
authenticated `gh` CLI. A successful Git push does not establish either.
If PR creation is unavailable, provide the compare link against the intended
base and include the title and full Markdown description as copyable text
in the same response. Say explicitly that the PR was not created.

## Release the desktop app

In GitHub, go to **Actions > Release Workbench Desktop > Run workflow**.
Select `main` and enter a higher stable version, such as `0.2.0` (without the `v`).
The version and optional release name appear in the Actions run name and
release title. The optional `release_summary` field accepts Markdown and appears
above the generated changelog in the GitHub release notes. When verification
and all three builds pass, the
[release workflow](.github/workflows/release-desktop.yml) tags a commit with
the same version bump used to build the packages, then publishes a GitHub Release with:

- Windows x64 setup `.exe` (installs for the current user without administrator access).
- Windows x64 portable ZIP (extract before launching `Workbench.exe`).
- macOS DMG for Apple Silicon (ARM64).
- Linux x64 AppImage (make it executable before launching).

The changelog covers non-merge commits since the previous desktop version tag,
including direct pushes to `main`. The first release covers all non-merge history.
Routine internal changes are omitted as described in the commit convention.

Windows packages are unsigned and macOS packages are ad-hoc signed, not
Developer ID signed or notarized. OS trust warnings may apply.
After publishing, the separate `version-bump` job opens a PR from `release/v<version>` into
`main` with the manifest and lockfile bump. The job delegates to
[`open-version-bump-pr.sh`](scripts/open-version-bump-pr.sh). Merge the PR
before starting the next release.
Run `bash scripts/test-version-bump-pr.sh` to exercise the follow-up locally
without pushing or publishing anything.

Enable **Settings > Actions > General > Allow GitHub Actions to create and
approve pull requests**. The workflow creates the PR but does not approve or
merge it. If GitHub asks, select **Approve workflows to run** on the PR.
Branch and tag rules must allow the release branch and tag to be created.
The workflow never pushes to `main` and needs no bypass for it.

If publishing fails after the tag is pushed, use the build artifacts to
finish the draft or publish from the existing tag. If the release is live but
the version-bump job fails, use its recovery link or create the release branch from the existing tag if needed
and open the version-bump PR manually. Do not create a second tag or release.

To package locally without publishing, run `npm ci` and then `npm run package`
on the target OS. Output goes to `dist/`.
Release CI checks the actual packages against the same artifact names the
desktop update checker uses. It checks each platform's output before upload
and checks the complete set again before creating a tag.

## Commit convention

Use Conventional Commit headers so desktop release notes can distinguish
user-facing changes from routine work:

- `feat: add roadmap search`
- `fix(chat): preserve reconnect`
- `perf(search): reduce startup time`
- Add an optional scope to identify the affected area: `fix(chat): preserve reconnect`.
- Mark a breaking change in the header, `feat!: remove legacy login`, or with
  a `BREAKING CHANGE: ...` footer.

Features, fixes, and performance improvements appear in grouped release-note
sections. Routine `docs`, `test`, `refactor`, `build`, `ci`, `chore`, and
`style` commits are omitted unless marked breaking. Reverts and
unrecognized subjects remain under Other changes so adoption does not lose
historical or malformed history.

Footer-breaking changes may include migration guidance after the explanation:

```text
fix(api): change response format

BREAKING CHANGE: clients must use the versioned endpoint
Migrate existing integrations within 30 days.
```

Breaking commits appear once in the Breaking changes section, never again in
their normal feature or fix section. Formatting guidance is not enforced by CI
or pull-request checks.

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
