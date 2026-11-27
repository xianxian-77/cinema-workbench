import test from 'node:test';
import assert from 'node:assert/strict';
import type {PrevisMotionBeat,PrevisScene} from '../src/shared/previs-render-types';
import {auditPrevisMotion,changedPicture,checkMotionSources,summarizePrevisMotion} from '../src/main/production/previs-motion';
import {applyPrevisMotionRepair} from '../src/main/production/frame/previs-motion-repair';
import {validatePrevisScene} from '../src/main/production/previs-renderer';

const beat=(mode:PrevisMotionBeat['mode'],startFrame:number,endFrame:number):PrevisMotionBeat=>({
 mode,startFrame,endFrame,objectIds:mode==='action'?['performer']:[],reason:mode==='hold'?'静待门外的回音':'循声转身',
});
const img=(n:number)=>Buffer.alloc(36,n);
function scene(beats:PrevisMotionBeat[]):PrevisScene{
 const camera={position:[0,-4,1] as [number,number,number],target:[0,0,1] as [number,number,number],roll:0};
 return {version:'1.0',fps:12,frameCount:24,width:100,height:80,unitScale:1,notes:[],objects:[{
   id:'performer',name:'人物',role:'actor',primitive:'cube',dimensions:[.5,.4,1],color:[.3,.3,.3],parentId:null,keys:[
   {frame:1,position:[0,0,.5],rotation:[0,0,0],scale:[1,1,1]},
   {frame:24,position:[.5,0,.5],rotation:[0,0,0],scale:[1,1,1]}]}],
 shots:[{id:'door',startFrame:1,endFrame:24,lens:30,description:'循声转身',keys:[{...camera,frame:1},{...camera,frame:24}],motionBeats:beats}]};
}
const sample=(b:PrevisMotionBeat,changedFrames:number[])=>({shotId:'door',startFrame:b.startFrame,endFrame:b.endFrame,changedFrames});

test('action coverage is consecutive, checks target IDs and requires motivated holds; archives may omit beats',()=>{
 const b=beat('hold',1,24),s=scene([b]);
 validatePrevisScene(s);checkMotionSources(s,[],'静待门外的回音，风渐息。');
 assert.throws(()=>checkMotionSources(s,[]),/静止拍/);
 const cut={id:'door',action:'看见脚印，冲向远处',cut_reason:'追踪脚印',camera:'静待门外的回音'};
 assert.throws(()=>checkMotionSources(s,[cut],'上一镜静待门外的回音，本镜冲向远处。'),/静止拍/);
 checkMotionSources(s,[{...cut,cut_reason:'静待门外的回音'}],undefined);
 assert.throws(()=>validatePrevisScene(scene([beat('action',2,24)])),/连续/);
 assert.throws(()=>validatePrevisScene(scene([{...beat('action',1,24),objectIds:['missing']}])),/代理/);
 delete s.shots[0].motionBeats;validatePrevisScene(s);assert.throws(()=>checkMotionSources(s,[]),/节拍/);
});

test('a pan or picture noise cannot stand in for subject performance, held shots may be static',async()=>{
 const b=beat('action',1,12),s=scene([b,beat('hold',13,24)]);
 const audit=await auditPrevisMotion(s,[sample(b,[])],async f=>img(f<13?f*15:190));
 assert.deepEqual(audit.findings.map(f=>[f.cause,f.firstFrame,f.lastFrame]),[['stationary-proxy',1,12]]);
 assert.equal(audit.beats[1].longestStillFrames,12);
 const noisy=img(80);noisy[10]=250;assert.equal(changedPicture(img(80),noisy),false);
 assert.equal(changedPicture(img(80),img(84)),false);
});

test('freeze while the rig is moving still fails; short adjacent beats cannot reset a sustained still picture',async()=>{
 const b=beat('action',1,24),scene1=scene([b]);
 const audit=await auditPrevisMotion(scene1,[sample(b,[4,8,12,16,20,24])],async()=>img(0));
 assert.deepEqual(audit.findings.map(f=>f.cause),['unchanged-picture']);
 const short=[beat('action',1,4),beat('camera',5,8),beat('hold',9,24)];
 const cross=await auditPrevisMotion(scene(short),[sample(short[0],[2,3]),sample(short[1],[6,7])],async()=>img(0));
 assert.deepEqual(cross.findings.map(f=>[f.firstFrame,f.lastFrame]),[[1,8]]);
 const chopped=[beat('action',1,4),beat('action',5,8),beat('hold',9,24)];
 const pan=await auditPrevisMotion(scene(chopped),chopped.slice(0,2).map(b=>sample(b,[])),async f=>img(f*10));
 assert.deepEqual(pan.findings.map(f=>[f.cause,f.firstFrame,f.lastFrame]),[['stationary-proxy',1,8]]);
});

test('camera reveal and two explicit holds across a visually identical cut are recorded separately',async()=>{
 const s=scene([beat('camera',1,8),beat('hold',9,16)]);
 s.shots[0].endFrame=16;
 s.shots.push({...s.shots[0],id:'return',startFrame:17,endFrame:24,motionBeats:[beat('hold',17,24)]});
 const audit=await auditPrevisMotion(s,[sample(s.shots[0].motionBeats![0],[2,4,6,8])],async f=>img(Math.min(8,f)*20));
 assert.deepEqual(audit.findings,[]);assert.deepEqual(audit.cuts,[{from:'door',to:'return',firstFrame:8,lastFrame:24,nearIdenticalFrames:17}]);
 const evidence=summarizePrevisMotion(audit,s.fps);assert.deepEqual(evidence.holds.map(h=>[h.firstFrame,h.lastFrame]),[[9,16],[17,24]]);assert.equal(evidence.repeatedCuts[0].seconds,17/12);
});

test('local correction locks adjacent poses, other actors, cut times and camera-only revision scope',()=>{
 const b=beat('action',5,15),s=scene([beat('hold',1,4),b,beat('hold',16,24)]);
 const finding={shotId:'door',beat:b,firstFrame:5,lastFrame:15,cause:'stationary-proxy' as const};
 const key={...s.objects[0].keys[0],frame:10,position:[.35,0,.5]},edit={shotId:'door',startFrame:5,objectId:'performer',keys:[key]},patch={edits:[edit],cameras:[]};
 const out=applyPrevisMotionRepair(s,[finding],patch);assert.deepEqual(out.shots,s.shots);
 assert.deepEqual(out.objects[0].keys.map(k=>k.frame),[1,5,10,15,24]);
 assert.equal(out.objects[0].keys[1].position[0],(.5*4)/23);assert.equal(out.objects[0].keys[3].position[0],(.5*14)/23);
 assert.throws(()=>applyPrevisMotionRepair(s,[finding],patch,'door'),/摄影/);
 assert.throws(()=>applyPrevisMotionRepair(s,[finding],{edits:[],cameras:[]}),/遗漏/);
 assert.throws(()=>applyPrevisMotionRepair(s,[finding],{edits:[{...edit,keys:[{...key,frame:18}]}],cameras:[]}),/节拍内/);
});

test('bad beat ranges or invented pause receive one localized correction preserving the frozen camera and poses',async()=>{
 const {validatePlannedMotion}=await import('../src/main/production/frame/previs-motion-repair');
 const s=scene([beat('hold',1,12),{...beat('hold',13,24),reason:'随意停住'}]);
 let calls=0;
 const cuts=[{id:'door',action:'听见门后的轻响，静待门外的回音',cut_reason:'',camera:''}];
 const spec={duration:2,fps:12,width:100,height:80};
 const result=await validatePlannedMotion(s,spec,cuts,undefined,async()=>{
  calls++;return JSON.stringify({shots:[{id:'door',motionBeats:[beat('action',1,12),beat('hold',13,24)]}]});
 });
 assert.equal(calls,1);assert.deepEqual(result.objects,s.objects);assert.deepEqual(result.shots[0].keys,s.shots[0].keys);
 await assert.rejects(validatePlannedMotion(s,spec,cuts,undefined,async()=>JSON.stringify({shots:[{id:'door',motionBeats:s.shots[0].motionBeats}]})),/静止拍/);
});

test('a stable intermediate state may be declared only with measured transitions at both sides and a matching source',async()=>{
 const b=beat('action',1,24),s=scene([b]);
 const level=(f:number)=>f<=6?10*f:f<=14?60:60-(f-14)*5;
 const report=await auditPrevisMotion(s,[sample(b,[2,3,4,5,6,15,16,17,18,19,20,21,22,23,24])],async f=>img(f>14?60+10*(f-14):level(f)));
 assert.equal(report.findings.length,2);assert.ok(report.findings.every(f=>f.allowHold&&f.firstFrame===6&&f.lastFrame===14));
 const patch={edits:[],cameras:[],holds:[{shotId:'door',firstFrame:6,lastFrame:14,reason:'灯由暗转亮，停留片刻后重新暗下'}]};
 const out=applyPrevisMotionRepair(s,report.findings,patch,undefined,[],patch.holds[0].reason);
 assert.deepEqual(out.objects,s.objects);assert.deepEqual(out.shots[0].motionBeats?.map(b=>[b.mode,b.startFrame,b.endFrame]),[['action',1,5],['hold',6,14],['action',15,24]]);
 assert.throws(()=>applyPrevisMotionRepair(s,report.findings,patch,undefined,[],'别段内容'),/静止拍/);
 for(const reason of ['。',' ','有'])assert.throws(()=>checkMotionSources(scene([{...beat('hold',1,24),reason}]),[],'这里有文字。'),/静止拍/);
 const tail=await auditPrevisMotion(s,[sample(b,[2,3,4,5,6])],async f=>img(Math.min(f,6)*10));
 assert.ok(tail.findings.every(f=>!f.allowHold));
});

test('a dead named track cannot be repaired by submitting a different stationary camera; a colour change can stand on its own',()=>{
 const b=beat('action',1,24),s=scene([b]);s.objects[0].keys=s.objects[0].keys.slice(0,1);
 const finding={shotId:'door',beat:b,firstFrame:5,lastFrame:18,cause:'stationary-proxy' as const};
 const keys=s.shots[0].keys.map(k=>({...k,roll:1}));
 assert.throws(()=>applyPrevisMotionRepair(s,[finding],{edits:[],cameras:[{shotId:'door',keys}]}),/只调相机/);
 const out=applyPrevisMotionRepair(s,[finding],{edits:[{shotId:'door',startFrame:1,objectId:'performer',keys:[],
   colorKeys:[{frame:12,color:[1,.8,.1]}]}],cameras:[]});
 assert.deepEqual(s.objects[0].keys,out.objects[0].keys);
 assert.deepEqual(out.objects[0].colorKeys?.map(k=>k.frame),[1,12,24]);
});

test('two declared performers in a changing image are checked independently, with a specific repair target',async()=>{
 const b={...beat('action',1,24),objectIds:['performer','partner','partnerHand']};
 const s=scene([b]);s.objects.push({...s.objects[0],id:'partner'},{...s.objects[0],id:'partnerHand',parentId:'partner'});
 const steps=[3,6,9,12,15,18,21,24];
 const audit=await auditPrevisMotion(s,[{...sample(b,steps),targets:[
   {objectId:'performer',changedFrames:steps},{objectId:'partner',changedFrames:[]}]}],async f=>img(f*10));
 assert.deepEqual(audit.findings.map(f=>[f.cause,f.objectId,f.firstFrame,f.lastFrame]),[['stationary-proxy','partner',1,24]]);
 const edit={shotId:'door',startFrame:1,objectId:'performer',keys:[{...s.objects[0].keys[0],frame:12,position:[1,0,.5]}]};
 assert.throws(()=>applyPrevisMotionRepair(s,audit.findings,{edits:[edit],cameras:[]}),/无关代理/);
 const repaired=applyPrevisMotionRepair(s,audit.findings,{edits:[{...edit,objectId:'partnerHand'}],cameras:[]});
 assert.deepEqual(repaired.objects.slice(0,2),s.objects.slice(0,2));assert.notDeepEqual(repaired.objects[2],s.objects[2]);
});
