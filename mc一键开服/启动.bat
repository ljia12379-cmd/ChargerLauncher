@echo off
chcp 65001 >nul
title MC One-Click Server Panel
cd /d "%~dp0"

set "PORT=25580"
if not "%~1"=="" set "PORT=%~1"

echo.
echo   ==========================================
echo     MC One-Click Server Panel
echo   ==========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo   [x] Node.js not found.
  echo.
  echo   Please install Node.js 18+ from https://nodejs.org/
  echo   then run this file again.
  echo.
  pause
  exit /b 1
)

for /f "tokens=*" %%v in ('node -v') do set "NODEV=%%v"
echo   [ok] Node.js %NODEV%

where java >nul 2>nul
if errorlevel 1 (
  echo   [!] Java not found in PATH.
  echo       The panel still starts, but you need JDK 21 to run a server:
  echo       https://adoptium.net/
) else (
  echo   [ok] Java detected
)

echo   [..] Starting panel, your browser will open shortly...
echo.

node "server\index.js" %PORT%

echo.
echo   Panel stopped. Press any key to close.
pause >nul
