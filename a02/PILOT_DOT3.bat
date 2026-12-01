@echo off
setlocal
cd /d "%~dp0"
echo V2 Dot 1-3 research pilot: stops before Dot 4. Do not run PILOT_V2 simultaneously.
where node.exe >nul 2>nul || (echo Node.js required. & pause & exit /b 1)
where gh.exe >nul 2>nul || (echo GitHub CLI required. & pause & exit /b 1)
for /f "delims=" %%T in ('gh auth token 2^>nul') do set "A02_GITHUB_TOKEN=%%T"
if not defined A02_GITHUB_TOKEN (echo GitHub login missing. & pause & exit /b 1)
node scripts/research-v2-pilot.mjs --run --through-dot3 %*
set "RESULT=%ERRORLEVEL%"
set "A02_GITHUB_TOKEN="
pause
exit /b %RESULT%
