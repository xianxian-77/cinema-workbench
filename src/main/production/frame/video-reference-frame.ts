import {randomUUID} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {ensure} from '../../core/files';
import type {ProductionRuntime, ProductionOptions} from '../contracts';
import type {FrameContinuityFrame} from '../../../shared/frame-types';
import type {ProductionAsset} from '../../../shared/production-types';
import {pendingVideoReferenceFrames, videoFrameSourceKey} from '../../../shared/frame-captured-references';
export {videoFrameSourceKey} from '../../../shared/frame-captured-references';
import {frameSelectedProgram, frameVideoTaskInProgram} from '../../../shared/frame-program';
import {mediaContentHash} from '../media-validation';
import {extractVideoFrameAt, videoFrameTimeline} from './video-tail-frame';

type ReferenceRuntime = Pick<ProductionRuntime, 'getProject'|'getTask'|'projectRoot'|'saveProject'|'resolveAsset'|'withSubmissionLock'|'uid'|'timestamp'> & {
  options: Pick<ProductionOptions, 'ffmpeg'|'ffprobe'>;
};

export function capturedAtmosphereAsset(input: {
  episodeId: string; segmentTitle: string; seconds: number; imageHash: string; imagePath: string;
  width: number; height: number; assetId: string; revisionId: string; createdAt: string;
}): ProductionAsset {
  const {episodeId, segmentTitle, seconds, imageHash, imagePath, width, height, assetId, revisionId, createdAt} = input;
  const name = `${segmentTitle} · ${seconds} 秒`;
  return {
    id: assetId, kind: 'scene', purpose: 'atmosphere', frameLayout: 'single', sourceEpisodeId: episodeId, sourceKey: videoFrameSourceKey(imageHash),
    name, description: '视频取帧，可用于参考构图、光色和环境质感。', prompt: '', adoptedRevisionId: revisionId,
    atmospherePanel: {assetId, revisionId, rect: {left: 0, top: 0, width, height}},
    revisions: [{id: revisionId, number: 1, imagePath, prompt: '', changeRequest: name, createdAt}],
  };
}

function captureSource(runtime: ReferenceRuntime, input: Record<string, unknown>) {
  const project = runtime.getProject(input.projectId);
  const program = frameSelectedProgram(project);
  const segment = program?.segments.find(item => item.id === input.segmentId);
  ensure(program && segment && !project.archivedAt && (!input.programId || program.id === input.programId), '请打开当前方案的视频片段');
  ensure(input.expectedRevision === undefined || input.expectedRevision === program.revision, '方案已变化，请重新打开取帧');
  const task = runtime.getTask(input.taskId);
  ensure(task.projectId === project.id && task.kind === 'video' && task.targetType === 'segment' &&
    task.targetId === segment.id && frameVideoTaskInProgram(task, program.id) && task.status === 'completed' && task.filePath, '这版视频不属于所选片段或尚未完成');
  return {project, program, segment, task, filename: task.filePath};
}

export async function readVideoReferenceTimeline(runtime: ReferenceRuntime, input: Record<string, unknown>) {
  const {project, filename} = captureSource(runtime, input);
  const source = await runtime.resolveAsset(project.id, filename);
  return videoFrameTimeline({...runtime.options, filename: source.filename, signal: AbortSignal.timeout(60_000)});
}

export async function recoverVideoReferences(runtime: Pick<ReferenceRuntime, 'getProject'|'resolveAsset'|'saveProject'|'uid'|'timestamp'>, input: Record<string, unknown>) {
  const project = runtime.getProject(input.projectId);
  if (project.archivedAt) return {added: 0};
  const verified = new Map<string, {path: string; imagePath: string; width: number; height: number}>();
  for (const {frame} of pendingVideoReferenceFrames(project)) {
    if (verified.has(frame.imageHash)) continue;
    try {
      const {filename} = await runtime.resolveAsset(project.id, frame.path);
      if (await mediaContentHash(filename) !== frame.imageHash) continue;
      const {format, width, height} = await sharp(filename).metadata();
      if (format === 'png' && width && height) verified.set(frame.imageHash, {path: frame.path, imagePath: filename, width, height});
    } catch {
      // Older projects can retain records for unavailable files. Other confirmed frames can still be recovered.
    }
  }
  if (!verified.size) return {added: 0};
  const fresh = runtime.getProject(project.id);
  if (fresh.archivedAt) return {added: 0};
  let added = 0;
  for (const {frame, segmentTitle} of pendingVideoReferenceFrames(fresh)) {
    const image = verified.get(frame.imageHash);
    if (!image || frame.path !== image.path) continue;
    fresh.assets.push(capturedAtmosphereAsset({
      episodeId: fresh.id, segmentTitle, seconds: frame.seconds, imageHash: frame.imageHash, imagePath: image.imagePath,
      width: image.width, height: image.height, assetId: runtime.uid(), revisionId: runtime.uid(), createdAt: runtime.timestamp(),
    }));
    verified.delete(frame.imageHash);
    added++;
  }
  if (added) runtime.saveProject(fresh);
  return {added};
}

export async function captureVideoReference(runtime: ReferenceRuntime, input: Record<string, unknown>) {
  const selected = captureSource(runtime, input);
  return runtime.withSubmissionLock('capture-frame:' + JSON.stringify([selected.project.id, selected.segment.id, selected.task.id]), async () => {
    const {project, program, segment, task, filename} = captureSource(runtime, input);
    if (input.seconds === null) {
      if (segment.continuityFrames?.[task.id]) {
        delete segment.continuityFrames[task.id];
        runtime.saveProject(project);
      }
      return null;
    }
    ensure(typeof input.seconds === 'number' && Number.isFinite(input.seconds) && input.seconds >= 0, '取帧时间无效');
    const source = await runtime.resolveAsset(project.id, filename);
    const signal = AbortSignal.timeout(90_000);
    const mediaHash = await mediaContentHash(source.filename, signal);
    ensure(!task.mediaValidation?.hash || task.mediaValidation.hash === mediaHash, '这版视频的文件已变化，请重新核验视频');
    const directory = path.join(runtime.projectRoot(project.id), 'frame', 'continuity-frames');
    await fs.mkdir(directory, {recursive: true});
    const temporary = path.join(directory, randomUUID() + '.png');
    try {
      const seconds = await extractVideoFrameAt({...runtime.options, filename: source.filename, output: temporary, signal}, input.seconds);
      const imageHash = await mediaContentHash(temporary, signal);
      const {width, height} = await sharp(temporary).metadata();
      ensure(width && height, '无法读取截取画面的尺寸');
      ensure(await mediaContentHash(source.filename, signal) === mediaHash, '取帧时原视频发生变化，请重新选择');
      // Content addressing keeps old choices available to queued work and deduplicates repeated confirmation.
      const relative = path.join('frame', 'continuity-frames', imageHash + '.png');
      const imagePath = path.join(directory, imageHash + '.png');
      await fs.rename(temporary, imagePath);
      const fresh = captureSource(runtime, input);
      ensure(fresh.program.id === program.id && fresh.filename === filename && (!fresh.task.mediaValidation?.hash || fresh.task.mediaValidation.hash === mediaHash), '选择的方案或视频已变化');
      fresh.segment.continuityFrames ??= {};
      fresh.segment.continuityFrames[task.id] = {path: relative, seconds, mediaHash, imageHash};
      const sourceKey = videoFrameSourceKey(imageHash);
      if (!fresh.project.assets.some(asset => asset.sourceEpisodeId === project.id && asset.sourceKey === sourceKey)) {
        fresh.project.assets.push(capturedAtmosphereAsset({
          episodeId: project.id, segmentTitle: fresh.segment.title, seconds, imageHash, imagePath, width, height,
          assetId: runtime.uid(), revisionId: runtime.uid(), createdAt: runtime.timestamp(),
        }));
      }
      runtime.saveProject(fresh.project);
      return {path: relative, seconds, taskId: task.id};
    } finally {await fs.rm(temporary, {force: true});}
  });
}

export async function copyVideoReference(runtime: Pick<ReferenceRuntime, 'resolveAsset'>, projectId: string, selected: FrameContinuityFrame, mediaHash: string, output: string, signal: AbortSignal) {
  ensure(selected.mediaHash === mediaHash, '所选接续帧对应的视频内容已变化');
  const source = await runtime.resolveAsset(projectId, selected.path);
  signal.throwIfAborted();
  await fs.copyFile(source.filename, output);
  ensure(await mediaContentHash(output, signal) === selected.imageHash, '所选接续帧已变化，请重新截取');
  return {seconds: selected.seconds, skippedBlackFrames: 0};
}
