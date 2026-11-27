import { ArrowRight } from "lucide-react";
import type { ProductionProject, ProductionTask } from "../../shared/production-types";
import { Button, Media, stamp, stages } from "./shared";
import { assetReady, nextStage, projectBlockers, shortHash, shotVideoPath } from "./project-status";
import { projectFormat } from "../../shared/project-format";
import { ProjectStorage } from "./ProjectStorage";

export function ProjectDashboard({ project, tasks, goToStage, openReference }: {
  project: ProductionProject; tasks: ProductionTask[]; goToStage: (stage: number) => void; openReference: () => void;
}) {
  const blockers = projectBlockers(project, tasks);
  const ready = project.shots.filter((shot) => shotVideoPath(project, shot, tasks)).length;
  const latestExport = tasks.filter((task) => task.kind === "export" && task.status === "completed" && task.filePath).sort((first, second) => second.updatedAt.localeCompare(first.updatedAt))[0];
  const next = nextStage(project);
  const format = projectFormat(project);
  return <section className="production-dashboard" aria-label="项目概览">
    <header className="production-dashboard-heading"><h2>项目概览</h2><Button primary onClick={() => goToStage(next)}>继续{stages[next].label}<ArrowRight size={16}/></Button></header>
    {project.brief && <p className="production-dashboard-brief">{project.brief}</p>}
    <dl className="production-dashboard-counts">
      <div><dt>{project.automationPolicy?.mode === "draft-auto" ? "资产草稿可用" : "资产已采用"}</dt><dd>{project.assets.filter((asset) => assetReady(project, asset)).length}/{project.assets.length}</dd></div>
      <div><dt>镜头视频可用</dt><dd>{ready}/{project.shots.length}</dd></div>
      <div><dt>预计时长</dt><dd>{project.shots.reduce((sum, shot) => sum + shot.duration, 0)} 秒</dd></div>
    </dl>
    {blockers.length > 0 && <section className="production-dashboard-blockers" aria-label="待处理事项"><h3>待处理</h3><ul>{blockers.map((item) => <li key={item.label}><button type="button" onClick={() => item.reference ? openReference() : goToStage(item.stage)}><span>{item.label}</span><ArrowRight size={15}/></button><p>{item.detail}</p></li>)}</ul></section>}
    <details className="production-project-details"><summary>项目详情</summary><dl>
      <div><dt>项目画幅</dt><dd>{format.label} {format.aspectRatio} · {format.width} × {format.height}</dd></div>
      <div><dt>风格方向</dt><dd>{project.styleGoal || "未填写"}</dd></div>
      <div><dt>项目框架</dt><dd>{project.projectFramework ? `v${project.projectFramework.version} · ${project.projectFramework.facts.length} 项事实 · ${project.projectFramework.scaleAnchors?.filter(anchor => anchor.source === 'user').length || 0} 项原文尺寸 · ${project.projectFramework.scaleAnchors?.filter(anchor => anchor.source !== 'user').length || 0} 项制作推算${project.projectFramework.openQuestions.length ? ` · ${project.projectFramework.openQuestions.length} 项待核对` : ""}` : "未记录"}</dd></div>
      <div><dt>风格版本</dt><dd>{project.skillId ? project.skillVersion || "已加载" : "未加载"}</dd></div>
      <div><dt>内容指纹</dt><dd><code>SHA256 {shortHash(project)}</code></dd></div>
      <div><dt>参考资料</dt><dd>{project.references.filter((reference) => reference.confirmed).length} 项已确认</dd></div>
      <div><dt>最后更新</dt><dd>{stamp(project.updatedAt)}</dd></div>
    </dl></details>
    <ProjectStorage key={project.id} projectId={project.id} />
    {latestExport && <details className="production-latest-export"><summary>最近导出 · {stamp(latestExport.updatedAt)}</summary><Media projectId={project.id} path={latestExport.filePath!} video/></details>}
  </section>;
}
