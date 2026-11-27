import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {build} from 'esbuild';
import type {OpenFilmHost} from '../src/main/openfilm-host';

test('cancelling a queued OpenFilm request settles promptly without interrupting the active render', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-openfilm-queue-'));
  const moduleRoot = path.join(directory, 'resources/openfilm/server-package/src');
  const project = path.join(directory, 'project');
  await fs.mkdir(moduleRoot, {recursive: true}); await fs.mkdir(project);
  await fs.writeFile(path.join(moduleRoot, 'render.mjs'), `import {writeFile} from 'node:fs/promises';
    export async function render(_files, options) {
      const interval = setInterval(() => options.onProgress(1, 10), 30);
      try {await new Promise(resolve => setTimeout(resolve, 1200)); options.signal.throwIfAborted(); await writeFile(options.out, 'fixture rendered');}
      finally {clearInterval(interval);}
    }`);
  await fs.writeFile(path.join(moduleRoot, 'look.mjs'), 'export async function look(){return {ok:true,files:[],lines:["fixture checked"]};}');
  await fs.writeFile(path.join(moduleRoot, 'host.mjs'), 'export async function closeBrowsers() {}');
  await build({entryPoints: [path.resolve('src/main/openfilm-host.ts')], outfile: path.join(directory, 'host.cjs'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent'});
  await fs.copyFile(path.resolve('src/main/openfilm-worker.mjs'), path.join(directory, 'openfilm-worker.mjs'));
  const {createOpenFilmHost} = require(path.join(directory, 'host.cjs')) as typeof import('../src/main/openfilm-host');
  const host: OpenFilmHost = createOpenFilmHost({dataDir: directory, resourcesDir: path.join(directory, 'resources'), ffmpeg: '', ffprobe: ''});
  t.after(async () => {host.close(); await fs.rm(directory, {recursive: true, force: true});});
  let started!: () => void; const running = new Promise<void>(resolve => {started = resolve;});
  const output = path.join(project, 'render.mp4');
  const rendering = host.render(project, output, 24, new AbortController().signal, started);
  await running;
  const controller = new AbortController();
  const cancelled = assert.rejects(host.inspect(project, controller.signal), /已取消/);
  controller.abort();
  await Promise.race([cancelled, new Promise((_, reject) => setTimeout(() => reject(new Error('queued cancellation waited for active render')), 300))]);
  await rendering;
  assert.equal(await fs.readFile(output, 'utf8'), 'fixture rendered');
  assert.equal((await host.inspect(project)).valid, true);
});
