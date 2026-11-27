import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const load=()=>import(pathToFileURL(path.resolve('resources/frame/video-program-quality.mjs')).href);
const notes='单镜最长3秒，超过2秒的镜头不超过8个。';
const segment=(times:number[])=>({output:{timeline:times.map((_,i)=>({start_sec:times.slice(0,i).reduce((a,b)=>a+b,0),end_sec:times.slice(0,i+1).reduce((a,b)=>a+b,0)}))}});
test('整集长镜预算随已完成实际时间轴消耗，不按段重置',async()=>{
 const q=await load(),outline={segments:Array.from({length:10},()=>({duration_sec:9}))},done:any[]=[];
 for(let i=0;i<10;i++){
  const budget=q.videoSegmentBudget({notes},outline,i,done);
  assert.equal(budget.segmentMaxLongShots,i<8?1:0);
  done.push(segment(i<8?[2,2,2,3]:[2,2,2,2,1]));
 }
 assert.deepEqual(q.videoProgramQuality({segments:done},{notes}),[]);
 done[9]=segment([3,3,3]);assert.equal(q.videoProgramQuality({segments:done},{notes}).length,1);
});
test('未要求快速镜头不注入数值上限，单镜与全片预算分别诊断且不改写候选',async()=>{
 const q=await load(),value=segment([5,4]);const before=JSON.stringify(value);
 assert.deepEqual(q.videoRhythmLimits({notes:'保留九秒一镜到底'}),{});
 assert.deepEqual(q.videoProgramQuality(value,{notes:'保留九秒一镜到底'}),[]);
 assert.equal(q.videoProgramQuality(value,{notes:'单镜最长3秒，超过2秒的镜头不超过1个。'}).length,2);
 assert.equal(JSON.stringify(value),before);
});
test('已超额时后续额度为零，旧任务没有shot_plan也能继续',async()=>{
 const q=await load(),outline={segments:[{duration_sec:5},{duration_sec:5}]};
 const budget=q.videoSegmentBudget({notes:'超过2秒的镜头不超过1个。'},outline,1,[segment([3,3])]);
 assert.equal(budget.remainingLongShots,0);assert.equal(budget.segmentMaxLongShots,0);
 assert.equal(q.videoProgramQuality(segment([2,2,1]),{notes},{outline,index:1,completed:[segment([3,2])]}).length,0);
});

test('用户原句的不能超过/最多只能有以及小数秒边界正确计数',async()=>{
 const q=await load();
 for(const phrase of ['不能超过','不得超过','最多只能有']){
  const request={notes:`镜头最长3s，而且超过2s的镜头${phrase}8个。`};
  assert.deepEqual(q.videoRhythmLimits(request),{maxShotSec:3,longThresholdSec:2,maxLongShots:8});
 }
 const output={output:{timeline:Array.from({length:9},()=>({start_sec:2.4,end_sec:4.4}))}};
 assert.deepEqual(q.videoProgramQuality(output,{notes:'单镜最长2秒，超过2秒的镜头不超过0个。'}),[]);
});

test('特殊视角是全片计划目标：6加4镜只向上取整一次得到8镜，不收紧成5加4镜',async()=>{
 const q=await load(),request={notes:'至少80%采用孔缝、贴物、反射等具体特殊视角。'};
 const outline={segments:[{duration_sec:10,shot_plan:Array(6).fill({duration_sec:10/6,event:'事件',view:'观看关系'})},{duration_sec:10,shot_plan:Array(4).fill({duration_sec:2.5,event:'事件',view:'观看关系'})}]};
 for(const index of [0,1]){
  const budget=q.videoSegmentBudget(request,outline,index);
  assert.equal(budget.specialViewRatio,0.8);assert.equal(budget.specialViewScope,'whole_program');
  assert.equal(budget.specialViewBasis,'planning_only_not_verified');
  assert.equal(budget.plannedProgramShotCount,10);assert.equal(budget.plannedProgramSpecialShotTarget,8);
  assert.equal('minimumSpecialShots' in budget,false);
 }
 assert.equal(q.videoRhythmLimits({notes:'特殊视角必须要有百分之80特殊视角'}).specialViewRatio,0.8);
});

test('每段3加5的全片80%分配不被逐段比例误判，模型标签不变成实际达标证据',async()=>{
 const q=await load(),request={notes:'特殊视角必须要有百分之80特殊视角'};
 const outline={segments:[{duration_sec:10,shot_plan:Array(5).fill({duration_sec:2,event:'事件',view:'特殊'})},{duration_sec:10,shot_plan:Array(5).fill({duration_sec:2,event:'事件',view:'特殊'})}]};
 const candidates=[3,5].map(count=>({output:{timeline:segment([2,2,2,2,2]).output.timeline.map((shot,index)=>({...shot,camera:{position:index<count?'特殊视角：低机位':'普通视角'}}))}}));
 const before=JSON.stringify(candidates);
 for(const index of [0,1]){
  const budget=q.videoSegmentBudget(request,outline,index,candidates.slice(0,index));
  assert.equal(budget.specialViewBasis,'planning_only_not_verified');assert.equal(budget.plannedProgramSpecialShotTarget,8);
  assert.equal('minimumSpecialShots' in budget,false);assert.equal('usedSpecialShots' in budget,false);
  assert.deepEqual(q.videoProgramQuality(candidates[index],request,{outline,index,completed:candidates.slice(0,index)}),[]);
 }
 // Low camera labels or a model's claim never decrement a verified counter.
 const unlabelled=structuredClone(candidates);for(const part of unlabelled)for(const shot of part.output.timeline)shot.camera.position='普通低机位';
 assert.deepEqual(q.videoSegmentBudget(request,outline,1,candidates.slice(0,1)),q.videoSegmentBudget(request,outline,1,unlabelled.slice(0,1)));
 assert.equal(JSON.stringify(candidates),before);
});

test('不完整或旧镜头计划仅保留全片比例，不编造总镜数或默认比例',async()=>{
 const q=await load(),outline={segments:[{duration_sec:10,shot_plan:Array(6).fill({})},{duration_sec:10}]};
 const budget=q.videoSegmentBudget({notes:'至少80%采用具体特殊视角。'},outline,0);
 assert.equal(budget.specialViewRatio,0.8);assert.equal(budget.specialViewScope,'whole_program');
 assert.equal('plannedProgramShotCount' in budget,false);assert.equal('plannedProgramSpecialShotTarget' in budget,false);
 assert.deepEqual(q.videoSegmentBudget({notes:'固定机位完整表演'},outline,0),{});
});

test('分段写作保留全片目标、允许必要普通镜头，并按实际观看关系解释特殊视角',async()=>{
 const program=await import(pathToFileURL(path.resolve('resources/frame/video-program-director.mjs')).href);
 const request={notes:'至少80%采用具体特殊视角。',source_script:{title:'取杯',text:'人物走向杯子并拿起。'},visual_references:[],platform:{durationMin:4,durationMax:15}};
 const outline={segments:[{duration_sec:10,shot_plan:Array(6).fill({})},{duration_sec:10,shot_plan:Array(4).fill({})}]};
 const prompt=await program.videoProgramSegmentPrompt(request,outline,0,{rootDir:path.resolve('resources/frame')});
 assert.match(prompt,/全片最终镜头的目标比例/);assert.match(prompt,/本段允许必要的普通镜头/);
 assert.match(prompt,/plannedProgramSpecialShotTarget/);assert.match(prompt,/这不是已验证结果/);
 assert.doesNotMatch(prompt,/minimumSpecialShots|specialViewRatio 是本段实际镜头/);
 assert.match(prompt,/是非封闭示例/);assert.match(prompt,/只有采用孔缝、反射或透明介质时/);
 assert.match(prompt,/主体视点、附着物体视点/);assert.match(prompt,/普通低机位.*标签本身不证明特殊/);
 assert.match(prompt,/不得为凑数虚构孔洞/);assert.match(prompt,/模型自报和计划标签不算实际达标证据/);
});
