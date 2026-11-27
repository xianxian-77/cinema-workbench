import type {SkillRecord, TrainingJob} from '../../shared/types';
import {assistantLimits} from '../../shared/assistant-limits';
import {ensure} from './files';
import type {Store} from './store';
import {captureSkillContent} from './skill-approval';

interface SupplementBase {root: string; version: string; hash: string; hashVersion?: 2;}

export function validateSupplementInstruction(input: Record<string, unknown>): string | undefined {
  for (const key of Object.keys(input)) ensure(['id', 'sources', 'videoOptions', 'instruction'].includes(key), `追加样本不接受字段 ${key}`);
  if (input.instruction === undefined) return;
  ensure(typeof input.instruction === 'string' && input.instruction.trim().length > 0 && input.instruction.length <= assistantLimits.supplementInstruction, '补充学习要求不能为空或过长');
  return input.instruction.trim();
}

export function createSkillSupplementGuard(store: Pick<Store,'get'|'put'|'delete'>, getSkill: (id: unknown) => SkillRecord) {
  const capture = captureSkillContent;

  function remember(jobId: string, identity: SupplementBase): void {
    store.put('supplement-base', jobId, identity);
  }

  async function verify(job: TrainingJob): Promise<SkillRecord> {
    const base = getSkill(job.request.baseSkillId);
    let expected = store.get<SupplementBase>('supplement-base', job.id);
    const actual = await capture(base);
    if (!expected) {
      ensure(!store.get<SkillRecord>('skill-draft', job.id), '历史补充草稿缺少原版本记录，请基于当前 Skill 重新追加样本，当前规则已保留');
      expected = actual;
      remember(job.id, expected);
    }
    const current = getSkill(base.id);
    const expectedHash = !expected.hashVersion && actual.hash !== expected.hash ? (await captureSkillContent(base, 1)).hash : actual.hash;
    ensure(current.root === base.root && current.version === base.version && actual.root === expected.root && actual.version === expected.version && expectedHash === expected.hash, '原 Skill 在补充任务期间已有更新，旧草稿未覆盖当前规则；请基于当前版本重新追加样本');
    if (!expected.hashVersion) remember(job.id, actual);
    return current;
  }

  function clear(jobId: string): void {
    store.delete('supplement-base', jobId);
  }

  return {capture, remember, verify, clear};
}
