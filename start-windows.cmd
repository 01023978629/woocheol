@echo off
rem Starts Loop AI on Windows. Double-click this file.
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is needed. Install it from https://nodejs.org and run this file again.
  echo Node.js 22 이상이 필요합니다. https://nodejs.org 에서 설치한 뒤 이 파일을 다시 실행해 주세요.
  pause
  exit /b 1
)
node bin\loop-ai.js %*
if errorlevel 1 pause
