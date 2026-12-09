# VS Code square-and-circle mark: local findings

Inspected read-only on 2026-12-09. This supplements
[`vscode-change-decorations-research.md`](vscode-change-decorations-research.md);
that note covers Git and folder-bubble behavior in more depth.

## Confirmed on this installation

- VS Code is **1.149.0**, x64, commit
  `fd90a6deb021003d28f232fd2199a70348aa3d28`. Its bundled Git extension is
  **10.0.0**, at
  `C:\Users\Marc\AppData\Local\Programs\Microsoft VS Code\fd90a6deb0\resources\app\extensions\git\`.
  The installed provider bundle is `dist\main.js`; its package manifest is
  `package.json`.
- The current user setting `workbench.iconTheme` is `material-icon-theme`.
  Installed **Material Icon Theme 5.41.0** registers an *icon theme* (`id`:
  `material-icon-theme`, manifest `contributes.iconThemes`), not a file
  decoration provider. Its installed mapping is
  `C:\Users\Marc\.vscode\extensions\pkief.material-icon-theme-5.41.0\dist\material-icons.json`;
  generic `file`, `folder` and `folderExpanded` map to `file.svg`,
  `folder.svg` and `folder-open.svg`. Those generic assets are page/folder
  silhouettes, not a square containing a circle. Other filename associations
  in the theme can select different icons.
- **GitLens 19.7.0** is also installed. Its provider is
  `C:\Users\Marc\.vscode\extensions\eamodio.gitlens-19.7.0\dist\gitlens.js`
  (`ViewFileDecorationProvider`). In the matching upstream source, its
  decoration logic accepts GitLens view URIs (`gitlens-view://`) and routes
  by view-node type; a current branch gets the badge `GlyphChars.Bullseye`
  (Unicode U+25CE, `◎`) and tooltip “Current.” This is a possible source only
  if the mark is on a GitLens branch/view row—not an ordinary filesystem
  file/folder row.
- The built-in Git provider's status decorations are letter badges (`M`,
  `U`, etc.); the separate Explorer folder aggregate is a filled-circle
  bubble. Neither provider's normal mark is a square outline with an inner
  circle.

## Assessment from the screenshot details

**High-confidence match for the file rows: VS Code's built-in Chat Editing
decoration for pending changes from chat.** This is a workbench-internal
`IDecorationsProvider`, not an installed extension provider:

- In the exact installed VS Code revision, `ChatEditingService` registers
  `ChatDecorationsProvider` with the decorations service. It selects entries
  in `ModifiedFileEntryState.Modified` that are no longer being actively
  edited, then returns `Codicon.diffModified`, weight `1000`, tooltip
  **“Pending changes from chat”**, and `bubble: true`. While a file is being
  edited, it instead uses a spinning loading icon. The installed bundle is
  minified at
  `C:\Users\Marc\AppData\Local\Programs\Microsoft VS Code\fd90a6deb0\resources\app\out\vs\workbench\workbench.desktop.main.js`;
  its `nls.messages.json` contains the exact tooltip text.
- The same VS Code revision registers `diffModified` as Codicon
  `diff-modified` (U+EADE). The official icon SVG is an outlined rounded
  square with a centered circular dot: it closely matches the described
  file-row mark. Hovering such a file should show “Pending changes from
  chat.”
- This fits the Git-status distinction in the inspected worktree:
  `scripts\renderer-check.mjs`, `src\agent-events.mjs`, and
  `src\agent-hub.mjs` are tracked and clean, while
  `scripts\renderer-git-panel.mjs` is tracked and modified. Its `M` is the
  ordinary Git status; the other file marks are not explained by Git status.

**Folder-row caveat:** `bubble: true` allows a pending Chat decoration to
propagate to ancestor folders. However, the workbench renders an
ancestor-only bubble with the separate filled-circle Codicon (`circle-filled`,
U+EA71), not `diff-modified`. Thus the source explains why `scripts` and `src`
can be marked, but if their visible glyph is literally the same square-dot
shape as the files, that part may be another decoration or a visual
misidentification. The Chat provider itself sets no color. Both folders
currently contain Git-modified descendants, so their pale-yellow tint could
come from the independent Git decoration/theme-color composition; the color
is not evidence identifying the Chat mark.

## Extension/provider cross-check

A read-only search of installed provider bundles found no extension returning
the square-dot glyph for ordinary Explorer files. Relevant distinctions:

- Built-in Git returns status-letter badges; its ignore decoration is color
  only.
- GitLens 19.7.0 can use `◎` (U+25CE) for a current GitLens branch node, but
  its provider routes to `gitlens-view://` resources, not ordinary Explorer
  file URIs.
- GitHub Pull Requests and Issues 0.184.0 returns numeric priority badges for
  its custom notification URIs. C# Dev Kit returns project-warning color and
  tooltip without a badge; Live Share's source-control resource decoration is
  color-only and propagates. Git Graph and Material Icon Theme do not register
  a file-decoration provider. The inspected local bundles were
  `C:\Users\Marc\.vscode\extensions\github.vscode-pull-request-github-0.184.0\dist\extension.js`,
  `C:\Users\Marc\.vscode\extensions\ms-dotnettools.csdevkit-3.40.215-win32-x64\dist\extension.js`,
  and
  `C:\Users\Marc\.vscode\extensions\ms-vsliveshare.vsliveshare-1.1.122\extension.js`.
- The square-dot Unicode text glyph `⊡` (U+22A1) was not found in the
  installed provider implementations. The Chat Editing match is a Codicon
  ThemeIcon, rather than a textual Unicode badge.

The screenshot itself was not available as an inspectable artifact, so this
is a **strong source-and-shape match, not direct visual/tooltip confirmation**.
The folder-bubble shape and theme-dependent colors remain the main
uncertainties.

## Primary sources

- VS Code 1.149.0 Git provider:
  [decorationProvider.ts](https://github.com/microsoft/vscode/blob/1.149.0/extensions/git/src/decorationProvider.ts);
  installed manifest:
  `...\resources\app\extensions\git\package.json`.
- Built-in Chat Editing decoration logic:
  [chatEditingServiceImpl.ts](https://github.com/microsoft/vscode/blob/fd90a6deb021003d28f232fd2199a70348aa3d28/src/vs/workbench/contrib/chat/browser/chatEditing/chatEditingServiceImpl.ts).
- Codicon registration and artwork:
  [Codicon `diffModified` at U+EADE](https://github.com/microsoft/vscode/blob/fd90a6deb021003d28f232fd2199a70348aa3d28/src/vs/base/common/codiconsLibrary.ts),
  [official `diff-modified.svg`](https://github.com/microsoft/vscode-codicons/blob/ea857bf295f8ad3bdd0f167bdc2be36ee2953e30/src/icons/diff-modified.svg).
- VS Code Explorer aggregation and badge composition:
  [decorationsService.ts](https://github.com/microsoft/vscode/blob/1.149.0/src/vs/workbench/services/decorations/browser/decorationsService.ts);
  decoration API:
  [vscode.d.ts](https://github.com/microsoft/vscode/blob/1.149.0/src/vscode-dts/vscode.d.ts).
- Material Icon Theme 5.41.0:
  [extension manifest](https://github.com/material-extensions/vscode-material-icon-theme/blob/v5.41.0/package.json),
  [icon mapping](https://github.com/material-extensions/vscode-material-icon-theme/blob/v5.41.0/dist/material-icons.json),
  [generic file icon](https://github.com/material-extensions/vscode-material-icon-theme/blob/v5.41.0/icons/file.svg),
  [generic folder icon](https://github.com/material-extensions/vscode-material-icon-theme/blob/v5.41.0/icons/folder.svg).
- GitLens 19.7.0:
  [view decoration provider](https://github.com/gitkraken/vscode-gitlens/blob/v19.7.0/src/views/viewDecorationProvider.ts),
  [glyph definitions](https://github.com/gitkraken/vscode-gitlens/blob/v19.7.0/src/constants.ts).
