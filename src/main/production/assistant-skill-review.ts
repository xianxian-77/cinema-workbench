import type { SkillQuality, SkillReviewInvalidation, TestReport } from '../../shared/types';

export function readableSkillReview(value: unknown, imageCount: number): string {
  const audit = value as {title?: string; version?: string; manifest?: {description?: string}; quality?: SkillQuality; instructions?: string; reports?: TestReport[]; reportCurrent?: boolean; issues?: Array<{message: string}>; referencePreviews?: Array<{path: string; text: string}>; reviewInvalidated?: SkillReviewInvalidation};
  const check = (state?: string) => state === 'passed' ? '通过' : state === 'failed' ? '未通过' : '待验证';
  const report = [...(audit.reports || [])].sort((first, second) => first.round - second.round || first.createdAt.localeCompare(second.createdAt)).at(-1);
  const lines = [
    `Skill：${audit.title || '当前风格资产'}${audit.version ? ` · v${audit.version.replace(/^v/, '')}` : ''}`,
    audit.manifest?.description || '',
    `结构检查：${check(audit.quality?.structure)}；行为试跑：${check(audit.quality?.behavior)}；人工复核：${audit.quality?.human === 'approved' ? '已确认' : '待确认'}。`,
    report ? `${audit.reportCurrent ? '当前版本验证' : '历史验证（不代表当前版本）'}：第 ${report.round} 轮，${report.cases.filter(item => item.passed).length}/${report.cases.length} 项通过。${report.summary}` : '尚无行为验证报告，可先验证当前版本。',
  ];
  // 复核被作废时必须说明原因：用户看到「待确认」要知道是还没复核，
  // 还是复核过但内容已经变了。
  if (audit.reviewInvalidated?.reason) lines.push(`此前的人工复核已作废：${audit.reviewInvalidated.reason}`);
  if (audit.issues?.length) lines.push(`待注意：\n${audit.issues.map((item, index) => `${index + 1}. ${item.message}`).join('\n')}`);
  const instructions = audit.instructions?.replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, '').trim();
  if (instructions) lines.push(`当前方法与提示词：\n${instructions.slice(0, 16000)}${instructions.length > 16000 ? '\n（正文较长，可按文件名称继续查看）' : ''}`);
  for (const preview of audit.referencePreviews || []) lines.push(`参考内容 · ${preview.path}\n${preview.text}`);
  lines.push(`本次附 ${imageCount} 张真实参考图，图片数量不代表全部证据已核验。请核对原图、原创设计与实际试跑；人工确认不会自动发布。`);
  return lines.filter(Boolean).join('\n\n');
}
