import type {SkillRecord, StudioEvent} from '../../shared/types';
import {ensure} from './files';
import type {Store} from './store';

export interface SkillMutation {revision: number; record: string;}
export interface SkillReadIdentity extends SkillMutation {id: string;}

export class SkillLifecycle {
  private revisions = new Map<string, number>();
  constructor(private store: Pick<Store,'get'|'put'>, private emit: (event: StudioEvent) => void, private hasActiveJob: (skillId: string) => boolean) {}
  get(id: unknown): SkillRecord {
    ensure(typeof id === 'string', '技能标识无效');
    const skill = this.store.get<SkillRecord>('skill', id);
    ensure(skill, '找不到技能');
    return skill;
  }
  save(skill: SkillRecord): void {
    this.store.put('skill', skill.id, skill);
    this.revisions.set(skill.id, (this.revisions.get(skill.id) || 0) + 1);
    this.emit({type: 'skills', id: skill.id});
  }
  snapshot(skill: SkillRecord): SkillMutation {return {revision: this.revisions.get(skill.id) || 0, record: JSON.stringify(skill)};}
  captureIdentity(skill: SkillRecord): SkillReadIdentity {
    const identity = {id: skill.id, ...this.snapshot(skill)};
    this.assertIdentity([identity]);
    return identity;
  }
  assertIdentity(expected: readonly SkillReadIdentity[]): void {
    for (const identity of expected) {
      ensure(identity.revision === (this.revisions.get(identity.id) || 0)
        && identity.record === JSON.stringify(this.get(identity.id)), 'Skill 在绑定期间已有更新或复核已撤回，请重新核对');
    }
  }
  assertCurrent(skillId: string, expected: SkillMutation): void {
    const current = this.get(skillId);
    ensure(expected.revision === (this.revisions.get(skillId) || 0) && expected.record === JSON.stringify(current), 'Skill 在操作期间已有更新，当前版本和复核状态已保留；请重新查看后操作');
    ensure(!this.hasActiveJob(skillId), '此 Skill 正在训练或验证，请等待完成或先停止任务');
  }
}
