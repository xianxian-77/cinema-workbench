import {useProductionActions, useProductionData, useProductionEditing, useProductionNavigation} from '../shared';
import { useEffect, useState } from "react";
import { CircleAlert, Clapperboard, Film } from "lucide-react";
import type { ProductionBatch } from "../../../shared/production-types";
import { Button, Field } from "../shared";
import { VideoCard } from "./VideoCard";
import { BatchSummary } from "./TaskPanel";
import { ShotSequence } from "../ShotSequence";
import { projectAspectRatio } from "../../../shared/project-format";
import { videoShotGroup, type VideoShotFilter } from "../project-status";

export function VideoPanel() {
  const {act, busy} = useProductionActions(), {project, settings, tasks, batches} = useProductionData(), {hasUnsaved} = useProductionEditing(), {goToStage, selectedShotId, selectShot} = useProductionNavigation();
  const [localSelectedId, setLocalSelectedId] = useState(project.shots[0]?.id || "");
  const aspectRatio = projectAspectRatio(project);
  const [concurrency, setConcurrency] = useState(2);
  const [lastBatch, setLastBatch] = useState<ProductionBatch>();
  const shotsReady = project.shots.length > 0;
  const recentBatch = batches.filter((batch) => batch.kind === "video").sort((first, second) => second.createdAt.localeCompare(first.createdAt))[0] || lastBatch;
  const [filter, setFilter] = useState<VideoShotFilter>('all');
  const groups = new Map(project.shots.map(shot => [shot.id, videoShotGroup(project, shot, tasks)]));
  const candidates = project.shots.filter(shot => groups.get(shot.id) === 'pending');
  const ready = project.shots.filter(shot => shot.videoPath && !shot.stale).length;
  const counts = {all: project.shots.length, pending: 0, active: 0, attention: 0, review: 0, ready: 0, blocked: 0};
  groups.forEach(group => {counts[group]++;});
  const blocked = counts.blocked;
  const visible = project.shots.filter(shot => filter === 'all' || groups.get(shot.id) === filter).sort((first, second) => first.order - second.order);
  const selected = visible.find((shot) => shot.id === (selectedShotId || localSelectedId)) || visible[0];
  useEffect(() => {
    if (selected && selected.id !== selectedShotId) selectShot?.(selected.id);
  }, [selected?.id, selectedShotId, selectShot]);
  const select = (id: string) => { setLocalSelectedId(id); selectShot?.(id); };
  /**
   * 筛选时保留当前选中镜头，避免"正在查看的镜头"被筛掉后详情跳走。
   * 视频页不直接编辑镜头草稿，因此这里不需要放弃确认。
   */
  const changeFilter = (next: typeof filter) => {
    const currentId = selected?.id;
    setFilter(next);
    if (currentId && !visible.some((shot) => shot.id === currentId)) {
      const nextVisible = project.shots.filter(shot => next === 'all' || groups.get(shot.id) === next).sort((first, second) => first.order - second.order);
      const fallback = nextVisible[0];
      if (fallback) { setLocalSelectedId(fallback.id); selectShot?.(fallback.id); }
    }
  };
  const submitBatch = async () => {
    if (hasUnsaved()) {
      window.alert("请先保存镜头修改，再批量生成。");
      return;
    }
    if (
      !window.confirm(
        `为 ${candidates.length} 个镜头创建批次，模型 ${settings.video.model}，${settings.video.resolution}，${aspectRatio}，并发 ${concurrency}。服务未提供费用与耗时估算，按实际生成消耗积分。是否开始？`,
      )
    )
      return;
    const result = await act("tasks.batch", { projectId: project.id, kind: "video", targetIds: candidates.map((shot) => shot.id), concurrency });
    if (result) setLastBatch(result);
  };
  if (!project.shots.length) {
    return <div className="production-empty"><Film size={32} /><h2>暂无镜头</h2><Button onClick={() => goToStage(0)}>拆解剧本</Button></div>;
  }
  return (
    <>
      <div className="production-video-toolbar">
        <details className="production-generation-options">
          <summary>批量选项 · 并发 {concurrency}</summary>
          <p className="production-note">{settings.video.model} · {settings.video.resolution} · {aspectRatio}</p>
          <Field label="同时生成"><select value={concurrency} onChange={(event) => setConcurrency(Number(event.target.value))}>{[1, 2, 3].map((value) => <option key={value} value={value}>{value} 项</option>)}</select></Field>
          <p className="production-note">预计消耗与耗时：服务未提供估算，按实际生成计费。暂停后仍需核对远端任务结果。</p>
        </details>
        <div className="production-video-actions">
          <Button onClick={() => goToStage(2)}>
            <Clapperboard size={14} />
            编辑分镜脚本
          </Button>
          <Button
            primary
            disabled={
              !!busy ||
              !shotsReady ||
              hasUnsaved() ||
              !project.skillId ||
              !candidates.length
            }
            onClick={() => void submitBatch()}
          >
            <Film size={15} />
            {busy === "tasks.batch"
              ? "正在提交…"
              : `批量生成（${candidates.length}）`}
          </Button>
        </div>
      </div>
      {!project.skillId && (
        <div className="production-video-notice">
          <CircleAlert size={15} />
          先加载项目风格。
        </div>
      )}
      {!project.script.trim() && <div className="production-video-notice"><CircleAlert size={15} />请先填写或导入剧本正文。<Button onClick={() => goToStage(0)}>前往剧本</Button></div>}
      {recentBatch && <BatchSummary batch={recentBatch} />}
      <div className="production-video-filter" role="group" aria-label="按生成状态筛选镜头">
        {(
          [
            ["all", "全部", counts.all],
            ["pending", "待生成", counts.pending],
            ["active", "生成中", counts.active],
            ["attention", "需处理", counts.attention],
            ["review", "待采用", counts.review],
            ["ready", "已采用", counts.ready],
            ["blocked", "缺少素材", counts.blocked],
          ] as const
        ).map(([value, label, count]) => (
          <button
            key={value}
            type="button"
            aria-pressed={filter === value}
            className={filter === value ? "active" : ""}
            onClick={() => changeFilter(value)}
          >
            {label}
            <span>{count}</span>
          </button>
        ))}
      </div>
      <ShotSequence shots={visible} selectedId={selected?.id} onSelect={select} detailsId="production-video-details" summary={`${visible.length}/${project.shots.length} 个镜头 · 已采用 ${ready} · ${aspectRatio}`}/>
      <div id="production-video-details" className="production-video-detail">
      {selected ? (
        <VideoCard key={selected.id} shot={selected}/>
      ) : (
        <div className="production-video-empty">
          <Film size={28} />
          <strong>没有符合筛选条件的镜头</strong>
          <Button onClick={() => changeFilter("all")}>查看全部</Button>
        </div>
      )}
      </div>
      {blocked > 0 && ready === 0 && (
        <div className="production-video-gate">
          <span>{blocked} 个镜头缺少已采用的资产图。</span>
          <Button onClick={() => goToStage(1)}>去准备资产</Button>
        </div>
      )}
    </>
  );
}
