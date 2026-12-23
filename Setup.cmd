@echo off
setlocal
cd /d "%~dp0"
node neopi.mjs install
if errorlevel 1 exit /b 1
node neopi.mjs onboard
if errorlevel 1 exit /b 1
node neopi.mjs path plan
if errorlevel 1 exit /b 1
choice /C YN /N /M "Use NeoPi for pi in new terminals (change user PATH)? [Y/N] "
if errorlevel 2 goto done
if not errorlevel 1 goto done
node neopi.mjs path enable
if errorlevel 1 exit /b 1
:done
echo Open a new terminal and run pi, or run node neopi.mjs start here.
echo In Pi use /login, /model and /permissions. Type /quit to exit.
exit /b 0
