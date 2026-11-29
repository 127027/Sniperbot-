@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo ERROR: Node.js 22 or newer required. & pause & exit /b 1)
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" || (echo ERROR: Node.js 22 or newer required. & pause & exit /b 1)
if not defined R32_GH_TOKEN (
  where gh >nul 2>nul || (echo ERROR: GitHub CLI required. & pause & exit /b 1)
  gh auth status --hostname github.com >nul 2>nul || (echo ERROR: Run gh auth login first. & pause & exit /b 1)
)
if not defined R32_HELIUS_API_KEY (echo ERROR: R32_HELIUS_API_KEY missing. Configure it outside the repository. & pause & exit /b 1)
powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 3030 -State Listen -ErrorAction SilentlyContinue) {exit 1}"
if errorlevel 1 (echo ERROR: Port 3030 already occupied. Stop existing server. & pause & exit /b 1)
if "%R32_OFFLINE%"=="1" (echo ERROR: R32_OFFLINE is set. & pause & exit /b 1)
echo R32 PAPER_ONLY - installation candidate
start "" /min powershell -NoProfile -Command "for ($i=0;$i -lt 30;$i++) {try {$null=Invoke-RestMethod 'http://127.0.0.1:3030/api/diag' -TimeoutSec 1; Start-Process 'http://127.0.0.1:3030'; break} catch {Start-Sleep -Seconds 1}}"
node --max-semi-space-size=8 --max-old-space-size=128 r32\local-server.mjs
set "RESULT=%ERRORLEVEL%"
echo Server stopped. Exit code: %RESULT%
pause
exit /b %RESULT%
