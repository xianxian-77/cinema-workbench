@echo off
setlocal
set "ELECTRON_RUN_AS_NODE="
pushd "%~dp0" || exit /b 1
if not exist "dist\main\main.cjs" (
  echo Build the local desktop app with npm run build first.
  pause
  exit /b 1
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo The local Electron runtime is missing.
  pause
  exit /b 1
)
start "" "node_modules\electron\dist\electron.exe" .
popd
