import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const rootDir=path.resolve('resources/frame');
const load=(file:string)=>import(pathToFileURL(path.join(rootDir,file)).href);
const requestInput=(model='seedance2.5')=>({scope:'script',source_script:{title:'门口',text:'女孩走到门口，停下观察窗外，再轻轻关门。'},model,visual_references:[{id:'a',alias:'@图片1',kind:'character',subject:'女孩',purpose:'人物身份',adopt:'同一角色与服装',exclude:'不采用排版'}]});
const outline=(request:any,duration:number)=>({overview:'保留原稿动作与观察后的反应。',visual_bible:'同一女孩与房间，门口自然光固定。',source_dialogue:request.source_dialogue,assets:[{index:1,description:'女孩',adopt:'同一角色与服装',exclude:'不采用排版'}],segments:[{title:'门口观察',duration_sec:duration,reference_indices:[1],source_unit_ids:request.source_units.map((unit:any)=>unit.id),brief:'女孩走到门口，观察后关门。'}]});
const shot=(duration:number)=>({duration_sec:duration,reference_indices:[1],action:'女孩停在门口，观察窗外后轻轻关门，手部接触清楚。',camera:{lens:'35mm',aperture:'f4',position:'人物眼平高度',framing:'人物中景',support:'稳定器',movement:'沿人物侧面缓慢跟随，关门后停稳',focus:'跟随眼睛',stability:'稳定'},dialogue_ids:[],audio:'房间环境声，无对白或人声',text_policy:'无字幕，无叠字',long_take_reason:''});
const segment=(duration:number)=>({overview:'门口观察',global_settings:'人物服装和身份不变，门口光源保持稳定。',camera_system:'统一视场与自然色彩。',timeline:[shot(duration)],ending_state:'女孩关门后停稳。',restrictions:['不添加新角色和对白'],assumptions:[]});

test('FRAME planning and segment assembly accept short tasks and retain legitimate long versions within actual model limits',async()=>{
 const d=await load('video-director.mjs'),p=await load('video-program-director.mjs');
 for(const [model,durations,max] of [['seedance2.5',[4,5,7,12,16,20,24,30],30],['seedance2.0_vip',[4,5,7,12,15],15]] as const){
  const request=d.videoDirectorInput(requestInput(model));assert.equal(request.platform.durationMin,4);assert.equal(request.platform.durationMax,max);
  for(const duration of durations){
   const plan=p.validateVideoProgramOutline(outline(request,duration),request);assert.equal(plan.valid,true,JSON.stringify(plan.errors));
   const result=p.validateVideoProgramSegment(segment(duration),request,plan.output,0);assert.equal(result.valid,true,JSON.stringify(result.errors));
   assert.equal(result.output.duration_sec,duration);assert.equal(result.output.output.duration_sec,duration);
   const assembled=p.assembleProgram(plan.output,[result.output],request);assert.equal(assembled.valid,true,JSON.stringify(assembled.errors));assert.equal(assembled.output.total_duration_sec,duration);
  }
 }
});

test('planning derives timing from story beats within actual platform bounds without a default segment length',async()=>{
 const d=await load('video-director.mjs'),p=await load('video-program-director.mjs');
 for(const [model,max] of [['seedance2.5',30],['seedance2.0_vip',15]] as const){
  const request=d.videoDirectorInput({...requestInput(model),notes:'本段明确一镜到底，保留连续表演。'});
  const plan=p.validateVideoProgramOutline(outline(request,max),request);assert(plan.valid);
  const prompts=await Promise.all([p.videoProgramOutlinePrompt(request,{rootDir}),p.videoProgramSegmentPrompt(request,plan.output,0,{rootDir}),d.videoDirectorSystemPrompt(request,{rootDir})]);
  for(const prompt of prompts){assert.match(prompt,/先按剧情节奏分配时长/);assert.match(prompt,new RegExp(`普通多镜与一镜到底.*4–${max}秒`));assert.match(prompt,/不改写已确认的合法时长/);assert.doesNotMatch(prompt,/默认规划为整数5–12|用户硬要求每段提示词对应10–30|不得生成不足10秒/);}
  const continuous=segment(max);continuous.timeline[0].long_take_reason='明确一镜到底，镜头连续跟随人物完成原稿动作。';
  const result=p.validateVideoProgramSegment(continuous,request,plan.output,0);assert.equal(result.valid,true,JSON.stringify(result.errors));
 }
});

test('mixed and coincident segment durations preserve source coverage, local shot times and explicit total budgets',async()=>{
 const d=await load('video-director.mjs'),p=await load('video-program-director.mjs');
 for(const model of ['seedance2.5','seedance2.0_vip']){
  for(const durations of [[7,13],[9,9]]){
   const total=durations.reduce((sum,duration)=>sum+duration,0);
   const request=d.videoDirectorInput({...requestInput(model),source_script:{title:'门口',text:'女孩走到门口，停下观察窗外。\n女孩回头望向房间，再轻轻关门。'},notes:`全片时长：${total}秒`});
   const before=JSON.stringify(request),proposal=outline(request,total);
   proposal.segments=durations.map((duration,index)=>({...proposal.segments[0],duration_sec:duration,source_unit_ids:[request.source_units[index].id]}));
   const plan=p.validateVideoProgramOutline(proposal,request);assert.equal(plan.valid,true,JSON.stringify(plan.errors));
   const completed=durations.map((duration,index)=>{
    const candidate=segment(duration);candidate.timeline=[shot(2),shot(duration-2)];
    const report=p.validateVideoProgramSegment(candidate,request,plan.output,index);assert.equal(report.valid,true,JSON.stringify(report.errors));
    assert.deepEqual(report.output.output.timeline.map((item:any)=>[item.start_sec,item.end_sec]),[[0,2],[2,duration]]);
    return report.output;
   });
   const result=p.assembleProgram(plan.output,completed,request);assert.equal(result.valid,true,JSON.stringify(result.errors));
   assert.deepEqual(result.output.segments.map((part:any)=>[part.start_sec,part.end_sec,part.duration_sec]),[[0,durations[0],durations[0]],[durations[0],total,durations[1]]]);
   assert.deepEqual(result.output.segments.flatMap((part:any)=>part.source_unit_ids),request.source_units.map((unit:any)=>unit.id));
   assert.equal(result.output.total_duration_sec,total);assert.equal(JSON.stringify(request),before);
   const wrongTotal=structuredClone(proposal);wrongTotal.segments[1].duration_sec--;
   assert.equal(p.validateVideoProgramOutline(wrongTotal,request).valid,false);
  }
 }
});

test('platform duration errors reject out-of-range and fractional tasks and report the selected model bounds',async()=>{
 const d=await load('video-director.mjs'),p=await load('video-program-director.mjs');
 for(const [model,max] of [['seedance2.5',30],['seedance2.0_vip',15]] as const){
  const request=d.videoDirectorInput(requestInput(model)),plan=p.validateVideoProgramOutline(outline(request,7),request).output;
  for(const duration of [3,4.5,max+1]){
   const invalidPlan=p.validateVideoProgramOutline(outline(request,duration),request);assert.equal(invalidPlan.valid,false);assert.match(invalidPlan.errors[0].message,new RegExp(`4–${max}`));
   const invalidSegment=segment(7);invalidSegment.timeline=duration>30?[shot(20),shot(duration-20)]:[shot(duration)];
   const invalidResult=p.validateVideoProgramSegment(invalidSegment,request,plan,0);assert.equal(invalidResult.valid,false);assert.match(invalidResult.errors[0].message,new RegExp(`4–${max}`));
  }
 }
});
