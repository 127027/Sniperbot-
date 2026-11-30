@echo off
setlocal
cd /d "%~dp0"
title Sniperbot A02 - Core Validation

echo.
echo ==========================================
echo   SNIPERBOT A02 - CORE VALIDATION
echo   Mode: PAPER_ONLY
echo ==========================================
echo.
echo This release contains the A02 core and offline tests.
echo It does NOT start an autonomous bot or trading process.
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js 22 or newer is required.
  echo Install Node.js 22 LTS, then run this file again.
  pause
  exit /b 1
)

node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"
if errorlevel 1 (
  echo ERROR: Node.js 22 or newer is required.
  node --version
  pause
  exit /b 1
)

echo Node version:
node --version
echo.
echo Running offline tests...
call npm test
set "RESULT=%ERRORLEVEL%"

echo.
if "%RESULT%"=="0" (
  echo PASS: A02 offline test suite completed successfully.
) else (
  echo FAIL: A02 offline test suite returned exit code %RESULT%.
)
echo.
pause
exit /b %RESULT%
