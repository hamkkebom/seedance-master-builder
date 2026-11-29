@echo off
set NoDefaultCurrentDirectoryInExePath=1
chcp 65001 >nul
title Seedance Higgsfield helper
set "NODE="
for /f "delims=" %%N in ('where node 2^>nul') do if not defined NODE set "NODE=%%N"
if not defined NODE (echo Node.js가 필요합니다: https://nodejs.org 에서 설치한 뒤 다시 실행하세요. & pause & exit /b 1)
"%NODE%" "%~dp0hf-helper.mjs"
pause
