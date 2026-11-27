import test from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import {frameProductionContext} from '../src/main/production/frame/production-context';
import {frameSourceUnits} from '../src/shared/frame-source';
import type {ProductionProject} from '../src/shared/production-types';

const load = (file:string) => import(pathToFileURL(path.resolve('resources/frame',file)).href);
function projectFor(script:string, selections:string[][]) {
  const units = frameSourceUnits(script);
  return {script,assets:[],shots:selections.map((ids,index)=>({id:`shot-${index}`,order:index+1,duration:5,sourceBreakdownShotId:`B${index}`,scriptSegment:ids.map(id=>units.find(unit=>unit.id===id)!.text).join('\n'),action:'动作',prompt:'画面',assetIds:[]})),frame:{selectedBreakdownId:'selected',breakdownCandidates:[{id:'selected',sourceText:script,output:{shots:selections.map((source_ids,index)=>({id:`B${index}`,source_ids}))}}]}} as unknown as ProductionProject;
}
async function planned(project:ProductionProject, durations?:number[]) {
  const director = await load('video-director.mjs'), planner = await load('video-program-director.mjs');
  const request = director.videoDirectorInput({scope:'script',source_script:{title:'原稿',text:project.script},model:'seedance2.5',production_context:frameProductionContext(project),visual_references:[{id:'ref',alias:'@图片1',kind:'character',subject:'人物',purpose:'身份',adopt:'身份',exclude:'排版'}]});
  const segmentDurations:number[]=durations??request.source_units.map(()=>5);
  request.production_context.target_duration_sec=segmentDurations.reduce((sum,value)=>sum+value,0);
  const raw = {overview:'按原稿顺序',visual_bible:'同一人物和空间',source_dialogue:request.source_dialogue,assets:[{index:1,description:'人物',adopt:'身份',exclude:'排版'}],segments:request.source_units.map((unit:any,index:number)=>({title:'事件',duration_sec:segmentDurations[index],reference_indices:[1],source_unit_ids:[unit.id],brief:unit.text}))};
  const report = planner.validateVideoProgramOutline(raw,request);
  assert.equal(report.valid,true,JSON.stringify(report.errors));
  return {request,planner,outline:report.output};
}

test('adopted breakdown IDs distinguish repeated sentences even when duration points elsewhere',async()=>{
  const project=projectFor('人物停下。\n人物转身。\n人物停下。',[['S001'],['S002'],['S003']]);
  project.shots[0].duration=1;project.shots[1].duration=1;project.shots[2].duration=100;
  const {request,outline,planner}=await planned(project);
  assert.deepEqual(outline.segments.map((part:any)=>part.approved_shot_indices),[[1],[2],[3]]);
  assert.deepEqual(outline.shot_source_bindings.map((binding:any)=>binding.ranges),[[{start:0,end:5}],[{start:6,end:11}],[{start:12,end:17}]]);
  assert(outline.shot_source_bindings.every((binding:any)=>binding.status==='exact'&&binding.basis==='adopted_breakdown'));
  const frozen=JSON.stringify({request,outline});
  project.script='已改写的新剧本。';
  assert.equal(planner.videoProgramSegmentRequest(request,outline,2).production_context.approved_shots[0].id,'shot-2');
  assert.equal(JSON.stringify({request,outline}),frozen);
});

test('S chunks and U sentences share UTF-16 original coordinates across CRLF whitespace and 600 codepoints',async()=>{
  const text='  '+ '😀'.repeat(601)+'。\r\n\t人物停下。  \r\n';
  const project=projectFor(text,[['S001'],['S002'],['S003']]);
  const context=frameProductionContext(project) as any;
  assert.deepEqual(context.approved_shots.map((shot:any)=>shot.source_binding.ranges),[[{start:2,end:1202}],[{start:1202,end:1205}],[{start:1208,end:1213}]]);
  const {request,planner,outline}=await planned(project,[10,5]);
  assert.deepEqual(outline.segments.map((part:any)=>part.approved_shot_indices),[[1,2],[3]]);
  assert.deepEqual(outline.segments.map((part:any)=>part.duration_sec),[10,5]);
  const metadata=planner.videoProgramSourceMetadata(request,outline.segments[0]);
  assert.deepEqual(metadata.sourceAbsoluteRanges,[{unitId:'U0001',start:0,end:1205}]);
  assert.equal(metadata.sourceCoordinateSystem.offsetUnit,'utf16');
  assert.equal(metadata.sourceCoordinateSystem.interval,'half-open');
});

test('cross-sentence shots provide only intersecting source events in each segment',async()=>{
  const {request,planner,outline}=await planned(projectFor('人物推门。人物进屋。人物坐下。',[['S001']]));
  for(let index=0;index<3;index++){
    const local=planner.videoProgramSegmentRequest(request,outline,index),context=local.production_context;
    const shot=[...context.approved_shots,...context.source_context_shots][0];
    assert.equal(shot.source_text,request.source_units[index].text);
    assert.equal(shot.upstream_source_text,request.source_script.text);
    assert.equal(shot.upstream_source_binding.status,'exact');
    assert.equal(shot.source_binding.ranges.length,1);
    assert.equal(shot.authority,context.approved_shots.length?'source_range_events_only':'context_only_do_not_replay');
  }
});

test('five scene prompts assemble without assigning shared manuscript notes to a segment',async()=>{
  const director=await load('video-director.mjs'),planner=await load('video-program-director.mjs');
  const text='红虫爬上砧板。\n米虫发现面包。\n蜘蛛从后方追来。\n米虫被木边绊住，两虫跌入裂缝。\n蜘蛛停在入口。\n【共用场景设定】窗外午后光照亮木板，裂缝底部阴凉。';
  const request=director.videoDirectorInput({scope:'script',source_script:{title:'砧板',text},model:'seedance2.5',visual_references:[{id:'ref',alias:'@图片1',kind:'character',subject:'红虫',purpose:'身份',adopt:'身份',exclude:'排版'}]});
  const [first,second,third,fall,spider]=request.source_units;
  const beforeFall='米虫被木边绊住，',afterFall='两虫跌入裂缝。';
  const segment=(source_unit_ids:string[],brief:string)=>({title:brief,duration_sec:5,reference_indices:[1],source_unit_ids,brief});
  const raw={overview:'按原稿顺序',visual_bible:'同一砧板和裂缝',source_dialogue:[],assets:[{index:1,description:'红虫'}],segments:[
    ...[first,second,third].map(unit=>segment([unit.id],unit.text)),
    {...segment([fall.id],beforeFall),source_ranges:[{unit_id:fall.id,text:beforeFall}]},
    {...segment([spider.id],afterFall+spider.text),source_ranges:[{unit_id:fall.id,text:afterFall},{unit_id:spider.id,text:spider.text}]},
  ]};
  const accepted=planner.validateVideoProgramOutline(raw,request);
  assert.equal(accepted.valid,true,JSON.stringify(accepted.errors));
  assert.deepEqual(accepted.output.segments[4].source_unit_ids,[fall.id,spider.id]);
  const lastRequest=planner.videoProgramSegmentRequest(request,accepted.output,4);
  assert.equal(lastRequest.shot.description,afterFall+'\n'+spider.text);
  assert.equal(lastRequest.source_script.text,text);
  const segments=accepted.output.segments.map((part:{brief:string},index:number)=>{
    const checked=planner.validateVideoProgramSegment({overview:part.brief,timeline:[{
      duration_sec:5,reference_indices:[1],location:'砧板上',camera:{movement:'固定'},action:part.brief,dialogue_ids:[],
    }],restrictions:[],assumptions:[]},request,accepted.output,index);
    assert.equal(checked.valid,true,JSON.stringify(checked.errors));
    return checked.output;
  });
  const assembled=planner.assembleProgram(accepted.output,segments,request);
  assert.equal(assembled.valid,true,JSON.stringify(assembled.errors));
  assert.deepEqual(assembled.output.segments.map((part:{duration_sec:number})=>part.duration_sec),[5,5,5,5,5]);

  const invalid=structuredClone(raw);
  const last=invalid.segments[4];
  assert('source_ranges' in last && last.source_ranges);
  last.source_ranges[0].text='原稿中没有的引句';
  const repaired=planner.validateVideoProgramOutline(invalid,request);
  assert.equal(repaired.valid,true,JSON.stringify(repaired.errors));
  assert.deepEqual(repaired.output.segments[4].source_ranges,[{unit_id:spider.id,start:0,end:spider.text.length}]);
  assert.match(repaired.warnings.join('\n'),/原文子范围无法核对/);
});

test('edited text cannot reuse coordinates from a different source, while the adopted manuscript remains readable',()=>{
  const project=projectFor('人物停下。\n人物转身。',[['S001'],['S002']]);
  project.shots[0].scriptSegment='人物转身。';
  assert.equal((frameProductionContext(project) as any).approved_shots[0].source_binding.status,'unmapped');
  project.script='人物转身。\n人物停下。';
  assert.equal(frameProductionContext(project).approved_shots[1].source_binding?.status,'exact');
  assert(frameProductionContext(project,project.script).approved_shots.every(shot=>shot.source_binding===undefined));
});

test('legacy unique text can be located but duplicate text remains explicitly uncertain',async()=>{
  const project=projectFor('人物停下。\n人物转身。\n人物停下。',[['S001'],['S002'],['S003']]);
  project.frame!.selectedBreakdownId=undefined;
  const {request,planner,outline}=await planned(project);
  assert.deepEqual(outline.shot_source_bindings.map((binding:any)=>binding.status),['unmapped','exact','unmapped']);
  assert.equal(outline.shot_source_bindings[1].basis,'unique_text');
  assert.match(outline.shot_binding_notes.join('\n'),/无法唯一定位/);
  const first=planner.videoProgramSegmentRequest(request,outline,0).production_context.approved_shots[0];
  assert.equal(first.source_binding.status,'unmapped');
});

test('modified or stale coordinate receipts are not trusted as exact sources',async()=>{
  const {request}=await planned(projectFor('人物停下。\n人物转身。',[['S001'],['S002']]));
  const ranges=await load('source-ranges.mjs');
  request.production_context.approved_shots[0].source_binding.ranges=[{start:6,end:11}];
  assert.equal(ranges.approvedShotSourceBindings(request)[0].status,'unmapped');
  request.production_context.source_coordinates.source_hash='stale';
  assert(ranges.approvedShotSourceBindings(request).every((binding:any)=>binding.status==='unmapped'));
  delete request.production_context.approved_shots[1].source_binding;
  assert.equal(ranges.approvedShotSourceBindings(request)[1].status,'unmapped');
});

test('unit origin recovery refuses omitted or reordered non-whitespace content',async()=>{
  const ranges=await load('source-ranges.mjs');
  for(const source_units of [[{id:'old',text:'人物停下。'}],[{id:'b',text:'人物转身。'},{id:'a',text:'人物停下。'}]]) {
    const origins=ranges.sourceOriginSpans({source_script:{text:'人物停下。\n人物转身。'},source_units});
    assert(origins.every((origin:any)=>origin.status==='unmapped'));
  }
});

test('noncontiguous adopted source IDs keep distinct ranges and never authorize the intervening event',async()=>{
  const project=projectFor('人物推门。\n人物等候。\n人物坐下。',[['S001','S003']]);
  const {request,planner,outline}=await planned(project);
  assert.deepEqual(outline.shot_source_bindings[0].ranges,[{start:0,end:5},{start:12,end:17}]);
  assert.equal(planner.videoProgramSegmentRequest(request,outline,1).production_context.approved_shots.length,0);
  assert.equal(planner.videoProgramSegmentRequest(request,outline,1).production_context.source_context_shots.length,0);
  const last=planner.videoProgramSegmentRequest(request,outline,2).production_context;
  assert.equal(last.approved_shots.length+last.source_context_shots.length,1);
  assert.equal([...last.approved_shots,...last.source_context_shots][0].source_text,'人物坐下。');
});

test('exact provenance overrides wrong proposed ownership and obsolete context indices',async()=>{
  const {request,planner,outline}=await planned(projectFor('人物停下。\n人物转身。\n人物停下。',[['S001'],['S002'],['S003']]));
  const legacy={...outline,segments:outline.segments.map((part:any,index:number)=>({...part,approved_shot_indices:[3-index],context_shot_indices:[1,2,3]}))};
  const before=JSON.stringify(legacy);
  for(let index=0;index<3;index++){
    const context=planner.videoProgramSegmentRequest(request,legacy,index).production_context;
    assert.deepEqual(context.approved_shots.map((shot:any)=>shot.id),[`shot-${index}`]);
    assert.deepEqual(context.source_context_shots,[]);
  }
  assert.equal(JSON.stringify(legacy),before);
});
