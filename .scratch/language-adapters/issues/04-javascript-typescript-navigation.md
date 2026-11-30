# 04: Navigate JavaScript/TypeScript symbols

**What to build:** Let agents use the shared language tool to find definitions and semantic references, inspect a symbol, and list symbols in saved JavaScript and TypeScript files.

**Blocked by:** 01: Run JavaScript/TypeScript diagnostics from chat.

**Status:** resolved

- [ ] The TypeScript language service resolves position-based queries by saved file and source position, not by symbol spelling. Reference tests exclude unrelated same-name symbols.
- [ ] Real JS/TS fixtures verify definitions, reference locations, inspection information such as types or signatures, and file symbol locations.
- [ ] Results use the shared outcome and analysis scope contract; test saved edits, a complete empty search, and reporting when results are omitted or truncated.

## Comments

Implemented in `1a5174a`. Public tool fixtures verify navigation, including same-name exclusion, saved edits, and limited results.
