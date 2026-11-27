import { ensure } from "../../core/files";
import type { ProductionProject, TimelineClip } from "../../../shared/production-types";
import { renderTimeline } from "../timeline-renderer";
import { number, record, text } from "../validation";
import { UNHANDLED } from "../contracts";
import type { TimelineActionPort } from "../editing-ports";
import { timelineSignature, validateTimeline } from "../timeline-validation";
import { inspectVideoMedia } from "../media-validation";
import { draftMode, draftProjection, effectiveGate } from "../automation";

export interface TimelineActions {
  exportOpenFilm(input: Record<string, unknown>): Promise<unknown>;
}

function timelineEditState(project: ProductionProject) {
  return JSON.stringify([draftMode(project), project.timeline, project.draftTimeline, project.musicPath,
    project.musicVolume, project.exportPreset, project.aspectRatio, project.canvasSize, project.formatVersionId]);
}

function shotVideoState(shot: ProductionProject["shots"][number] | undefined) {
  return JSON.stringify(shot && [shot.videoPath, shot.adoptedTaskId, shot.draftTaskId, shot.stale]);
}

export async function handleTimelineAction(
  action: string,
  input: Record<string, unknown>,
  runtime: TimelineActionPort,
  actions?: TimelineActions,
): Promise<unknown | typeof UNHANDLED> {
  const {
    getProject,
    saveProject,
    shotOf,
    resolveAsset,
    newTask,
    launchTask,
    getTask,
    saveTask,
    projectRoot,
    options,
    uid,
  } = runtime;

  switch (action) {
      case "timelines.validate": {
        const project = getProject(input.projectId);
        return validateTimeline(runtime, draftProjection(runtime, project));
      }
      case "timelines.assemble": {
        const project = getProject(input.projectId);
        const projection = draftProjection(runtime, project);
        const timeline = projection.shots
          .filter((shot) => shot.videoPath && !shot.stale)
          .sort((first, second) => first.order - second.order)
          .map((shot) => ({
            id: uid(),
            shotId: shot.id,
            videoPath: shot.videoPath!,
            inSeconds: 0,
            outSeconds: shot.duration,
            volume: 1,
          }));
        if (draftMode(project)) project.draftTimeline = timeline;
        else project.timeline = timeline;
        runtime.resetStages(project, "edit");
        return saveProject(project);
      }
      case "timelines.save": {
        const project = getProject(input.projectId);
        const editState = timelineEditState(project);
        ensure(Array.isArray(input.clips), "时间线格式无效");
        const clips: TimelineClip[] = [];
        const sources = new Map<string, string>();
        for (const value of input.clips) {
          const row = record(value);
          const shot = shotOf(project, row.shotId);
          sources.set(shot.id, shotVideoState(shot));
          const videoPath = text(row.videoPath, "视频路径");
          await resolveAsset(project.id, videoPath);
          const start = number(row.inSeconds, "裁切起点", 0, 86400);
          clips.push({
            id: typeof row.id === "string" ? row.id : uid(),
            shotId: shot.id,
            videoPath,
            inSeconds: start,
            outSeconds: number(row.outSeconds, "裁切终点", start + 0.01, 86400),
            volume: number(row.volume ?? 1, "片段音量", 0, 2),
          });
        }
        const musicPath = input.musicPath
          ? text(input.musicPath, "音乐文件")
          : undefined;
        const musicVolume = number(
          input.musicVolume ?? 0.2,
          "音乐音量",
          0,
          2,
        );
        if (input.exportPreset !== undefined) {
          ensure(["landscape", "portrait", "square"].includes(String(input.exportPreset)), "导出预设无效");
        }
        const fresh = getProject(project.id);
        ensure(!fresh.archivedAt && timelineEditState(fresh) === editState, "保存期间时间线或画幅已变化，原修改已保留，请重新读取后保存");
        const freshShots = new Map(fresh.shots.map(shot => [shot.id, shot]));
        ensure([...sources].every(([id, state]) => shotVideoState(freshShots.get(id)) === state),
          "保存期间片段的视频来源已变化，请重新读取后保存");
        if (draftMode(fresh)) fresh.draftTimeline = clips;
        else fresh.timeline = clips;
        fresh.musicPath = musicPath;
        fresh.musicVolume = musicVolume;
        if (input.exportPreset !== undefined) fresh.exportPreset = input.exportPreset as typeof fresh.exportPreset;
        runtime.resetStages(fresh, "edit");
        return saveProject(fresh);
      }
      case "timelines.export": {
        const project = getProject(input.projectId);
        if (project.frame||project.openFilm) {
          ensure(actions, 'OpenFilm 导出入口未绑定');
          return actions.exportOpenFilm(input);
        }
        if (input.exportPreset !== undefined) {
          ensure(["landscape", "portrait", "square"].includes(String(input.exportPreset)), "导出预设无效");
          if (project.exportPreset !== input.exportPreset) runtime.resetStages(project, "edit");
          project.exportPreset = input.exportPreset as typeof project.exportPreset;
          saveProject(project);
        }
        ensure(effectiveGate(project, "video"), "请先准备完整的当前视频片段，再导出成片");
        const projection = draftProjection(runtime, project);
        const validation = await validateTimeline(runtime, projection);
        ensure(validation.valid, validation.issues.map((issue) => issue.message).join("；"));
        const renderProject = { ...projection, timeline: await Promise.all(projection.timeline.map(async (clip) => ({ ...clip, videoPath: (await resolveAsset(project.id, clip.videoPath)).filename }))) };
        const task = newTask(project, "export", project.id, "剪辑导出", []);
        task.exportSignature = timelineSignature(projection);
        saveTask(task);
        void launchTask(task, async (signal) => {
          task.filePath = await renderTimeline(
            renderProject,
            projectRoot(project.id),
            options.ffmpeg,
            options.ffprobe,
            signal,
          );
          task.mediaValidation = await inspectVideoMedia({ ffmpeg: options.ffmpeg, ffprobe: options.ffprobe, filename: task.filePath, signal });
          if (getTask(task.id).status === "cancelled") return;
          task.status = "completed";
          saveTask(task);
          const fresh = getProject(project.id);
          if (timelineSignature(draftProjection(runtime, fresh)) === task.exportSignature) {
            if (draftMode(fresh)) fresh.draftExportTaskId = task.id;
            else fresh.lastExportTaskId = task.id;
            saveProject(fresh);
          }
        });
        return task;
      }
    default:
      return UNHANDLED;
  }
}
