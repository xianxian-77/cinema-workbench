import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {confinedMetadata, copyTree, fileList, sha256} from '../src/main/core/files';
import {readSkillRuleResource, SKILL_RULE_LIMITS, skillDocumentSignature} from '../src/main/core/skill-rules';

async function fixture() {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'studio-rule-snapshot-')));
  const root = path.join(directory, 'source');
  await fs.mkdir(path.join(root, 'references'), {recursive: true});
  await fs.writeFile(path.join(root, 'SKILL.md'), `# ${randomUUID()}\n[b](references/b.md) [a](references/a.md)`);
  await fs.writeFile(path.join(root, 'references/a.md'), '完整暖光规则。');
  await fs.writeFile(path.join(root, 'references/b.md'), '保留末尾表演细节。');
  return {directory, root, close: () => fs.rm(directory, {recursive: true, force: true})};
}

test('identical isolated copies share only complete rule text and verify the current copy bytes', async t => {
  const f = await fixture(); t.after(f.close);
  const copied = path.join(f.directory, 'copy');
  await copyTree(f.root, copied);
  const first = await readSkillRuleResource(f.root);
  const second = await readSkillRuleResource(copied);
  assert.equal(first.cacheHit, false);
  assert.equal(second.cacheHit, true);
  assert.equal(second.text, first.text);
  assert.equal(second.contentHash, sha256(second.text));
  assert.equal(second.bytes, Buffer.byteLength(second.text));
  assert.equal(second.documents, 3);
  assert.ok(second.text.indexOf('文件：SKILL.md') < second.text.indexOf('文件：references/a.md'));
  assert.ok(second.text.indexOf('文件：references/a.md') < second.text.indexOf('文件：references/b.md'));
  assert.ok(!second.text.includes(f.directory));
  const filename = path.join(copied, 'references/a.md'), before = await fs.stat(filename);
  await fs.writeFile(filename, '完整冷光规则。');
  await fs.utimes(filename, before.atime, before.mtime);
  const changed = await readSkillRuleResource(copied);
  assert.equal(changed.cacheHit, false);
  assert.match(changed.text, /完整冷光规则/);
  assert.notEqual(changed.contentHash, first.contentHash);
  assert.equal((await readSkillRuleResource(f.root)).contentHash, first.contentHash);
  await fs.rm(filename);
  await assert.rejects(readSkillRuleResource(copied), /规则引用缺失或不可读/);
});

test('a warm content cache cannot hide symlinks or references outside the current copy', async t => {
  const f = await fixture(); t.after(f.close);
  const copied = path.join(f.directory, 'copy'); await copyTree(f.root, copied);
  await readSkillRuleResource(f.root);
  const target = path.join(copied, 'references/a.md');
  await fs.rm(target); await fs.symlink(path.join(f.root, 'references/a.md'), target);
  await assert.rejects(readSkillRuleResource(copied), /符号链接/);
  await fs.rm(target); await fs.writeFile(target, '完整暖光规则。');
  await fs.writeFile(path.join(copied, 'SKILL.md'), '# Invalid\n[escape](../outside.md)');
  await assert.rejects(readSkillRuleResource(copied), /超出冻结快照/);
  await fs.writeFile(path.join(copied, 'SKILL.md'), '# Invalid\n[escape](/outside.md)');
  await assert.rejects(readSkillRuleResource(copied), /超出冻结快照/);
});

test('changing an earlier document between complete snapshot reads rejects mixed rule versions', async t => {
  const f = await fixture(); t.after(f.close);
  const first = path.join(f.root, 'references/a.md'), later = path.join(f.root, 'references/b.md');
  const before = await fs.stat(first), stat = fs.stat.bind(fs);
  let changed = false;
  t.mock.method(fs, 'stat', async (...args: Parameters<typeof fs.stat>) => {
    if (String(args[0]) === later && !changed) {
      changed = true;
      await fs.writeFile(first, '完整冷光规则。');
      await fs.utimes(first, before.atime, before.mtime);
    }
    return stat(...args);
  });
  await assert.rejects(readSkillRuleResource(f.root), /读取期间已有修改/);
  assert.equal(changed, true);
  const current = await readSkillRuleResource(f.root);
  assert.equal(current.cacheHit, false, 'failed verification never populates the content cache');
  assert.match(current.text, /完整冷光规则/);
  assert.equal(current.contentHash, sha256(current.text));
});

test('a file growing after its initial stat cannot produce unchecked rule text', async t => {
  const f = await fixture(); t.after(f.close);
  const filename = path.join(f.root, 'SKILL.md'), lstat = fs.lstat.bind(fs);
  let changed = false;
  let reads = 0;
  t.mock.method(fs, 'lstat', async (...args: Parameters<typeof fs.lstat>) => {
    const result = await lstat(...args);
    if (String(args[0]) === filename && ++reads === 2 && !changed) {
      changed = true;
      await fs.appendFile(filename, '\nContent added during the read.');
    }
    return result;
  });
  await assert.rejects(readSkillRuleResource(f.root), /读取期间已有修改/);
  assert.equal(changed, true);
});

test('rule budgets reject excess bytes and documents without truncating the requested rules', async t => {
  const f = await fixture(); t.after(f.close);
  await fs.writeFile(path.join(f.root, 'SKILL.md'), 'x'.repeat(SKILL_RULE_LIMITS.bytes + 1));
  await assert.rejects(readSkillRuleResource(f.root), /超过 2 MiB.*未截断规则/);
  await fs.writeFile(path.join(f.root, 'SKILL.md'), '# Small');
  for (let start = 0; start < SKILL_RULE_LIMITS.documents; start += 32) {
    await Promise.all(Array.from({length: Math.min(32, SKILL_RULE_LIMITS.documents - start)}, (_, offset) => fs.writeFile(path.join(f.root, 'references', `${start + offset}.md`), 'rule')));
  }
  await assert.rejects(readSkillRuleResource(f.root), /超过 2048 份.*未截断规则/);
});

test('confined metadata signatures read the current file after enumeration', async t => {
  const f = await fixture(); t.after(f.close);
  for (const row of await fileList(f.root)) {
    assert.deepEqual(Object.keys(row), ['path', 'bytes']);
    const {info} = await confinedMetadata(f.root, row.path), current = await fs.stat(path.join(f.root, row.path));
    assert.deepEqual([info.size, info.mtimeMs, info.ctimeMs, info.ino], [current.size, current.mtimeMs, current.ctimeMs, current.ino]);
  }
  const before = await skillDocumentSignature(f.root);
  await fs.writeFile(path.join(f.root, 'references/a.md'), 'New version');
  assert.notEqual(await skillDocumentSignature(f.root), before);
  await fs.symlink(path.join(f.root, 'SKILL.md'), path.join(f.root, 'references/linked.md'));
  await assert.rejects(skillDocumentSignature(f.root), /符号链接/);
});

test('reading several metadata entries still checks each current path component', async t => {
  const f = await fixture(); t.after(f.close);
  assert.equal((await confinedMetadata(f.root, 'references/a.md')).filename, path.join(f.root, 'references/a.md'));
  await assert.rejects(confinedMetadata(f.root, '../outside.md'), /越界/);
  await assert.rejects(confinedMetadata(f.root, '/outside.md'), /绝对路径/);
  await assert.rejects(confinedMetadata(f.root, 'references\\a.md'), /绝对路径/);
  await fs.rename(path.join(f.root, 'references'), path.join(f.directory, 'outside'));
  await fs.symlink(path.join(f.directory, 'outside'), path.join(f.root, 'references'));
  await assert.rejects(confinedMetadata(f.root, 'references/a.md'), /符号链接/);
});

for (const ancestor of [false, true]) test(`replacement of the ${ancestor ? 'root ancestor' : 'root directory'} cannot reuse mixed compiled rules`, async t => {
  const f = await fixture(); t.after(f.close);
  const parent = path.join(f.directory, 'parent'), replacement = path.join(f.directory, 'replacement');
  await fs.mkdir(parent); await fs.mkdir(replacement);
  const root = path.join(parent, 'source'), replacementRoot = path.join(replacement, 'source');
  await copyTree(f.root, root); await copyTree(f.root, replacementRoot);
  await fs.appendFile(path.join(replacementRoot, 'SKILL.md'), '\nNew current root.');
  const filename = path.join(root, 'SKILL.md'), stat = fs.stat.bind(fs);
  let changed = false;
  t.mock.method(fs, 'stat', async (...args: Parameters<typeof fs.stat>) => {
    const result = await stat(...args);
    if (String(args[0]) === filename && !changed) {
      changed = true;
      const target = ancestor ? parent : root;
      await fs.rename(target, `${target}-original`);
      await fs.symlink(ancestor ? replacement : replacementRoot, target);
    }
    return result;
  });
  await assert.rejects(readSkillRuleResource(root), /读取期间已有修改/);
  assert.equal(changed, true);
  const current = await readSkillRuleResource(root);
  assert.match(current.text, /New current root/);
  assert.equal(current.contentHash, sha256(current.text));
});

test('copying rechecks a source parent replaced by a symlink after enumeration', async t => {
  const f = await fixture(); t.after(f.close);
  const original = fs.copyFile.bind(fs), destination = path.join(f.directory, 'copy');
  let changed = false;
  t.mock.method(fs, 'copyFile', async (...args: Parameters<typeof fs.copyFile>) => {
    await original(...args);
    if (!changed) {
      changed = true;
      await fs.rename(path.join(f.root, 'references'), path.join(f.directory, 'outside'));
      await fs.symlink(path.join(f.directory, 'outside'), path.join(f.root, 'references'));
    }
  });
  await assert.rejects(copyTree(f.root, destination), /符号链接/);
  assert.equal(changed, true);
  await assert.rejects(fs.stat(path.join(destination, 'references/b.md')), {code: 'ENOENT'});
});
