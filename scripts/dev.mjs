import {acquireProcessLock, buildDirectory, prepareDevelopmentApp} from './build-contract.mjs';
import {buildStudio3D} from './build-studio-3d.mjs';
import { spawn } from 'node:child_process';
import { context } from 'esbuild';
import { createServer } from 'vite';
import electron from 'electron';
import { copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/* 与构建脚本一致：所有路径基于脚本位置解析，支持从任意工作目录启动。 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let child;
let restartNoticeShown = false;
const restartNotice = {
  name: 'studio-main-restart-notice',
  setup(build) {
    build.onEnd(result => {
      if (result.errors.length || !child || restartNoticeShown) return;
      restartNoticeShown = true;
      console.warn('\n[studio] 桌面后台已更新，当前窗口仍使用启动时的版本。请先保存修改并等待任务结束，再退出应用，重新运行 npm run dev。仅刷新窗口不会更新后台；若出现“不支持的制作操作”，请先核对是否尚未重启。\n');
    });
  },
};

const output = buildDirectory('development');
const legacy = process.argv.includes('--legacy-ui');
const release = await acquireProcessLock(path.join(root, '.tmp', `build-${output}.lock`));
let server;
const contexts = [];
let stopping = false;
const stop = () => {
  stopping = true;
  child?.kill('SIGTERM');
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
try {
  const appDirectory = await prepareDevelopmentApp(root);
  await copyFile(path.join(root, 'src/main/openfilm-worker.mjs'), path.join(root, output + '/main/openfilm-worker.mjs'));
  await copyFile(path.join(root, 'src/main/core/database-reader.mjs'), path.join(root, output + '/main/database-reader.mjs'));

  const buildOptions = [
    {entryPoints: [path.join(root, 'src/main/main.ts')], outfile: path.join(root, output + '/main/main.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node24', packages: 'external', sourcemap: true, plugins: [restartNotice]},
    {entryPoints: [path.join(root, 'src/main/preload.ts')], outfile: path.join(root, output + '/main/preload.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['electron'], plugins: [restartNotice]},
    {entryPoints: [path.join(root, 'src/main/movie-preload.ts')], outfile: path.join(root, output + '/main/movie-preload.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['electron'], plugins: [restartNotice]},
  ];
  for (const options of buildOptions) {
    contexts.push(await context(options));
  }
  for (const compiler of contexts) await compiler.watch();
  await Promise.all(contexts.map(compiler => compiler.rebuild()));
  if (stopping) throw new Error('启动已取消');
  let url = '';
  if (legacy) {
    server = await createServer({root});
    await server.listen();
    url = server.resolvedUrls?.local[0];
    if (!url) throw new Error('无法读取开发服务器地址，未启动桌面应用');
  } else {
    await buildStudio3D(root, output);
  }
  if (stopping) throw new Error('启动已取消');
  child = spawn(electron, [appDirectory, ...process.argv.slice(2)], {stdio: 'inherit', cwd: root, env: {...process.env, STUDIO_DEV_URL: url}});
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (exitCode, signal) => resolve(exitCode ?? (stopping || !signal ? 0 : 1)));
  });
  process.exitCode = code;
} catch (error) {
  if (!stopping) {
    console.error(`开发模式启动失败：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
  if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
} finally {
  const results = await Promise.allSettled([
    server?.close(),
    ...contexts.map(compiler => compiler.dispose()),
  ]);
  for (const result of results) {
    if (result.status === 'rejected') {
      console.error('开发资源清理失败：', result.reason);
      process.exitCode = 1;
    }
  }
  await release();
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
}
