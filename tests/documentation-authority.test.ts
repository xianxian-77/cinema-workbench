import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checker = import(pathToFileURL(path.join(root, 'scripts/check-doc-authority.mjs')).href);

test('only the active documentation index can define current implementation behavior', async () => {
  const {checkDocumentationAuthority} = await checker;
  const result = await checkDocumentationAuthority(root);
  assert.deepEqual(result.problems, [], JSON.stringify(result.problems, null, 2));
  assert.ok(result.files >= 15);
});

test('documentation authority rejects revived plans and legacy current-entry wording', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-doc-authority-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  await mkdir(path.join(directory, 'docs/archive'), {recursive: true});
  await mkdir(path.join(directory, 'resources/production'), {recursive: true});
  await writeFile(path.join(directory, 'README.md'), '# Test\n');
  await writeFile(path.join(directory, 'AGENTS.md'), 'Read docs/README.md. docs/archive/ is not implementation instructions.\n');
  await writeFile(path.join(directory, 'docs/README.md'), 'workbench.shell workbench.project workbench.projectActivity 工作区缓存\n');
  await writeFile(path.join(directory, 'docs/archive/README.md'), '不是实现说明。不得按其中旧方案实现。当前源码与测试优先。\n');
  await writeFile(path.join(directory, 'resources/production/AGENT_GUIDE.md'), 'docs/README.md docs/archive/ 当前源码和测试\n');
  await writeFile(path.join(directory, 'docs/refactoring-plan.md'), '# 后续重构实施方案\n状态：待实施\n');
  await writeFile(path.join(directory, 'docs/current.md'), '# 当前\n\n工作区通过 `workbench.state` 读取。\n');
  const {checkDocumentationAuthority} = await checker;
  const result = await checkDocumentationAuthority(directory);
  assert.ok(result.problems.some((problem: {message: string}) => problem.message.includes('仍在活动 docs 根目录')));
  assert.ok(result.problems.some((problem: {message: string}) => problem.message.includes('旧 workbench.state')));
});
