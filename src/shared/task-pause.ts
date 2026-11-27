import type {ProductionTask,TaskPauseSource} from './production-types';

type PausableTask=Pick<ProductionTask,'queuePaused'|'pauseSources'>;

export function taskPauseSources(task:PausableTask):TaskPauseSource[]{
  return task.pauseSources===undefined?(task.queuePaused?['user']:[]):[...new Set(task.pauseSources)];
}

export function addTaskPause(task:PausableTask,source:TaskPauseSource):boolean{
  const sources=taskPauseSources(task);
  const changed=!sources.includes(source);
  task.pauseSources=[...new Set([...sources,source])];
  task.queuePaused=task.pauseSources.length>0;
  return changed;
}

export function removeTaskPauses(task:PausableTask,sources:TaskPauseSource[]):boolean{
  const before=taskPauseSources(task);
  task.pauseSources=before.filter(source=>!sources.includes(source));
  task.queuePaused=task.pauseSources.length>0;
  return before.length!==task.pauseSources.length;
}

export function copyTaskPauses(target:PausableTask,current:PausableTask):void{
  target.queuePaused=current.queuePaused;
  target.pauseSources=current.pauseSources?.slice();
}
