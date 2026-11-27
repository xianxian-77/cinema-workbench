import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import type {SkillRecord} from '../../shared/types';
import {confined, ensure, fileList} from './files';

export interface SkillContentIdentity {root: string; version: string; hash: string; hashVersion?: 2;}

export async function captureSkillContent(skill: Pick<SkillRecord, 'root' | 'version'>, hashVersion: 1 | 2 = 2): Promise<SkillContentIdentity> {
  const hash = createHash('sha256');
  for (const file of await fileList(skill.root, true)) {
    if (hashVersion === 2 && file.path === 'studio-package.json') continue;
    const filename = await confined(skill.root, file.path);
    const before = await stat(filename);
    ensure(before.size === file.bytes, 'Skill 文件在内容核验期间已有修改，请重试');
    hash.update(file.path).update('\0').update(String(file.bytes)).update('\0');
    let count = 0;
    for await (const bytes of createReadStream(filename)) {count += bytes.length; hash.update(bytes);}
    const after = await stat(filename);
    ensure(count === before.size && after.size === count && after.mtimeMs === before.mtimeMs && after.ino === before.ino, 'Skill 文件在内容核验期间已有修改，请重试');
  }
  return {root: skill.root, version: skill.version, hash: hash.digest('hex'), ...(hashVersion === 2 ? {hashVersion: 2 as const} : {})};
}

export async function assertSkillApprovedContent(skill: SkillRecord): Promise<SkillContentIdentity> {
  ensure(skill.quality.human === 'approved', '请先检查产物并完成人工确认');
  ensure(skill.review?.version === skill.version && skill.review.contentHash, '此 Skill 的历史人工复核未记录内容指纹，请重新检查当前版本并人工确认');
  const identity = await captureSkillContent(skill);
  ensure(identity.hash === skill.review.contentHash, 'Skill 内容在人工复核后已有修改，请重新验证并人工确认当前内容');
  return identity;
}
