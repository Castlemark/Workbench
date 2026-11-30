# 01: Run JavaScript/TypeScript diagnostics from chat

**What to build:** Let users opt into the bundled JavaScript/TypeScript language adapter in Settings and ask the shared read-only language tool for TypeScript language-service diagnostics on saved source in the active Workbench project, without opening an editor.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [ ] The adapter is off by default, can be enabled or disabled in Settings, and honors the session permission mode. Disabling it prevents analysis.
- [ ] File diagnostics route by language, including `.mjs` and `.cjs`; project-wide diagnostics work for the supported language. Applicable JS/TS configuration governs analysis, and configuration-free analysis is labeled inferred.
- [ ] The next request sees saved edits without using unsaved buffers. Results identify the analysis scope, omitted projects or files, and truncation.
- [ ] Public tool tests with real fixtures distinguish a complete empty result from an inconclusive partial result, an unavailable supported request, and an unsupported language or operation. Missing tooling does not trigger a download.
- [ ] Existing renderer journeys verify the Settings opt-in, shared desktop and VS Code side-tab behavior, and captured diffs that work with the adapter off.

## Comments

Implemented in `9986e33`. Public tool fixtures and renderer journeys cover saved-source diagnostics, scope and outcomes, opt-in, and diff and side-tab regressions.
