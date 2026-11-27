import {assistantToolByName} from './assistant-tool-definitions';
import type {AssistantChatReference} from '../../shared/assistant-conversations';
import type {AssistantTargetScope} from '../../shared/assistant-execution';
import type {ProductionProject, ProductionTask, WechatReply, WechatReplyContext} from '../../shared/production-types';
import {workbenchProblem} from './errors';

interface TargetGuardContext {
  project: ProductionProject;
  text?: string;
  replyContext?: WechatReply;
  workspaceReference?: AssistantChatReference;
  targetScope?: AssistantTargetScope;
  getTask?: (id: string) => ProductionTask;
}

function restrictBatch(input: Record<string, unknown>, key: string, allowed: string[], kind: '资产' | '镜头') {
  const selected = input[key] as string[] | undefined;
  if (!selected?.length) input[key] = allowed;
  else if (selected.some(id => !allowed.includes(id))) workbenchProblem('TARGET_SCOPE_MISMATCH', `本轮明确指定了${kind}范围，不能同时处理其他对象`, {allowedIds: allowed, actualIds: selected});
}

export function guardAssistantTargets(action: string, input: Record<string, unknown>, context: TargetGuardContext): void {
  if (action === 'execution.plan' && !context.targetScope) return;
  const target=assistantToolByName.get(action)?.target;
  if (!target && !['execution.plan', 'assets.produce', 'assets.adoptAll', 'videos.produce', 'tasks.batch'].includes(action)) return;
  const {project} = context;
  const reference = context.workspaceReference;
  const quoted: WechatReplyContext | undefined = reference
    ? reference.kind === 'asset' ? {projectId: project.id, assetId: reference.id, revisionId: reference.revisionId}
      : reference.kind === 'video' ? {projectId: project.id, segmentId: reference.id, taskId: reference.revisionId} : {projectId: project.id, shotId: reference.id}
    : context.replyContext;
  if (quoted?.projectId && quoted.projectId !== project.id) workbenchProblem('REFERENCE_PROJECT_MISMATCH', '引用对象属于其他项目或集，请回到对应对话操作', {expectedProjectId: quoted.projectId, actualProjectId: project.id});
  const quotedAsset = quoted?.assetId ? project.assets.find(asset => asset.id === quoted.assetId) : undefined;
  const quotedShot = quoted?.shotId ? project.shots.find(shot => shot.id === quoted.shotId) : undefined;
  const scope = context.targetScope;
  const hasScope = Boolean(scope?.assetIds?.length || scope?.shotIds?.length);
  if (scope && !hasScope) workbenchProblem('TARGET_SCOPE_EMPTY', '执行范围需要至少一个真实资产或镜头', {});
  const assetIds = hasScope ? scope?.assetIds || [] : quotedAsset ? [quotedAsset.id] : [];
  const shotIds = hasScope ? scope?.shotIds || [] : quotedShot ? [quotedShot.id] : [];
  if (assetIds.some(id => !project.assets.some(asset => asset.id === id)) || shotIds.some(id => !project.shots.some(shot => shot.id === id))) {
    workbenchProblem('REFERENCE_TARGET_MISSING', '当前执行范围包含不存在的资产或镜头，请重新读取当前项目并更新计划', {assetIds, shotIds});
  }
  if (hasScope && !assetIds.length && (['assets.produce', 'assets.adoptAll'].includes(action) || action === 'tasks.batch' && input.kind === 'image')) workbenchProblem('TARGET_SCOPE_MISMATCH', '当前执行范围没有指定资产，不能批量处理项目资产', {assetIds});
  if (hasScope && !shotIds.length && (action === 'videos.produce' || action === 'tasks.batch' && input.kind === 'video')) workbenchProblem('TARGET_SCOPE_MISMATCH', '当前执行范围没有指定镜头，不能批量处理项目视频', {shotIds});
  const baseAssetId = scope?.baseRevisionId ? assetIds.length === 1 ? assetIds[0] : undefined : quotedAsset && assetIds.includes(quotedAsset.id) ? quotedAsset.id : undefined;
  const baseRevisionId = scope?.baseRevisionId || (baseAssetId === quotedAsset?.id ? quoted?.revisionId : undefined);
  const baseAsset = project.assets.find(asset => asset.id === baseAssetId);
  if (baseRevisionId && !baseAsset?.revisions.some(revision => revision.id === baseRevisionId)) workbenchProblem('REFERENCE_VERSION_MISSING', '当前执行依据的资产版本不存在或不属于指定资产，请重新选择版本', {assetId: baseAssetId, revisionId: baseRevisionId});
  if (target==='asset' && (hasScope || assetIds.length) && !assetIds.includes(String(input.assetId))) {
    workbenchProblem('ASSET_TARGET_MISMATCH', '本轮指定的资产与工具目标不一致', {expectedAssetIds: assetIds, actualAssetId: input.assetId});
  }
  if (action === 'assets.produce' && assetIds.length) restrictBatch(input, 'assetIds', assetIds, '资产');
  if (action === 'tasks.batch' && input.kind === 'image' && assetIds.length) restrictBatch(input, 'targetIds', assetIds, '资产');
  if (baseRevisionId && (action === 'assets.produce' || action === 'tasks.batch' && input.kind === 'image')) {
    workbenchProblem('REFERENCE_VERSION_UNSUPPORTED', '批量生图无法指定引用原图，请使用 assets.generate 逐项修改并保留引用版本', {assetId: baseAssetId, revisionId: baseRevisionId});
  }
  if (action === 'assets.adoptAll' && assetIds.length && project.assets.some(asset => !assetIds.includes(asset.id))) {
    workbenchProblem('ASSET_TARGET_MISMATCH', '本轮只指定了部分资产，不能采用整个项目的全部图片', {expectedAssetIds: assetIds});
  }
  if (action === 'assets.adoptAll' && baseRevisionId && baseAsset?.revisions.at(-1)?.id !== baseRevisionId) {
    workbenchProblem('REFERENCE_VERSION_MISMATCH', '执行依据的图片不是最新版本，请按指定版本逐项采用', {assetId: baseAssetId, revisionId: baseRevisionId});
  }
  if (!hasScope && quoted?.assetId && !quotedAsset && (target==='asset' || action === 'assets.produce')) {
    workbenchProblem('REFERENCE_TARGET_MISSING', '引用的资产已不存在，请重新选择目标', {assetId: quoted.assetId});
  }
  if (baseRevisionId && input.assetId === baseAssetId && ['assets.generate', 'assets.adopt', 'assets.setReferenceRevision'].includes(action)) {
    if (input.revisionId === undefined) input.revisionId = baseRevisionId;
    else if (input.revisionId !== baseRevisionId) workbenchProblem('REFERENCE_VERSION_MISMATCH', '工具使用的版本与本轮引用或指定版本不一致', {expectedRevisionId: baseRevisionId, actualRevisionId: input.revisionId});
  }
  if (target==='shot' && (hasScope || shotIds.length) && !shotIds.includes(String(input.shotId))) {
    workbenchProblem('SHOT_TARGET_MISMATCH', '本轮指定的镜头与工具目标不一致', {expectedShotIds: shotIds, actualShotId: input.shotId});
  }
  if (action === 'videos.produce' && shotIds.length) restrictBatch(input, 'shotIds', shotIds, '镜头');
  if (action === 'tasks.batch' && input.kind === 'video' && shotIds.length) restrictBatch(input, 'targetIds', shotIds, '镜头');
  if (!hasScope && quoted?.shotId && !quotedShot && (target==='shot' || action === 'videos.produce')) {
    workbenchProblem('REFERENCE_TARGET_MISSING', '引用的镜头已不存在，请重新选择目标', {shotId: quoted.shotId});
  }
  const baseTaskId = scope?.baseTaskId || ((!hasScope || quotedShot && shotIds.includes(quotedShot.id)) ? quoted?.taskId : undefined);
  if (scope?.baseTaskId && context.getTask) {
    const task = context.getTask(scope.baseTaskId);
    if (task.projectId !== project.id || task.kind !== 'video' || !shotIds.includes(task.targetId)) workbenchProblem('REFERENCE_TARGET_MISMATCH', '指定的视频任务不属于本轮项目与镜头', {taskId: task.id, shotIds});
  }
  if (action === 'videos.adopt' && baseTaskId && input.taskId !== baseTaskId) {
    workbenchProblem('REFERENCE_VERSION_MISMATCH', '准备采用的视频与本轮引用或指定版本不一致', {expectedTaskId: baseTaskId, actualTaskId: input.taskId});
  }
  if (target==='task' && baseTaskId && input.id !== baseTaskId) {
    workbenchProblem('REFERENCE_TASK_MISMATCH', '工具操作的任务与本轮引用或指定的视频任务不一致', {expectedTaskId: baseTaskId, actualTaskId: input.id});
  }
  if (target==='task' && context.getTask && (assetIds.length || shotIds.length)) {
    const task = context.getTask(String(input.id));
    const allowedIds = task.kind === 'image' ? assetIds : task.kind === 'video' ? shotIds : [];
    if (!allowedIds.includes(task.targetId)) workbenchProblem('TARGET_SCOPE_MISMATCH', '任务不属于本轮指定的对象', {allowedIds, actualTargetId: task.targetId});
  }
  if (action === 'videos.adopt' && baseTaskId && input.taskId === baseTaskId && context.getTask) {
    const task = context.getTask(baseTaskId);
    if (task.projectId !== project.id || task.kind !== 'video' || task.targetId !== input.shotId) workbenchProblem('REFERENCE_TARGET_MISMATCH', '引用的视频任务与当前镜头不一致', {taskId: task.id, shotId: input.shotId});
  }
}
