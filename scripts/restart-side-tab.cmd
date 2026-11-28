@echo off
setlocal
set "WORKBENCH_ELECTRON=%~dp0..\node_modules\electron\dist\electron.exe"
if not exist "%WORKBENCH_ELECTRON%" (
    >&2 echo Workbench dependencies are missing. Run npm.cmd ci from the Workbench folder.
    exit /b 1
)
set "ELECTRON_RUN_AS_NODE=1"
"%WORKBENCH_ELECTRON%" "%~dp0restart-side-tab.mjs" %*
exit /b %errorlevel%
