import type {ProductionTask,TaskPauseSource,ProductionProject} from '../../../shared/production-types';

export interface FrameTaskLifecycle {
  getProject(id:string):ProductionProject;
  saveProject(project:ProductionProject):unknown;
  timestamp():string;
  active:ReadonlyMap<string,AbortController>;
}

/** A task pause stops only the automation run which owns that task. */
export function pauseOwningFrameRun(dependencies:FrameTaskLifecycle,task:ProductionTask,source:TaskPauseSource):void {
  if(source!=='user'&&!source.startsWith('batch:'))return;
  const project=dependencies.getProject(task.projectId),run=project.frame?.automation;
  if(run?.status!=='running'||run.id!==task.frameAutomationRunId)return;
  run.status='paused';run.detail='本轮任务已被单独暂停；请先继续原任务或所属批次，再继续自动制作。';run.updatedAt=dependencies.timestamp();
  dependencies.saveProject(project);
  dependencies.active.get('frame-auto:'+project.id)?.abort();
  dependencies.active.get('frame-direct:'+project.id)?.abort();
}
