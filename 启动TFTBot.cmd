@echo off
setlocal
cd /d "%~dp0" || goto :failed

where.exe node.exe >nul 2>&1 || goto :missing_node
where.exe npm.cmd >nul 2>&1 || goto :missing_node

if exist "node_modules\.bin\vite.cmd" if exist "node_modules\electron\install.js" goto :runtime
call npm.cmd ci --no-audit --no-fund
if errorlevel 1 goto :failed

:runtime
set "TFTBOT_ELECTRON=%~dp0node_modules\electron\dist\electron.exe"
if not exist "%TFTBOT_ELECTRON%" (
  node.exe "node_modules\electron\install.js"
  if errorlevel 1 goto :failed
)
if not exist "%TFTBOT_ELECTRON%" goto :failed

if not defined TFTBOT_MONITOR_DIR set "TFTBOT_MONITOR_DIR=%~dp0dist\live-monitor"
call npm.cmd run build:desktop
if errorlevel 1 goto :failed
set "ELECTRON_RUN_AS_NODE="
start "" "%TFTBOT_ELECTRON%" "%~dp0dist\desktop\main.cjs" %*
if errorlevel 1 goto :failed
exit /b 0

:missing_node
echo Install Node.js with npm and run this launcher again.

:failed
echo TFTBot could not start. Check the messages above.
pause
exit /b 1
