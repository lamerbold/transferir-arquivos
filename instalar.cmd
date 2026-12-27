@echo off
chcp 65001 >nul
where node >nul 2>nul
if errorlevel 1 (
  echo O Node.js 20 ou mais novo precisa estar instalado: https://nodejs.org
  pause
  exit /b 1
)
node "%~dp0servidor\instalar.js"
if errorlevel 1 echo A instalacao falhou. Veja a mensagem acima.
pause
