import type {ModelTimingEvent} from '../../../shared/model-metrics';

type Phase = ModelTimingEvent['phase'] | 'operation' | 'rules' | 'references' | 'evidence' | 'model' | 'validation' | 'save' | 'prefetch' | 'finalize';
interface Span {phase:Phase;segmentIndex:number;startedAt:string;endedAt?:string;state:'running'|'completed'|'failed'|'interrupted';durationMs?:number;monotonicDurationMs?:number;}
export interface PromptTiming {runs:number;active:Span[];recent:Span[];}

export function interruptPromptTiming(timing:PromptTiming|undefined,at:string):void {
  if(!timing)return;
  for(const span of timing.active)timing.recent.push({...span,state:'interrupted',endedAt:at,durationMs:Math.max(0,Date.parse(at)-Date.parse(span.startedAt))});
  timing.active=[];timing.recent=timing.recent.slice(-128);
}

export function createPromptTiming(prior:PromptTiming|undefined,persist:(timing:PromptTiming)=>void) {
  const timing:PromptTiming=prior||{runs:0,active:[],recent:[]};
  interruptPromptTiming(timing,new Date().toISOString());timing.runs++;
  const monotonic=new WeakMap<Span,number>();
  const save=()=>{try{persist(timing);}catch{}};
  const start=(phase:Phase,segmentIndex:number,at=new Date().toISOString())=>{
    const span:Span={phase,segmentIndex,startedAt:at,state:'running'};
    monotonic.set(span,performance.now());timing.active.push(span);save();return span;
  };
  const finish=(span:Span,state:'completed'|'failed',at=new Date().toISOString())=>{
    timing.active=timing.active.filter(active=>active!==span);
    Object.assign(span,{state,endedAt:at,durationMs:Math.max(0,Date.parse(at)-Date.parse(span.startedAt)),monotonicDurationMs:Math.max(0,performance.now()-(monotonic.get(span)??performance.now()))});
    timing.recent.push(span);timing.recent=timing.recent.slice(-128);save();
  };
  return {
    timing,
    close():void {interruptPromptTiming(timing,new Date().toISOString());save();},
    async measure<T>(phase:Phase,segmentIndex:number,work:()=>Promise<T>):Promise<T>{
      const span=start(phase,segmentIndex);let state:'completed'|'failed'='failed';
      try{const value=await work();state='completed';return value;}finally{finish(span,state);}
    },
    observe(segmentIndex:number):(event:ModelTimingEvent)=>void {
      const spans=new Map<Phase,Span>();
      return event=>{
        if(event.state==='started')spans.set(event.phase,start(event.phase,segmentIndex,event.at));
        else {const span=spans.get(event.phase);if(span){spans.delete(event.phase);finish(span,event.state,event.at);}}
      };
    },
  };
}
