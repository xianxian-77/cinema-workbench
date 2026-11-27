import {useProductionActions, useProductionData, useProductionEditing} from '../shared';
import { useEffect, useState } from "react";
import { History } from "lucide-react";
import type { ProductionVersionSnapshotListEntry } from "../../../shared/production-types";
import {TaskPagination} from "../../app/TaskPagination";
import { Button, Media, stamp, call, text } from "../shared";
import {ScriptDialog} from "../frame/ScriptDialog";
import { lineDiff, shortHash } from "../project-status";

type VersionTab = "character" | "scene" | "prop" | "video";
type SnapshotView = ProductionVersionSnapshotListEntry;

function TextComparison({ current, previous }: { current: string; previous: string }) {
  const diff = lineDiff(current, previous);
  if (!diff.removed.length && !diff.added.length) return null;
  return <details className="production-version-diff"><summary>内容差异 · +{diff.added.length} / −{diff.removed.length} 行</summary>{diff.removed.map((line, index) => <del key={`removed-${index}`}>− {line || "（空行）"}</del>)}{diff.added.map((line, index) => <ins key={`added-${index}`}>+ {line || "（空行）"}</ins>)}</details>;
}

export function VersionEmpty({ text }: { text: string }) {
  return <div className="production-version-empty"><History size={24}/><p>{text}</p></div>;
}

export function VersionDrawer({ onClose }: { onClose: () => void }) {
  const {act, busy} = useProductionActions(), {project, tasks} = useProductionData(), {hasUnsaved} = useProductionEditing();
  const [tab, setTab] = useState<VersionTab | "snapshot">("snapshot");
  const [snapshots, setSnapshots] = useState<SnapshotView[]>([]);
  const [snapshotPage,setSnapshotPage]=useState(1);
  const [snapshotTotal,setSnapshotTotal]=useState(0);
  const [versionPage,setVersionPage]=useState(1);
  const [readError,setReadError]=useState("");
  const [refreshKey,setRefreshKey]=useState(0);
  useEffect(()=>{
    let active=true;
    setReadError("");
    void call("projects.snapshot.page",{projectId:project.id,offset:(snapshotPage-1)*20,limit:20})
      .then(page=>{if(active){setSnapshots(page.items);setSnapshotTotal(page.total);}})
      .catch(error=>{if(active)setReadError(text(error));});
    return ()=>{active=false;};
  },[project.id,project.updatedAt,refreshKey,snapshotPage]);
  useEffect(()=>setVersionPage(1),[tab]);
  const unsaved = hasUnsaved();
  const videos = tasks.filter((task) => task.kind === "video" && task.status === "completed" && task.filePath).sort((first, second) => second.updatedAt.localeCompare(first.updatedAt));
  const selectedAssets=tab==="character"||tab==="scene"||tab==="prop"?project.assets.filter(asset=>asset.kind===tab):[];
  const assetHistory=selectedAssets.flatMap(asset=>{
    const affected=project.shots.filter(shot=>shot.assetIds.includes(asset.id));
    return [...asset.revisions].reverse().map(revision=>({asset,revision,affected}));
  });
  const pageItems=<T,>(items:T[])=>items.slice((versionPage-1)*20,versionPage*20);
  const tabs: Array<{ id: VersionTab | "snapshot"; label: string; count: number }> = [
    ...(["character", "scene", "prop"] as const).map((kind) => ({ id: kind, label: { character: "角色", scene: "场景", prop: "道具" }[kind], count: project.assets.filter((asset) => asset.kind === kind).reduce((sum, asset) => sum + asset.revisions.length, 0) })),
    { id: "video", label: "视频", count: videos.length },
    { id: "snapshot", label: "恢复点", count: snapshotTotal },
  ];
  const confirmAdoption = (message: string, adopt: () => void) => { if (window.confirm(message)) adopt(); };
  const provenance = (taskId?: string, path?: string) => tasks.find((task) => task.id === taskId || (!!path && task.filePath === path));
  return <ScriptDialog title="项目版本与恢复点" onClose={onClose} busy={!!busy} showCancel={false} footer={null}>
    <div className="project-history-panel">
      {readError && <div role="alert" className="script-feedback">{readError}<Button onClick={()=>setRefreshKey(key=>key+1)}>重试</Button></div>}
      <div className="tabs compact" role="tablist" aria-label="版本分类" onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        const current = tabs.findIndex((item) => item.id === tab);
        const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        event.preventDefault(); setTab(tabs[next].id); event.currentTarget.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
      }}>{tabs.map((item) => <button key={item.id} id={`version-tab-${item.id}`} type="button" role="tab" tabIndex={tab === item.id ? 0 : -1} aria-controls="version-content" aria-selected={tab === item.id} className={`tab ${tab === item.id ? "selected" : ""}`} onClick={() => setTab(item.id)}>{item.label}<span>{item.count}</span></button>)}</div>
      <div id="version-content" className="production-version-content" role="tabpanel" aria-labelledby={`version-tab-${tab}`}>
        {(tab === "character" || tab === "scene" || tab === "prop") && (assetHistory.length ? pageItems(assetHistory).map(({asset,revision,affected}) => {
            const task = provenance(undefined, revision.imagePath);
            return <article className="production-version-media-row" key={revision.id}><Media projectId={project.id} path={revision.imagePath}/><div><strong>{asset.name} · 版本 {revision.number}{revision.id === asset.adoptedRevisionId && <span>当前采用</span>}</strong><small>{stamp(revision.createdAt)}</small><TextComparison current={asset.prompt} previous={revision.prompt}/><details className="production-version-provenance"><summary>生成来源</summary>{revision.changeRequest && <p>{revision.changeRequest}</p>}<p>输入版本：{task?.inputRevisionIds.join("、") || "无"}</p><p>风格快照</p><code>{task?.skillSnapshotPath || "旧版本未记录"}</code></details>{revision.id !== asset.adoptedRevisionId && <>{affected.length > 0 && <p className="production-version-impact">需重新核对 {affected.length} 个关联镜头{affected.some((shot) => shot.videoPath) ? "及已有视频" : ""}。</p>}<Button disabled={!!busy} onClick={() => confirmAdoption(`采用「${asset.name}」版本 ${revision.number}？将影响 ${affected.length} 个关联镜头及后续确认。`, () => void act("assets.adopt", { projectId: project.id, assetId: asset.id, revisionId: revision.id, useSelectedVersion: true }))}>采用此图</Button></>}</div></article>;
        }) : <VersionEmpty text="此分类还没有资产。"/>)}
        {tab === "video" && (videos.length ? pageItems(videos).map((task) => {
          const shot = project.shots.find((item) => item.id === task.targetId);
          const current = shot?.adoptedTaskId === task.id;
          const timelineCount = project.timeline.filter((clip) => clip.shotId === task.targetId).length;
          const obsolete = !!shot && (task.sourcePrompt !== undefined && task.sourcePrompt !== shot.prompt || task.sourceDuration !== undefined && task.sourceDuration !== shot.duration || task.inputRevisionIds.some((id) => !project.assets.some((asset) => asset.adoptedRevisionId === id)) || task.skillSnapshotPath !== project.skillSnapshotPath);
          return <article className="production-version-media-row production-version-video" key={task.id}><Media projectId={project.id} path={task.filePath!} video/><div><strong>{shot ? `镜头 ${String(shot.order).padStart(2, "0")} · ${shot.title}` : "已移除镜头的视频"}{current && <span>当前采用</span>}</strong><small>{stamp(task.updatedAt)}</small>{shot && <TextComparison current={shot.prompt} previous={task.sourcePrompt || task.prompt}/>}<details className="production-version-provenance"><summary>生成来源</summary><p>时长：{task.sourceDuration ?? "旧版本未记录"} 秒</p><p>输入版本：{task.inputRevisionIds.join("、") || "无"}</p>{!!task.sourceFrameIds?.length && <p>参考帧：{task.sourceFrameIds.join("、")}</p>}<code>{task.skillSnapshotPath || "无风格快照记录"}</code></details>{!current && shot && <>{(obsolete || timelineCount > 0) && <p className="production-version-impact">{obsolete && "生成依据已变化，采用后仍需复核。"}{timelineCount > 0 && `需核对时间线的 ${timelineCount} 处引用。`}</p>}<Button disabled={!!busy} onClick={() => confirmAdoption("采用此历史视频？请核对版本来源，已有剪辑引用可能需要重新装配。", () => void act("videos.adopt", { projectId: project.id, shotId: shot.id, taskId: task.id }))}>采用此视频</Button></>}</div></article>;
        }) : <VersionEmpty text="已完成的视频版本会出现在这里。"/>)}
        {tab!=="snapshot"&&<TaskPagination page={versionPage} pageCount={Math.max(1,Math.ceil((tab==="video"?videos.length:assetHistory.length)/20))} onChange={setVersionPage} disabled={!!busy} label="项目版本分页"/>}
        {tab === "snapshot" && <section className="production-version-snapshots">
          <div className="production-version-snapshot-actions">{unsaved && <p role="status">请先保存当前修改，再保存或恢复版本。</p>}<Button disabled={!!busy || unsaved} onClick={async () => { const created = await act("projects.snapshot.create", { projectId: project.id, label: "手动恢复点", reason: "从版本面板保存" }); if (created) { setSnapshotPage(1); setRefreshKey(key=>key+1); } }}>保存当前恢复点</Button></div>
          {snapshots.length ? snapshots.map((snapshot) => <article className="production-version-snapshot" key={snapshot.id}>
            <div className="production-version-row-head"><strong>{snapshot.label}</strong><span>{stamp(snapshot.createdAt)}</span></div>
            <div className="production-version-snapshot-meta"><span>资产 {snapshot.summary.assets} · 镜头 {snapshot.summary.shots} · 片段 {snapshot.summary.clips}</span>{snapshot.diff.isCurrent && <span>当前版本</span>}</div>
            <details className="production-version-provenance"><summary>{snapshot.diff.isCurrent ? "版本记录" : `恢复影响 · ${snapshot.diff.changed.length} 项差异`}</summary>{!snapshot.diff.isCurrent && snapshot.diff.impact.map((impact) => <p key={impact}>{impact}</p>)}<p>{snapshot.reason}</p><code>风格 SHA256 {snapshot.skillHash || "尚未记录"}</code><code>时间线 {snapshot.timelineSignature}</code></details>
            {!snapshot.diff.isCurrent && <Button disabled={!!busy || unsaved} onClick={() => { if (!window.confirm(`恢复「${snapshot.label}」？当前项目会先自动保存备份，恢复后可能撤销资产、分镜脚本、视频或剪辑确认。`)) return; void act("projects.snapshot.restore", { projectId: project.id, snapshotId: snapshot.id }).then((result) => { if (result) { setSnapshotPage(1); setRefreshKey(key=>key+1); } }); }}>恢复此版本</Button>}
          </article>) : <VersionEmpty text="还没有项目恢复点。保存一个恢复点，便于比较和回退。"/>}
          <TaskPagination page={snapshotPage} pageCount={Math.max(1,Math.ceil(snapshotTotal/20))} onChange={setSnapshotPage} disabled={!!busy} label="恢复点分页"/>
        </section>}
      </div>
      <footer className="production-version-footer"><details><summary>当前风格快照</summary><code>SHA256 {shortHash(project)}</code></details></footer>
    </div>
  </ScriptDialog>;
}
