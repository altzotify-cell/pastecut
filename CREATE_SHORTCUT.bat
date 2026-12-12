@echo off
cd /d "%~dp0"
echo Creating a Pastecut shortcut on your Desktop...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0make_shortcut.ps1"
if errorlevel 1 (
  echo.
  echo Could not create the shortcut. You can do it by hand: right-click START.bat, Send to, Desktop (create shortcut).
)
echo.
pause
