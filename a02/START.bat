@echo off
setlocal
cd /d "%~dp0"
title Sniperbot A02 - One Click Start

echo.
echo ==========================================
echo   SNIPERBOT A02 - ONE CLICK START
echo   Mode: PAPER_ONLY
echo ==========================================
echo.
echo Starting validation and runtime supervisor...
echo Keep the Collector, Paper Engine and Dashboard windows open.
echo.

where powershell.exe >nul 2>nul
if errorlevel 1 (
  echo ERROR: Windows PowerShell 5.1 is required.
  pause
  exit /b 1
)

powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-runtime.ps1"
set "RESULT=%ERRORLEVEL%"

echo.
if "%RESULT%"=="0" (
  echo Sniperbot startup completed.
) else (
  echo Sniperbot startup failed. Read the error above.
)
echo.
pause
exit /b %RESULT%
