import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {frameAuthoredDialogue} from '../src/shared/frame-source';
const load=async()=>({director:await import(pathToFileURL(path.resolve('resources/frame/video-director.mjs')).href),program:await import(pathToFileURL(path.resolve('resources/frame/video-program-director.mjs')).href),constraints:await import(pathToFileURL(path.resolve('resources/frame/source-constraints.mjs')).href)});
type Json=Record<string,any>;
const reference={id:'a',alias:'@图片1',kind:'character',subject:'女孩',purpose:'身份',adopt:'女孩形象',exclude:'排版'};
function request(d:Json,text:string,notes=''){return d.videoDirectorInput({scope:'script',source_script:{title:'测试',text},notes,model:'seedance2.5',visual_references:[reference],production_context:{target_duration_sec:6,approved_shots:[]}});}
function outline(r:Json){return {overview:'原稿事件',visual_bible:'同一女孩和车站',source_dialogue:r.source_dialogue,assets:[{index:1,description:'女孩',adopt:'身份',exclude:'排版'}],segments:[{title:'原稿事件',brief:'保留原稿',duration_sec:6,reference_indices:[1],source_unit_ids:r.source_units.map((unit:Json)=>unit.id),shot_plan:[{duration_sec:6,event:'女孩一动不动',view:'平视',movement:'固定'}]}]};}
function shot(r:Json,overrides:Json={}){return {duration_sec:6,reference_indices:[1],action:'女孩一动不动，持续六秒',camera:{position:'平视',framing:'中景',movement:'固定',focus:'女孩'},dialogue_ids:r.source_dialogue.map((line:Json)=>line.id),audio:'音效：钟声三次；配乐：无。',text_policy:'屏幕保留文字“请勿入内”。',...overrides};}
function segment(timeline:Json[]){return {overview:'原稿事件',global_settings:'同一女孩和车站',camera_system:'虚拟摄影',timeline,ending_state:'女孩仍在原地',restrictions:[],assumptions:[]};}

for(const source of ['女孩说：“今天从这里开始。”她将笔记本放在桌上。','女孩说“今天从这里开始。”她将笔记本放在桌上。'])test('shared authored dialogue survives the entire director pipeline: '+source,async()=>{
  const {director:d,program:p}=await load(),r=request(d,source);
  assert.deepEqual(frameAuthoredDialogue(source,['女孩']),['今天从这里开始。']);
  assert.deepEqual(r.source_dialogue.map((line:Json)=>[line.speaker,line.text]),[['女孩','今天从这里开始。']]);
  assert.equal(r.source_units.map((unit:Json)=>unit.text).join(''),source);
  const plan=p.validateVideoProgramOutline(outline(r),r);assert.equal(plan.valid,true,JSON.stringify(plan.errors));
  const part=p.validateVideoProgramSegment(segment([shot(r)]),r,plan.output,0);assert.equal(part.valid,true,JSON.stringify(part.errors));
  const result=p.assembleProgram(plan.output,[part.output],r);assert.equal(result.valid,true,JSON.stringify(result.errors));
  assert.deepEqual(result.output.segments[0].output.timeline[0].dialogue,[{speaker:'女孩',text:'今天从这里开始。'}]);
});
test('dialogue preserves speaker, natural sentence boundaries, repeated occurrences, and excludes signs',async()=>{
  const {director:d}=await load(),text='女孩说：“再试一次。再试一次。”又说：“再试一次。”\n旁白：今天重新开始。\n屏幕文字：“请勿入内”。';
  const r=request(d,text);assert.deepEqual(r.source_dialogue.map((line:Json)=>[line.speaker,line.text]),[['女孩','再试一次。'],['女孩','再试一次。'],['女孩','再试一次。'],['旁白','今天重新开始。']]);
  assert.equal(new Set(r.source_dialogue.map((line:Json)=>line.unit_id)).size,4);
  assert.deepEqual(frameAuthoredDialogue(text,['女孩']),['再试一次。再试一次。','再试一次。','今天重新开始。']);
});
const protectedSource='全片6秒，一镜到底。女孩静止6秒。屏幕文字“请勿入内”。音效：钟响三声；音乐：无配乐。';
test('reported source-constraint counterexample is rejected independently at outline, segment and assembly',async()=>{
  const {director:d,program:p}=await load(),r=request(d,protectedSource),badShot=shot(r,{duration_sec:3,action:'女孩推开窗户',dialogue_ids:[],audio:'音效：安静；配乐：轻快钢琴持续。',text_policy:'无字幕无叠字'}),bad=segment([badShot,{...badShot,camera:{...badShot.camera,framing:'特写'}}]);
  const rawPlan=outline(r);rawPlan.segments[0].shot_plan=[{duration_sec:3,event:'女孩推窗',view:'中景',movement:'固定'},{duration_sec:3,event:'女孩转身',view:'特写',movement:'固定'}];
  const rejected=p.validateVideoProgramOutline(rawPlan,r);assert.equal(rejected.valid,false);assert.ok(rejected.errors.some((error:Json)=>error.code==='source_constraint.one_take'));
  const plan=p.validateVideoProgramOutline(outline(r),r);assert.equal(plan.valid,true,JSON.stringify(plan.errors));
  const part=p.validateVideoProgramSegment(bad,r,plan.output,0);assert.equal(part.valid,false);
  for(const kind of ['one_take','event_duration','screen_text','no_music','sound_count'])assert.ok(part.errors.some((error:Json)=>error.code==='source_constraint.'+kind),kind);
  assert.ok(part.errors.every((error:Json)=>error.source?.unit_id&&protectedSource.includes(error.source.text)));
  const good=p.validateVideoProgramSegment(segment([shot(r)]),r,plan.output,0);assert.equal(good.valid,true,JSON.stringify(good.errors));
  const tampered=structuredClone(good.output);tampered.output.timeline=[{...tampered.output.timeline[0],end_sec:3,audio:badShot.audio,text_policy:badShot.text_policy,action:badShot.action},{...tampered.output.timeline[0],start_sec:3,audio:badShot.audio,text_policy:badShot.text_policy,action:badShot.action}];
  const final=p.assembleProgram(plan.output,[tampered],r);assert.equal(final.valid,false);assert.ok(final.errors.some((error:Json)=>error.code==='source_constraint.one_take'));
});
test('explicit sound count, event duration and no-music conflicts cannot pass as covered source units',async()=>{
  const {director:d,program:p}=await load(),r=request(d,protectedSource),plan=p.validateVideoProgramOutline(outline(r),r).output;
  for(const [overrides,kind] of [[{audio:'音效：钟声两次；配乐：无。'},'sound_count'],[{action:'女孩静止四秒',duration_sec:4},'event_duration'],[{audio:'音效：钟声三次；配乐：轻快钢琴。'},'no_music'],[{text_policy:'不显示“请勿入内”'},'screen_text']] as const){
    const report=p.validateVideoProgramSegment(segment([shot(r,overrides)]),r,plan,0);assert.equal(report.valid,false);assert.ok(report.errors.some((error:Json)=>error.code==='source_constraint.'+kind),JSON.stringify(report.errors));
  }
});
test('valid textual paraphrases retain source evidence and require human audiovisual review',async()=>{
  const {director:d,program:p}=await load(),r=request(d,protectedSource),plan=p.validateVideoProgramOutline(outline(r),r).output;
  const part=p.validateVideoProgramSegment(segment([shot(r)]),r,plan,0);assert.equal(part.valid,true,JSON.stringify(part.errors));
  const final=p.assembleProgram(plan,[part.output],r);assert.equal(final.valid,true,JSON.stringify(final.errors));
  assert.equal(final.constraintReview.status,'advisory');assert.equal(final.constraintReview.scope,'text_only');assert.equal(final.constraintReview.constraints.length,5);
  assert.ok(final.constraintReview.checks.every((row:Json)=>row.status==='text_checked'||row.status==='unresolved'));
  const sourceWarnings=final.warnings.filter((line:string)=>line.includes('原稿约束待人工核验'));
  assert.equal(sourceWarnings.length,5);assert.ok(sourceWarnings.every((line:string)=>line.includes('人工')));
});
test('conditional one-take mentions and diegetic instrument sounds do not invent global restrictions',async()=>{
  const {director:d,constraints:c}=await load();
  for(const notes of ['除一镜到底外，每段最多三秒。','如果采用一镜到底，再安排机位。','如果需要，一镜到底再安排机位。','不使用一镜到底。'])assert.equal(c.sourceConstraints(request(d,'女孩站在车站。',notes)).some((row:Json)=>row.kind==='one_take'),false);
  const r=request(d,'无配乐。女孩在房间等候。');
  assert.equal(c.validateSourceConstraints(segment([shot(r,{audio:'无配乐；音效：钢琴琴盖碰撞声'})]),r,{phase:'segment'}).valid,true);
});

test('deferred one-take exceptions do not override an explicit multi-shot request',async()=>{
  const {director:d,constraints:c}=await load();
  for(const qualifier of ['须另行明确','需单独说明','需要另行确认','必须单独指定','应另行声明要求','（须另行明确）']){
    const notes=`普通多镜生成任务每段5–12秒，一镜到底${qualifier}；单镜最长3秒，3秒镜头不超过20%。`;
    const r=request(d,'女孩走到窗前并打开窗户。',notes);
    assert.equal(c.sourceConstraints(r).some((row:Json)=>row.kind==='one_take'),false,qualifier);
    assert.equal(r.notes,notes,'识别条件不应改写用户备注');
  }
  for(const wording of ['单一长镜头需单独说明。','全片不切镜须另行明确。'])assert.equal(c.sourceConstraints(request(d,'女孩站在车站。',wording)).some((row:Json)=>row.kind==='one_take'),false,wording);
  const cutRequest='多切镜，一镜到底须另行明确；单镜最长3秒，3秒镜头不超过20%。';
  assert.equal(c.sourceConstraints(request(d,'女孩站在车站。',cutRequest)).some((row:Json)=>row.kind==='one_take'),false);
});

test('the reported conditional phrase passes multi-shot outline, segment and assembly unchanged',async()=>{
  const {director:d,program:p}=await load();
  const notes='普通多镜生成任务每段5–12秒，一镜到底须另行明确；单镜最长3秒，3秒镜头不超过20%。';
  const r=request(d,'女孩走到窗前并打开窗户。',notes),before=JSON.stringify(r),raw=outline(r);
  raw.segments[0].shot_plan=['走向窗前','伸手触窗','打开窗户'].map(event=>({duration_sec:2,event,view:'平视',movement:'跟随'}));
  const plan=p.validateVideoProgramOutline(raw,r);assert.equal(plan.valid,true,JSON.stringify(plan.errors));
  const part=p.validateVideoProgramSegment(segment(raw.segments[0].shot_plan.map((item:Json)=>shot(r,{duration_sec:2,action:item.event,dialogue_ids:[],audio:'环境声',text_policy:'无字幕'}))),r,plan.output,0);
  assert.equal(part.valid,true,JSON.stringify(part.errors));
  const final=p.assembleProgram(plan.output,[part.output],r);assert.equal(final.valid,true,JSON.stringify(final.errors));
  assert.equal(final.output.segments[0].output.timeline.length,3);
  assert.equal(final.constraintReview.constraints.some((row:Json)=>row.kind==='one_take'),false);
  assert.equal(JSON.stringify(r),before,'三个校验阶段都不得改写原始备注或请求');
});

test('one-take scope cannot inherit a per-segment qualifier from a previous clause',async()=>{
  const {director:d,constraints:c}=await load();
  for(const boundary of ['，',',','。','；',';','\n']){
    const rows=c.sourceConstraints(request(d,'女孩站在车站。',`每段5–12秒${boundary}一镜到底。`)).filter((row:Json)=>row.kind==='one_take');
    assert.deepEqual(rows.map((row:Json)=>row.value),[1],JSON.stringify(boundary));
  }
  for(const notes of ['每段必须一镜到底。','各段采用单一长镜头。','每个片段一镜到底。'])assert.deepEqual(c.sourceConstraints(request(d,'女孩站在车站。',notes)).filter((row:Json)=>row.kind==='one_take').map((row:Json)=>row.value),['per_segment'],notes);
});

test('explicit one-take and no-cut requirements remain enforced beside unrelated deferred details',async()=>{
  const {director:d,constraints:c}=await load();
  for(const [notes,value] of [
    ['每段必须一镜到底；需单独说明时长。','per_segment'],
    ['每段一镜到底，机位需单独说明。','per_segment'],
    ['每段一镜到底需单独说明时长。','per_segment'],
    ['全片不切镜，机位须另行明确。',1],
    ['单一长镜头。音效需单独说明。',1],
    ['一镜到底须另行明确；本片全片不切镜。',1],
  ] as const){
    const r=request(d,'女孩走到窗前。',notes),rows=c.sourceConstraints(r).filter((row:Json)=>row.kind==='one_take');
    assert.deepEqual(rows.map((row:Json)=>row.value),[value],notes);
    const plan=outline(r);plan.segments[0].shot_plan=[{duration_sec:3,event:'走到窗前',view:'平视',movement:'固定'},{duration_sec:3,event:'打开窗户',view:'近景',movement:'固定'}];
    for(const phase of ['outline','segment','program']){
      const multi=segment([shot(r,{duration_sec:3}),shot(r,{duration_sec:3})]);
      const report=c.validateSourceConstraints(phase==='outline'?plan:phase==='segment'?multi:{segments:[multi]},r,{phase});
      assert.equal(report.valid,false,notes+' '+phase);assert.ok(report.errors.some((error:Json)=>error.code==='source_constraint.one_take'));
    }
  }
});
