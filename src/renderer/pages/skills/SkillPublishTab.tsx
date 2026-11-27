import React from "react";
import { CircleAlert, HardDrive, ShieldCheck, Upload } from "lucide-react";
import type { Bootstrap, SkillRecord } from "../../../shared/types";
import type { ProductionProjectSummary } from "../../../shared/production-types";
import { skillBehaviorPublishAllowed, skillReviewState } from '../../../shared/skill-review';
import { ValidationReports } from './ValidationReport';
import {
  Field,
  SectionHeading,
  Spinner,
} from "../../app/shared";

export function SkillPublishTab({
  data,
  skill,
  busy,
  approve,
  validate,
  publishVersion,
  setPublishVersion,
  publishNotes,
  setPublishNotes,
  publish,
  onViewEvidence,
  projects = [],
  onApplyToProject,
  onOpenProject,
}: {
  data: Bootstrap;
  skill: SkillRecord;
  busy: string;
  approve: () => void;
  validate?: () => void;
  publishVersion: string;
  setPublishVersion: (value: string) => void;
  publishNotes: string;
  setPublishNotes: (value: string) => void;
  publish: (event: React.FormEvent) => void;
  onViewEvidence?: () => void;
  projects?: Pick<ProductionProjectSummary, 'id' | 'title' | 'skillId' | 'skillVersion'>[];
  onApplyToProject?: (projectId: string) => void;
  onOpenProject?: (projectId: string) => void;
}) {
  const job = data.jobs?.find(item => item.id === skill.sourceJobId);
  const state = job ? skillReviewState(job, skill) : undefined;
  const validating = data.jobs?.some(item => item.skillId === skill.id && ['queued', 'running'].includes(item.status));
  const blockers = [
    !data.settings.nasId ? "请先在设置中选择并测试 NAS 目录" : "",
    !data.settings.author ? "请先填写发布署名" : "",
    skill.quality.structure !== "passed" ? "结构检查尚未通过" : "",
    !skillBehaviorPublishAllowed(skill) ? "行为测试失败，请先查看报告并明确接受当前版本" : "",
    skill.quality.human !== "approved" ? "请先完成人工复核" : "",
  ].filter(Boolean);
  return (
            <div className="publish-grid">
              <section className="card">
                <SectionHeading
                  title="人工复核"
                  detail="核对原图、提示词与试跑结果，再确认当前版本。"
                />
                {state?.report && !state.current && <p role="status">内容已更新，旧验证报告仅供追溯。请验证当前版本。</p>}
                {skill.quality.behavior==='failed' && <p role="status">v{skill.version} 的行为测试存在未通过项。查看下方报告后，可以人工接受当前版本；失败记录和效果限制会继续保留。</p>}
                {skill.quality.behavior==='failed' && skillBehaviorPublishAllowed(skill) && <p role="status">当前版本已明确接受未通过项；发布记录会保留行为测试失败状态。</p>}
                <div className="button-row">
                <button
                  className={`button ${skill.quality.human === "approved" ? "" : "primary"}`}
                  disabled={!!busy || validating}
                  onClick={approve}
                >
                  <ShieldCheck size={16} />
                  {skill.quality.human === "approved"
                    ? "撤销当前人工确认"
                    : skill.quality.behavior==='failed' ? "我已检查，接受当前版本（含未通过项）" : "我已检查，标记人工确认"}
                </button>
                {onViewEvidence && <button className="button" onClick={onViewEvidence}>查看文件与参考帧</button>}
                {validate && <button className="button" disabled={!!busy || validating} onClick={validate}>{validating ? '当前版本正在验证' : '验证当前版本'}</button>}
                </div>
                <p className="fine-print">
                  这是你的复核声明。结构校验和模型自评不能替代它。
                </p>
                {state?.current && <ValidationReports reports={job!.reports} humanApproved={state.approved}/>}
                {state?.report && !state.current && <details className="report-evidence"><summary>历史版本验证</summary><ValidationReports reports={job!.reports} historical/></details>}
                {projects.length > 0 && <section aria-label="关联项目" className="skill-project-handoff">
                  <h3>继续项目制作</h3>
                  {projects.map(project => <div key={project.id}>
                    <p><strong>{project.title}</strong>{project.skillId === skill.id && project.skillVersion ? ` · 已绑定 ${project.skillVersion}` : ''}</p>
                    <div className="button-row">
                      {onApplyToProject && <button className="button primary" disabled={!!busy || skill.quality.human !== 'approved'} onClick={() => onApplyToProject(project.id)}>{project.skillId === skill.id ? '更新项目风格' : '应用到项目'}</button>}
                      {onOpenProject && <button className="button" disabled={!!busy} onClick={() => onOpenProject(project.id)}>返回项目</button>}
                    </div>
                  </div>)}
                  <p className="fine-print">复核后可直接用于项目；发布到团队库为可选操作。</p>
                </section>}
              </section>
              <section className="card">
                <SectionHeading
                  title="发布到团队库"
                  detail="正式版本保存在 NAS，已有版本不会被覆盖。"
                />
                {!data.settings.nasId && (
                  <div className="inline-note">
                    <HardDrive size={16} />
                    <span>请先在设置中选择并测试 NAS 目录。</span>
                  </div>
                )}
                <form onSubmit={publish}>
                  <Field label="版本号">
                    <input
                      required
                      pattern="[0-9]+\.[0-9]+\.[0-9]+"
                      placeholder="1.0.0"
                      value={publishVersion}
                      onChange={(event) =>
                        setPublishVersion(event.target.value)
                      }
                    />
                  </Field>
                  <Field label="版本说明">
                    <textarea
                      required
                      rows={4}
                      placeholder="说明新增能力、适用范围和已知限制。"
                      value={publishNotes}
                      onChange={(event) => setPublishNotes(event.target.value)}
                    />
                  </Field>
                  <div className="publish-author">
                    <span>发布署名</span>
                    <strong>{data.settings.author || "尚未设置"}</strong>
                  </div>
                  {blockers.length > 0 && <p role="status" className="inline-note"><CircleAlert size={16} /><span>暂不能发布：{blockers.join("；")}。</span></p>}
                  <button
                    className="button primary full"
                    disabled={!!busy || blockers.length > 0}
                  >
                    {busy === "发布到团队库" ? (
                      <Spinner label="正在上传与校验" />
                    ) : (
                      <>
                        <Upload size={16} /> 确认发布此版本
                      </>
                    )}
                  </button>
                </form>
              </section>
            </div>
  );
}
