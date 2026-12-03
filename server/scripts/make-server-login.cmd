@echo off
rem Seedance maker - make the Higgsfield login for the team server (Railway). Double-click to run.
rem It only starts make-server-login.ps1 from the same folder. What it does and why: see that file.
rem This file stays plain ASCII with no labels, so it works whatever code page or line ending it gets.
rem Account 2, 3 or 4 of the server: run "make-server-login.cmd 2" (the number is passed on). No number = it asks.
set NoDefaultCurrentDirectoryInExePath=1
title Seedance server login
if not exist "%~dp0make-server-login.ps1" (echo. & echo   make-server-login.ps1 must be in the same folder as this file. & pause & exit /b 1)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0make-server-login.ps1" %*
rem 0 = done, 2 = the script stopped and already explained why. Anything else: it could not even start.
if %ERRORLEVEL% EQU 0 exit /b 0
if %ERRORLEVEL% EQU 2 exit /b 1
echo.
echo   The login script could not start. Take a screenshot of this window for the maintainer.
pause
exit /b 1
