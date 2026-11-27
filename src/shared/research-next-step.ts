import type { SkillRecord, TrainingJob } from "./types";
import { skillReviewState } from './skill-review';

export type SkillDestination = { skillId: string; tab: "files" | "try" | "publish"; projectId?: string; at: number };

export function researchNextStep(job: TrainingJob, skill?: SkillRecord) {
  const state = skillReviewState(job, skill);
  const report = state.report;
  const failed = report?.cases.filter(item => !item.passed) || [];
  const passed = state.passed;
  const currentSkill = skill && skill.id === job.skillId && (!skill.sourceJobId || skill.sourceJobId === job.id) ? skill : undefined;
  const review = job.status === "review" || job.status === 'completed' && state.associated && !state.approved;
  if (skill && skill.id === job.skillId && !state.associated) return {
    report, failed: [], passed: false, status: '历史研究记录', stage: '已保留历史产物与报告', skillId: undefined,
    tab: 'files' as const, action: '查看Skill文件', detail: '此研究对应历史产物，当前 Skill 已由后续任务更新。请查看最新版本对应的研究。',
  };
  if (currentSkill && ['review', 'completed'].includes(job.status) && report && !state.current) return {
    report, failed: [], passed: false, status: '产物已更新 · 待重新验证', stage: '验证当前Skill版本', skillId: currentSkill.id,
    tab: 'publish' as const, action: '验证当前版本', detail: 'Skill 内容已更新，以下报告仅保留为历史记录。请验证当前版本，再完成复核。',
  };
  const status = review ? passed ? "自动检查通过 · 待复核" : failed.length || report?.structure === "failed" || report?.behavior === "failed" ? "待修订" : "尚待验证" : undefined;
  return {
    report, failed, passed, status,
    stage: review ? passed ? "查看产物并人工复核" : "修订后重新验证" : undefined,
    skillId: currentSkill?.id,
    tab: review && passed ? "publish" as const : "files" as const,
    action: review && passed ? "查看并复核Skill" : review ? "查看并修订Skill" : "查看Skill文件",
    detail: review && passed ? "自动检查已通过。核对原图、提示词与试跑结果，再由你确认；确认后可应用到项目或发布。"
      : review ? failed.length ? `最新第 ${report!.round} 轮未通过：${failed.map(item => item.name).join("、")}。修订对应内容后重新试跑，通过后再复核。`
        : report?.structure === "failed" ? "最新结构检查未通过。修正文件与引用后重新检查。"
          : report?.behavior === "failed" ? "最新试跑未通过。修订方法与提示词后重新试跑。" : "尚未完成自动验证。先查看产物和最新报告，补齐检查后再复核。"
        : "当前研究产物可查看，制作状态以最新验证为准。",
  };
}
