import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const summaryModule = import(pathToFileURL(path.join(root, 'scripts/junit-summary.mjs')).href);
const groupsModule = import(pathToFileURL(path.join(root, 'scripts/test-groups.mjs')).href);
const run = promisify(execFile);

test('JUnit timings use leaf testcase time without counting parent suite durations or changing result totals', async () => {
  const {summarizeJUnit, formatJUnitTimings} = await summaryModule;
  const xml = '<testsuites><testsuite file="/repo/slow.test.ts" name="parent" time="99"><testcase name="slow &amp; precise" time="2.25"/><testcase name="failing" time="0.75"><failure/></testcase></testsuite><testcase file="/repo/fast.test.ts" name="fast" time="0.25"/><testcase file="/repo/fast.test.ts" name="skipped" time="NaN"><skipped/></testcase><testcase file="/repo/fast.test.ts" name="negative" time="-2"/></testsuites>';
  const result = summarizeJUnit(xml, '/repo');
  assert.equal(result.total, 5);
  assert.deepEqual(result.byFile.get('slow.test.ts'), {total: 2, failed: 1, skipped: 0});
  assert.deepEqual(result.byFile.get('fast.test.ts'), {total: 3, failed: 0, skipped: 1});
  assert.equal(result.durationByFile.get('slow.test.ts'), 3);
  assert.equal(result.durationByFile.get('fast.test.ts'), 0.25);
  assert.deepEqual(result.testTimings[0], {file: 'slow.test.ts', name: 'slow & precise', seconds: 2.25});
  const report = formatJUnitTimings(result, 1);
  assert.match(report, /叶用例累计时长，非文件或整轮运行的墙钟时长/);
  assert.match(report, /3\.000 秒  slow\.test\.ts/);
  assert.match(report, /2\.250 秒  slow\.test\.ts — slow & precise/);
  assert.doesNotMatch(report, /99\.000|0\.250 秒/);
});

test('test groups cover every test file exactly once and include unnamed media and browser workflows', async () => {
  const {collectTestGroups, classifyTestFile, mediaTestFiles} = await groupsModule;
  const groups = await collectTestGroups(root);
  const actual = (await readdir(path.join(root, 'tests'))).filter(name => name.endsWith('.test.ts')).map(name => `tests/${name}`).sort();
  const grouped: string[] = Object.values(groups).flat() as string[];
  assert.deepEqual([...grouped].sort(), actual);
  assert.equal(new Set(grouped).size, actual.length);
  assert.equal(classifyTestFile('new-regression.test.ts'), 'logic');
  assert.equal(classifyTestFile('new-feature-browser.test.ts'), 'browser');
  for (const filename of ['frame-tail-frame.test.ts', 'media-runtime-state.test.ts', 'openfilm.test.ts']) assert.ok(groups.media.includes(`tests/${filename}`));
  for (const filename of ['integration-desktop.test.ts', 'frame-atmosphere-ui.test.ts']) assert.ok(groups.browser.includes(`tests/${filename}`));
  for (const filename of mediaTestFiles) assert.ok(actual.includes(`tests/${filename}`), `Stale media group file: ${filename}`);
});

test('group selection preserves filters and concurrency while the default still selects the complete glob', async () => {
  const {resolveGroupedTestArguments} = await groupsModule;
  const groups = {logic: ['tests/one.test.ts'], browser: ['tests/two-browser.test.ts'], media: ['tests/frame-host.test.ts']};
  assert.deepEqual(resolveGroupedTestArguments([], groups), ['--test-concurrency=2', 'tests/*.test.ts']);
  assert.deepEqual(resolveGroupedTestArguments(['--test-concurrency=3'], groups), ['--test-concurrency=3', 'tests/*.test.ts']);
  assert.deepEqual(resolveGroupedTestArguments(['--group=logic', '--test-name-pattern=budget', '--test-timeout=5000', '--test-concurrency=1'], groups), ['--test-name-pattern=budget', '--test-timeout=5000', '--test-concurrency=1', 'tests/one.test.ts']);
  assert.deepEqual(resolveGroupedTestArguments(['tests/selected.test.ts'], groups), ['--test-concurrency=2', 'tests/selected.test.ts']);
  assert.throws(() => resolveGroupedTestArguments(['--group=unknown'], groups), /logic、browser 或 media/);
  assert.throws(() => resolveGroupedTestArguments(['--group=logic', '--group=media'], groups), /只能选择一个/);
  assert.throws(() => resolveGroupedTestArguments(['--group=logic', 'tests/other.test.ts'], groups), /不能同时指定文件/);
  assert.throws(() => resolveGroupedTestArguments(['--group=logic', '--test-reporter=junit'], groups), /不支持的测试参数/);
  assert.throws(() => resolveGroupedTestArguments(['--group=logic'], {...groups, logic: []}), /没有文件/);
});

test('test entrypoint displays actual timing rankings and keeps Node parent counts separate from JUnit leaves', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-test-feedback-'));
  try {
    const filename = path.join(directory, 'nested.test.mjs');
    await writeFile(filename, "import test from 'node:test'; test('parent',async t=>{await t.test('leaf',async()=>{await new Promise(resolve=>setTimeout(resolve,10));});});");
    const environment = {...process.env};
    delete environment.NODE_TEST_CONTEXT;
    const result = await run(process.execPath, [path.join(root, 'scripts/test.mjs'), filename], {cwd: root, env: environment});
    assert.match(result.stdout, /tests 2/);
    assert.match(result.stdout, /共 1 个叶用例；Node 汇总可能另含父测试/);
    assert.match(result.stdout, /慢文件前 1 项/);
    assert.match(result.stdout, /慢用例前 1 项/);
    assert.match(result.stdout, /nested\.test\.mjs — leaf/);
    const reportFile = result.stdout.match(/JUnit 报告：([^\n]+)/)![1].trim();
    const {summarizeJUnit} = await summaryModule;
    const summary = summarizeJUnit(await readFile(reportFile, 'utf8'), root);
    assert.equal(summary.total, 1);
    assert.ok(summary.testTimings[0].seconds > 0);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});
