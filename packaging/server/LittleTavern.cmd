@echo off
cd /d "%~dp0"
title Little Tavern
if not exist "%~dp0node.exe" (
  echo Missing bundled node.exe in this folder.
  pause
  exit /b 1
)
"%~dp0node.exe" "%~dp0launch.js"
set "exitCode=%errorlevel%"
if not "%exitCode%"=="0" pause
exit /b %exitCode%
