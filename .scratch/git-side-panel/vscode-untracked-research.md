# VS Code untracked changes

Source: [VS Code built-in Git extension, revision a7f7670](https://github.com/microsoft/vscode/tree/a7f7670e2172cab0964f5159688c931e6d0d455a/extensions/git).

- [Git status invocation](https://github.com/microsoft/vscode/blob/a7f7670e2172cab0964f5159688c931e6d0d455a/extensions/git/src/git.ts#L2935-L2958): the extension uses `git status -z -uall` unless untracked changes are hidden, in which case it uses `-uno`.
- [Status grouping](https://github.com/microsoft/vscode/blob/a7f7670e2172cab0964f5159688c931e6d0d455a/extensions/git/src/repository.ts#L3167-L3218): `git.untrackedChanges` determines whether untracked entries are mixed with changes, separated, or hidden; its [default is mixed](https://github.com/microsoft/vscode/blob/a7f7670e2172cab0964f5159688c931e6d0d455a/extensions/git/package.json#L3913-L3928).
- The [status limit](https://github.com/microsoft/vscode/blob/a7f7670e2172cab0964f5159688c931e6d0d455a/extensions/git/package.json#L4016-L4021) defaults to 10,000.
- [Status parser](https://github.com/microsoft/vscode/blob/a7f7670e2172cab0964f5159688c931e6d0d455a/extensions/git/src/git.ts#L864-L928): VS Code drops entries whose paths end in `/`, identifying them as nested repositories, before building the Source Control groups.
- In this checkout Git reports three untracked directory entries ending in `/` even with `-uall`; each directory is a nested repository with its own `.git`. These entries satisfy the parser's filter, explaining the discrepancy if the user's installed version uses the same logic. The installed version was not verified.
