import path from 'node:path';
import {Store} from '../../src/main/core/store';
import {SkillLifecycle} from '../../src/main/core/skill-lifecycle';
import {captureSkillContent} from '../../src/main/core/skill-approval';
import type {SkillRecord} from '../../src/shared/types';

export async function approvedSkillHost(directory: string, root: string) {
  const store = new Store(path.join(directory, 'fixture-core'));
  const lifecycle = new SkillLifecycle(store, () => {}, () => false);
  const skill: SkillRecord = {
    id: 'style', title: '测试风格', slug: 'test-style', version: '1.0.0', root,
    template: 'film', description: 'Fixture', createdAt: 'now', updatedAt: 'now',
    quality: {human: 'approved', structure: 'passed', behavior: 'passed', coverage: 'declared'},
  };
  const approve = async () => {
    skill.review = {version: skill.version, at: 'now', behavior: 'passed', acceptedBehaviorFailures: false, contentHash: (await captureSkillContent(skill)).hash};
    lifecycle.save(skill);
  };
  await approve();
  return {
    identity: {
      captureSkillIdentity: lifecycle.captureIdentity.bind(lifecycle),
      assertSkillIdentity: lifecycle.assertIdentity.bind(lifecycle),
    },
    getSkill: () => lifecycle.get(skill.id), approve, close: () => store.close(),
  };
}
