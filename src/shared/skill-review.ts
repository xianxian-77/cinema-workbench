import type { SkillRecord, TrainingJob } from './types';

/** An explicit review may accept failed behavior tests for this exact Skill version. */
export function skillBehaviorPublishAllowed(skill: SkillRecord): boolean {
  if (skill.quality.behavior !== 'failed') return true;
  return skill.quality.human === 'approved'
    && skill.review?.version === skill.version
    && skill.review.behavior === 'failed'
    && skill.review.acceptedBehaviorFailures === true;
}

export function skillReviewState(job: TrainingJob, skill?: SkillRecord) {
  const report = [...(job.reports || [])].sort((first, second) => first.round - second.round || (first.createdAt || '').localeCompare(second.createdAt || '')).at(-1);
  const associated = Boolean(skill && skill.id === job.skillId && (!skill.sourceJobId || skill.sourceJobId === job.id));
  const current = associated && Boolean(report && (report.skillVersion ? report.skillVersion === skill!.version
    : skill!.quality?.structure === report.structure && skill!.quality?.behavior === report.behavior));
  const passed = Boolean(current && report?.structure === 'passed' && report.behavior === 'passed' && report.cases.every(item => item.passed));
  return {report, associated, current, passed, approved: Boolean(associated && skill?.quality?.human === 'approved')};
}
