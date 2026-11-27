#!/bin/zsh
set -eu
app_dir=${0:A:h:h}
electron="$app_dir/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
if [[ ! -x "$electron" || ! -f "$app_dir/dist/studio-3d/index.html" ]]; then
  print '请先在仓库根目录运行 npm ci 和 npm run build，再打开制片楼。'
  exit 1
fi
exec "$electron" "$app_dir" --studio-3d
