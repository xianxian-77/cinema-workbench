import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {nasBrowsePath, parseNasLocations} from '../src/main/core/nas-locations';

test('NAS 发现只返回真实 SMB 挂载点，支持中文、空格和改名，不返回账号信息', () => {
  const current = '/Volumes/源筑映画资料库-3254113329';
  const output = [
    '/dev/disk3 on / (apfs, local)',
    '/dev/disk4 on /Volumes/old-share (apfs, local)',
    `//mac@SMARTSTORAGE._smb._tcp.local/share on ${current} (smbfs, nodev, nosuid)`,
    '//mac@192.168.0.11/Team%20Media on /Volumes/Team Media (smbfs, mounted by mac)',
    `//mac@192.168.0.11/duplicate on ${current} (smbfs, nodev)`,
    'invalid on /Volumes/local (nfs, nodev)',
  ].join('\n');
  const results = parseNasLocations(output);
  assert.equal(results.length, 2);
  assert.deepEqual(results.find(item => item.path === current), {name: '源筑映画资料库-3254113329', path: current});
  assert.ok(results.some(item => item.name === 'Team Media'));
  assert.doesNotMatch(JSON.stringify(results), /mac@|SMARTSTORAGE|old-share|192\.168/);
  assert.deepEqual(parseNasLocations(''), []);
});

test('NAS 浏览保留有效选择，改名导致旧路径失效时从卷目录开始，不建立旧目录', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nas-picker-'));
  try {
    const old = path.join(directory, 'old-share');
    const renamed = path.join(directory, 'new-share');
    await fs.mkdir(old);
    assert.equal(await nasBrowsePath(old), old);
    await fs.rename(old, renamed);
    assert.equal(await nasBrowsePath(old), process.platform === 'darwin' ? '/Volumes' : undefined);
    await assert.rejects(fs.stat(old), {code: 'ENOENT'});
    assert.equal(await nasBrowsePath(renamed), renamed);
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});
