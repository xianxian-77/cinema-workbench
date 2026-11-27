import assert from 'node:assert/strict';
import test from 'node:test';
import Ajv from 'ajv';
import {sourceCoordinateSystem} from '../resources/frame/source-coordinates.mjs';
import {readStoryEditBasis,assertStoryEditAlternative,isMechanicallySaturated,storyEditCapReviewSchema,checkStoryEditConformity,storyEditCapReviewPrompt,storyEditNeedsCapReview,storyEditPrompt,validateStoryEdit,type StoryEditCut} from '../src/main/production/frame/previs-story-edit';

const cut=(id:string,frames:number):StoryEditCut=>({id,frames,action:'闩舌落入凹口。',cut_reason:'金属接触后能看出门锁紧，再切旁人的反应。',camera:'从把手下方向上看闩舌。'});
const cuts=[cut('enter',37),cut('reaction',11),cut('reveal',72)];
const scene=[{id:'enter',startFrame:1,endFrame:37},{id:'reaction',startFrame:38,endFrame:48},{id:'reveal',startFrame:49,endFrame:120}];

test('剪辑稿继承白模的合法本地镜号及整数帧契约，保留切点次序，校验无副作用',()=>{
  const value={cuts:structuredClone(cuts)};
  const validated=validateStoryEdit(value,120,24,3);
  assert.deepEqual(validated,cuts);
  assert.doesNotThrow(()=>checkStoryEditConformity(validated,scene));
  validated[0].frames=1;
  assert.equal(value.cuts[0].frames,37);
  assert.doesNotThrow(()=>validateStoryEdit({cuts:[cut('only',120)]},120,24));
  assert.doesNotThrow(()=>validateStoryEdit({cuts:[cut('a',28),cut('b',20)]},48,24,1.2));
  assert.throws(()=>validateStoryEdit({cuts:[cut('a',29),cut('b',19)]},48,24,1.2),/上限 28 帧/u);
});

test('缺失内容、错误总帧数、不合法镜号、重复镜号与超出场景规格均会拒绝',()=>{
  for(const wrong of [
    {cuts:[]},{cuts:[{...cut('x',1),duration_sec:3}]},{cuts:[{...cut('x',1),cut_reason:'   '}]},
    {cuts:[{...cut('x',1),action:'超'.repeat(1501)}]},{cuts:[cut('7source',1)]},{cuts:[cut('a/b',1)]},
    {cuts:[cut('x',0)]},{cuts:[cut('x',1.5)]},{cuts:[cut('x',1),cut('x',1)]},{cuts:Array.from({length:61},(_,i)=>cut('s'+i,1))},
  ])assert.throws(()=>validateStoryEdit(wrong,2,24,3));
  assert.throws(()=>validateStoryEdit({cuts},119,24,3),/120 帧.*119 帧/u);
  for(const args of [[1801,24,3],[120,2,3],[120,24,NaN],[120,24,0]])assert.throws(()=>validateStoryEdit({cuts},args[0],args[1],args[2]));
});

test('场景须逐镜逐帧复现剪辑稿，时长合计相同也捕捉移位切点、调序、漏镜和时间空隙',()=>{
  for(const actual of [
    [scene[1],scene[0],scene[2]],
    [{...scene[0],endFrame:36},{...scene[1],startFrame:37},scene[2]],
    [scene[0],{...scene[1],startFrame:39},scene[2]],
    [scene[0],{...scene[1],id:'different'},scene[2]],
    scene.slice(1),
  ])assert.throws(()=>checkStoryEditConformity(cuts,actual),/剪辑稿|第 .* 镜/u);
});

const story='少女拉闩。她停住两秒，才问：「好了？」';
const script='前段一辆车驶离。\n'+story+'\n后段另一辆车返回。';
const offset=script.indexOf(story);
const sourceShot={id:'origin-id',duration_sec:2.842,action:'前段一辆车驶离，少女拉闩，后段车返回。',source_text:script,shot_size:'特写',camera_angle:'隔着门上的方孔看手心',camera_movement:'随门扇缓转'};
const segment={title:'闩落',duration:5,prompt:'过期提示词和固定切点',startState:'闩未入槽',endState:'闩已落槽',
  sourceCoordinateSystem:{sourceHash:sourceCoordinateSystem(script).source_hash},sourceAbsoluteRanges:[{start:offset,end:offset+story.length}],
  executionPlan:{part:{brief:'上次估算需要三镜',shot_plan:[{event:'过期切点',duration_sec:2.342}]},localRequest:{
    shot:{description:story},source_script:{text:script},source_dialogue:[{speaker:'少女',text:'好了？'}],project_style:'现场自然光观察',
    notes:'保留她停住两秒',production_context:{approved_shots:[{...sourceShot,owned_source_text:story,authority:'source_range_events_only'}]},
    shot_plan:[{event:'上次机械分法',duration_sec:2.342}],rhythm_budget:{other_count:112},
  }}};
const request={instruction:'本次保留既有场地和方孔机位',review_notes:[{shot_id:'v1s3',problem:'上版门闩被门框遮住'}],
  baseline_plan:{plan:{shots:[{id:'inherited',duration_sec:2.234,camera:{description:'旧摆位'}},{id:'next',duration_sec:2.766}]}},
  camera_style:{preset:'inherit_project',notes:'固定地平线'},context:{fps:24,script_text:script,notes:'保持原对白',
    segments:[segment],adopted_assets:[{name:'门锁',alias:'@图片1',path:'private/path',revisions:[{hash:'not-relevant'}]}],
    structured_timeline_candidate:{segment_shots:[sourceShot],neighbors:[{prompt:'下段细节'}],camera_budget:{other_shot_count:9},
      production_context:{camera_constraints:{maxShotSeconds:3,minSpecialShotPercent:80},approved_shots:[{action:'其他段从未到场的人物'}]}},
  }};
const brief=(value:Record<string,unknown>)=>JSON.parse(storyEditPrompt(value,3).split('\n').at(-1)!);

test('剪辑只看当前范围、原对白、来源动作和摄影要求，旧版建议秒数、镜表及其他段落不会进入盲编请求',()=>{
  const before=structuredClone(request);
  const prompt=storyEditPrompt(request,3),data=brief(request);
  assert.equal(data.source,story);
  assert.equal(data.events[0].action,story);
  assert.equal(data.events[0].view,sourceShot.camera_angle);
  assert.equal(data.start_state,'闩未入槽');assert.equal(data.end_state,'闩已落槽');
  assert.deepEqual(data.dialogue,[{speaker:'少女',text:'好了？'}]);
  assert.deepEqual(data.previous_observations,[{observation:'上版门闩被门框遮住'}]);
  assert.equal(data.total_frames,120);assert.equal(data.maximum_frames_per_shot,72);assert.equal(data.program_minimum_special_shot_percent,80);
  for(const kept of ['固定地平线','现场自然光观察','保持原对白','保留她停住两秒','方孔机位','@图片1'])assert(prompt.includes(kept));
  for(const stale of ['上次估算','2.842','2.342','2.234','旧摆位','前段一辆车驶离','后段另一辆车返回','其他段从未到场','下段细节','private/path','上次机械分法','过期提示词','inherited'])assert(!prompt.includes(stale));
  assert.deepEqual(request,before);
});

test('叙事剪辑按当前镜头绑定提供冻结的图号，允许仅片段级绑定及无参考的镜头',()=>{
  const reference=(id:string,n:number)=>({id,alias:'@图片'+n,revision_id:'rev-'+n,name:'图'+n,path:'local-file',revisions:[{id:'older'}]});
  const current={...request,context:{...request.context,adopted_assets:[reference('place',1),reference('actor',2)],
    structured_timeline_candidate:{segment_shots:[{...sourceShot,asset_ids:['outside','actor','actor']},{id:'other',action:'落幕。',asset_ids:[]}]}}};
  const data=brief(current);
  assert.deepEqual(data.formal_assets.map((asset:Record<string,unknown>)=>[asset.id,asset.alias,asset.revision_id]),[['place','@图片1','rev-1'],['actor','@图片2','rev-2']]);
  assert.deepEqual(data.events[0].reference_images,['@图片2']);assert.equal(data.events[1].reference_images,undefined);
  assert(!JSON.stringify(data).includes('local-file'));assert(!JSON.stringify(data).includes('older'));
});

test('只按用户明确锁定的范围回填旧镜数或时长，不能将解锁、重编或旧模型建议当成锁定',()=>{
  assert.equal(brief(request).user_locked_prior_timing,undefined);
  assert.equal(brief({...request,instruction:'不要保留上一版镜数。'}).user_locked_prior_timing,undefined);
  const count=brief({...request,instruction:'保留上一版镜数，切点重新编。'}).user_locked_prior_timing;
  assert.deepEqual(count,{count:2});
  const timing=brief({...request,instruction:'上一版切点保持不变。'}).user_locked_prior_timing;
  assert.deepEqual(timing,{cuts:[{id:'inherited',seconds:2.234},{id:'next',seconds:2.766}]});
  const direct=brief({...request,instruction:'固定六镜，第二镜至少半秒。'});
  assert(direct.user_requirements.includes('固定六镜，第二镜至少半秒。'));assert.equal(direct.user_locked_prior_timing,undefined);
});

test('缺少上游分镜时，保留段内计划的事件和机位，旧提示词只在无其他本段故事资料时取用',()=>{
  const only={context:{fps:24,segments:[{duration:2,executionPlan:{part:{shot_plan:[{event:'孩子松手',view:'孩子手心',movement:'静置',duration_sec:1.749}]}}}]}};
  assert.deepEqual(brief(only).events,[{action:'孩子松手',view:'孩子手心',movement:'静置'}]);
  assert(!storyEditPrompt(only).includes('1.749'));
  assert.equal(brief({context:{segments:[{duration:2,prompt:'镜1｜0–2秒｜他走到门前。'}]}}).source,'他走到门前。');
});

const even=[cut('previousA',72),cut('previousB',72)];
const full={...request,context:{...request.context,segments:[{...segment,duration:6}],
  structured_timeline_candidate:{...request.context.structured_timeline_candidate,segment_shots:[sourceShot,{id:'second',action:'少女开口询问。'}]}}};
const unlocked={...full,review_notes:[],instruction:'按本段原著制作。'};

test('只有真实顶满最低镜数、可改镜数、有来源事实和问题反馈的段会要求新增切点',()=>{
  assert.equal(storyEditNeedsCapReview(cuts,24,3),false);
  assert.equal(storyEditNeedsCapReview([cut('a',72)],24,3),false);
  assert.equal(storyEditNeedsCapReview([cut('a',72),cut('b',72)],24),false);
  assert.equal(storyEditNeedsCapReview([cut('a',28),cut('b',28)],24,1.2),true);
  assert(isMechanicallySaturated(full,even,3));
  assert(!isMechanicallySaturated(unlocked,even,3),'普通构图等长未收到问题反馈');
  assert(!isMechanicallySaturated({...unlocked,review_notes:[{shot_id:null,problem:'几何测量超出地面容差。'}]},even,3),'几何问题不要求调整切点');
  assert(!isMechanicallySaturated(request,even,3),'原段 5 秒，当前首稿 6 秒');
  assert(!isMechanicallySaturated(full,cuts,3));
  assert(!isMechanicallySaturated(full,even,undefined));
  const noSource={instruction:'重新拆镜',context:{fps:24,segments:[{duration:6,prompt:'旧稿声称有多个可见变化',executionPlan:{part:{shot_plan:[{event:'先看人'},{event:'再看门'}]}}}]}};
  assert(!isMechanicallySaturated(noSource,even,3));
  const still={instruction:'重编整段。',context:{fps:24,segments:[{duration:6,executionPlan:{localRequest:{shot:{description:'静物始终保持原位。'}}}}]}};
  assert(!isMechanicallySaturated(still,even,3));
});

test('复核专用稿不含旧镜号、旧帧及旧用时；沿用原文中真正锁定的持续时间',()=>{
  const review={...full,review_notes:[{shot_id:'v1s3',problem:'第1、36、72帧车头被遮住，shot03 的第120和144帧无法辨认。'}]};
  const previous=even.map(c=>({...c,cut_reason:'用3秒读懂闩舌，停稳后切旁人反应。'}));
  const prompt=storyEditCapReviewPrompt(review,previous,3),parsed=JSON.parse(prompt.split('\n').at(-1)!);
  assert.equal(parsed.prior_visible_beats.length,2);
  assert.deepEqual(Object.keys(parsed.prior_visible_beats[0]),['visible_action','cut_intent','view']);
  for(const stale of ['previousA','previousB','第1','36','120和144','v1s3','shot03','用3秒'])assert(!prompt.includes(stale),stale);
  assert.match(prompt,/至少 3 镜的独立备选/u);
  assert.match(prompt,/停住两秒/u);
  assert.match(prompt,/车头被遮住/u);
  const schema=storyEditCapReviewSchema(review,previous,3),check=new Ajv().compile(schema);
  assert.equal(schema.properties.cuts.minItems,3);assert(!check({cuts:even}));
  assert.equal(storyEditCapReviewSchema(unlocked,even,3).properties.cuts.minItems,1);
});

test('原稿或用户明确锁定镜数、等拍或连续观察时，打回意见也不能强制增镜。单镜上限及历史问题描述允许重编',()=>{
  for(const instruction of ['本段固定两镜','两镜','本段只用二个镜头','上一版镜数保持不变','本段按等间隔拍摄','两次等节拍','每镜为3秒','每三秒一切','这一段一镜到底','全程同一机位连续观察','本段一次性连续观察','中途不要切换镜头','不改原镜数','这一段不得增加镜头']){
    const locked={...full,instruction};
    assert(!isMechanicallySaturated(locked,even,3),instruction);
    assert.doesNotThrow(()=>assertStoryEditAlternative(locked,even,even,3));
  }
  const protectedSource={...full,context:{...full.context,segments:[{duration:6,executionPlan:{localRequest:{shot:{description:'灯亮，随后熄灭；全程不切镜。'}}}}]}};
  assert(!isMechanicallySaturated(protectedSource,even,3));
  for(const instruction of ['每镜最多3秒。请重编整段。','不要保留上一版镜数。','不要等长。','上一版只有两镜，车头看不清。重新拆拍整段。'])
    assert(isMechanicallySaturated({...full,instruction},even,3),instruction);
});

test('无法以原镜号改名或复述自评通过复核，新增切点须能追溯原文及相邻镜的画面变化',()=>{
  assert.throws(()=>assertStoryEditAlternative(full,even,even.map(c=>({...c,id:c.id+'new'})),3),/至少 3 镜/u);
  const alternate=[
    {...cut('approach',42),action:'少女抬手去拉门闩。'},
    {...cut('wait',30),action:'闩舌停住，少女也停住。',cut_reason:'「她停住两秒」需要先看清手停，再切脸上的反应。'},
    {...cut('speak',72),action:'她开口问。'},
  ];
  assert.doesNotThrow(()=>assertStoryEditAlternative(full,even,alternate,3));
  assert.throws(()=>assertStoryEditAlternative(full,even,alternate.map(c=>({...c,cut_reason:'「她站在车前」不属于这一场。'})),3),/逐字/u);
  assert.throws(()=>assertStoryEditAlternative(full,even,alternate.map(c=>({...c,action:'复制同一动作。',camera:'复制同一机位。'})),3),/相邻镜/u);
  const quotedOnlyAtOld=[{...cut('a',31)},{...cut('b',41)},{...cut('c',72),action:'她开口问。',cut_reason:'「她停住两秒」'}];
  assert.throws(()=>assertStoryEditAlternative(full,even,quotedOnlyAtOld,3),/新增切点/u);
  assert.doesNotThrow(()=>assertStoryEditAlternative(unlocked,even,even,3));
});

test('无参考图和对白的抽象动画从逐字来源判断改切点与观察依据，任意语言的锁定保护同一节拍',()=>{
  const source='A Möbius band twists inward. Its reverse surface opens to white.';
  const note='Re-edit the reveal before the shape opens.';
  const abstract={instruction:note,context:{fps:24,segments:[{duration:6,executionPlan:{localRequest:{shot:{description:source}}}}],adopted_assets:[]}};
  const evidence={visible_changes:['twists inward','opens to white'],recut_request:note,protected_timing:null};
  assert.deepEqual(readStoryEditBasis({cuts:even,timing_basis:evidence}),evidence);
  assert(!readStoryEditBasis({cuts:even,timing_basis:{visible_changes:'bad'}}));
  assert.doesNotThrow(()=>validateStoryEdit({cuts:even,timing_basis:evidence},144,24,3));
  assert(isMechanicallySaturated(abstract,even,3,evidence));
  const openings=[{...cut('fold',72),action:'The fold turns inward.'},
    {...cut('edge',35),action:'The reverse comes into view.',cut_reason:'Move across the fold as the reverse surface opens to white.'},
    {...cut('white',37),action:'White fills the space.'}];
  assert.doesNotThrow(()=>assertStoryEditAlternative(abstract,even,openings,3,evidence));
  const returned={...abstract,review_notes:[{shot_id:'prior',problem:'Frames 1, 36 and 72 leave the reverse surface outside the view.'}]};
  const observation=brief(returned).previous_observations[0].observation;
  assert(!observation.includes('36'));assert(observation.includes('reverse surface'));
  assert(!isMechanicallySaturated(abstract,even,3),'旧稿无真实审片反馈也无语义依据时允许保留等拍');
  assert(!isMechanicallySaturated(abstract,even,3,{...evidence,recut_request:'not in the request'}));
  assert(!isMechanicallySaturated(abstract,even,3,{...evidence,visible_changes:['twists inward','twists']}));
  assert(!isMechanicallySaturated(abstract,even,3,{...evidence,visible_changes:['twists inward','invented']}));
  const spanish='Mantén los dos planos originales.';
  const fixed={...abstract,instruction:note+' '+spanish};
  assert(!isMechanicallySaturated(fixed,even,3,{...evidence,protected_timing:spanish}));
  assert(!isMechanicallySaturated({...abstract,instruction:note+' Keep exactly two shots.'},even,3,evidence));
  const single={...abstract,context:{...abstract.context,segments:[{duration:3,executionPlan:{localRequest:{shot:{description:source}}}}]}};
  assert(!isMechanicallySaturated(single,[cut('solo',72)],3,evidence));
  assert.doesNotThrow(()=>validateStoryEdit({cuts:[cut('solo',72)]},72,24,3));
  const data=brief(abstract);
  assert.deepEqual(data.formal_assets,[]);
  assert.equal(data.dialogue,undefined);
});

test('常规故事措辞不会将气氛描述当成用户重剪要求，无原文支持的节拍或没有图也不会被迫增镜',()=>{
  const instruction='看不清、遮挡和拖延都是这段的主观感受。';
  const value={...full,instruction,review_notes:[]};
  assert(!isMechanicallySaturated(value,even,3));
  const noAction={visible_changes:[],recut_request:null,protected_timing:null};
  assert(!isMechanicallySaturated({...full,review_notes:[{shot_id:'a',problem:'lighting'}]},even,3,noAction));
});
