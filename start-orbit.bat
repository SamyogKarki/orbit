@echo off
rem Orbit hub launcher for Windows — double-click to start.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Orbit needs Node.js ^(free^). Install it from https://nodejs.org and run this again.
  echo.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installing dependencies ^(first run only^)...
  call npm install --no-audit --no-fund
)
node server.js
pause
