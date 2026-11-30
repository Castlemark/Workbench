# VS Code language-tooling readiness

Historical research from before the decision to
[replace the Editor Bridge with language adapters](adr/0001-editor-independent-language-analysis.md).

Workbench can confirm that the Editor Bridge is connected to the expected
workspace. That does not establish that the workspace's language tooling is
ready. Opening a document can trigger [language-based extension activation],
but [`Extension.isActive`] describes extension activation, not project
initialization. An empty answer from a [provider command] or
[`languages.getDiagnostics`] does not tell us whether the language tooling
is missing, is still loading, or has nothing to report.

## C# and C# Dev Kit

C# Dev Kit documents how it [opens and selects solutions], but I found no
documented Dev Kit API or command that signals a solution is ready for another
extension. The open-source **C# extension**, `ms-dotnettools.csharp`, exposes
two useful signals in its [experimental exports]:

- `languageServerEvents.onServerStateChange` publishes
  [`ProjectInitializationStarted` and `ProjectInitializationComplete`].
  The [Roslyn client] emits the completion event in response to a server
  notification. This is a startup milestone, not proof that a particular
  file has full project context.
- `activeDocumentLanguageSupport` supplies a current snapshot and change
  events. The snapshot identifies the document URI and classifies support as
  `unknown`, `limited`, or `full`. For a request about a specific file, a
  matching URI with `full` is the stronger signal. It applies to the active
  document, so merely loading the document in the background is not sufficient
  for this check.

These are source-visible but experimental interfaces, not a stable Dev Kit
contract. Feature-detect them in the installed C# extension, bound the wait,
and report when readiness could not be verified. No installed versions were
tested for this note.

## Workbench JavaScript

Workbench's `.mjs` and `.cjs` files map to `javascript` in VS Code's
[built-in language manifest]. The built-in JavaScript and TypeScript Language
Features extension activates for JavaScript and TypeScript, according to its
[feature manifest]. Its [public exports] do not expose a project-ready event.

Use the normal provider request after opening the relevant file. A useful
response demonstrates that the requested capability answered; it does not
prove that indexing is complete. If an empty response can't be verified,
report that uncertainty instead of claiming there are no references or
diagnostics.

## Chat progress

Use the language of the requested file and the current Workbench project name:
**Starting VS Code for Workbench...**, then **Checking JavaScript tooling for
Workbench...** or **Loading C# projects for MyApp...** when there is a matching
C# initialization event. For workspace-wide requests without a known
language, use **Checking language tooling for MyApp...** rather than guessing.

[language-based extension activation]: https://code.visualstudio.com/api/references/activation-events#onLanguage
[`Extension.isActive`]: https://code.visualstudio.com/api/references/vscode-api#Extension
[provider command]: https://code.visualstudio.com/api/references/commands
[`languages.getDiagnostics`]: https://code.visualstudio.com/api/references/vscode-api#languages.getDiagnostics
[opens and selects solutions]: https://code.visualstudio.com/docs/csharp/project-management
[experimental exports]: https://github.com/dotnet/vscode-csharp/blob/main/src/csharpExtensionExports.ts
[`ProjectInitializationStarted` and `ProjectInitializationComplete`]: https://github.com/dotnet/vscode-csharp/blob/main/src/lsptoolshost/server/languageServerEvents.ts
[Roslyn client]: https://github.com/dotnet/vscode-csharp/blob/main/src/lsptoolshost/server/roslynLanguageServer.ts
[built-in language manifest]: https://github.com/microsoft/vscode/blob/main/extensions/javascript/package.json
[feature manifest]: https://github.com/microsoft/vscode/blob/main/extensions/typescript-language-features/package.json
[public exports]: https://github.com/microsoft/vscode/blob/main/extensions/typescript-language-features/src/extension.ts
