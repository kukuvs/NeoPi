@echo off
setlocal
cd /d "%~dp0"
node neopi.mjs %*
exit /b %errorlevel%
