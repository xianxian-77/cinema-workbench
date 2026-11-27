import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import type {PrevisScene} from '../src/shared/previs-render-types';
import {validatePrevisScene,validatePrevisShotTiming,runPrevisProcess,findBlender,renderPrevis} from '../src/main/production/previs-renderer';

function fixture():PrevisScene{return {version:'1.0',fps:24,frameCount:48,width:320,height:180,unitScale:1,
 objects:[{id:'platform',name:'平台',role:'environment',primitive:'cube',dimensions:[5,4,.2],color:[.6,.6,.6],parentId:null,keys:[{frame:1,position:[0,0,-.1],rotation:[0,0,0],scale:[1,1,1]}]},
 {id:'actor',name:'角色',role:'actor',primitive:'sphere',dimensions:[.5,.5,.8],color:[.8,.2,.1],parentId:null,keys:[{frame:1,position:[-1,0,.4],rotation:[0,0,0],scale:[1,1,1]},{frame:48,position:[1,0,.4],rotation:[0,0,10],scale:[1,1,1]}]}],
 shots:[{id:'shot1',startFrame:1,endFrame:48,lens:35,description:'侧前方跟随角色向右移动，平台保持连续',keys:[{frame:1,position:[4,-6,3],target:[0,0,.4],roll:0},{frame:48,position:[3,-5,2.5],target:[1,0,.4],roll:0}]}],notes:[]};}
async function directory(t:{after:(f:()=>Promise<void>)=>void}){const root=await fs.mkdtemp(path.join(os.tmpdir(),'previs-render-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}

test('declarative scene preserves stable roles, unit scale and exact shot budget',()=>{
 const f=fixture(),actual=validatePrevisScene(JSON.stringify(f),{duration:2,fps:24,width:320,height:180});assert.deepEqual(actual,f);actual.objects[0].color[0]=0;assert.equal(f.objects[0].color[0],.6);
 assert.throws(()=>validatePrevisScene(f,{duration:3}),/预算/);assert.throws(()=>validatePrevisScene(f,{duration:2,width:180}),/设置/);
});
test('scene rejects executable/unknown fields, non-finite and excessive payloads',()=>{
 assert.throws(()=>validatePrevisScene({...fixture(),python:'__import__("os")'}),/结构/);
 const f=fixture();f.objects[0].keys[0].position[0]=NaN;assert.throws(()=>validatePrevisScene(f),/结构/);
 f.objects[0].keys[0].position[0]=0;f.objects[0].dimensions[0]=-1;assert.throws(()=>validatePrevisScene(f),/结构/);
 assert.throws(()=>validatePrevisScene({...fixture(),width:1920,height:1920}),/分辨率/);
 assert.throws(()=>validatePrevisScene({...fixture(),width:321}),/偶数/);
});
test('object hierarchy cannot escape IDs, cycle or teleport through unordered keys',()=>{
 const f=fixture();f.objects[0].parentId='missing';assert.throws(()=>validatePrevisScene(f),/父对象/);
 f.objects[0].parentId='actor';f.objects[1].parentId='platform';assert.throws(()=>validatePrevisScene(f),/循环/);
 f.objects[0].parentId=null;f.objects[1].parentId=null;f.objects[1].id='platform';assert.throws(()=>validatePrevisScene(f),/ID 重复/);
 f.objects[1].id='actor';f.objects[1].keys.reverse();assert.throws(()=>validatePrevisScene(f),/第 1 帧/);
 f.objects[1].keys.reverse();f.objects[1].keys[1].frame=49;assert.throws(()=>validatePrevisScene(f),/超出/);
});
test('camera segments must cover every frame exactly and have start/end poses',()=>{
 const f=fixture();f.shots[0].startFrame=2;assert.throws(()=>validatePrevisScene(f),/区间/);
 f.shots[0].startFrame=1;f.shots[0].keys[1].frame=47;assert.throws(()=>validatePrevisScene(f),/首尾/);
 f.shots[0].keys[1].frame=48;f.shots[0].keys[0].target=[...f.shots[0].keys[0].position];assert.throws(()=>validatePrevisScene(f),/重合/);
 f.shots[0].keys[0].target=[0,0,0];f.shots[0].endFrame=47;f.shots[0].keys[1].frame=47;assert.throws(()=>validatePrevisScene(f),/覆盖/);
});
test('action QA markers stay in their shot and chronological order while old scenes remain valid',()=>{
 const scene=fixture(),shot=scene.shots[0];
 shot.qaFrames={start:5,contact:22,end:34};
 assert.deepEqual(validatePrevisScene(scene).shots[0].qaFrames,shot.qaFrames);
 shot.qaFrames={start:22,contact:22,end:22};
 assert.deepEqual(validatePrevisScene(scene).shots[0].qaFrames,shot.qaFrames);
 for(const invalid of [{start:11,contact:10,end:21},{start:2,contact:20,end:19},{start:3,contact:8,end:49}]){
   shot.qaFrames=invalid;assert.throws(()=>validatePrevisScene(scene),/shot1.*qaFrames/);
 }
 shot.qaFrames={start:3,contact:8.5,end:12};assert.throws(()=>validatePrevisScene(scene),/qaFrames/);
 shot.qaFrames=null;assert.equal(validatePrevisScene(scene).shots[0].qaFrames,null);
 delete shot.qaFrames;assert.deepEqual(validatePrevisScene(scene),scene);
});
test('camera cuts follow the cumulative rounded plan and exact shot order',()=>{
 const scene=fixture();
 const cuts=[15,29,48],durations=[.625,.6,.775];
 const plan=durations.map((duration_sec,i)=>({id:'shot'+(i+1),duration_sec}));
 scene.shots=cuts.map((endFrame,index)=>{
  const startFrame=index?cuts[index-1]+1:1,camera=scene.shots[0];
  return {...camera,id:plan[index].id,startFrame,endFrame,keys:[{...camera.keys[0],frame:startFrame},{...camera.keys[1],frame:endFrame}]};
 });
 validatePrevisShotTiming(plan,validatePrevisScene(scene));
 assert.throws(()=>validatePrevisShotTiming(plan.slice(1),scene),/镜头数量/);
 assert.throws(()=>validatePrevisShotTiming([plan[1],plan[0],plan[2]],scene),/ID 或顺序/);
 assert.throws(()=>validatePrevisShotTiming([{...plan[0],duration_sec:.65},...plan.slice(1)],scene),/1–16 帧/);
 assert.throws(()=>validatePrevisShotTiming([...plan.slice(0,2),{...plan[2],duration_sec:.5}],scene),/计划切点/);
 // The two 7.5-frame durations end on frames 8 and 15, rather than 8 and 16.
 const halfFramePlan=[.3125,.3125,1.375].map((duration_sec,index)=>({...plan[index],duration_sec}));
 const halfFrameCuts=[8,15,48];
 const rounded={...scene,shots:scene.shots.map((shot,index)=>({...shot,startFrame:index?halfFrameCuts[index-1]+1:1,endFrame:halfFrameCuts[index]}))};
 validatePrevisShotTiming(halfFramePlan,rounded);
});

test('child execution is shell-free and cancellation waits for exit',async t=>{
 const root=await directory(t),signal=new AbortController().signal;
 const result=await runPrevisProcess(process.execPath,['-e','console.log(process.argv[1])','$(touch unsafe)'],{cwd:root,signal});assert.match(result,/\$\(touch unsafe\)/);assert.deepEqual(await fs.readdir(root),[]);
 const controller=new AbortController();const run=runPrevisProcess(process.execPath,['-e','setInterval(()=>{},1000)'],{cwd:root,signal:controller.signal});setTimeout(()=>controller.abort(new Error('test-stop')),80);await assert.rejects(run,/test-stop/);
 await assert.rejects(runPrevisProcess(process.execPath,['-e','setInterval(()=>{},1000)'],{cwd:root,signal,timeoutMs:80}),/超时/);
});
test('cancelled rendering and escaped/symlink workspaces create no output',async t=>{
 const root=await directory(t),outside=await directory(t),base={allowedRoot:root,directory:path.join(root,'task'),scene:fixture(),ffmpeg:'/not-used',ffprobe:'/not-used',resourcesDir:path.resolve('resources'),signal:new AbortController().signal};
 const aborted=new AbortController();aborted.abort();await assert.rejects(renderPrevis({...base,signal:aborted.signal}),/abort/i);assert.deepEqual(await fs.readdir(root),[]);
 await assert.rejects(renderPrevis({...base,directory:path.join(outside,'task')}),/项目目录/);assert.deepEqual(await fs.readdir(outside),[]);
 await fs.symlink(outside,path.join(root,'escape'));await assert.rejects(renderPrevis({...base,directory:path.join(root,'escape','task')}),/项目外/);assert.deepEqual(await fs.readdir(outside),[]);
});
test('Blender desktop launch scripts are never run as binaries',async t=>{
 const root=await directory(t),launcher=path.join(root,'Blender');await fs.writeFile(launcher,'#!/bin/sh\ntouch '+path.join(root,'launched')+'\n',{mode:0o700});
 await assert.rejects(findBlender(new AbortController().signal,launcher),/二进制/);assert.deepEqual(await fs.readdir(root),['Blender']);
});
// Explicit local smoke, separate from normal test suites and never any paid generation.
if(process.env.PREVIS_BLENDER_TEST==='1')test('real Blender renders a baked editable scene and verified MP4',async t=>{
 const root=process.env.PREVIS_SMOKE_DIR ? await fs.mkdtemp(path.join(path.resolve(process.env.PREVIS_SMOKE_DIR),'previs-')) : await directory(t);
 const scene=fixture();scene.shots[0].endFrame=24;scene.shots[0].keys[1].frame=24;scene.shots.push({id:'shot2',startFrame:25,endFrame:48,lens:45,description:'切换侧面，动作继续',keys:[{frame:25,position:[0,-5,2],target:[0,0,.4],roll:0},{frame:48,position:[1,-5,2],target:[1,0,.4],roll:0}]});
 scene.shots[0].qaFrames={start:4,contact:13,end:19};
 // A misplaced environment-role component is still a child of the actor. Its
 // saturated colour makes failure to hide the hierarchy visible in the plate.
 scene.objects[0].edgeStyle='sharp';
 scene.objects.push({id:'actorTrim',name:'装饰',role:'environment',primitive:'cube',edgeStyle:'soft',color:[0,1,0],parentId:'actor',
   dimensions:[.4,.4,.4],keys:[{frame:1,position:[0,0,.65],rotation:[0,0,0],scale:[1,1,1]}]});
 for(const [i,shot] of scene.shots.entries()){
   shot.motionBeats=[{mode:'action',startFrame:shot.startFrame,endFrame:shot.endFrame,objectIds:['actor'],reason:'向右移动'}];
   const direction=i===0?1:-1;
   shot.keys[0].roll=179*direction;
   shot.keys[1].roll=-179*direction;
   shot.keys[1].position=shot.keys[0].position;
   shot.keys[1].target=shot.keys[0].target;
 }
 const progress:string[]=[];
 const result=await renderPrevis({onProgress:message=>progress.push(message),allowedRoot:root,directory:path.join(root,'task'),scene,setOnlyShotIds:['shot1'],ffmpeg:path.resolve('node_modules/ffmpeg-static/ffmpeg'),ffprobe:path.resolve('node_modules/@ffprobe-installer/darwin-arm64/ffprobe'),resourcesDir:path.resolve('resources'),signal:new AbortController().signal});
 assert.ok(progress.includes('渲染白模 · 48 / 48 帧'));
 assert.ok(progress.every(message=>!/(?:PREVIS|Saved:|Fra:|\.png|raise ValueError)/u.test(message)));
 assert.equal(result.duration,2);assert.equal(result.frameEnd,48);assert.match(result.videoHash,/^[a-f0-9]{64}$/);assert((await fs.stat(result.blendPath)).size>1000);
 const report=JSON.parse(await fs.readFile(result.reportPath,'utf8'));assert.equal(report.decodedFrames,48);assert.equal(report.visualReview,'pending');assert.equal(report.physicsReview,'passed');assert.equal(report.geometryAudit.checkedFrames,48);assert.equal(report.geometryAudit.checks[0].violationCount,0);
 assert.deepEqual(report.motionAudit.findings,[]);assert.equal(report.motionAudit.beats.length,2);
 assert.deepEqual(report.previewFrames,[1,4,13,19,24,25,48]);
 assert.deepEqual(report.previewSamples.filter((sample:{labels?:string[]})=>sample.labels),[
   {frame:4,shot:'shot1',labels:['start']},{frame:13,shot:'shot1',labels:['contact']},{frame:19,shot:'shot1',labels:['end']},
 ]);
 assert.deepEqual(result.previewPaths.map(file=>Number(path.parse(file).name)),report.previewFrames);
 assert.deepEqual(report.geometry.frames.map((row:{frame:number})=>row.frame),report.previewFrames);
 assert.equal(result.setOnlyFrames?.length,1);const plate=result.setOnlyFrames![0];
 assert.deepEqual([plate.frame,plate.shot],[13,'shot1']);assert.deepEqual(report.setOnlyFrames,result.setOnlyFrames);
 assert.deepEqual(await fs.readdir(path.dirname(plate.filePath)),['000013.png']);
 assert.ok(!result.previewPaths.includes(plate.filePath));
 const full=await sharp(result.previewPaths[2]).removeAlpha().raw().toBuffer();
 const clean=await sharp(plate.filePath).removeAlpha().raw().toBuffer();
 let fullGreen=0,cleanGreen=0,changed=0;
 for(let i=0;i<full.length;i+=3){
   if(full[i+1]>full[i]+25&&full[i+1]>full[i+2]+25)fullGreen++;
   if(clean[i+1]>clean[i]+25&&clean[i+1]>clean[i+2]+25)cleanGreen++;
   if(full[i]!==clean[i]||full[i+1]!==clean[i+1]||full[i+2]!==clean[i+2])changed++;
 }
 assert.ok(fullGreen>10);assert.equal(cleanGreen,0);
 assert.ok(changed>100&&changed<scene.width*scene.height/2);
 const blender=await findBlender(new AbortController().signal);
 const relocated=path.join(root,'relocated');
 await fs.mkdir(relocated);
 const copiedBlend=path.join(relocated,'scene.blend');
 await fs.copyFile(result.blendPath,copiedBlend);
 const verify=`import bpy, math, os
s=bpy.context.scene
s.frame_set(48)
assert abs(bpy.data.objects['actor'].location.x-1)<1e-6
assert s.display.shading.light=='STUDIO' and s.display.shading.color_type=='MATERIAL'
assert s.display.shading.show_cavity and not s.display.shading.show_shadows
actor,trim,platform=[bpy.data.objects[n] for n in ('actor','actorTrim','platform')]
assert all(p.use_smooth for p in actor.data.polygons)
assert abs(actor.active_material.diffuse_color[0]-.8)<1e-6
assert platform.active_material.roughness > actor.active_material.roughness
assert not any(m.type=='BEVEL' for m in platform.modifiers)
assert 0 < trim.modifiers['Proxy edges'].width < .4*.05
assert trim.parent==actor and abs(trim.location.z-.65)<1e-6
assert all(abs(axis-.4)<1e-5 for axis in trim.dimensions)
assert len(s.timeline_markers)==2
assert not bpy.app.handlers.frame_change_pre and not bpy.app.handlers.frame_change_post
for marker in s.timeline_markers:
    rotations=[]
    for frame in (marker.frame, marker.frame+11, marker.frame+23):
        s.frame_set(frame)
        rotations.append(marker.camera.rotation_quaternion.copy())
    def angle(q):
        return math.degrees(2*math.acos(min(1, abs(rotations[0].dot(q)))))
    assert 0.7<angle(rotations[1])<1.2 and 1.85<angle(rotations[2])<2.15
assert s.render.filepath=='//frames/'
s.frame_start=s.frame_end=1
bpy.ops.render.render(animation=True)
assert os.path.isfile(os.path.join(os.path.dirname(bpy.data.filepath),'frames','0001.png'))
`;
 await runPrevisProcess(blender.path,['--background','--factory-startup','--disable-autoexec',copiedBlend,'--python-exit-code','1','--python-expr',verify],{cwd:relocated,signal:new AbortController().signal});
 if(process.env.PREVIS_SMOKE_DIR)t.diagnostic('Artifacts: '+result.reportPath);
});

if(process.env.PREVIS_BLENDER_TEST==='1')test('real render rejects a static performer despite camera movement, and sees an in-place colour transition',async t=>{
 const root=await directory(t),s=fixture(),actor=s.objects[1],shot=s.shots[0];
 actor.keys=actor.keys.slice(0,1);s.frameCount=24;shot.endFrame=24;shot.keys[1].frame=24;
 shot.motionBeats=[{mode:'action',startFrame:1,endFrame:24,objectIds:['actor'],reason:'表面变亮'}];
 const run=()=>renderPrevis({allowedRoot:root,directory:path.join(root,'task'),scene:s,
   ffmpeg:path.resolve('node_modules/ffmpeg-static/ffmpeg'),ffprobe:path.resolve('node_modules/@ffprobe-installer/darwin-arm64/ffprobe'),
   resourcesDir:path.resolve('resources'),signal:new AbortController().signal});
 await assert.rejects(run(),(error:unknown)=>(error as {findings?:{cause:string}[]}).findings?.some(f=>f.cause==='stationary-proxy')===true);
 shot.keys[1].position=shot.keys[0].position;shot.keys[1].target=shot.keys[0].target;
 actor.colorKeys=[{frame:1,color:[.02,.01,.01]},{frame:24,color:[1,.6,.2]}];
 const result=await run();assert.deepEqual(result.motionEvidence,{holds:[],repeatedCuts:[]});
 const actual=JSON.parse(await fs.readFile(result.reportPath,'utf8'));assert.deepEqual(actual.motionAudit.findings,[]);
});

if(process.env.PREVIS_BLENDER_TEST==='1')test('real Blender identifies the frozen performer when another actor in the same frame is moving',async t=>{
 const root=await directory(t),s=fixture(),actor=s.objects[1],shot=s.shots[0];
 s.frameCount=24;shot.endFrame=24;shot.keys[1]={...shot.keys[0],frame:24};actor.keys[1].frame=24;
 s.objects.push({...actor,id:'partner',keys:[{...actor.keys[0],position:[1,.6,.4]}]},
  {...actor,id:'partnerHand',parentId:'partner',dimensions:[.1,.1,.1],keys:[{...actor.keys[0],position:[.15,0,.25]}]});
 shot.motionBeats=[{mode:'action',startFrame:1,endFrame:24,objectIds:['actor','partner','partnerHand'],reason:'两人分别起步'}];
 const run=()=>renderPrevis({allowedRoot:root,directory:path.join(root,'task'),scene:s,
   ffmpeg:path.resolve('node_modules/ffmpeg-static/ffmpeg'),ffprobe:path.resolve('node_modules/@ffprobe-installer/darwin-arm64/ffprobe'),
   resourcesDir:path.resolve('resources'),signal:new AbortController().signal});
 await assert.rejects(run(),(error:unknown)=>{
   const findings=(error as {findings?:{cause:string;objectId?:string}[]}).findings;
   assert.deepEqual(findings?.map(f=>[f.cause,f.objectId]),[['stationary-proxy','partner']]);return true;
 });
});
