# 05: Navigate C# symbols

**What to build:** Let agents use Roslyn through the shared language tool to find definitions and semantic references, inspect a symbol, and list symbols in saved C# files.

**Blocked by:** 02: Run Roslyn diagnostics for an unambiguous solution or project.

**Status:** resolved

- [ ] Position-based queries resolve by saved file and source position in the Roslyn workspace. Reference tests exclude unrelated same-name symbols.
- [ ] Real C# fixtures verify definitions, reference locations, inspection information such as types or signatures, and file symbol locations.
- [ ] Navigation uses the adapter's existing analysis scope behavior and reports outcomes, omissions, and truncation. An empty partial search is inconclusive.
- [ ] Tests cover saved edits between requests and confirm ordinary navigation does not run a build.

## Comments

Implemented in `c9e9439` and integrated in `364f0ff`. Roslyn fixture tests verify all four navigation actions and build-free analysis.
