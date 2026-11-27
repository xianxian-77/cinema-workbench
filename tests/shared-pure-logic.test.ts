import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assetNameAliases, mentionsAsset } from '../src/shared/assistant-targets';
import { episodeDisplayTitle, episodeTitleNumber } from '../src/shared/episode-label';
import { skillReviewState } from '../src/shared/skill-review';
import { frameAssetReferenceCurrent, frameAssetReferenceRevision } from '../src/shared/frame-asset-state';
import type { ProductionProject } from '../src/shared/production-types';
import type { SkillRecord, TrainingJob } from '../src/shared/types';
test('资产别名保留原名、去掉括注并抽出括号内容', () => {
    assert.deepEqual(assetNameAliases('女主（雨夜）'), ['女主（雨夜）', '女主', '雨夜']);
});
test('资产别名去重并丢弃过短的候选', () => {
    assert.deepEqual(assetNameAliases('阿蓝'), ['阿蓝']);
    assert.deepEqual(assetNameAliases('（女）阿蓝'), ['（女）阿蓝', '阿蓝']);
});
test('资产名全为空或只有单字符时不产生可用别名', () => {
    assert.deepEqual(assetNameAliases('  '), []);
    assert.deepEqual(assetNameAliases('女'), []);
});
test('提及资产只要命中任一别名即算提及', () => {
    assert.equal(mentionsAsset('请参考女主（雨夜）的构图', '女主（雨夜）'), true);
    assert.equal(mentionsAsset('请参考雨夜的构图', '女主（雨夜）'), true);
    assert.equal(mentionsAsset('请参考女主的构图', '女主（雨夜）'), true);
});
test('提及资产在文本完全不相关时不成立', () => {
    assert.equal(mentionsAsset('请参考男主的构图', '女主（雨夜）'), false);
});
test('阿拉伯数字集号直接解析为数字', () => {
    assert.equal(episodeTitleNumber('第12集'), 12);
    assert.equal(episodeTitleNumber('第 12 集'), 12);
});
test('中文数字集号按十百千单位解析', () => {
    assert.equal(episodeTitleNumber('第一集'), 1);
    assert.equal(episodeTitleNumber('第三集'), 3);
    assert.equal(episodeTitleNumber('第十集'), 10);
    assert.equal(episodeTitleNumber('第二十三集'), 23);
    assert.equal(episodeTitleNumber('第一百零八集'), 108);
});
test('资产版本固定参考、额外参考和上传参考变化都会使旧图过期', () => {
    const revision = { id: 'child-r1', number: 1, imagePath: '/child.png', prompt: '', changeRequest: '', createdAt: '', sourceRevisionIds: ['ref-r1'], sourceAssetReferenceIds: ['ref'], sourceCreativeReferenceIds: ['upload-1'], sourceReferenceNotes: '保持身份' };
    const project = { id: 'p', assets: [
            { id: 'ref', kind: 'character', name: '角色', description: '', prompt: '', adoptedRevisionId: 'ref-r2', revisions: [{ ...revision, id: 'ref-r1', imagePath: '/ref1.png' }, { ...revision, id: 'ref-r2', imagePath: '/ref2.png' }] },
            { id: 'child', kind: 'character', name: '变体', description: '', prompt: '', adoptedRevisionId: 'child-r1', revisions: [revision] },
        ], frame: { version: 1, programs: [], creativeReferences: [{ id: 'upload-1', type: 'character', name: '上传', note: '材质', imagePath: '/upload.png' }], assetReferences: { child: { assetIds: ['ref'], assetRevisionIds: { ref: 'ref-r1' }, creativeReferenceIds: ['upload-1'], notes: '保持身份' } } } } as unknown as ProductionProject;
    assert.equal(frameAssetReferenceCurrent(project, project.assets[1]), true);
    project.frame!.assetReferences!.child.assetRevisionIds!.ref = 'ref-r2';
    assert.equal(frameAssetReferenceCurrent(project, project.assets[1]), false);
    project.frame!.assetReferences!.child.assetRevisionIds!.ref = 'ref-r1';
    project.frame!.assetReferences!.child.notes = '换材质';
    assert.equal(frameAssetReferenceCurrent(project, project.assets[1]), false);
});
test('下游正式参考版本独立于当前采用的工作板版本', () => {
    const revision = { id: 'r1', number: 1, imagePath: '/card.png', prompt: '', changeRequest: '', createdAt: '' }, single = { ...revision, id: 'r2', number: 2, imagePath: '/single.png' };
    const asset = { id: 'a', kind: 'character' as const, name: '角色', description: '', prompt: '', adoptedRevisionId: 'r1', referenceRevisionId: 'r2', revisions: [revision, single] };
    assert.equal(frameAssetReferenceRevision(asset), single);
    assert.equal(frameAssetReferenceRevision({ ...asset, referenceRevisionId: undefined }), revision);
});
test('全角数字经 NFKC 归一后也能解析为集号', () => {
    assert.equal(episodeTitleNumber('第１２集'), 12);
});
test('不是集号格式的标题不解析出数字', () => {
    assert.equal(episodeTitleNumber('雨夜来信'), undefined);
    assert.equal(episodeTitleNumber('第12'), undefined);
    assert.equal(episodeTitleNumber('第十二集番外'), undefined);
    assert.equal(episodeTitleNumber(undefined), undefined);
});
test('集号与当前集一致时省略重复的集名', () => {
    assert.equal(episodeDisplayTitle('第三集', 3), undefined);
});
test('集号与当前集不一致时标注集名以免混淆', () => {
    assert.equal(episodeDisplayTitle('第三集', 5), '集名：第三集');
});
test('无法解析为集号的标题原样显示', () => {
    assert.equal(episodeDisplayTitle('雨夜来信', 3), '雨夜来信');
});
test('空集名不显示任何内容', () => {
    assert.equal(episodeDisplayTitle('   ', 3), undefined);
    assert.equal(episodeDisplayTitle(undefined, 3), undefined);
});
const at = '2026-10-30T00:00:00Z';
function report(round: number, overrides: Partial<{
    structure: string;
    behavior: string;
    skillVersion: string;
    createdAt: string;
    cases: Array<{
        passed: boolean;
    }>;
}> = {}) {
    return {
        round,
        structure: overrides.structure ?? 'passed',
        behavior: overrides.behavior ?? 'passed',
        skillVersion: overrides.skillVersion,
        createdAt: overrides.createdAt ?? at,
        cases: overrides.cases ?? [{ passed: true }],
        summary: '第 ' + round + ' 轮结果',
    } as unknown as TrainingJob['reports'][number];
}
function job(reports: TrainingJob['reports']): TrainingJob {
    return { id: 'job-1', skillId: 'skill-1', title: '风格研究', status: 'review', stage: '评估', round: 1, maxRounds: 3, logs: [], reports, sources: [], request: { title: '', slug: '', goal: '', template: 'film', sources: [], tests: [], maxRounds: 3, videoOptions: { startSeconds: 0, intervalSeconds: 20, maxFrames: 12, continuous: false } }, createdAt: at, updatedAt: at } as TrainingJob;
}
function skill(overrides: Partial<SkillRecord> = {}): SkillRecord {
    return { id: 'skill-1', title: '风格', slug: 'style', version: '1.0.0', template: 'film', description: '', root: '', createdAt: at, updatedAt: at, quality: { structure: 'passed', behavior: 'passed', coverage: 'declared', human: 'pending' }, ...overrides } as SkillRecord;
}
test('技能复核取轮次与时间最新的报告', () => {
    const state = skillReviewState(job([report(1), report(3, { createdAt: '2026-11-01T00:00:00Z' }), report(2)]));
    assert.equal(state.report?.round, 3);
});
test('技能复核在没有报告时不认为已通过', () => {
    const state = skillReviewState(job([]));
    assert.equal(state.report, undefined);
    assert.equal(state.passed, false);
});
test('技能复核在报告版本与技能版本一致且全部用例通过时判定通过', () => {
    const state = skillReviewState(job([report(1, { skillVersion: '1.0.0' })]), skill());
    assert.equal(state.current, true);
    assert.equal(state.passed, true);
});
test('技能复核在报告版本落后于技能版本时不认为已通过', () => {
    const state = skillReviewState(job([report(1, { skillVersion: '0.9.0' })]), skill());
    assert.equal(state.current, false);
    assert.equal(state.passed, false);
});
test('技能复核在没有版本号时退回比较结构与行为结论', () => {
    const state = skillReviewState(job([report(1)]), skill());
    assert.equal(state.current, true);
    assert.equal(state.passed, true);
});
test('技能复核在行为试跑未通过时不认为已通过', () => {
    const state = skillReviewState(job([report(1, { behavior: 'failed' })]), skill());
    assert.equal(state.passed, false);
});
test('技能复核在存在未通过用例时不认为已通过', () => {
    const state = skillReviewState(job([report(1, { cases: [{ passed: true }, { passed: false }] })]), skill());
    assert.equal(state.passed, false);
});
test('技能复核在技能不属于该任务时不算关联', () => {
    const state = skillReviewState(job([report(1)]), skill({ id: 'other-skill' }));
    assert.equal(state.associated, false);
    assert.equal(state.passed, false);
});
test('技能复核在技能来源任务不匹配时不算关联', () => {
    const state = skillReviewState(job([report(1)]), skill({ sourceJobId: 'other-job' }));
    assert.equal(state.associated, false);
});
test('技能复核只在人工确认后才标记已批准', () => {
    assert.equal(skillReviewState(job([report(1)]), skill()).approved, false);
    assert.equal(skillReviewState(job([report(1)]), skill({ quality: { structure: 'passed', behavior: 'passed', coverage: 'declared', human: 'approved' } })).approved, true);
});
