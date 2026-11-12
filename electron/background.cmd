@echo off
rem Starts the app's server without its window (electron/background.mjs), for the phone. The Windows task made in
rem Settings > Phone access runs this at boot. The app's program is three folders up (from resources\app\electron).
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\..\..\Japanese Studying.exe" "%~dp0background.mjs"
