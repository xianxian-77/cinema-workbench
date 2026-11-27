import type {NewJob, SourceInput} from '../../shared/types';
import {ensure, slug} from './files';

export function object(value: unknown): Record<string, unknown> {ensure(value && typeof value === 'object' && !Array.isArray(value), '请求格式无效'); return value as Record<string, unknown>;}
export function requiredString(value: unknown, label: string, maximum = 100000): string {ensure(typeof value === 'string' && value.trim().length > 0 && value.length <= maximum, `${label}不能为空或过长`); return value.trim();}
export function jsonFromModel<T>(text: string): T {
  const plain = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try {return JSON.parse(plain) as T;} catch {throw new Error('模型返回的结构化结果不是有效 JSON，请修订或更换兼容模型');}
}
export function validateJob(input: unknown): NewJob {
  const value = object(input);
  const autoPlan = value.autoPlan === true;
  const supplement = value.supplement === true;
  const baseSkillId = typeof value.baseSkillId === 'string' && value.baseSkillId ? value.baseSkillId : undefined;
  ensure(!supplement || baseSkillId, '追加样本缺少原技能');
  const title = autoPlan
    ? (typeof value.title === 'string' ? value.title.trim().slice(0, 120) : '') || 'AI 正在整理技能'
    : requiredString(value.title, '技能名称', 120);
  const identifier = autoPlan
    ? (typeof value.slug === 'string' && value.slug.trim() ? slug(value.slug.trim()) : 'skill-pending')
    : slug(requiredString(value.slug, '技能标识', 64));
  ensure(value.template === 'auto' || value.template === 'general' || value.template === 'film', '模板无效');
  ensure(!autoPlan || value.template === 'auto' || value.template === 'general' || value.template === 'film', '模板无效');
  const goal = autoPlan
    ? (typeof value.goal === 'string' ? value.goal.trim().slice(0, 30000) : '') || '根据所提供素材自动提炼一套可复用方法。'
    : requiredString(value.goal, '训练目标', 30000);
  ensure(Array.isArray(value.sources) && value.sources.length <= 100, '资料数量无效');
  const sources = value.sources.map(source => {
    const row = object(source);
    ensure(row.kind === 'text' || row.kind === 'url' || row.kind === 'file', '来源类型无效');
    const startSeconds = row.startSeconds === undefined ? undefined : Number(row.startSeconds);
    const endSeconds = row.endSeconds === undefined ? undefined : Number(row.endSeconds);
    ensure(startSeconds === undefined || Number.isFinite(startSeconds) && startSeconds >= 0, '来源起点无效');
    ensure(endSeconds === undefined || Number.isFinite(endSeconds) && endSeconds > (startSeconds || 0), '来源终点无效');
    return {kind: row.kind, value: requiredString(row.value, '来源内容', 2000000), name: typeof row.name === 'string' ? row.name.slice(0, 200) : undefined, startSeconds, endSeconds} as SourceInput;
  });
  ensure(Array.isArray(value.tests) && value.tests.length <= 12 && value.tests.every(test => typeof test === 'string' && test.length <= 10000), '测试任务格式无效');
  const maxRounds = Number(value.maxRounds ?? 3);
  ensure(Number.isInteger(maxRounds) && maxRounds >= 1 && maxRounds <= 3, '首版最多三轮生成与修订');
  const video = object(value.videoOptions);
  const startSeconds = Number(video.startSeconds ?? 0);
  const endSeconds = video.endSeconds === undefined || video.endSeconds === null ? undefined : Number(video.endSeconds);
  const intervalSeconds = Number(video.intervalSeconds ?? 30);
  const maxFrames = Number(video.maxFrames ?? 60);
  ensure(Number.isFinite(startSeconds) && startSeconds >= 0 && (endSeconds === undefined || (Number.isFinite(endSeconds) && endSeconds > startSeconds)), '视频分析区间无效');
  ensure(Number.isFinite(intervalSeconds) && intervalSeconds >= 0.25 && intervalSeconds <= 3600 && Number.isInteger(maxFrames) && maxFrames >= 1 && maxFrames <= 300, '采样间隔或帧数预算无效');
  const samplingMode = video.samplingMode ?? 'interval';
  ensure(samplingMode === 'interval' || samplingMode === 'distributed', '采样方式无效');
  ensure(!autoPlan || sources.length > 0, '请先加入至少一份素材，AI 才能生成技能方案');
  const autoPlanHint = typeof value.autoPlanHint === 'string' ? value.autoPlanHint.trim().slice(0, 10000) : undefined;
  return {title, slug: identifier, template: value.template, goal, autoPlan, autoPlanHint, baseSkillId, supplement, sources, tests: (value.tests as string[]).map(test => test.trim()).filter(Boolean), maxRounds, videoOptions: {startSeconds, endSeconds, intervalSeconds, maxFrames, continuous: Boolean(video.continuous), samplingMode}};
}
