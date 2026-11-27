import type {ProductionProject,ProductionTask} from './production-types';
import type {FrameState,FrameVideoProgram,FrameVideoSegment} from './frame-types';

export function frameSelectedProgram(project:Pick<ProductionProject,'frame'>):FrameVideoProgram|undefined{
  return project.frame?.programs.find(program=>program.id===project.frame?.selectedProgramId);
}

export function frameVideoTaskInProgram(task:Pick<ProductionTask,'frame'>,programId:string):boolean{
  return !task.frame?.programId||task.frame.programId===programId;
}

export function framePreviousSegment(program:FrameVideoProgram,segment:FrameVideoSegment):FrameVideoSegment|undefined{
  const index=program.segments.findIndex(item=>item.id===segment.id);
  return segment.continuityMode==='independent'||index<=0?undefined:program.segments[index-1];
}

export function framePreviousVideoReady(state:Pick<FrameState,'program'>,segment:FrameVideoSegment,tasks:ProductionTask[],aspectRatio?:ProductionProject['aspectRatio']):boolean{
  const previous=state.program?framePreviousSegment(state.program,segment):undefined;
  if(!previous)return true;
  const taskId=previous.adoptedTaskId||previous.continuityTaskId;
  return tasks.some(task=>task.id===taskId&&task.kind==='video'&&task.targetId===previous.id&&task.status==='completed'&&!!task.filePath
    &&(!aspectRatio||!task.sourceAspectRatio||task.sourceAspectRatio===aspectRatio));
}
