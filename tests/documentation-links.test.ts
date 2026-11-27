import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checker = import(pathToFileURL(path.join(root, 'scripts/check-doc-links.mjs')).href);

test('current and archived documentation has no broken local links', async () => {
  const {checkDocumentationLinks} = await checker;
  const result = await checkDocumentationLinks(root);
  assert.deepEqual(result.problems, [], JSON.stringify(result.problems, null, 2));
  assert.ok(result.files >= 14, 'Public project and developer guides were checked');
  assert.ok(result.checked >= 20, 'The guides link to implementation details and to each other');
});

test('documentation checker resolves moved files, encoded paths and headings while ignoring code examples', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-document-links-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  await mkdir(path.join(directory, 'docs/archive'), {recursive: true});
  await writeFile(path.join(directory, 'README.md'), '[current](docs/current.md#阶段一)\n[space](docs/with%20space.md)\n[external](https://example.com/missing)\n');
  await writeFile(path.join(directory, 'docs/with space.md'), '# 空间\n');
  await writeFile(path.join(directory, 'docs/current.md'), '# 阶段一\n\n[archive](archive/record.md)\n\n```md\n[example](missing.md)\n```\n\n`[example](also-missing.md)`\n');
  await writeFile(path.join(directory, 'docs/archive/record.md'), '# 原记录\n\n[back]: ../current.md#阶段一\n[bad](../missing.md)\n[bad heading](../current.md#不存在)\n[outside](../../../outside.md)\n');
  const {checkDocumentationLinks} = await checker;
  const result = await checkDocumentationLinks(directory);
  assert.equal(result.problems.length, 3);
  assert.deepEqual(result.problems.map((problem: {message: string}) => problem.message), ['目标不存在', 'Markdown 标题锚点不存在：不存在', '本地链接越出仓库']);
});
