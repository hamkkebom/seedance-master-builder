@echo off
rem Seedance maker - Higgsfield helper setup. Double-click to install.
set NoDefaultCurrentDirectoryInExePath=1
title Seedance helper setup
set "SETUP_SHA=3A967817AF1D8C6C3EE92CD1FE04C9C6446ED8F4761E2FEE4ECCE403808A8064"
set "PS1=%TEMP%\seedance-install-%RANDOM%%RANDOM%.ps1"
if "%SEEDANCE_BASE%"=="" set "SEEDANCE_BASE=https://hamkkebom.github.io/seedance-master-builder"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol='Tls12'; Invoke-WebRequest -UseBasicParsing -Uri ($env:SEEDANCE_BASE + '/tools/install-helper.ps1') -OutFile $env:PS1; if ((Get-FileHash $env:PS1 -Algorithm SHA256).Hash -ne $env:SETUP_SHA) { Remove-Item $env:PS1 -Force; exit 3 }"
if errorlevel 3 (echo. & echo   File check failed. Please download the setup file again from the maker. & pause & exit /b 1)
if errorlevel 1 (echo. & echo   Download failed. Check the internet connection and try again. & pause & exit /b 1)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%PS1%"
del "%PS1%" >nul 2>nul
