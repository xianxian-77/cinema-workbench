import test from 'node:test';
import assert from 'node:assert/strict';
import {skillTrialProjectContext} from '../src/shared/skill-trial-context';
import type {ProductionAsset, ProductionProject} from '../src/shared/production-types';
const revision = (id: string) => ({id, number: 1, imagePath: `/images/${id}.png`, prompt: `已采用提示词-${id}`, changeRequest: '', createdAt: ''});
const asset = (id: string, extra: Partial<ProductionAsset> = {}): ProductionAsset => ({id, kind: 'character', name: id, description: `描述-${id}`, prompt: `未采用草稿-${id}`, revisions: [revision(id)], adoptedRevisionId: id, ...extra});
const project = {id: 'ep2', episodeNumber: 2, episodeTitle: '第二集', title: '影片', brief: '目标', styleGoal: '电影写实', aspectRatio: '16:9', script: '正文'.repeat(10000) + '真正结尾', assets: Array.from({length: 26}, (_, index) => asset(`a${index}`)), shots: Array.from({length: 33}, (_, index) => ({id: `s${index}`, order: index, title: `镜头-${index}`, scriptSegment: '台词', scene: '厨房', action: '动作', cameraMovement: '运镜', prompt: `完整镜头提示词-${index}`}))} as ProductionProject;
test('试跑上下文保留完整剧本与全部镜头资产，使用已采用版本并准确标注范围', () => {
  const text = skillTrialProjectContext(project);
  assert.match(text, /真正结尾/); assert.match(text, /完整镜头提示词-32/); assert.match(text, /已采用提示词-a25/);
  assert.doesNotMatch(text, /未采用草稿-a25|摘录/); assert.match(text, /第二集（ep2）/); assert.match(text, /画幅：16:9/);
});
test('其他集氛围图不进入当前事实；母图过期子图与未采用设计不冒充有效图片', () => {
  const text = skillTrialProjectContext({...project, assets: [asset('parent'), asset('stale', {parentAssetId: 'parent', purpose: 'look', revisions: [{...revision('stale'), sourceRevisionIds: ['old-parent']}]}), asset('own-atmosphere', {purpose: 'atmosphere', sourceEpisodeId: 'ep2'}), asset('other-atmosphere', {purpose: 'atmosphere', sourceEpisodeId: 'ep1'}), asset('draft', {adoptedRevisionId: undefined})]});
  assert.match(text, /own-atmosphere/); assert.doesNotMatch(text, /other-atmosphere|\/images\/stale.png/);
  assert.match(text, /参考版本过期/); assert.match(text, /尚未采用图片/); assert.match(text, /路径和文字记录不等于图片输入/);
});

test('正式参考与采用版本不同时试跑只描述采用图，无采用时不把正式参考标成有效图片', () => {
  const text = skillTrialProjectContext({...project, assets: [asset('hero', {referenceRevisionId: 'old', revisions: [revision('hero'), revision('old')]}), asset('draft', {adoptedRevisionId: undefined, referenceRevisionId: 'draft'})]});
  assert.match(text, /已采用提示词-hero/); assert.match(text, /\/images\/hero.png/);
  assert.doesNotMatch(text, /已采用提示词-old|\/images\/old.png|\/images\/draft.png/);
  assert.match(text, /尚未采用图片/);
});
