@echo off
setlocal
cd /d "%~dp0"
title Sniperbot A02 Runtime Launcher
where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js 22 or newer is required.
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
if not defined A02_GITHUB_TOKEN (
  where gh >nul 2>nul
  if errorlevel 1 (
    echo ERROR: GitHub CLI is not installed and A02_GITHUB_TOKEN is not set.
    pause
    exit /b 1
  )
  for /f "delims=" %%T in ('gh auth token 2^>nul') do set "A02_GITHUB_TOKEN=%%T"
)
if not defined A02_GITHUB_TOKEN (
  echo ERROR: GitHub authentication unavailable. Run gh auth login first.
  pause
  exit /b 1
)
echo Starting separate A02 PAPER_ONLY processes...
start "A02 Collector" /D "%~dp0" cmd /k "node src/runtime/collector-process.mjs"
start "A02 Paper Engine" /D "%~dp0" cmd /k "node src/runtime/engine-process.mjs"
start "A02 Dashboard" /D "%~dp0" cmd /k "node src/runtime/dashboard-server.mjs"
echo Started. Collector, Paper Engine and Dashboard run in separate windows.
