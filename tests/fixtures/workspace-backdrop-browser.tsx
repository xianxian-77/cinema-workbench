import './workspace-return-browser';
import type {FrameState} from '../../src/shared/frame-types';
import type {ProductionProject} from '../../src/shared/production-types';

// The artwork test only unlocks the navigation rail. No production data or job is written.
const original=window.studio.call.bind(window.studio);
window.studio.call=(async(method:string,request:unknown)=>{
  const response=await (original as (method:string,request:unknown)=>Promise<unknown>)(method,request);
  if(new URLSearchParams(location.search).has('backdropLongShots')&&method==='production.call'&&['workbench.state','workbench.project'].includes(String((request as {action?:string})?.action))){
    const project=(response as {selectedProject?:ProductionProject}).selectedProject;
    if(project?.shots.length){
      const source=Array.from({length:28},(_,index)=>`雨夜的候车室里，第 ${index+1} 次铃声传来。林音将伞靠在长椅边，把信封放在膝上，抬眼看向积着雨水的玻璃窗。窗外的灯光缓慢掠过，她保持沉默，听着站台尽头细微的脚步声。`).join('\n\n')+'\n原文末尾：她终于看清信上的地址。';
      const action=Array.from({length:28},(_,index)=>`动作 ${index+1}：镜头从长椅侧面缓慢推进，经过信封边缘时轻轻调整焦点。林音的手指收紧又放松，眼睛追随玻璃上的水痕，肩膀随着呼吸起伏。保留右侧空位与门口的暖光，让空间关系始终清晰。`).join('\n\n')+'\n动作末尾：镜头停在信封与人物手指之间。';
      project.script=source;Object.assign(project.shots[0],{scriptSegment:source,action,prompt:action});
      const candidate=project.frame?.breakdownCandidates?.find(item=>item.id===project.frame?.selectedBreakdownId);
      if(candidate)candidate.sourceText=source;
    }
  }
  if(new URLSearchParams(location.search).has('backdropAllStages')&&method==='production.call'&&(request as {action?:string})?.action==='frame.state'){
    const state=response as FrameState;
    return {...state,confirmed:{script:true,shots:true,assets:true,prompts:true,video:true,edit:true},signatures:{script:'mock-script',shots:'mock-shots',assets:'mock-assets',prompts:'mock-prompts',video:'mock-video',edit:'mock-edit'}};
  }
  return response;
}) as typeof window.studio.call;
