import {useProductionActions, useProductionData, useProductionEditing, useProductionNavigation} from '../shared';
import { useState } from "react";
import { ArrowLeft } from "lucide-react";

import {
  Button,
  Media,
  stages,
} from "../shared";
import { draftStageReady } from "../project-status";

export function WorkflowFooter({ step }: { step: number }) {
  const {act, busy} = useProductionActions(), {project, tasks} = useProductionData(), {hasUnsaved} = useProductionEditing(), {goToStage} = useProductionNavigation();
  const [previewId, setPreviewId] = useState("");
  const current = stages[step];
  const scriptReady = !!project.script.trim();
  const assetsReady =
    project.assets.length > 0 &&
    project.assets.every((asset) => !!asset.adoptedRevisionId);
  const shotsReady = project.shots.length > 0 && project.shots.every((shot) => shot.assetIds.length > 0 && shot.assetIds.every((id) => project.assets.some((asset) => asset.id === id && asset.adoptedRevisionId)));
  const videoReady =
    project.shots.length > 0 &&
    !!project.skillId &&
    project.shots.every((shot) => !!shot.videoPath && !shot.stale && tasks.some((task) => task.id === shot.adoptedTaskId && task.status === "completed" && task.filePath === shot.videoPath));
  const ready = [
    scriptReady,
    assetsReady,
    shotsReady,
    videoReady,
    true,
  ][step];
  const unsaved = hasUnsaved();
  const hints = [
    "请先保存剧本。",
    "请采用全部资产图片。",
    "请补全镜头并关联已采用的资产。",
    "请完成全部镜头视频并加载项目风格。",
  ];
  const blocker = unsaved ? "请先保存修改。" : !ready ? hints[step] : "";
  const draftNeedsAcceptance = current.id === "edit" && (!project.draftExportTaskId || project.draftExportTaskId !== project.lastExportTaskId);
  if (project.automationPolicy?.mode === "draft-auto" && (!ready || draftNeedsAcceptance)) {
    const draftReady = draftStageReady(project, current.id);
    const exported = tasks.find((task) => task.projectId === project.id && task.id === project.draftExportTaskId && task.kind === "export" && task.status === "completed" && task.filePath);
    const canAccept = exported && stages.slice(0, 4).every((stage) => draftStageReady(project, stage.id));
    return <div className="production-workflow-footer">
      <div><p role="status">{unsaved ? "请先保存修改。" : current.id === "edit" ? canAccept ? "草稿已导出，请查看成片后集中验收。" : "草稿尚未完成检查与导出，可在制作助手中查看进度或调整要求。" : draftReady ? "本阶段草稿已检查，待最终集中验收。" : "本阶段尚待自检，可在制作助手中查看进度或调整要求。"}</p>
      {current.id === "edit" && exported && <><button type="button" className="button secondary" aria-expanded={previewId === exported.id} aria-controls={previewId === exported.id ? "production-draft-preview" : undefined} onClick={() => setPreviewId(previewId === exported.id ? "" : exported.id)}>{previewId === exported.id ? "收起成片" : "预览草稿成片"}</button>{previewId === exported.id && <div id="production-draft-preview" className="production-draft-preview"><Media projectId={project.id} path={exported.filePath!} video/></div>}</>}
      </div>
      {current.id === "edit" ? <Button primary disabled={!!busy || unsaved || !canAccept} onClick={() => void act("automation.accept", { projectId: project.id })}>验收整份草稿</Button> : <Button onClick={() => goToStage(step + 1)}>查看下一步</Button>}
    </div>;
  }
  if (current.id === "edit") {
    return (
      <div className="production-workflow-footer">
        <div>{blocker && <p role="status">{blocker}</p>}</div>
        <Button primary disabled={!!busy || unsaved || !ready} onClick={() => goToStage(4)}>查看成片</Button>
      </div>
    );
  }
  return (
    <div className="production-workflow-footer">
      <div>{blocker && <p role="status">{blocker}</p>}</div>
      <div className="button-row">
        {step > 0 && (
          <Button onClick={() => goToStage(step - 1)}>
            <ArrowLeft size={15} />
            上一步
          </Button>
        )}
        <Button primary disabled={!!busy || unsaved || !ready} onClick={() => goToStage(Math.min(step + 1, stages.length - 1))}>继续下一步</Button>
      </div>
    </div>
  );
}

export { VersionDrawer, VersionEmpty } from "./ProjectVersionDrawer";

export { TaskPanel } from "./TaskPanel";
