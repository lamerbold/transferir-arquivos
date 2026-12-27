@echo off
chcp 65001 >nul
node "%~dp0servidor\instalar.js" --remover
pause
