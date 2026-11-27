import {createRequire} from 'node:module';
import { access, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const {verifyRuntime} = createRequire(import.meta.url)('./runtime-contract.cjs');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function exists(filename) {
  try { await access(filename); return true; } catch { return false; }
}

async function openFilmReady() {
  try {
    const rootPath = path.join(root, 'resources/openfilm');
    const manifest = JSON.parse(await readFile(path.join(rootPath, 'manifest.json'), 'utf8'));
    for (const filename of [
      'server-package/studio/server/server.mjs',
      'server-package/src/render.mjs',
      'node_modules/playwright-core/package.json',
      manifest.chromium,
      manifest.headless,
    ]) {
      if (typeof filename !== 'string' || !await exists(path.join(rootPath, filename))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function run(script) {
  return new Promise((resolve, reject) => {
    const child = spawn('npm', ['run', script], {
      cwd: root,
      stdio: 'inherit',
      env: process.env,
    });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`npm run ${script} 失败（${code ?? 'signal'}）`)));
  });
}

if (process.platform === 'win32') {
  console.log('[studio] Windows 开发模式使用已安装的本机工具。');
} else {
  const missing = [];
  if (!await exists(path.join(root, 'resources/libretv/server.js'))) missing.push('libretv:setup');
  try {await verifyRuntime(path.join(root, 'resources'), {hashes: false});} catch {missing.push('runtime');}
  if (!await openFilmReady()) missing.push('openfilm:prepare');

  for (const script of missing) {
    console.log(`[studio] 首次启动准备 ${script}…`);
    await run(script);
  }

  if (missing.length) console.log('[studio] 本地运行依赖已准备完成。');
}
