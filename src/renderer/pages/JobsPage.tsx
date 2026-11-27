import {EditButton} from '../app/EditButton';
import {RemovalButton} from '../app/RemovalButton';
import {confirmWorkspaceAction} from '../app/workspace-confirm';
import React, { useEffect, useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  CircleAlert,
  FileText,
  Film,
  Image,
  Layers3,
  LoaderCircle,
  Play,
  Plus,
  RefreshCw,
  Square,
  WandSparkles,
} from "lucide-react";
import type { PreparedSource, SkillRecord, TrainingJob } from "../../shared/types";
import {
  Badge,
  Empty,
  Field,
  SectionHeading,
  Spinner,
  configured,
  duration,
  statusNames,
  time,
  type SharedProps,
} from "../app/shared";
import {ValidationReports} from "./skills/ValidationReport";
import { sourceFailure, trainingFailure, trainingRecovery } from "../app/source-diagnostics";
import { researchNextStep, type SkillDestination } from "../app/research-next-step";
import {skillReviewState} from '../../shared/skill-review';

export function JobNextStep({ job, skill, onOpenSkill }: { job: TrainingJob; skill?: SkillRecord; onOpenSkill: (id: string, tab: SkillDestination["tab"]) => void }) {
  if (!job.skillId) return null;
  const next = researchNextStep(job, skill);
  return <div className="inline-note"><BookOpen size={16} /><span>{next.detail}{!next.skillId && " 本次Skill不在当前资料库，请先核对研究产物，未跳转到其他资产。"}</span>
    {next.skillId && <button className={`button small ${job.status === "review" ? "primary" : ""}`} onClick={() => onOpenSkill(next.skillId!, next.tab)}>{next.action}<ArrowUpRight size={13} /></button>}
  </div>;
}

export function JobRecovery({ job }: { job: TrainingJob }) {
  const recovery = trainingRecovery(job);
  if (!recovery?.next) return null;
  return <div className="inline-note" role="status" aria-live="polite">
    <CircleAlert size={16} /><div><strong>{recovery.waiting ? recovery.label : job.status === "stopped" ? "自动恢复已暂停" : "自动恢复已停止"}</strong>
      <p>{recovery.next}</p><p>已采样画面与研究进度会保留，视觉分析完成后才进入复核。</p>
      {recovery.error && <details className="report-evidence"><summary>本次连接错误</summary><pre>{recovery.error}</pre></details>}
    </div>
  </div>;
}

export function JobFailure({ job }: { job: TrainingJob }) {
  if (trainingRecovery(job)?.next) return null;
  const failures = trainingFailure(job);
  if (!job.error && !failures.length) return null;
  return <div className="report-problems" role="alert">
    {failures.length ? failures.map((failure, index) => <article key={index}>
      <h3><CircleAlert size={15} />{failure.name}</h3>
      <p>{failure.reason}，尚未取得该来源的可用分析资料。</p>
      <dl><div><dt>处理</dt><dd>{failure.next}</dd></div></dl>
      <details className="report-evidence"><summary>原始读取错误</summary><pre>{failure.detail}</pre></details>
    </article>) : <p>{job.error}</p>}
    {!!failures.length && <p>修复后点“继续研究”，保留原任务并重读失败来源，无需新建任务。</p>}
  </div>;
}

export function JobFrames({ job }: { job: TrainingJob }) {
  const samples = job.sources.flatMap((source) => source.frames).slice(0, 24);
  const [images, setImages] = useState<Record<string, string>>({});
  useEffect(() => {
    let active = true;
    Promise.all(
      samples.map(async (frame) => {
        try {
          const url = await window.studio.call("jobs.asset", {
            id: job.id,
            path: frame.path,
          });
          return [frame.path, url] as const;
        } catch {
          return [frame.path, ""] as const;
        }
      }),
    ).then((entries) => {
      if (active) setImages(Object.fromEntries(entries));
    });
    return () => {
      active = false;
    };
  }, [job.id, samples.map((item) => item.path).join("|")]);
  if (!samples.length) return null;
  return (
    <section className="card">
      <SectionHeading
        title="画面候选"
        detail="时间码对应实际采样点；完成采样不等于已完成视觉分析。"
      />
      <div className="frame-grid">
        {samples.map((frame) => (
          <div className="frame-card" key={frame.path}>
            {images[frame.path] ? (
              <img
                src={images[frame.path]}
                alt={`${frame.id}，${duration(frame.seconds)}`}
              />
            ) : (
              <div className="frame-placeholder">
                <Image size={20} />
              </div>
            )}
            <div>
              <span>{frame.id}</span>
              <strong>{duration(frame.seconds)}</strong>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function JobsView({
  data,
  run,
  busy,
  navigate,
  selectedId,
  setSelectedId,
  onOpenSkill,
}: SharedProps & { selectedId: string; setSelectedId: (id: string) => void; onOpenSkill?: (id: string, tab: SkillDestination["tab"]) => void }) {
  const selected =
    data.jobs.find((item) => item.id === selectedId) || data.jobs[0];
  const skills = data.skills || [];
  const selectedReview = selected ? skillReviewState(selected, skills.find(skill => skill.id === selected.skillId)) : undefined;
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState("");
  const [editUrls, setEditUrls] = useState("");
  useEffect(() => {
    setEditing(false);
  }, [selected?.id]);
  const activeCount = data.jobs.filter(
    (job) => job.status === "running" || job.status === "queued",
  ).length;
  const beginEdit = () => {
    if (!selected) return;
    setEditText(
      selected.request.sources
        .filter((source) => source.kind === "text")
        .map((source) => source.value)
        .join("\n\n"),
    );
    setEditUrls(
      selected.request.sources
        .filter((source) => source.kind === "url")
        .map((source) => source.value)
        .join("\n"),
    );
    setEditing(true);
  };
  const saveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selected) return;
    const updated = await run("更新任务输入", () =>
      window.studio.call("jobs.update", {
        id: selected.id,
        text: editText,
        template: "film",
        urls: editUrls
          .split("\n")
          .map((value) => value.trim())
          .filter(Boolean),
      }),
    );
    if (updated) {
      setSelectedId(updated.id);
      setEditing(false);
    }
  };
  const deleteTask = async () => {
    if (!selected) return;
    if (
      !await confirmWorkspaceAction(
        `确定删除“${selected.title}”吗？任务目录会移到废纸篓；任务中生成的本地风格资产也会从列表移除。`,
      )
    )
      return;
    const deleted = await run("删除任务", async () => {
      await window.studio.call("jobs.delete", { id: selected.id });
      return true;
    });
    if (deleted) setSelectedId("");
  };
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">TRAINING RUNS</div>
          <h1>
            制作任务<span className="heading-count">{data.jobs.length}</span>
          </h1>
          <p>保留执行过程、来源范围和每一轮真实试跑结果。</p>
        </div>
        <button className="button primary" onClick={() => navigate("create")}>
          <Plus size={16} /> 创建任务
        </button>
      </div>
      {!data.jobs.length ? (
        <Empty
          icon={Layers3}
          title="还没有训练任务"
          detail="从一份资料、几个案例或一段视频开始，创建你的第一套风格资产。"
        />
      ) : (
        <div className="split-layout jobs-layout">
          <div className="list-panel">
            <div className="list-caption">
              全部任务{" "}
              <span>
                {activeCount
                  ? `${activeCount} 个正在进行`
                  : "没有正在运行的任务"}
              </span>
            </div>
            {data.jobs.map((job) => (
              <button
                className={`job-list-item ${selected?.id === job.id ? "selected" : ""}`}
                key={job.id}
                onClick={() => setSelectedId(job.id)}
              >
                <div className={`job-icon ${job.request.template}`}>
                  {job.status === "running" ? (
                    <LoaderCircle size={20} className="spin" />
                  ) : job.request.template === "film" ? (
                    <Film size={20} />
                  ) : (
                    <WandSparkles size={20} />
                  )}
                </div>
                <div>
                  <strong>{job.title}</strong>
                  <span>
                    {researchNextStep(job, skills.find(skill => skill.id === job.skillId)).stage || job.stage || "准备任务"} · 第 {job.round || 0}/
                    {job.maxRounds} 轮
                  </span>
                  <small>{time(job.updatedAt)}</small>
                </div>
                <Badge
                  tone={
                    trainingRecovery(job)?.waiting
                      ? "amber"
                      : job.status === "failed"
                      ? "red"
                      : job.status === "running"
                        ? "green"
                        : job.status === "review"
                          ? "amber"
                          : ""
                  }
                >
                  {trainingRecovery(job)?.waiting ? trainingRecovery(job)!.label : researchNextStep(job, skills.find(skill => skill.id === job.skillId)).status || statusNames[job.status]}
                </Badge>
              </button>
            ))}
          </div>
          {selected && (
            <div className="detail-column">
              <section className="card job-overview">
                <div className="job-detail-header">
                  <div>
                    <Badge
                      tone={
                        selected.status === "running"
                          ? "green"
                          : selected.status === "failed"
                            ? "red"
                            : "amber"
                      }
                    >
                      {trainingRecovery(selected)?.waiting ? trainingRecovery(selected)!.label : researchNextStep(selected, skills.find(skill => skill.id === selected.skillId)).status || statusNames[selected.status]}
                    </Badge>
                    <h2>{selected.title}</h2>
                    <p>{selected.request.goal}</p>
                  </div>
                  <div className="button-row">
                    {["running", "queued"].includes(selected.status) ? (
                      <button
                        className="button small"
                        disabled={!!busy}
                        onClick={() =>
                          run("暂停研究", () =>
                            window.studio.call("jobs.stop", {
                              id: selected.id,
                            }),
                          )
                        }
                      >
                        <Square size={13} /> 暂停研究
                      </button>
                    ) : (
                      ["failed", "stopped"].includes(selected.status) && (
                        <button
                          className="button small primary"
                          disabled={!!busy || !configured(data)}
                          onClick={() =>
                            run("恢复任务", () =>
                              window.studio.call("jobs.resume", {
                                id: selected.id,
                                ...(selected.retry && selected.retry.attempts >= 5 ? { restartRetry: true } : {}),
                              }),
                            )
                          }
                        >
                          <Play size={13} /> {selected.retry && selected.retry.attempts >= 5 ? "检查服务后继续" : "继续研究"}
                        </button>
                      )
                    )}
                    {!["running", "queued"].includes(selected.status) && (
                      <>
                        <EditButton label="修改输入" className="button small" disabled={!!busy} onClick={beginEdit}/>
                        <RemovalButton label="删除任务" disabled={!!busy} onClick={deleteTask}>
                          删除任务
                        </RemovalButton>
                      </>
                    )}
                  </div>
                </div>
                <div className="task-metrics">
                  <div>
                    <span>当前阶段</span>
                    <strong>{researchNextStep(selected, skills.find(skill => skill.id === selected.skillId)).stage || selected.stage || "准备中"}</strong>
                  </div>
                  <div>
                    <span>生成与修订</span>
                    <strong>
                      {selected.round} / {selected.maxRounds} 轮
                    </strong>
                  </div>
                  <div>
                    <span>已采样画面</span>
                    <strong>
                      {selected.sources.reduce(
                        (sum, item) => sum + item.frames.length,
                        0,
                      )}{" "}
                      帧
                    </strong>
                  </div>
                  {selected.usageTokens !== undefined && (
                    <div>
                      <span>报告的用量</span>
                      <strong>
                        {selected.usageTokens.toLocaleString()} tokens
                      </strong>
                    </div>
                  )}
                </div>
                <JobRecovery job={selected} />
                <JobFailure job={selected} />
                <JobNextStep job={selected} skill={data.skills?.find(item => item.id === selected.skillId)} onOpenSkill={(id, tab) => onOpenSkill ? onOpenSkill(id, tab) : navigate("skills")} />
              </section>
              {editing && (
                <section className="card">
                  <SectionHeading
                    title="修改输入并重新训练"
                    detail="保存后会保留本地素材，清除旧采样、检查和风格产物，然后从第 1 轮重新开始。"
                  />
                  <form onSubmit={saveEdit}>
                    <Field label="文字描述">
                      <textarea
                        rows={5}
                        value={editText}
                        onChange={(event) => setEditText(event.target.value)}
                      />
                    </Field>
                    <Field
                      label="参考链接"
                      hint="每行一条。可以直接替换原来的影片链接。"
                    >
                      <textarea
                        rows={4}
                        value={editUrls}
                        onChange={(event) => setEditUrls(event.target.value)}
                      />
                    </Field>
                    <div className="button-row">
                      <button
                        type="submit"
                        className="button primary"
                        disabled={!!busy}
                      >
                        {busy === "更新任务输入" ? (
                          <Spinner label="正在重新训练" />
                        ) : (
                          <>
                            <RefreshCw size={14} /> 保存并重新训练
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        className="button"
                        disabled={!!busy}
                        onClick={() => setEditing(false)}
                      >
                        取消
                      </button>
                    </div>
                  </form>
                </section>
              )}
              {selected.sources.length > 0 && (
                <section className="card">
                  <SectionHeading title="资料读取范围" />
                  <p>已抽取 {selected.sources.reduce((sum,source)=>sum+source.frames.length,0)} 张画面。{selected.progress ? `分析文件已保存 ${selected.progress.saved} 张，已记录排除 ${selected.progress.excluded || 0} 张，待处理 ${selected.progress.remaining.length} 张。文件保存不代表视觉效果通过。` : '旧任务未记录逐帧分析进度，继续研究时会核对现有文件；抽取数量不代表分析完成数量。'}</p>
                  {selected.sources.map((source) => (
                    <SourceRow source={source} key={source.id} />
                  ))}
                </section>
              )}
              <JobFrames job={selected} />
              <ValidationReports reports={selected.reports} historical={!!selected.skillId && !selectedReview?.current} humanApproved={selectedReview?.approved}/>
              <section className="card">
                <SectionHeading
                  title="执行记录"
                  detail="日志记录已发生的步骤，实际内容以产物与检查报告为准。"
                />
                <div className="log-panel">
                  {selected.logs.length ? (
                    selected.logs.map((entry, index) => (
                      <div
                        key={`${index}-${entry.at}`}
                        className={`log-entry ${entry.level}`}
                      >
                        <time>
                          {new Date(entry.at).toLocaleTimeString("zh-CN", {
                            hour12: false,
                          })}
                        </time>
                        <span>{entry.text}</span>
                      </div>
                    ))
                  ) : (
                    <p className="muted">等待第一条执行记录。</p>
                  )}
                </div>
              </section>
            </div>
          )}
        </div>
      )}
    </>
  );
}
function SourceRow({ source }: { source: PreparedSource }) {
  const failure = source.status === "failed" ? sourceFailure(source.detail) : undefined;
  return (
    <div className="source-status">
      <div className="source-status-icon">
        {source.frames.length ? <Film size={17} /> : <FileText size={17} />}
      </div>
      <div>
        <strong>{source.name}</strong>
        <p>{failure?.reason || source.detail}</p>
        {failure && <><p>{failure.next}</p><details className="report-evidence"><summary>原始读取错误</summary><pre>{source.detail}</pre></details></>}
        <small>
          {source.frames.length > 0
            ? `${source.frames.length} 张采样画面 · `
            : ""}
          {source.visualOnly ? "画面分析，声音未核验" : "文字／资料来源"}
        </small>
      </div>
      <Badge
        tone={
          source.status === "ready"
            ? "green"
            : source.status === "failed"
              ? "red"
              : "amber"
        }
      >
        {source.status === "ready"
          ? "读取完成"
          : source.status === "failed"
            ? "读取失败"
            : "范围受限"}
      </Badge>
    </div>
  );
}
