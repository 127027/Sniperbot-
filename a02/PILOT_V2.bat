@echo off
setlocal
cd /d "%~dp0"
echo V2 research pilot: only run after all three Work event tasks have been configured.
where node.exe >nul 2>nul || (echo Node.js required. & pause & exit /b 1)
where gh.exe >nul 2>nul || (echo GitHub CLI required. & pause & exit /b 1)
for /f "delims=" %%T in ('gh auth token 2^>nul') do set "A02_GITHUB_TOKEN=%%T"
if not defined A02_GITHUB_TOKEN (echo GitHub login missing. & pause & exit /b 1)
node scripts/research-v2-pilot.mjs --run %*
set "RESULT=%ERRORLEVEL%"
set "A02_GITHUB_TOKEN="
pause
exit /b %RESULT%
