import test from 'node:test';
import assert from 'node:assert/strict';
import {access, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

const root = fileURLToPath(new URL('../', import.meta.url));

test('清空回收站处理未显示的所有归档项目，保留失败项并允许重试', async t => {
  const executablePath = process.env.FRAME_TEST_CHROMIUM_EXECUTABLE ||
    await findHeadlessShell(path.join(root, 'resources/openfilm/browsers')) || chromium.executablePath();
  if (!await access(executablePath).then(() => true, () => false)) {
    t.skip('Local Chromium is not installed');
    return;
  }
  const output = await mkdtemp(path.join(tmpdir(), 'studio-archive-trash-'));
  t.after(() => rm(output, {recursive: true, force: true}));
  const html = path.join(output, 'index.html');
  await writeFile(html, '<!doctype html><html lang="zh"><meta charset="utf-8"><body class="at-archive"><main id="archive"></main></body></html>');
  const bundle = await build({stdin: {
    resolveDir: path.join(root, 'studio-3d/src'),
    contents: `import {projectArchive} from './project-archive.js';
      void projectArchive(document.getElementById('archive'), () => {}).show();`,
  }, bundle: true, write: false});
  const browser = await chromium.launch({executablePath});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport: {width: 1150, height: 800}, reducedMotion: 'reduce'});
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript({content: `
    const live = [{id: 'live', title: '进行中的影片'}];
    const archivedAt = '2026-11-19T10:00:00Z';
    let archived = Array.from({length: 6}, (_, i) => ({id: 'archive-' + (i + 1), title: '归档项目 ' + (i + 1), archivedAt}));
    archived.push({id: 'episode', title: '第 2 集', parentProjectId: 'archive-1', archivedAt});
    let failOnce = true;
    window.purgeCalls = [];
    window.studio = {call: async (channel, {action, payload}) => {
      if (channel !== 'production.call') throw Error(channel);
      if (action === 'workbench.shell') return {projects: live, archivedProjects: archived, pendingProjectCleanup: 0};
      if (action !== 'projects.purge') throw Error(action);
      window.purgeCalls.push(payload);
      const item = archived.find(row => row.id === payload.id && !row.parentProjectId);
      if (!item || item.title !== payload.confirmation) throw Error('必须以正确的归档项目名称清除项目');
      if (item.id === 'archive-2' && failOnce) {
        failOnce = false;
        throw Error('该项目文件暂时被占用');
      }
      archived = archived.filter(row => row.id !== item.id && row.parentProjectId !== item.id);
      return {id: item.id, deleted: true, cleanupPending: false};
    }};
  `});
  await page.goto(pathToFileURL(html).href);
  for (const name of ['studio.css', 'workstation-ui.css', 'control-feedback.css']) {
    await page.addStyleTag({path: path.join(root, 'studio-3d', name)});
  }
  await page.addScriptTag({content: bundle.outputFiles[0].text});
  const project = page.getByRole('button', {name: '进行中的影片', exact: true});
  await project.waitFor();
  await page.getByRole('button', {name: '打开回收站'}).click();
  const trash = page.locator('.archive-trash-window[open]');
  const clear = trash.getByRole('button', {name: '清空回收站', exact: true});
  const search = trash.getByRole('searchbox', {name: '搜索回收站项目'});
  await search.fill('归档项目 1');
  assert.deepEqual(await trash.locator('li strong').allTextContents(), ['归档项目 1']);

  const question = page.locator('.pixel-confirm[open]');
  const purgeCalls = () => page.evaluate(() => (window as Window & {purgeCalls?: unknown[]}).purgeCalls);
  await clear.click();
  await question.getByRole('button', {name: '取消', exact: true}).click();
  await question.waitFor({state: 'detached'});
  assert.deepEqual(await purgeCalls(), []);
  assert.deepEqual(await trash.locator('li strong').allTextContents(), ['归档项目 1']);

  await clear.click();
  await question.locator('footer').getByRole('button').last().click();
  await trash.getByRole('button', {name: '恢复「归档项目 2」', exact: true}).waitFor();
  assert.deepEqual(await trash.locator('li strong').allTextContents(), ['归档项目 2']);
  const expected = Array.from({length: 6}, (_, i) => ({id: 'archive-' + (i + 1), confirmation: '归档项目 ' + (i + 1)}));
  assert.deepEqual(await purgeCalls(), expected);
  assert.match(await trash.locator('[role="status"]').textContent() ?? '', /未能|未清理|未删除|暂时被占用/);

  await clear.click();
  await question.locator('footer').getByRole('button').last().click();
  await trash.getByText('回收站是空的', {exact: true}).waitFor();
  assert.equal(await trash.locator('li').count(), 0);
  assert.deepEqual(await purgeCalls(), [...expected, expected[1]]);
  await trash.getByRole('button', {name: '关闭回收站'}).click();
  await project.waitFor();
  assert.deepEqual(errors, []);
});
