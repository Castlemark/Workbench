# 02: Run Roslyn diagnostics for an unambiguous solution or project

**What to build:** Let users opt into the bundled .NET language adapter and get Roslyn workspace diagnostics on saved C# through the same language tool, without an editor, implicit build, or download.

**Blocked by:** 01: Run JavaScript/TypeScript diagnostics from chat.

**Status:** resolved

- [ ] .NET is off by default, is independently configurable in Settings, and honors the session permission mode. Prefer compatible installed tooling.
- [ ] The tool selects an unambiguous solution or project automatically. Ambiguous or unloadable scope is not guessed or reported as a successful empty result.
- [ ] Tests against a real C# project verify diagnostic locations, saved edits on the next request, and the shared scope, omissions, truncation, and outcome contract.
- [ ] In a mixed-language project, file requests route by language; repository-wide diagnostics require an explicit language and do not silently drop either language, even if only one adapter is enabled.
- [ ] Ordinary diagnostics do not run a build. The side tab and captured diffs still work with both adapters disabled.

## Comments

Implemented in `633027e` and `bdaa66a`, with scope accuracy fixes in `77305e3`. Checked with real C# fixtures and locally installed SDKs 7, 9, and 10.
