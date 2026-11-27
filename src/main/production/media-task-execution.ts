import {promises as fs} from 'node:fs';
import path from 'node:path';
import type {ProductionTask} from '../../shared/production-types';
import type {MediaExecutionPort} from './media-execution-port';
import {validateFrameAssetBasis} from './frame/asset-basis';
import {ensure} from '../core/files';
import {imageTaskReferencePaths,verifyImageTaskInputs} from './image-task-inputs';

export async function executeMediaTask(runtime: MediaExecutionPort, task: ProductionTask, signal: AbortSignal) {
  if (task.targetType === 'segment') {
    // FRAME imports submission guards from this module; defer execution loading to avoid an initialization cycle.
    const {executeFrameVideoTask} = await import('./frame/video');
    return executeFrameVideoTask(runtime, task, signal);
  }
  const directory = path.join(runtime.projectRoot(task.projectId), "generations", task.id);
  await fs.mkdir(directory, { recursive: true });
  for (const imagePath of imageTaskReferencePaths(task)) await runtime.resolveAsset(task.projectId, imagePath);
  if(task.kind==='image')await verifyImageTaskInputs(runtime,task,signal);
  let current = runtime.getTask(task.id);
  if (current.status === "cancelled") return;
  signal.throwIfAborted();
  await runtime.applySkill(task,signal);
  signal.throwIfAborted();
  if(task.kind==='image'&&task.imagePromptMode!=='revision-edit'&&!task.frozenImageInputs){
    const project=runtime.getProject(task.projectId),asset=project.assets.find(item=>item.id===task.targetId);
    if(asset?.library?.basis?.length){
      ensure(asset.library.basis.every(reference=>task.inputRevisionIds.includes(reference.revisionId)&&(!reference.imagePath||task.inputImagePaths?.includes(reference.imagePath))),'排队期间变体固定基准已变化，请核对后重新生成');
      await validateFrameAssetBasis(runtime,project,asset);
      signal.throwIfAborted();
    }
  }
  if (task.kind === "image") {
    await verifyImageTaskInputs(runtime,task,signal);
    signal.throwIfAborted();
    ensure(runtime.getProject(task.projectId).assets.some(asset => asset.id === task.targetId), "资产已移除，未提交图片生成任务。");
  }
  runtime.assertSkillCurrent(task);
  runtime.reserveSubmission(task.id);
  runtime.recordTaskEvent(task.id, "submitting", "已开始调用生成服务；费用与完成时间以服务返回为准。");
  if (task.kind === "image") {
    const input = {
      prompt: task.prompt, references: imageTaskReferencePaths(task), outputDir: directory, signal,
      executionSettings: task.executionSettings?.image,
    };
    const result = await runtime.submitImage(input);
    await runtime.completeImage(task, result);
    return;
  }
  const result = await runtime.submitVideo({
    prompt: task.prompt, images: task.inputImagePaths || [],
    duration: task.sourceDuration!, outputDir: directory, signal,
    executionSettings: task.executionSettings?.video,
  });
  if (result.status === "completed" && result.filePath) await runtime.resolveAsset(task.projectId, result.filePath);
  current = runtime.getTask(task.id);
  current.remoteId = result.remoteId || current.remoteId;
  current.submissionState = "submitted";
  if (result.status === "failed") current.remoteResolution = "failed";
  if (result.status === "completed" && result.filePath) {
    current.remoteResolution = "completed";
    current.filePath = result.filePath;
  }
  runtime.saveTask(current);
  if (current.status === "cancelled" || runtime.isClosed()) return;
  await runtime.completeVideo(current, result);
}
