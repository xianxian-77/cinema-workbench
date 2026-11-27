import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {copyTree, sha256} from '../src/main/core/files';
import {checkFilmRequiredFiles, checkSkillReferences, filmRequiredFiles, prepareEvaluationEvidence, resolveMarkdownReference, verifyEvidenceReview} from '../src/main/core/skill-validation';
import {inspectTrial} from '../src/main/production/assistant-audit';
import type {ProductionRuntime} from '../src/main/production/contracts';

async function temporary() {return fs.mkdtemp(path.join(os.tmpdir(), 'skill-evidence-test-'));}
async function write(root: string, relative: string, content: string | Buffer) {
  await fs.mkdir(path.dirname(path.join(root, relative)), {recursive: true});
  await fs.writeFile(path.join(root, relative), content);
}
async function evidenceFixture(root: string) {
  const source = path.join(root, 'source');
  const image = await sharp({create: {width: 12, height: 8, channels: 3, background: '#aabbcc'}}).png().toBuffer();
  await write(source, 'SKILL.md', '[场景](./references/场景地图.md)');
  await write(source, 'references/场景地图.md', 'F001：实际场景。');
  await write(source, 'references/library.json', JSON.stringify({frames: [{id: 'F001', image: 'assets/原始帧/F001.png'}]}));
  await write(source, 'assets/原始帧/F001.png', image);
  const trial = path.join(root, 'trial');
  await copyTree(source, path.join(trial, '.agents/skills/film-test'));
  return {source, trial, image, evidence: await prepareEvaluationEvidence(trial, 'film-test', true)};
}

test('Markdown paths resolve relative to each document while preserving Unicode and rejecting escapes', async () => {
  const directory = await temporary();
  try {
    await write(directory, 'SKILL.md', '[场景](./references/场景地图.md)\n[encoded](references/%E5%9C%BA%E6%99%AF%E5%9C%B0%E5%9B%BE.md#frame)\n[external](https://example.com/)\n```md\n[example](missing-example.md)\n```');
    await write(directory, 'references/场景地图.md', '[入口](../SKILL.md)');
    assert.equal((await checkSkillReferences(directory)).every((check) => check.passed), true);
    assert.equal(resolveMarkdownReference('references/nested/card.md', '../../SKILL.md'), 'SKILL.md');
    assert.throws(() => resolveMarkdownReference('SKILL.md', '../outside.md'), /越界/);
    assert.throws(() => resolveMarkdownReference('SKILL.md', '%2fetc/passwd'), /绝对路径/);
    await write(directory, 'references/场景地图.md', '[缺失](missing.md)\n[越界](../../outside.md)');
    const checks = await checkSkillReferences(directory);
    assert.equal(checks.filter((check) => !check.passed).length, 2);
    assert.ok(checks.some((check) => check.detail.includes('references/场景地图.md → missing.md')));
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});

test('film required-file check reports every missing canonical file, including scene map', async () => {
  const directory = await temporary();
  try {
    const template = path.join(process.cwd(), 'resources/templates/film-style-dna-workflow');
    const required = await filmRequiredFiles(template);
    assert.ok(required.includes('references/场景地图.md'));
    await write(directory, 'SKILL.md', 'real document');
    const checks = await checkFilmRequiredFiles(directory, template);
    assert.equal(checks[0].passed, false);
    assert.ok(required.filter((item) => item !== 'SKILL.md').every((item) => checks[0].detail.includes(item)));
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});

test('visual trial receives independent actual originals and rejects fabricated evidence review or evidence mutation', async () => {
  const directory = await temporary();
  try {
    const fixture = await evidenceFixture(directory);
    const {trial, source, evidence, image} = fixture;
    assert.deepEqual(evidence.errors, []);
    assert.equal(evidence.images.length, 1);
    assert.ok(evidence.images[0].startsWith(await fs.realpath(trial) + path.sep));
    assert.deepEqual(await fs.readFile(evidence.images[0]), image);
    const manifest = await fs.readFile(path.join(trial, 'evidence-context.json'), 'utf8');
    assert.ok(!manifest.includes(source));
    assert.equal((await verifyEvidenceReview(trial, evidence, '已看图，符合')).errors.length, 1);
    await write(trial, 'evidence-review.json', JSON.stringify({inspectedFrameIds: ['F001'], unavailableFrameIds: [], limitations: '没有全片原图，仅检查已采样帧。'}));
    assert.deepEqual((await verifyEvidenceReview(trial, evidence, 'F001 展现冷色环境。没有全片原图，仅检查已采样帧。')).errors, []);
    assert.ok((await verifyEvidenceReview(trial, evidence, '原图不在当前目录，不能独立检查，但结果符合。')).errors.length > 0);
    await write(trial, 'evidence-review.json', JSON.stringify({inspectedFrameIds: ['invented'], unavailableFrameIds: [], limitations: ''}));
    assert.ok((await verifyEvidenceReview(trial, evidence, '完成')).errors.some((item) => item.includes('不存在的参考帧')));
    await write(trial, 'evidence-review.json', JSON.stringify({inspectedFrameIds: ['F001'], unavailableFrameIds: [], limitations: ''}));
    await fs.writeFile(evidence.images[0], 'tampered');
    assert.ok((await verifyEvidenceReview(trial, evidence, '完成')).errors.some((item) => item.includes('被修改')));
    assert.equal(sha256(await fs.readFile(path.join(source, 'assets/原始帧/F001.png'))), sha256(image));
    await fs.writeFile(evidence.images[0], image);
    await fs.writeFile(path.join(trial, 'evidence-context.json'), '{}');
    assert.ok((await verifyEvidenceReview(trial, evidence, '完成')).errors.some((item) => item.includes('清单在试跑期间被修改')));
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});

test('film missing or corrupt originals cannot pass while a text-only Skill needs no visual frames', async () => {
  const directory = await temporary();
  try {
    const fixture = await evidenceFixture(directory);
    await fs.writeFile(fixture.evidence.images[0], 'not an image');
    const corrupt = await prepareEvaluationEvidence(fixture.trial, 'film-test', true);
    assert.equal(corrupt.images.length, 0);
    assert.ok(corrupt.errors.some((item) => item.includes('F001 原图不可用')));
    await fs.rm(fixture.evidence.images[0]);
    const missing = await prepareEvaluationEvidence(fixture.trial, 'film-test', true);
    assert.ok(missing.errors.length > 0);
    const plainRoot = path.join(directory, 'plain');
    await write(plainRoot, '.agents/skills/text-only/SKILL.md', 'A text only skill.');
    const plain = await prepareEvaluationEvidence(plainRoot, 'text-only', false);
    assert.deepEqual(plain.errors, []);
    assert.deepEqual(plain.images, []);
    const emptyTrial = await inspectTrial({timestamp: () => 'test'} as ProductionRuntime, plainRoot, 'empty', 'text-only');
    assert.ok(emptyTrial.value.issues.some((item) => item.message.includes('没有生成实际产物')));
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});

test('trial audit surfaces failed visual evidence as errors and supplies actual frame previews', async () => {
  const directory = await temporary();
  try {
    const fixture = await evidenceFixture(directory);
    await write(fixture.trial, 'result.md', '原图不在当前目录，但是符合。');
    const runtime = {timestamp: () => 'test'} as ProductionRuntime;
    const audit = await inspectTrial(runtime, fixture.trial, 'trial-1', 'film-test');
    assert.ok(audit.value.issues.some((item) => item.severity === 'error' && item.message.includes('视觉核验记录')));
    assert.equal(audit.images[0], fixture.evidence.images[0]);
    await write(fixture.trial, 'evidence-context.json', '{}');
    const tampered = await inspectTrial(runtime, fixture.trial, 'trial-1', 'film-test', fixture.evidence);
    assert.ok(tampered.value.issues.some((item) => item.severity === 'error' && item.message.includes('清单在试跑期间被修改')));
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});
