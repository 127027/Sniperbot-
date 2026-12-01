@echo off
call "%~dp0PILOT_POLL.bat" --continuous
exit /b %ERRORLEVEL%
