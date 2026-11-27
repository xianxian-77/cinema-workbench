import {acquireProcessLock, buildDirectory, buildMode} from './build-contract.mjs';
import {buildStudio3D} from './build-studio-3d.mjs';
import { build } from 'esbuild';
import { build as buildRenderer } from 'vite';
import { mkdir, cp, rm, open, readFile, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/* 所有路径都基于脚本位置解析，避免从任意工作目录调用脚本时产物落到错误位置。 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = buildMode(process.argv.slice(2));
const output = buildDirectory(mode);
const testPackage = mode === 'test';
const release = await acquireProcessLock(path.join(root, '.tmp', `build-${output}.lock`));
try {
  await access(path.join(root, 'resources/templates/film-style-dna-workflow/SKILL.md'))
    .catch(() => {throw new Error('缺少随仓库提供的电影风格模板，请恢复 resources/templates/film-style-dna-workflow。');});
  /* 先清空主进程产物，避免删除源码后旧文件仍被打进安装包。 */
  await rm(path.join(root, output + '/main'), {recursive: true, force: true});
  await mkdir(path.join(root, output + '/main'), {recursive: true});
  await mkdir(path.join(root, 'resources/templates'), {recursive: true});

  await Promise.all([
    build({entryPoints: [path.join(root, 'src/main/main.ts')], outfile: path.join(root, output + '/main/main.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node24', packages: 'external', sourcemap: true, define: {__STUDIO_TEST_PACKAGE__: JSON.stringify(testPackage)}}),
    build({entryPoints: [path.join(root, 'src/main/preload.ts')], outfile: path.join(root, output + '/main/preload.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['electron']}),
    build({entryPoints: [path.join(root, 'src/main/movie-preload.ts')], outfile: path.join(root, output + '/main/movie-preload.cjs'), bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['electron']}),
    buildRenderer({build: {outDir: path.join(root, output, 'renderer')}}),
    buildStudio3D(root, output),
  ]);
  await cp(path.join(root, 'src/main/openfilm-worker.mjs'), path.join(root, output + '/main/openfilm-worker.mjs'));
  await cp(path.join(root, 'src/main/core/database-reader.mjs'), path.join(root, output + '/main/database-reader.mjs'));
  console.log('Built desktop process, isolated preload, renderer and film template.');
} catch (error) {
  console.error(`构建失败：${error instanceof Error ? error.message : String(error)}`);
  console.error('dist 目录可能包含半成品，重新运行 npm run build 会重新生成。');
  process.exitCode = 1;
} finally {
  await release();
}
