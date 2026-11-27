import {useProductionActions, useProductionData, useProductionEditing, useProductionNavigation} from '../shared';
import { type CSSProperties } from "react";
import { Film, LoaderCircle, RefreshCw } from "lucide-react";
import type { ProductionShot } from "../../../shared/production-types";
import { Button, Media } from "../shared";
import { assetReady, shotStatus, shotStatusLabels, shotVideoCandidate, shotVideoPath, stageReady } from "../project-status";
import { shotReference } from "./shot-assets";
import { blocksGeneration, needsTaskResolution } from "../task-state";
import { projectFormat } from "../../../shared/project-format";

export function VideoCard({ shot }: { shot: ProductionShot }) {
  const {act, busy} = useProductionActions(), {project, tasks} = useProductionData(), {hasUnsaved} = useProductionEditing(), {goToStage, goToTarget, openReference} = useProductionNavigation();
  const state = shotStatus(project, shot, tasks);
  const active = state === "active";
  const blockedTask = tasks.some((task) => task.projectId === project.id && task.kind === "video" && task.targetId === shot.id && blocksGeneration(task));
  const unresolved = tasks.some((task) => task.projectId === project.id && task.kind === "video" && task.targetId === shot.id && needsTaskResolution(task));
  const reference = shotReference(project, shot);
  const missingAssets = shot.assetIds.filter(id => {const asset = project.assets.find(asset => asset.id === id); return !asset || !assetReady(project, asset);});
  const videoPath = shotVideoPath(project, shot, tasks);
  const candidate = shotVideoCandidate(project, shot, tasks);
  const previewPath = candidate?.filePath || videoPath;
  const ready = Boolean(videoPath);
  const status = shotStatusLabels[state];
  const format = projectFormat(project);
  const blockingTask = tasks.find(task => task.projectId === project.id && task.kind === 'video' && task.targetId === shot.id && blocksGeneration(task));
  const problemTask = blockingTask || [...tasks].filter(task => task.projectId === project.id && task.kind === 'video' && task.targetId === shot.id && task.status === 'failed').sort((first, second) => second.createdAt.localeCompare(first.createdAt))[0];
  const openQueue = () => {
    window.dispatchEvent(new CustomEvent('production:open-task-queue', {detail: {taskId: problemTask?.id}}));
  };
  const unsaved = hasUnsaved();
  const blocker = busy ? {text: '正在处理上一项操作，请稍候。'}
    : unresolved ? {text: '原任务结果尚未核对，请先查询或核对，避免重复提交。', label: '核对原任务', action: openQueue}
    : blockedTask ? {text: blockingTask?.queuePaused ? '原任务已暂停，可到队列恢复。' : '原任务仍在处理中，可到队列查看进度。', label: '查看原任务', action: openQueue}
    : unsaved ? {text: '有尚未保存的修改，请先保存。', label: '检查分镜修改', action: () => goToStage(2)}
    : !project.skillId ? {text: '先加载项目风格，再生成视频。', label: '准备项目风格', action: () => openReference ? openReference() : goToStage(0)}
    : !stageReady(project, 'shots') ? {text: '分镜脚本尚未准备完整。', label: '查看分镜脚本', action: () => goToStage(2)}
    : !shot.assetIds.length ? {text: '当前镜头尚未关联资产。', label: '关联镜头资产', action: () => goToTarget ? goToTarget(2, {kind: 'shot', id: shot.id}) : goToStage(2)}
    : missingAssets.length ? {text: `${missingAssets.length} 个引用资产尚未采用。`, label: '准备引用资产', action: () => goToTarget ? goToTarget(1, {kind: 'asset', id: missingAssets[0]}) : goToStage(1)} : undefined;

  return (
    <article className={`production-video-card ${ready ? "ready" : ""}`}>
      <div className="production-video-frame" style={{ aspectRatio: `${format.width} / ${format.height}`, "--video-aspect": format.width / format.height } as CSSProperties}>
        {previewPath ? (
          <Media projectId={project.id} path={previewPath} video />
        ) : reference ? (
          <Media projectId={project.id} path={reference} />
        ) : (
          <div className="production-video-placeholder">
            {active ? (
              <LoaderCircle className="spin" size={28} />
            ) : (
              <Film size={28} />
            )}
          </div>
        )}
        <span className="production-video-number">
          SHOT {String(shot.order).padStart(2, "0")}
        </span>
        <span className={`production-video-status ${active ? "active" : ""}`}>
          {status}
        </span>
        {!ready && <i className="production-video-shade" />}
      </div>
      <div className="production-video-copy">
        <div>
          <strong>{shot.title}</strong>
          <small>{shot.duration}s</small>
        </div>
        <p>{shot.scriptSegment}</p>
        {blocker && <div className="production-video-blocker" role="status"><span>{blocker.text}</span>{blocker.action && <Button onClick={blocker.action}>{blocker.label}</Button>}</div>}
        {candidate && <div className="production-video-blocker"><span>正在预览待采用版本，采用后用于剪辑。</span><Button disabled={!!busy || unsaved} onClick={() => {if (!videoPath || window.confirm('采用这个视频版本？已有剪辑引用需要重新核对。')) void act('videos.adopt', {projectId: project.id, shotId: shot.id, taskId: candidate.id});}}>采用此视频</Button></div>}
        {state === 'failed' && !blocker && <div className="production-video-blocker"><span>上次生成失败，可先查看原因。</span><Button onClick={openQueue}>查看失败任务</Button></div>}
        <Button
          primary={!ready}
          disabled={!!blocker}
          onClick={() =>
            void act("videos.generate", {
              projectId: project.id,
              shotId: shot.id,
            })
          }
        >
          {ready ? <RefreshCw size={13} /> : <Film size={13} />}
          {unresolved ? "先在队列核对原任务" : active ? "生成中…" : ready ? "重新生成" : "生成视频"}
        </Button>
      </div>
    </article>
  );
}
