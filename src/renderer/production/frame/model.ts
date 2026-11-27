import {blocksGeneration,isLocalMediaPreparation,needsTaskResolution} from '../../../shared/task-state';
import type { ProductionProject, ProductionTask } from '../../../shared/production-types';
import type { FrameProjectState, FrameState, FrameStage, FrameVideoSegment } from '../../../shared/frame-types';
import {framePreviousVideoReady,frameVideoTaskInProgram} from '../../../shared/frame-program';
export {frameWorkflow as frameNavigation,frameStageUnlocked,frameAvailableStage} from '../../../shared/frame-workflow';

export function projectFrame(project: ProductionProject): FrameProjectState | undefined {
  return project.frame;
}
export const frameTaskBlocked = blocksGeneration;
/** Task status is local preparation until a submission or remote job is evidenced. */
export function frameVideoTaskLabel(task:ProductionTask):string|undefined {
  if(isLocalMediaPreparation(task)){
    if(task.status==='failed')return '生成准备失败 · 尚未提交即梦';
    if(task.status==='cancelled')return '已停止生成准备 · 尚未提交即梦';
  }
  if(!frameTaskBlocked(task))return undefined;
  if(['queued','running','pending'].includes(task.status)&&isLocalMediaPreparation(task)){
    if(task.queuePaused)return '生成准备已暂停 · 尚未提交即梦';
    if(task.skillApplication)return '提示词已就绪 · 尚未提交即梦';
    return task.events?.some(event=>event.type==='skill')?'正在应用项目 Skill · 尚未提交即梦':'准备素材 · 尚未提交即梦';
  }
  if(task.status==='unknown'||task.submissionState==='unknown'||task.status==='cancelled'&&needsTaskResolution(task))return '已有任务结果待核对，请查询或核实原任务';
  if(task.remoteId)return task.queuePaused?'即梦任务已提交 · 本地查询已暂停':'即梦排队或生成中';
  if(task.submissionState==='submitting')return '正在提交即梦';
  if(task.submissionState==='submitted')return '已提交即梦 · 等待任务结果';
  return '任务处理中 · 提交状态尚未确认';
}
export function segmentTasks(tasks: ProductionTask[], segmentId: string, programId?: string) {
  return tasks.filter(task => task.kind === 'video' && task.targetId === segmentId && (!programId||frameVideoTaskInProgram(task,programId)))
    .sort((a,b) => b.createdAt.localeCompare(a.createdAt));
}
export function stalePrevisBinding(state: FrameState | undefined, segment: FrameVideoSegment): boolean {
  const binding=segment.previs;
  if(!binding)return false;
  const task=state?.previsTasks?.find(row=>row.id===binding.taskId);
  if(task?.bindingCurrent!==undefined)return !task.bindingCurrent;
  return task?.current===false||(typeof task?.prompt==='string'&&task.prompt!==segment.prompt);
}
export function videoBlockReason(state: FrameState | undefined, segment: FrameVideoSegment, tasks: ProductionTask[]) {
  if(!state)return '请先准备当前制作方案';
  if ((segment.route||state?.program?.route)==='previs'&&!segment.previs) return '请先采用本段白模与匹配提示词';
  if((segment.route||state.program?.route)==='previs'&&stalePrevisBinding(state,segment))return '本段白模已失效，请返回制作方案制作并采用新版白模。';
  if (!segment.prompt.trim()) return '请先编写本段完整提示词';
  const active=segmentTasks(tasks,segment.id,state.program?.id).find(frameTaskBlocked);
  if(active)return frameVideoTaskLabel(active)!;
  if (!framePreviousVideoReady(state,segment,tasks)) return '请先完成并采用上一段有效视频';
  return '';
}
export const frameTaskLabels: Record<string,string> = {running:'正在编写',interrupted:'已中断，可继续',failed:'需要处理',cancelled:'已停止',completed:'编写完成'};

/** Desktop task links retain their target kind even though the new stage order differs. */
export function frameStageForFocus(focus: {kind: string; id: string} | null | undefined, segmentIds: string[], taskKind?: 'image' | 'video' | 'export'): FrameStage | undefined {
  if (!focus) return undefined;
  if (focus.kind === 'script') return 'script';
  if (focus.kind === 'breakdown') return 'shots';
  if (focus.kind === 'frame-prompt') return 'prompts';
  if (focus.kind === 'asset') return 'assets';
  if (focus.kind === 'task') return taskKind === 'export' ? 'edit' : 'video';
  if (focus.kind === 'shot') return taskKind === 'video' || segmentIds.includes(focus.id) ? 'video' : 'shots';
  return undefined;
}
