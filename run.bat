@echo off
setlocal
cd /d "%~dp0"
if not exist node_modules goto setup
if not exist dist\index.html goto setup
goto start

:setup
call setup.bat
if errorlevel 1 exit /b 1

:start
if not defined PORT set "PORT=8787"
echo  Opening http://localhost:%PORT%   Close this window or press Ctrl+C to stop the app.
if not defined CI start "" /b cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:%PORT%"
call npm start --silent
