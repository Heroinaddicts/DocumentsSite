@echo off
setlocal
cd /d "%~dp0"
go run .
if errorlevel 1 pause
