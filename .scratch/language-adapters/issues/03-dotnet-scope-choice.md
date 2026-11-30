# 03: Choose and remember .NET analysis scope in chat

**What to build:** When Roslyn has several plausible solutions or projects, let the user choose the analysis scope in the chat that requested it, then use that choice for later requests in the same Workbench project.

**Blocked by:** 02: Run Roslyn diagnostics for an unambiguous solution or project.

**Status:** resolved

- [ ] The initiating request waits for the choice in the attached chat request area, then returns results for the selected scope.
- [ ] A later request reuses the saved choice in the same Workbench project; a different project does not inherit it.
- [ ] Dismissing the request stops that analysis and returns `unavailable` without guessing or recording a selection.
- [ ] Public tool and renderer tests cover selection, reuse, project isolation, and dismissal.

## Comments

Implemented in `e710c12`; standalone project discovery corrected in `77305e3`. Public tool and chat renderer coverage verify the choice flow.
