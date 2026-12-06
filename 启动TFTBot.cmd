@echo off
cd /d "%~dp0"
set "TFTBOT_MONITOR_DIR=%~dp0dist\live-monitor"
call npm.cmd run build:desktop
if errorlevel 1 (
  pause
  exit /b 1
)
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0dist\desktop\main.cjs"
