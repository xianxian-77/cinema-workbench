import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import type {FrameState} from '../../../shared/frame-types';
import type {FrameStoryUpdateTask,FrameStoryUpdateList} from '../../../shared/frame-story-update';
import type {ProductionAction} from '../../../shared/production-commands';
import type {ProductionShot} from '../../../shared/production-types';
import {useCachedResource} from '../../app/task-cache';
import {frameResource,storyResource} from '../read-resources';
import {call,useProductionData,useProductionEditing} from '../shared';

export interface FrameStoryUpdateController {
  shouldUpdate:boolean;
  busy:boolean;
  hasTask:boolean;
  primaryLabel:string;
  open():void;
}
function shotSource(shots:ProductionShot[]){
  return shots.map(shot=>[shot.id,shot.order,shot.scriptSegment,shot.title,shot.duration,shot.assetIds,shot.dialogue,shot.action,shot.scene,shot.cameraMovement,shot.continuity,shot.locationReferenceNotes||'',shot.propReferenceNotes||'',shot.prompt||'',shot.timeOfDay||'',shot.shotSize,shot.cameraAngle,shot.sound,shot.narrativeStage,shot.sourceBreakdownShotId]);
}
export function useStoryUpdate(state:FrameState|undefined,active:boolean,run:(action:ProductionAction,payload?:Record<string,unknown>)=>Promise<unknown>) {
  const {project}=useProductionData(),{hasUnsaved}=useProductionEditing();
  const resource=useMemo(()=>storyResource(project.id),[project.id]);
  const stories=useCachedResource(resource,active);
  const [page,setPage]=useState<FrameStoryUpdateList>(),[offset,setOffset]=useState(0),[task,setTask]=useState<FrameStoryUpdateTask>();
  const [taskId,setTaskId]=useState(''),[opened,setOpened]=useState(false),[pending,setPending]=useState(false),[error,setError]=useState('');
  const [modelBudget,setModelBudget]=useState(''),[mediaBudget,setMediaBudget]=useState('');
  const currentProject=useRef(project.id),projectEpoch=useRef(0);
  if(currentProject.current!==project.id){currentProject.current=project.id;projectEpoch.current++;}
  const listGeneration=useRef(0),inFlight=useRef(false),taskGeneration=useRef(0);
  const selectedTaskId=useRef(taskId);selectedTaskId.current=taskId;
  const taskRef=useRef(task);taskRef.current=task;
  const currentStory=stories.value?.stories.find(story=>story.id===stories.value?.selectedStoryId);
  const source=state?.program?.storySnapshot;
  const changed=!!state?.program&&(
    !!currentStory&&(source?source.fingerprint!==currentStory.fingerprint:state.program.scriptText!==currentStory.scriptText)||
    !!source&&(source.creative.styleGoal!==project.styleGoal||JSON.stringify(shotSource(source.shots))!==JSON.stringify(shotSource(project.shots)))
  );
  const refresh=useCallback(async()=>{
    const projectId=project.id,generation=++listGeneration.current,epoch=projectEpoch.current;
    try{
      const result=await call('frame.storyUpdate.list',{projectId,offset});
      if(currentProject.current===projectId&&projectEpoch.current===epoch&&listGeneration.current===generation){setPage(result);setError('');}
      return result;
    }catch(reason){if(currentProject.current===projectId&&projectEpoch.current===epoch&&listGeneration.current===generation)setError(reason instanceof Error?reason.message:String(reason));}
  },[project.id,offset]);
  useEffect(()=>{listGeneration.current++;taskGeneration.current++;inFlight.current=false;setPending(false);setTask(undefined);setTaskId('');setOpened(false);setPage(undefined);setOffset(0);setError('');setModelBudget('');setMediaBudget('');},[project.id]);
  useEffect(()=>{if(active){resource.invalidate();void refresh();}},[active,project.updatedAt,resource,refresh]);
  useEffect(()=>{
    if(!page||page.offset!==offset||page.items.some(item=>item.id===selectedTaskId.current))return;
    const item=page.items.find(item=>item.storyId===currentStory?.id)||page.items[0];
    taskGeneration.current++;setTask(undefined);setTaskId(item?.id||'');
  },[page,offset]);
  useEffect(()=>{
    if(!active||!taskId)return;
    let stopped=false;const generation=++taskGeneration.current,epoch=projectEpoch.current;
    const read=async()=>{try{const value=await call('frame.storyUpdate.read',{projectId:project.id,taskId});if(!stopped&&currentProject.current===project.id&&projectEpoch.current===epoch&&generation===taskGeneration.current){if(value.status==='completed'&&taskRef.current?.status!=='completed')frameResource(project.id).invalidate();setTask(value);setError('');}}catch(reason){if(!stopped&&currentProject.current===project.id&&projectEpoch.current===epoch&&generation===taskGeneration.current)setError(reason instanceof Error?reason.message:String(reason));}};
    void read();const timer=window.setInterval(()=>{if(document.visibilityState!=='hidden'&&['running','pending'].includes(taskRef.current?.status||''))void read();},1500);
    return()=>{stopped=true;window.clearInterval(timer);};
  },[active,project.id,taskId]);
  useEffect(()=>{
    if(!task)return;
    setModelBudget(previous=>previous||String(task.budget.maxModelCalls));setMediaBudget(previous=>previous||String(task.budget.maxMediaSubmissions));
  },[task?.id]);
  const mutate=async(action:ProductionAction,payload:Record<string,unknown>)=>{
    if(inFlight.current)return;
    if(hasUnsaved()){setError('请先保存当前修改，再更新对应方案。');setOpened(true);return;}
    inFlight.current=true;setPending(true);setError('');const projectId=project.id,generation=taskGeneration.current,epoch=projectEpoch.current;
    try{
      const result=await run(action,payload);
      if(result&&currentProject.current===projectId&&epoch===projectEpoch.current&&generation===taskGeneration.current){const next=result as FrameStoryUpdateTask;setTask(next);setTaskId(next.id);setOpened(true);if(action==='frame.storyUpdate.start'&&offset!==0){listGeneration.current++;setPage(undefined);setOffset(0);}else void refresh();}
      return result as FrameStoryUpdateTask|undefined;
    }catch(reason){if(currentProject.current===projectId&&epoch===projectEpoch.current&&generation===taskGeneration.current)setError(reason instanceof Error?reason.message:String(reason));}
    finally{if(currentProject.current===projectId&&epoch===projectEpoch.current){inFlight.current=false;setPending(false);}}
  };
  const continueTask=(allowIncomplete=false)=>task&&mutate('frame.storyUpdate.resume',{taskId:task.id,expectedRevision:task.revision,...(allowIncomplete?{allowIncomplete:true}:{})});
  const start=()=>{
    setOpened(true);
    if(stories.value?.currentStatus!=='complete'||!currentStory){setError('请先生成并采用当前正文对应的分场，再更新方案。');return;}
    if(!modelBudget.trim()&&!mediaBudget.trim()){setError('');return;}
    const maxModelCalls=Number(modelBudget),maxMediaSubmissions=Number(mediaBudget);
    if(!modelBudget.trim()||!mediaBudget.trim()||!Number.isSafeInteger(maxModelCalls)||maxModelCalls<1||!Number.isSafeInteger(maxMediaSubmissions)||maxMediaSubmissions<0){setError('请在更新设置中填写文字调用上限和补图提交上限；不补图可填 0。');return;}
    void mutate('frame.storyUpdate.start',{storyId:currentStory.id,requestId:crypto.randomUUID(),expectedProgramId:state?.program?.id,manualRequirements:state?.program?.manualRequirements||[],budget:{maxModelCalls,maxMediaSubmissions}});
  };
  const taskForCurrentSource=!!task&&stories.value?.currentStatus==='complete'&&task.source.id===currentStory?.id&&task.expectedProgramId===state?.program?.id;
  const activeTask=taskForCurrentSource&&task?.status!=='completed';
  const awaitingAdoption=taskForCurrentSource&&task?.status==='completed'&&!!task.candidateProgramId;
  const controller:FrameStoryUpdateController={shouldUpdate:changed||activeTask||awaitingAdoption,busy:pending,hasTask:!!task,primaryLabel:activeTask?'查看方案更新':awaitingAdoption?'查看待采用方案':'按新剧本更新方案',open(){setOpened(true);if(!activeTask&&!awaitingAdoption)start();}};
  return {...controller,project,stories:stories.value,loading:stories.loading,task,page,offset,opened,setOpened,error:error||stories.error,pending,modelBudget,setModelBudget,mediaBudget,setMediaBudget,start,continueTask,mutate,refresh:async()=>{const generation=taskGeneration.current,epoch=projectEpoch.current;await Promise.all([resource.refresh(),refresh()]);if(taskId){const result=await call('frame.storyUpdate.read',{projectId:project.id,taskId});if(generation===taskGeneration.current&&epoch===projectEpoch.current&&currentProject.current===project.id)setTask(result);}},selectTask:(id:string)=>{taskGeneration.current++;setTask(undefined);setTaskId(id);},setOffset:(next:number)=>{listGeneration.current++;setOffset(next);},
    pause:()=>task&&mutate('frame.storyUpdate.pause',{taskId:task.id,expectedRevision:task.revision}),
  };
}
export type StoryUpdateView=ReturnType<typeof useStoryUpdate>;
