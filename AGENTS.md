# Workbench agent guidance

## Reuse before implementing

1. Before adding or changing behavior, search the repository for similar
   implementations and inspect their call sites. Use the
   [reuse criteria](architecture.md#reuse) to identify a candidate.
   Before starting a substantial implementation, also
   [research external reuse options](architecture.md#external-reuse).
2. If you find a plausible candidate, link to it, explain what would be shared
   and what differs, and recommend reusing or extending it versus keeping a
   separate implementation. Ask the user which approach to take and wait for
   their decision before editing.
3. If no candidate fits, proceed with the smallest implementation. State what
   you searched and why the closest matches did not fit in your handoff.

## UI motion

When creating or changing UI, follow the [UI motion guidelines](architecture.md#ui-motion):
reuse an existing animation or add one when motion clarifies a state change.
For chevrons, inspect similar controls first and follow the
[pattern for that interaction](architecture.md#chevrons).

**Renderer traces:** When diagnosing renderer jank or analyzing a Chromium
DevTools capture, follow the [local trace analysis instructions](docs/performance-audit.md#guardrails-and-references)
and keep raw captures local.

## Runtime parity

When adding or changing features, follow [runtime parity](architecture.md#runtime-parity).

## README

When editing the README, use the [README goals](CONTRIBUTING.md#readme-goals)
to decide what belongs on the landing page and what to link out to.

## Commits

**Verification changes:** Run the [verification preflight](CONTRIBUTING.md#verification-preflight)
before pushing runner, diagnostics, or CI wiring changes.

**Pull requests:** Check write access early and follow the
[PR fallback](CONTRIBUTING.md#pull-request-fallback) if creation is unavailable.

Use Conventional Commit headers in commit messages: `feat:`, `fix:`,
`perf:`, or a recognized routine type such as `docs:`, `test:`, `refactor:`,
`build:`, `ci:`, `chore:`, or `style:`. An optional scope is supported, for
example `fix(chat): preserve reconnect`. Mark breaking changes with `!` in
the header or a `BREAKING CHANGE: ...` footer and include migration guidance
in the footer explanation. Features, fixes, and performance improvements appear
in grouped release-note sections. Routine types are omitted unless breaking;
reverts and legacy or unrecognized subjects remain visible under Other changes.
This is guidance, not a CI gate.

When asked to commit, check `git status --short` for changes to repository
tickets, specs, docs, ADRs, similar project records, and the dashboard's
[state.json](.github/workbench-dashboard/state.json). Include these changes
whether staged, unstaged, or newly untracked, even when other changes are
already staged. Respect explicit exclusions and leave ignored files and other
local runtime state out unless specifically requested.

## Agent skills

### Issue tracker

Issues and specs live in local Markdown under `.scratch/`. See `docs/agents/issue-tracker.md` before publishing or fetching tickets or specs.

### Triage labels

Triage uses the five default roles. See `docs/agents/triage-labels.md` before setting an issue's status.

### Domain docs

Workbench uses a single context. See `docs/agents/domain.md` before exploring the codebase.
