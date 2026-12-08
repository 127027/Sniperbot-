@echo off
setlocal
cd /d "%~dp0"
title Sniperbot A02 - 24/7 PAPER_ONLY
where powershell.exe >nul 2>nul || (echo Windows PowerShell 5.1 erforderlich. & pause & exit /b 1)
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-runtime.ps1"
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" if not "%A02_CI_STARTUP_CHECK%"=="1" pause
exit /b %RESULT%
