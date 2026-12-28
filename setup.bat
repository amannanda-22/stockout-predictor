@echo off
setlocal
cd /d "%~dp0"

echo.
echo  Stock-out Predictor: setup
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo  Node.js is missing. Install version 22 or newer from https://nodejs.org and run setup.bat again.
  goto failed
)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"
if errorlevel 1 (
  echo  This Node.js is too old. Install version 22.13 or newer from https://nodejs.org and run setup.bat again.
  goto failed
)

echo  [1/3] Installing the website packages
call npm ci --no-audit --no-fund
if errorlevel 1 goto failed

echo  [2/3] Building the website
call npx vite build --logLevel warn
if errorlevel 1 goto failed

echo  [3/3] Setting up Python for the forecasting pipeline
set "PY="
for %%V in (3.13 3.12 3.11) do if not defined PY (
  py -%%V -c "pass" >nul 2>nul && set "PY=py -%%V"
)
if not defined PY python -c "import sys; sys.exit(sys.version_info < (3, 11))" >nul 2>nul && set "PY=python"
if not defined PY (
  echo.
  echo  Python 3.11 or newer was not found, so the pipeline is skipped.
  echo  The app still works with the forecast snapshot that ships with it.
  goto finished
)
if not exist .venv\Scripts\python.exe %PY% -m venv .venv
if errorlevel 1 goto failed
.venv\Scripts\python.exe -m pip install --disable-pip-version-check -q -r requirements.txt
if errorlevel 1 goto failed
.venv\Scripts\python.exe initialize_database.py
if errorlevel 1 goto failed
.venv\Scripts\python.exe seed_data.py
if errorlevel 1 goto failed

:finished
echo.
echo  Ready. Start the app with run.bat
echo.
if not defined CI pause
exit /b 0

:failed
echo.
echo  Setup stopped. The message above says why. See "Troubleshooting" in README.md.
echo.
if not defined CI pause
exit /b 1
