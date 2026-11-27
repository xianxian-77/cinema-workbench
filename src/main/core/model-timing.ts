import type {ModelTimingEvent,ModelTimingObserver,ModelTimingPhase} from '../../shared/model-metrics';

export function reportModelTiming(observer:ModelTimingObserver|undefined,event:ModelTimingEvent):void {
  try {observer?.(event);} catch {}
}

export async function timeModelPhase<T>(phase:ModelTimingPhase,observer:ModelTimingObserver|undefined,work:()=>Promise<T>):Promise<T> {
  const started=Date.now();
  reportModelTiming(observer,{phase,state:'started',at:new Date(started).toISOString()});
  let state:'completed'|'failed'='failed';
  try {const result=await work();state='completed';return result;}
  finally {reportModelTiming(observer,{phase,state,at:new Date().toISOString(),durationMs:Math.max(0,Date.now()-started)});}
}
