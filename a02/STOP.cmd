@echo off
setlocal
node.exe "%~dp0scripts\stop-runtime.mjs"
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" pause
exit /b %RESULT%
