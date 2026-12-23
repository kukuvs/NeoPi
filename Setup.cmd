@echo off
setlocal
cd /d "%~dp0"
node neopi.mjs install
if errorlevel 1 exit /b 1
node neopi.mjs onboard
exit /b %errorlevel%
