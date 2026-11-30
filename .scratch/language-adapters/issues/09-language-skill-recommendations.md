# 09: Recommend available skills in the slash picker

**What to build:** Help users discover relevant skills for enabled language adapters in a labeled group in the existing slash picker, without installing or invoking skills automatically.

**Blocked by:** 02: Run Roslyn diagnostics for an unambiguous solution or project.

**Status:** resolved

- [ ] The group recommends only relevant skills already available to the current session and only for enabled adapters, including `/analyzing-dotnet-performance` when .NET is enabled and that skill is available.
- [ ] Disabling an adapter removes its recommendations without hiding otherwise available skills from normal discovery.
- [ ] Renderer tests verify group visibility and that showing recommendations does not install or invoke a skill. No new JS/TS skill is introduced.

## Comments

Implemented in `22ce289`. Session and renderer tests verify availability and opt-in gating without installation or invocation.
