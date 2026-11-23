@echo off
cd /d "%~dp0"
node scripts\preview.js
if errorlevel 1 pause
