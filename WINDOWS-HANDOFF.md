# Workbench: Windows handoff

**Goal:** verify the source launch on Windows. The compatibility changes passed
120 Workbench tests and 3 fixture tests on macOS. The Windows launch and
Copilot authentication still need testing. This is a source ZIP, not an installer.

The ZIP contains the latest Workbench working files and a fresh copy of the
[toy repository](../workbench-testing-grounds/README.md). The toy dashboard is
seeded at revision 0 with no session IDs. Git history, local playthroughs,
Copilot credentials, preferences, and installed dependencies are not included.

## Set up in PowerShell

1. Extract both folders into the same local directory with spaces in its name,
   such as `C:\work\Workbench Trial`. See [Workbench setup](README.md#setup)
   for prerequisites. To run the link tests, follow the symlink prerequisite
   under [Development](README.md#development).
2. From the extracted parent, initialize the toy repository. Workbench needs
   a Git root; the local seed commit gives Git activity a baseline.

   ```powershell
   Set-Location .\workbench-testing-grounds
   git init -b main
   git add --all
   git -c user.name="Workbench Fixture" -c user.email="fixture@example.invalid" -c commit.gpgsign=false commit -m "Seed Workbench fixtures"
   npm.cmd test
   ```

3. Install and launch from `workbench`. Keep optional dependencies enabled so
   npm installs the Windows Copilot runtime for your architecture.

   ```powershell
   Set-Location ..\workbench
   npm.cmd ci --include=optional
   npm.cmd test
   npm.cmd start
   ```

   To use a VS Code side tab instead of the desktop window, run
   `npm.cmd start -- --side-tab` and open the printed localhost URL in VS Code.

## Smoke test

1. On the Workbench home screen, use the Copilot sign-in and skill installation
   buttons if needed. Click **Choose repository** and select
   `workbench-testing-grounds` in the folder picker. Confirm the
   project label shows the folder name and the queue shows all 11 fixtures
   across the open and completed/closed lists.
2. In TEST 01, add `.github\copilot-instructions.md` to the work item notes.
   Reload **Git activity** and confirm the watched path uses forward slashes
   and the local seed commit appears. Open a spec or ticket from TEST 02 or
   TEST 03 and confirm it renders.
3. Start **Shape the idea** in TEST 01. If authentication is missing, sign in
   to Copilot CLI on Windows and retry. Confirm the Pink/Gold question appears,
   answer it, and wait for an agent reply. Quit and relaunch. Verify that
   Workbench remembers the project, then reopen the step chat and check the
   transcript.

For the new session, open the extracted `workbench` folder and ask:
“Read `WINDOWS-HANDOFF.md` and run the Windows smoke test against the sibling
fixture repo. Report the first failing step and its error before changing code.”
