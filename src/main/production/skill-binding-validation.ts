import {captureSkillContent, type SkillContentIdentity} from '../core/skill-approval';
import type {SkillReadIdentity} from '../core/skill-lifecycle';
import {ensure} from '../core/files';
import type {SkillRecord} from '../../shared/types';
import type {ProductionOptions} from './contracts';

export interface SkillBindingReader {
  getSkill(id: string): Promise<SkillRecord>;
  captureSkillIdentity(skill: SkillRecord): SkillReadIdentity;
  assertSkillIdentity(expected: readonly SkillReadIdentity[]): void;
}

export function skillBindingReader(core: Pick<ProductionOptions['core'],'call'|'captureSkillIdentity'|'assertSkillIdentity'>): SkillBindingReader {
  return {
    getSkill: async id => (await core.call('skills.get', {id}) as {skill: SkillRecord}).skill,
    captureSkillIdentity: skill => {
      ensure(core.captureSkillIdentity, '当前宿主缺少只读 Skill 身份核验能力');
      return core.captureSkillIdentity(skill);
    },
    assertSkillIdentity: expected => {
      ensure(core.assertSkillIdentity, '当前宿主缺少只读 Skill 身份核验能力');
      core.assertSkillIdentity(expected);
    },
  };
}

export async function validateSkillBindingSources(sources: readonly Pick<SkillRecord,'root'|'version'>[], identities: readonly SkillContentIdentity[]): Promise<void> {
  for (const [index, source] of sources.entries()) {
    ensure((await captureSkillContent(source)).hash === identities[index].hash, '绑定期间 Skill 内容已变化，请重新核对');
  }
}
