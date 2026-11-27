import { createHash } from "node:crypto";
import type { ProductionProject, ProductionTask } from "../../shared/production-types";
import type { TimelineValidationPort } from "./editing-ports";
import { shotInputSignature } from "./shot-match";
import {probeMedia} from './media-probe';
import {inspectVideoMedia,videoRequiresAudio} from './media-validation';
export {probeMedia,type MediaMetadata} from './media-probe';

export interface TimelineIssue { clipId?: string; message: string; }

export function legacyTimelineSignature(project: ProductionProject): string {
  return createHash("sha256").update(JSON.stringify({
    ...(project.frame ? {frame: project.frame, script: project.script, assets: project.assets.map(asset=>[asset.id,asset.adoptedRevisionId,asset.prompt]), styleGoal:project.styleGoal} : {}),
    timeline: project.timeline,
    musicPath: project.musicPath,
    musicVolume: project.musicVolume,
    exportPreset: project.exportPreset || "landscape",
    ...(project.formatVersionId ? {formatVersion:project.formatVersionId,canvasSize:project.canvasSize} : {}),
    skillHash: project.skillHash,
    shots: project.timeline.map((clip) => {
      const shot = project.shots.find((item) => item.id === clip.shotId);
      return shot ? { id: shot.id, input: shotInputSignature(shot), adoptedTaskId: shot.adoptedTaskId, videoPath: shot.videoPath, stale: shot.stale } : undefined;
    }),
  })).digest("hex");
}

const frameTimelinePrefix = 'frame-timeline-v2:';
type TimelineInputs = Pick<ProductionProject, 'timeline' | 'shots' | 'musicPath' | 'musicVolume' | 'exportPreset' | 'aspectRatio' | 'canvasSize' | 'formatVersionId'>;

export function frameTimelineSignature(project: TimelineInputs): string {
  const shots = new Map(project.shots.map(shot => [shot.id, shot]));
  return frameTimelinePrefix + createHash('sha256').update(JSON.stringify({
    clips: project.timeline.map(clip => {
      const shot = shots.get(clip.shotId);
      return [clip.videoPath, clip.inSeconds, clip.outSeconds, clip.volume, shot?.adoptedTaskId, shot?.videoPath];
    }),
    music: project.musicPath ? [project.musicPath, project.musicVolume] : [],
    format: [project.exportPreset || 'landscape', project.aspectRatio, project.canvasSize, project.formatVersionId],
  })).digest('hex');
}

export function isFrameTimelineSignature(signature: string | undefined): boolean {
  return signature?.startsWith(frameTimelinePrefix) === true;
}

export function timelineSignature(project: ProductionProject): string {
  return project.frame ? frameTimelineSignature(project) : legacyTimelineSignature(project);
}

export function matchesTimelineSignature(project: ProductionProject, signature: string | undefined): boolean {
  if (!signature) return false;
  return project.frame && isFrameTimelineSignature(signature)
    ? signature === frameTimelineSignature(project)
    : signature === legacyTimelineSignature(project);
}

export async function validateTimeline(runtime: TimelineValidationPort, project: ProductionProject): Promise<{ valid: boolean; issues: TimelineIssue[] }> {
  const issues: TimelineIssue[] = [];
  if (!project.timeline.length) issues.push({ message: "请先添加时间线片段" });
  for (const clip of project.timeline) {
    const shot = project.shots.find((item) => item.id === clip.shotId);
    if (!shot || shot.stale || !shot.videoPath) { issues.push({ clipId: clip.id, message: "镜头缺少有效视频或已过期，请重新生成并采用" }); continue; }
    const adopted = shot.adoptedTaskId ? runtime.store.get<ProductionTask>("task", shot.adoptedTaskId) : undefined;
    if (clip.videoPath !== shot.videoPath || adopted?.status !== "completed" || adopted.filePath !== clip.videoPath) { issues.push({ clipId: clip.id, message: "时间线使用的不是镜头当前采用版本" }); continue; }
    if (!Number.isFinite(clip.inSeconds) || !Number.isFinite(clip.outSeconds) || clip.inSeconds < 0 || clip.outSeconds <= clip.inSeconds || !Number.isFinite(clip.volume) || clip.volume < 0 || clip.volume > 2) { issues.push({ clipId: clip.id, message: "裁切时间或音量无效" }); continue; }
    try {
      const located = await runtime.resolveAsset(project.id, clip.videoPath);
      await inspectVideoMedia({ffmpeg:runtime.options.ffmpeg,ffprobe:runtime.options.ffprobe,filename:located.filename,aspectRatio:project.aspectRatio,playback:{inSeconds:clip.inSeconds,outSeconds:clip.outSeconds},requireAudio:clip.volume>0&&videoRequiresAudio(project,[shot.id]),expectedHash:adopted.mediaValidation?.hash});
    } catch (error) { issues.push({ clipId: clip.id, message: error instanceof Error ? error.message : String(error) }); }
  }
  if (project.musicPath) {
    try {
      const metadata = await probeMedia(runtime.options.ffprobe, project.musicPath);
      if (!metadata.streams?.some((stream) => stream.codec_type === "audio")) throw new Error("配乐文件没有音频轨道");
    } catch (error) { issues.push({ message: `配乐：${error instanceof Error ? error.message : String(error)}` }); }
  }
  return { valid: issues.length === 0, issues };
}
