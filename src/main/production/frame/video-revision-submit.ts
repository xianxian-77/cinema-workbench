import {promises as fs} from 'node:fs';
import path from 'node:path';
import type {Store} from '../../core/store';
import {ensure} from '../../core/files';
import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {blocksGeneration} from '../../../shared/task-state';
import type {ProductionSettings, ProductionTask} from '../../../shared/production-types';
import type {ProductionRuntime} from '../contracts';
import {freezeAutomation} from '../draft-core';
import type {MediaExecutionPort} from '../media-execution-port';
import {assertPromptFidelity, assertPromptImageReferences, promptFileHash} from '../prompt-compilation';
import {createTaskRepository} from '../repositories';
import {frameSelectedProgram,frameVideoTaskInProgram} from '../../../shared/frame-program';
import {requireFrameRevisionSource} from './video-revision';
import {resolveRevisionReference} from './video-revision-reference';
import {frameHash} from './hash';

export type FrameVideoRegenerationPort = Pick<ProductionRuntime,
  'getProject'|'getTask'|'saveTask'|'projectRoot'|'resolveAsset'|'withSubmissionLock'|'uid'|'timestamp'|'isClosed'
> & {store: Pick<Store,'get'|'query'>; settings: Pick<ProductionSettings,'image'|'video'>};

export async function regenerateFrameVideoRevision(runtime: FrameVideoRegenerationPort, input: Record<string, unknown>): Promise<ProductionTask> {
  const {projectId, segmentId, taskId, requestId} = input;
  ensure(typeof projectId === 'string' && typeof segmentId === 'string' && typeof taskId === 'string', '请选择要修改的视频版本');
  ensure(typeof requestId === 'string' && requestId.trim() && requestId.length <= 120, '请重新确认这次重出请求');
  const prompt = input.prompt;
  ensure(typeof prompt === 'string' && prompt.trim() && [...prompt].length <= FRAME_PRODUCT_CAPACITY.promptChars, '修订提示词为空或超过容量');
  return runtime.withSubmissionLock(`frame-video:${projectId}:${segmentId}`, async () => {
    const tasks = createTaskRepository(runtime.store).query({projectIds:[projectId], targetIds:[segmentId], kinds:['video']});
    const submitted = tasks.find(task => task.frame?.revision?.requestId === requestId);
    if (submitted) {
      const revision = submitted.frame!.revision!;
      const requested = input.referenceReplacement as {index?: unknown; revisionId?: unknown} | undefined;
      ensure(revision.sourceTaskId === taskId && submitted.prompt === prompt &&
        revision.referenceReplacement?.index === requested?.index && revision.referenceReplacement?.revisionId === requested?.revisionId,
      '这次重出请求已用于其他输入，请重新确认');
      return submitted;
    }
    const project = runtime.getProject(projectId);
    const source = runtime.getTask(taskId);
    const {frame, images} = requireFrameRevisionSource(project, source, segmentId);
    ensure(!tasks.some(task => task.targetType === 'segment' && frameVideoTaskInProgram(task,frame.programId) && blocksGeneration(task)), '本段已有未结束的视频任务，请先查看原任务');
    const originalSegment = project.frame?.programs.find(program => program.id === frame.programId)?.segments.find(segment => segment.id === segmentId);
    const duration = source.sourceDuration ?? originalSegment?.duration ?? frameSelectedProgram(project)?.segments.find(segment => segment.id === segmentId)?.duration;
    ensure(duration && Number.isInteger(duration) && duration > 0, '这个视频版本缺少原片段时长');
    ensure(images.length && images.length === source.inputRevisionIds.length + (frame.tailFramePath ? 1 : 0), '未找到原任务的完整参考图，请从保存了输入的版本重出');
    if (frame.tailFramePath) ensure(images.at(-1) === frame.tailFramePath, '原任务的接续尾帧与参考图顺序不一致');
    const executionSettings = source.executionSettings ?? {
      image: runtime.settings.image, video: {...runtime.settings.video, ratio:source.sourceAspectRatio ?? project.aspectRatio ?? runtime.settings.video.ratio},
    };
    const {ratio} = executionSettings.video;
    const aspectRatio = source.sourceAspectRatio ?? (ratio === '16:9' || ratio === '9:16' || ratio === '1:1' ? ratio : project.aspectRatio);
    assertPromptFidelity(prompt, prompt, images.length);
    assertPromptImageReferences(prompt, images.length);
    const replacement = await resolveRevisionReference(runtime, project, source, input.referenceReplacement);
    const id = runtime.uid();
    const directory = path.join(runtime.projectRoot(projectId), 'generations', id);
    const inputDirectory = path.join(directory, 'inputs');
    const frozen: string[] = [], hashes: string[] = [];
    const revisionIds = [...source.inputRevisionIds];
    const sourceHashes = frame.revision?.imageHashes ?? source.skillApplication?.imageHashes;
    await fs.mkdir(inputDirectory, {recursive:true});
    try {
      for (const [index, file] of images.entries()) {
        const replaced = replacement?.index === index;
        const filename = replaced ? replacement.filename : (await runtime.resolveAsset(projectId, file)).filename;
        const destination = path.join(inputDirectory, `input-${index}${path.extname(filename) || '.png'}`);
        await fs.copyFile(filename, destination);
        ensure((await fs.stat(destination)).size > 0, '本次使用的参考图为空，请重新选择');
        const hash = await promptFileHash(destination);
        const expectedHash=source.frozenImageInputs?.[index]?.hash??sourceHashes?.[index];
        ensure(replaced || !expectedHash || hash === expectedHash, '原任务的参考图内容已变化，请重新选择可用版本');
        frozen.push(destination);
        hashes.push(hash);
      }
      if (replacement) revisionIds[replacement.index] = replacement.revisionId;
      const current = runtime.getProject(projectId);
      requireFrameRevisionSource(current, runtime.getTask(taskId), segmentId);
      ensure(!runtime.isClosed(), '工作台已关闭');
      const now = runtime.timestamp();
      const task: ProductionTask = {
        id, projectId, kind:'video', targetType:'segment', targetId:segmentId, status:'queued',
        prompt, sourcePrompt:prompt, inputRevisionIds:revisionIds, inputImagePaths:frozen, sourceDuration:duration,
        sourceAspectRatio:aspectRatio,
        sourceRequiresAudio:source.sourceRequiresAudio, sourceFormatVersionId:source.sourceFormatVersionId,
        executionSettings:structuredClone(executionSettings), submissionState:'not-submitted',
        frame:{
          programId:frame.programId, segmentId, inputSignature:frameHash(['manual-video-take',prompt,hashes,revisionIds,duration,executionSettings.video]), previousTaskId:frame.previousTaskId,
          previousSegmentId:frame.previousSegmentId,previousPlayback:frame.previousPlayback,
          ...(frame.previousReferenceFrame ? {previousReferenceFrame:frame.previousReferenceFrame} : {}),
          ...(frame.tailFramePath ? {tailFramePath:frozen[images.indexOf(frame.tailFramePath)], tailFrameTimeSec:frame.tailFrameTimeSec, tailFrameSkippedBlackFrames:frame.tailFrameSkippedBlackFrames} : {}),
          revision:{sourceTaskId:taskId, requestId, imageHashes:hashes,
            ...(replacement ? {referenceReplacement:{index:replacement.index, revisionId:replacement.revisionId}} : {})},
        },
        createdAt:now, updatedAt:now,
      };
      freezeAutomation(current, task);
      delete task.frameAutomationRunId;
      return runtime.saveTask(task);
    } catch (error) {
      await fs.rm(directory, {recursive:true, force:true}).catch(() => {});
      throw error;
    }
  });
}

export async function submitFrameVideoRevision(runtime: MediaExecutionPort, task: ProductionTask, signal: AbortSignal) {
  const revision = task.frame?.revision;
  const images = task.inputImagePaths;
  ensure(revision && images?.length && images.length === revision.imageHashes.length, '重出任务的参考图缺失');
  ensure(task.executionSettings?.video && task.sourceDuration && task.prompt === task.sourcePrompt, '重出任务的原始参数缺失或提示词已变化');
  for (const [index, image] of images.entries()) {
    const source = await runtime.resolveAsset(task.projectId, image);
    ensure(await promptFileHash(source.filename, signal) === revision.imageHashes[index], '本次重出的参考图已变化，请重新准备输入');
  }
  signal.throwIfAborted();
  ensure(!runtime.isClosed(), '工作台已关闭');
  runtime.reserveSubmission(task.id);
  runtime.recordTaskEvent(task.id, 'submitting', '正在按本次确认的提示词和参考图重出此段。');
  return runtime.submitVideo({
    prompt:task.prompt, images, duration:task.sourceDuration,
    outputDir:path.join(runtime.projectRoot(task.projectId), 'generations', task.id),
    signal, executionSettings:task.executionSettings.video,
  });
}
