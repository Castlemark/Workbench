# Workbench Editor Bridge

Connect [Workbench](https://github.com/Castlemark/Workbench) to your local VS Code
window. The bridge lets Workbench use editor context and open captured changes
in VS Code's diff viewer.

## Requirements

- [Workbench](https://github.com/Castlemark/Workbench#quick-start) must be running.
  This extension is a companion, not a standalone dashboard.
- VS Code 1.100 or later. Open the project in a trusted, local VS Code window.
  Remote, virtual, and untrusted workspaces aren't supported.

## Pair a workspace

1. In VS Code, run **Workbench: Copy Pairing Code** from the Command Palette
   and approve the folder you want to share.
2. In Workbench, choose **Set up Workbench → Pair VS Code** on the home screen
   and paste the code. Then open the paired folder as your project. If the
   project is already open, use **Session Info → VS Code → Pair VS Code** instead.

Paste the pairing code only into Workbench's pairing field, not into chat.

## What pairing allows

Within the paired project, a Workbench agent can read Problems diagnostics, find
symbol references using VS Code's language providers, read the active file's
project-relative path and up to 4,000 characters of selected text, and open a
file at a specific line and column.

Select **Open in VS Code** on a Workbench chat diff to view the captured changes
in a read-only comparison. It shows the captured hunks, not a live diff of the
working tree. The bridge does not accept arbitrary VS Code commands, run terminal
commands, or change project files.

## Disconnect

Use **Disconnect** in Workbench or run **Workbench: Revoke Pairing** from the
VS Code Command Palette. Pairing is held in memory. Closing the paired VS Code
window, changing its workspace folders, or changing Workbench projects ends the
pairing.

## Source and support

[Workbench on GitHub](https://github.com/Castlemark/Workbench) ·
[Report an issue](https://github.com/Castlemark/Workbench/issues)

Licensed under MIT. The license is included in the extension package.
