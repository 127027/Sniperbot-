@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul || (echo Node.js 22+ required. & pause & exit /b 1)
where gh.exe >nul 2>nul || (echo GitHub CLI required. & pause & exit /b 1)
for /f "delims=" %%T in ('gh auth token 2^>nul') do set "A02_GITHUB_TOKEN=%%T"
if not defined A02_GITHUB_TOKEN (echo GitHub login missing. Run gh auth login. & pause & exit /b 1)
node scripts/dot1-pilot.mjs %*
set "RESULT=%ERRORLEVEL%"
set "A02_GITHUB_TOKEN="
pause
exit /b %RESULT%
