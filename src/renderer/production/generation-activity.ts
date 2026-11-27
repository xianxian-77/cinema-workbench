import type {WorkspaceTaskSummary} from '../../shared/production-types';
import {needsTaskResolution} from '../../shared/task-state';

/** A pending or uncertain request remains findable even after leaving its project. */
export function generationTaskLabel(task:WorkspaceTaskSummary):string|undefined{
  if(task.kind!=='image'&&task.kind!=='video')return;
  if(task.status==='completed'||task.status==='failed')return;
  const media=task.kind==='image'?'图片':'视频';
  if(task.queuePaused)return `${media}生成已暂停`;
  if(task.status==='unknown'||task.status==='cancelled'&&needsTaskResolution(task))return `${media}结果待核对`;
  if(['queued','running','pending'].includes(task.status))return `${media}生成中`;
}
