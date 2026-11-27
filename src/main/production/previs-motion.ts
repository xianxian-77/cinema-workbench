import type {PrevisCameraShot,PrevisMotionBeat,PrevisMotionEvidence,PrevisScene} from '../../shared/previs-render-types';

export type ProxyMotionSample={shotId:string;startFrame:number;endFrame:number;changedFrames:number[];
  targets?:Array<{objectId:string;changedFrames:number[]}>};
export type MotionFinding={shotId:string;beat:PrevisMotionBeat;firstFrame:number;lastFrame:number;
  cause:'stationary-proxy'|'stationary-camera'|'unchanged-picture';objectId?:string;allowHold?:boolean};
export class PrevisMotionFailure extends Error {
  constructor(readonly findings:MotionFinding[],readonly imagePaths:string[]){
    super('白模动作停滞：'+findings.map(f=>f.shotId+(f.objectId?' / '+f.objectId:'')+' 第 '+f.firstFrame+'–'+f.lastFrame+' 帧').join('、'));
  }
}

export function checkPrevisBeatRanges(shot:PrevisCameraShot,ids:ReadonlySet<string>) {
  let first=shot.startFrame;
  for(const beat of shot.motionBeats||[]){
    if(beat.startFrame!==first||beat.endFrame<first||beat.endFrame>shot.endFrame)
      throw new Error(`白模镜头 ${shot.id} 的动作节拍须连续覆盖镜内各帧`);
    if(beat.mode==='action'?(!beat.objectIds.length||beat.objectIds.some(id=>!ids.has(id))):beat.objectIds.length>0)
      throw new Error(`白模镜头 ${shot.id} 的动作代理与节拍类型不匹配`);
    first=beat.endFrame+1;
  }
  if(first!==shot.endFrame+1)throw new Error(`白模镜头 ${shot.id} 的动作节拍未覆盖镜尾`);
}

export function checkMotionSources(scene:PrevisScene,cuts:readonly {id:string;action:string;cut_reason:string;camera:string}[],source?:string) {
  for(const shot of scene.shots){
    if(!shot.motionBeats?.length)throw new Error('新版白模镜头 '+shot.id+' 缺少动作节拍');
    const cut=cuts.find(c=>c.id===shot.id);
    const fullyHeld=shot.motionBeats.every(b=>b.mode==='hold')&&
      shot.motionBeats[0].startFrame===shot.startFrame&&shot.motionBeats.at(-1)!.endFrame===shot.endFrame;
    // A locked camera or a line from some other shot in the segment is insufficient
    // to hold this entire cut. A planned dramatic hold can cite its own action/edit.
    const evidence=cut&&fullyHeld?[cut.action,cut.cut_reason]:[cut?.action,cut?.cut_reason,source];
    for(const beat of shot.motionBeats){
      const quote=beat.reason.trim(),words=quote.match(/[\p{L}\p{N}]/gu);
      const anchored=words?.length&&evidence.some(text=>text?.includes(quote)&&(words.length>1||text?.trim()===quote));
      if(beat.mode==='hold'&&!anchored)
        throw new Error('白模镜头 '+shot.id+' 的静止拍须引用当前段原文或本镜剪辑依据');
    }
  }
}

/** Count visible RGB changes in a small neighbourhood so scattered noise cannot drive a beat. */
export function changedPicture(a:Buffer,b:Buffer):boolean {
  let count=0,total=0;
  const window=new Uint8Array(7);
  for(let i=0;i<a.length;i+=3){
    const difference=Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
    const slot=(i/3)%window.length,old=window[slot],delta=difference>=8?difference:0;
    if(old){count--;total-=old;}
    window[slot]=delta;
    if(delta){count++;total+=delta;}
    if(count>=3&&total>=48)return true;
  }
  return false;
}

export async function auditPrevisMotion(scene:PrevisScene,samples:ProxyMotionSample[],picture:(frame:number)=>Promise<Buffer>){
  const findings:MotionFinding[]=[];
  const beats:Array<{shotId:string;mode:string;startFrame:number;endFrame:number;longestStillFrames:number}>=[];
  const cuts:Array<{from:string;to:string;firstFrame:number;lastFrame:number;nearIdenticalFrames:number}>=[];
  const holds:PrevisMotionEvidence['holds']=[];
  const byBeat=new Map(samples.map(item=>[item.shotId+':'+item.startFrame,item]));
  // A sustained halt inside an action merits investigation; single still frames,
  // editorial holds and shots shorter than the observation window do not.
  const limit=Math.max(3,Math.ceil(.5*scene.fps));
  const parents=new Map(scene.objects.map(obj=>[obj.id,obj.parentId]));
  let lastShotEnd:Buffer|undefined,lastShotId='',lastTail=0;
  for(const shot of scene.shots){
    if(!shot.motionBeats){lastShotEnd=undefined;continue;}
    let shotAnchor:Buffer|undefined,tail=0,head=0,headEnded=false,lastPicture:Buffer|undefined;
    let activeAnchor:Buffer|undefined,activeFirst=0;
    const running=new Map<string,{first:number;beat:PrevisMotionBeat;objectId?:string}>();
    const flushTrack=(key:string,last:number)=>{
      const run=running.get(key);
      if(!run||last-run.first+1<limit||last<=run.beat.endFrame)return;
      const cause=run.beat.mode==='action'?'stationary-proxy':'stationary-camera';
      if(!findings.some(f=>f.shotId===shot.id&&f.cause===cause&&f.objectId===run.objectId&&f.firstFrame<=last&&f.lastFrame>=run.first)){
        findings.push({shotId:shot.id,beat:run.beat,firstFrame:run.first,lastFrame:last,cause,objectId:run.objectId});
      }
    };
    const flushActive=(last:number)=>{
      if(!activeAnchor||last-activeFirst+1<limit)return;
      const overlapping=shot.motionBeats!.filter(b=>b.startFrame<=last&&b.endFrame>=activeFirst);
      // A directly cut run belongs to the shot evidence, never bridge a legitimate hold.
      if(overlapping.length<2||overlapping.some(b=>b.mode==='hold'))return;
      const length=(b:PrevisMotionBeat)=>Math.min(last,b.endFrame)-Math.max(activeFirst,b.startFrame)+1;
      const beat=overlapping.reduce((best,b)=>length(b)>length(best)?b:best);
      if(!findings.some(f=>f.shotId===shot.id&&f.cause==='unchanged-picture'&&f.firstFrame<=last&&f.lastFrame>=activeFirst))
        findings.push({shotId:shot.id,beat,firstFrame:activeFirst,lastFrame:last,cause:'unchanged-picture'});
    };
    for(const beat of shot.motionBeats){
      if(beat.mode==='hold'){flushActive(beat.startFrame-1);activeAnchor=undefined;}
      const sample=byBeat.get(shot.id+':'+beat.startFrame);
      if(beat.mode!=='hold'&&(!sample||sample.endFrame!==beat.endFrame))
        throw new Error('白模缺少动作或摄影实测 '+shot.id+' '+beat.startFrame);
      const roots=beat.objectIds.filter(id=>{
        let parent=parents.get(id);
        while(parent){if(beat.objectIds.includes(parent))return false;parent=parents.get(parent);}
        return true;
      });
      let tracks:Array<{objectId?:string;changedFrames:number[]}>=[];
      if(beat.mode==='action'){
        const observed=sample!.targets;
        if(observed){if(observed.length!==roots.length||roots.some(id=>!observed.some(t=>t.objectId===id)))
          throw new Error('白模缺少独立动作代理实测 '+shot.id+' '+beat.startFrame);
          tracks=observed;
        }else if(roots.length===1)tracks=[{objectId:roots[0],changedFrames:sample!.changedFrames}];
        else throw new Error('白模缺少独立动作代理实测 '+shot.id+' '+beat.startFrame);
      }else if(beat.mode==='camera')tracks=[{changedFrames:sample!.changedFrames}];
      const currentKeys=tracks.map(t=>beat.mode+':'+(t.objectId||''));
      for(const key of running.keys()){
        if(!currentKeys.includes(key)){flushTrack(key,beat.startFrame-1);running.delete(key);}
      }
      let anchor:Buffer|undefined,pictureStart=beat.startFrame,longest=0;
      const longestByCause=new Map<string,MotionFinding>();
      const record=(cause:MotionFinding['cause'],first:number,last:number,objectId?:string)=>{
        const length=last-first+1;
        longest=Math.max(longest,length);
        if(length<limit)return;
        if(beat.mode==='hold'){
          holds.push({shotId:shot.id,firstFrame:first,lastFrame:last,seconds:length/scene.fps,reason:beat.reason});
          return;
        }
        const key=cause+(objectId||''),recorded=longestByCause.get(key);
        if(!recorded||length>recorded.lastFrame-recorded.firstFrame+1)
          longestByCause.set(key,{shotId:shot.id,beat,firstFrame:first,lastFrame:last,cause,objectId});
      };
      for(let frame=beat.startFrame;frame<=beat.endFrame;frame++){
        const pixels=await picture(frame);
        if(beat.mode!=='hold'&&(!activeAnchor||changedPicture(activeAnchor,pixels))){
          flushActive(frame-1);activeAnchor=pixels;activeFirst=frame;
        }
        if(!shotAnchor||changedPicture(shotAnchor,pixels)){
          if(shotAnchor)headEnded=true;
          shotAnchor=pixels;tail=0;
        }
        tail++;
        if(!headEnded)head++;
        if(!lastPicture&&lastShotEnd&&changedPicture(lastShotEnd,pixels))lastShotEnd=undefined;
        lastPicture=pixels;
        if(!anchor||changedPicture(anchor,pixels)){
          if(anchor)record('unchanged-picture',pictureStart,frame-1);
          anchor=pixels;pictureStart=frame;
        }
      }
      record('unchanged-picture',pictureStart,beat.endFrame);
      const still=longestByCause.get('unchanged-picture');
      const plateau:MotionFinding[]=[];
      for(const [index,track] of tracks.entries()){
        const key=currentKeys[index],cause=beat.mode==='camera'?'stationary-camera':'stationary-proxy';
        let start=beat.startFrame;
        if(!running.has(key))running.set(key,{first:start,beat,objectId:track.objectId});
        for(const frame of track.changedFrames){
          flushTrack(key,frame-1);running.set(key,{first:frame,beat,objectId:track.objectId});
          record(cause,start,frame-1,track.objectId);start=frame;
        }
        record(cause,start,beat.endFrame,track.objectId);
        const interval=longestByCause.get('stationary-proxy'+track.objectId);
        if(interval&&still&&interval.firstFrame===still.firstFrame&&interval.lastFrame===still.lastFrame&&
          interval.firstFrame>beat.startFrame&&interval.lastFrame<beat.endFrame&&
          interval.lastFrame-interval.firstFrame+1<=scene.fps&&
          track.changedFrames.includes(interval.firstFrame)&&track.changedFrames.includes(interval.lastFrame+1))plateau.push(interval);
      }
      // A whole-picture plateau can be classified as a brief hold only when every
      // performer has measured changes on both sides of the same interval.
      if(still&&plateau.length&&plateau.length===tracks.length){
        still.allowHold=true;for(const interval of plateau)interval.allowHold=true;
      }
      findings.push(...longestByCause.values());beats.push({shotId:shot.id,mode:beat.mode,startFrame:beat.startFrame,endFrame:beat.endFrame,longestStillFrames:longest});
    }
    flushActive(shot.endFrame);for(const key of running.keys())flushTrack(key,shot.endFrame);
    if(lastShotEnd&&lastTail+head>=limit)cuts.push({from:lastShotId,to:shot.id,
      firstFrame:shot.startFrame-lastTail,lastFrame:shot.startFrame+head-1,nearIdenticalFrames:lastTail+head});
    lastShotEnd=lastPicture;lastShotId=shot.id;lastTail=tail;
  }
  return {beats,findings,cuts,holds};
}

export function summarizePrevisMotion(audit:Awaited<ReturnType<typeof auditPrevisMotion>>,fps:number):PrevisMotionEvidence{
  // Prefer the longest intervals if many cuts or holds compete for compiler context.
  const longest=<T extends {seconds:number;firstFrame:number}>(items:T[])=>items.sort((a,b)=>b.seconds-a.seconds)
    .slice(0,12).sort((a,b)=>a.firstFrame-b.firstFrame);
  return {holds:longest([...audit.holds]),
    repeatedCuts:longest(audit.cuts.map(({from,to,firstFrame,lastFrame,nearIdenticalFrames})=>
      ({from,to,firstFrame,lastFrame,seconds:nearIdenticalFrames/fps})))};
}
