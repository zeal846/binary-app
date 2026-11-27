@echo off
REM BINARY AI · Windows desktop app — PowerShell launcher helper
REM
REM Double-clicking this file runs desktop\windows.ps1 in PowerShell with
REM ExecutionPolicy Bypass, so the launcher always runs regardless of the
REM machine's execution policy. The app itself (binary-ai.ps1) is a pure
REM PowerShell script that prompts for the activation service URL and the
REM activation password from your operator, activates against POST /activate,
REM and opens the app — after activation it runs exactly like the browser
REM version, step by step: Landing page → Sign-in → Terminal.
REM
REM You can also run it directly from PowerShell:
REM   powershell -ExecutionPolicy Bypass -File "%~dp0windows.ps1"

setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows.ps1"
endlocal
