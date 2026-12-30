@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-pineapple.ps1" %*
if errorlevel 1 (
  echo.
  pause
)
