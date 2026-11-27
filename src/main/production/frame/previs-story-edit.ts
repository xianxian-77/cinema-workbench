import Ajv from 'ajv';
import {sourceCoordinateSystem,validSourceRanges} from '../../../../resources/frame/source-coordinates.mjs';

type Json=Record<string,any>;
export interface StoryEditCut {
  id:string;
  frames:number;
  action:string;
  cut_reason:string;
  audience_cue?:string|null;
  camera:string;
}

// These are the same local ID, frame and shot-count bounds as the Blender scene contract.
const frames={type:'integer',minimum:1,maximum:1800};
const statement={type:'string',pattern:'\\S',maxLength:1500};
export interface StoryEditBasis {
  visible_changes:string[];
  recut_request:string|null;
  protected_timing:string|null;
}

const sourceQuote={type:'string',pattern:'\\S',maxLength:1500};
const optionalQuote={anyOf:[sourceQuote,{type:'null'}]};
const timingBasisSchema={type:'object',additionalProperties:false,required:['visible_changes','recut_request','protected_timing'],properties:{
  visible_changes:{type:'array',maxItems:2,uniqueItems:true,items:sourceQuote},
  recut_request:optionalQuote,protected_timing:optionalQuote,
}};

export function readStoryEditBasis(parsed:unknown):StoryEditBasis|undefined {
  const value=(parsed as {timing_basis?:unknown}|null)?.timing_basis;
  return validBasis(value)?value:undefined;
}

const validBasis=new Ajv({strict:false}).compile<StoryEditBasis>(timingBasisSchema);

export const storyEditSchema={
  type:'object',additionalProperties:false,required:['cuts'],
  properties:{timing_basis:timingBasisSchema,cuts:{type:'array',minItems:1,maxItems:60,items:{
    type:'object',additionalProperties:false,required:['id','frames','action','cut_reason','camera'],
    properties:{id:{type:'string',pattern:'^[A-Za-z][A-Za-z0-9_-]{0,63}$'},frames,action:statement,cut_reason:statement,camera:statement,audience_cue:{anyOf:[statement,{type:'null'}]}},
  }}},
};

const validShape=new Ajv({strict:false,allErrors:true}).compile<{cuts:StoryEditCut[];timing_basis?:StoryEditBasis}>(storyEditSchema);

function frameCap(fps:number,maxSeconds:number):number {
  if(!Number.isFinite(maxSeconds)||maxSeconds<=0)throw new Error('白模单镜上限须为有限正秒数');
  const exact=fps*maxSeconds;
  return Math.floor(exact+4*Number.EPSILON*Math.max(1,exact));
}

export function validateStoryEdit(value:unknown,totalFrames:number,fps:number,maxSeconds?:number):StoryEditCut[] {
  if(!Number.isInteger(totalFrames)||totalFrames<1||totalFrames>1800||!Number.isInteger(fps)||fps<8||fps>60)
    throw new Error('白模剪辑稿的总帧数或帧率超出场景规格');
  if(!validShape(value)){
    const issue=validShape.errors?.[0];
    throw new Error('白模剪辑稿格式无效 '+(issue?.instancePath||'/')+' '+(issue?.message||''));
  }
  const limit=maxSeconds===undefined?totalFrames:frameCap(fps,maxSeconds);
  const ids=new Set<string>();
  let sum=0;
  for(const cut of value.cuts){
    if(ids.has(cut.id))throw new Error('白模剪辑稿镜号重复 '+cut.id);
    if(cut.frames>limit)throw new Error(`白模剪辑稿 ${cut.id} 为 ${cut.frames} 帧，超过单镜上限 ${limit} 帧`);
    ids.add(cut.id);
    sum+=cut.frames;
  }
  if(sum!==totalFrames)throw new Error(`白模剪辑稿共 ${sum} 帧，本段要求 ${totalFrames} 帧`);
  return value.cuts.map(cut=>({...cut}));
}

export function checkStoryEditConformity(cuts:readonly StoryEditCut[],sceneShots:readonly {id:string;startFrame:number;endFrame:number}[]):void {
  if(cuts.length!==sceneShots.length)throw new Error(`白模剪辑稿与场景镜数不符，要求 ${cuts.length} 镜、收到 ${sceneShots.length} 镜`);
  let first=1;
  for(const [index,cut] of cuts.entries()){
    const actual=sceneShots[index],last=first+cut.frames-1;
    if(actual?.id!==cut.id||actual.startFrame!==first||actual.endFrame!==last)
      throw new Error(`白模场景第 ${index+1} 镜应为 ${cut.id} 第 ${first}–${last} 帧，收到 ${actual?.id} 第 ${actual?.startFrame}–${actual?.endFrame} 帧`);
    first=last+1;
  }
}

export function storyEditNeedsCapReview(cuts:readonly StoryEditCut[],fps:number,maxSeconds?:number):boolean {
  return maxSeconds!==undefined&&cuts.length>1&&cuts.every(cut=>cut.frames===frameCap(fps,maxSeconds));
}

// Only reveal the prior quantities when the user's instruction actually refers to them.
function requestedPriorTiming(notes:string[],request:Json) {
  const shots=request.baseline_plan?.plan?.shots;
  if(!Array.isArray(shots)||!shots.length)return;
  const clauses=notes.flatMap(note=>note.split(/[，,。；;！？!?\n]/u));
  const refers=(terms:RegExp)=>clauses.some(clause=>{
    if(/(?:不再|不必|无需|不要|不应|不)(?:沿用|照搬|保留|锁定|维持|保持|固定)/u.test(clause))return false;
    const previous=/(?:上一?版|原版|旧版|原有|原来|现有|既有|之前|原切点|原镜数|原镜长)/u.test(clause);
    const keep=/(?:沿用|照搬|保留|锁定|维持|保持|固定|不变|不动|不改|不调整)/u.test(clause);
    return previous&&keep&&terms.test(clause);
  });
  const frames=refers(/切点|剪切点|镜长|镜头时长|每镜时长|逐镜时长|各镜时长/u);
  if(frames)return {cuts:shots.map(({id,duration_sec}:Json)=>({id,seconds:duration_sec}))};
  if(refers(/镜数|镜头数|分镜数|镜头数量/u))return {count:shots.length};
}

function withoutOldFrameLabels(text:string):string {
  return text
    .replace(/上版实际画面审片意见，重审本镜切点和拍法[：:]\s*/gu,'')
    .replace(/第?\s*\d+(?:\s*(?:[、，,/–—~-]|和|与|到|至)\s*第?\s*\d+)*\s*帧(?:中|时)?/gu,'采样画面中')
    .replace(/\bframes?\s*#?\d+(?:\s*(?:,|and|to|–|-)\s*#?\d+)*/giu,'reviewed image')
    .replace(/\b(?:shot|cut)[_-]?\d+\b|第\s*[一二三四五六七八九十百\d]+\s*镜/giu,'上版画面')
    .trim();
}

export function briefForStoryEdit(request:Json,maxSeconds?:number,requireSource=false) {
  const context=request.context||{},segment=context.segments?.[0]||{};
  const execution=segment.executionPlan||{},local=execution.localRequest||{},part=execution.part||{};
  const timeline=context.structured_timeline_candidate||{},production=timeline.production_context||{};
  const localShots:Json[]=local.production_context?.approved_shots||[];
  const adopted:Json[]=timeline.segment_shots?.length?timeline.segment_shots:localShots;
  const scoped=new Map(localShots.map(shot=>[shot.id,shot]));
  const formalAssets=(context.adopted_assets??[]).map(({id,revision_id,alias,name,kind,purpose,reference_notes}:Json)=>({
    id,revision_id,alias,name,kind,purpose,reference_notes,
  }));
  const aliases=new Map<string,string>(formalAssets.map((asset:Json)=>[asset.id,asset.alias]));
  const events=adopted.map(shot=>{
    const owned=scoped.get(shot.id);
    // A source shot may straddle segments. Use only the action allocated to this segment.
    const action=owned?.authority==='source_range_events_only'?owned.owned_source_text||owned.action:shot.action;
    const assetIds:string[]=Array.isArray(shot.asset_ids)?shot.asset_ids:[];
    const references=[...new Set(assetIds.map(id=>aliases.get(id)).filter(Boolean))];
    return {source_id:shot.id,action,size:shot.shot_size,view:shot.camera_angle,movement:shot.camera_movement,special_camera:shot.special_camera,
      ...(references.length?{reference_images:references}:{})};
  });
  const script=context.script_text,ranges=segment.sourceAbsoluteRanges,coordinates=segment.sourceCoordinateSystem;
  const exact=typeof script==='string'&&coordinates?.sourceHash===sourceCoordinateSystem(script).source_hash&&validSourceRanges(script,ranges)
    ?ranges.map(range=>script.slice(range.start,range.end)).join('\n'):undefined;
  const fallbackPlan:Json[]=local.shot_plan||part.shot_plan||[];
  const upstream=events.length?events:fallbackPlan.map(({event,view,movement})=>({action:event,view,movement}));
  const source=exact||local.shot?.description||[...new Set(adopted.map(shot=>{
    const owned=scoped.get(shot.id);
    return owned?.owned_source_text||shot.source_text;
  }).filter(Boolean))].join('\n');
  const notes=(request.review_notes||[]).filter((note:Json)=>note.problem&&note.problem!==request.instruction&&
    (note.shot_id||note.problem.startsWith('上版实际画面审片意见')))
    .map((note:Json)=>({observation:withoutOldFrameLabels(note.problem)}));
  const cameras=production.camera_constraints||local.production_context?.camera_constraints||{};
  const fps=context.fps||24;
  // The older direct-prompt route may have only compiled shot headers and prose.
  // Strip its generated index/time labels if this is the sole remaining story source.
  const legacy=source||upstream.some(event=>event.action)?undefined:
    (part.brief||execution.brief||local.segment_brief||segment.prompt||'').replace(/^镜\s*\d+\s*[｜|]\s*\d+(?:\.\d+)?\s*[–—-]\s*\d+(?:\.\d+)?\s*秒\s*[｜|]\s*/gmu,'');
  const requirements:string[]=[...new Set<string>([request.instruction,context.notes,local.notes,production.notes].filter(note=>typeof note==='string'&&note.trim()))];
  return {
    title:segment.title,source:source||(requireSource?undefined:legacy),start_state:segment.startState||part.start_state,end_state:segment.endState||part.end_state,
    dialogue:segment.sourceDialogue??timeline.source_dialogue??local.source_dialogue?.map(({speaker,text}:Json)=>({speaker,text}))??local.shot?.dialogue,
    events:upstream,project_style:local.project_style,camera_style:request.camera_style,
    formal_assets:formalAssets,
    user_requirements:requirements,user_locked_prior_timing:requestedPriorTiming(requirements,request),
    previous_observations:notes,total_frames:Math.round(segment.duration*fps),fps,
    ...(maxSeconds===undefined?{}:{maximum_frames_per_shot:frameCap(fps,maxSeconds)}),
    ...(cameras.minSpecialShotPercent>0?{program_minimum_special_shot_percent:cameras.minSpecialShotPercent,camera_budget:timeline.camera_budget}:{}),
  };
}

const timeAfterAction='逐镜核对最后一次可见变化至切出的时间。动作正在进行、已落定待辨认、摄影逐步揭示空间，三者各需要多久？同一静态视点下相邻镜若重复交代同一结果，将可调时间还给尚未展开的事件。原稿要求静候、屏息或定格时，在 cut_reason 写清观看意图和停止条件；静止物体保持落定。';

export function storyEditPrompt(request:Json,maxSeconds?:number):string {
  return [
    '请为本段做剪辑决策。先找出动作发起、反应、信息揭示与结果，决定观众在哪一帧已经看清、何时需要换观察位置。连续动作可用同一镜承接，一个事件有不同可读变化时也可分镜。',
    '按本段原文与对白顺序排 cuts。action 写画面中谁或什么如何变化，camera 交代观察位置、具体参照物与目标，cut_reason 说明切入承接什么、在什么可见变化后切出或结束，以及所需用时。保持明确的动作持续时间、用户锁定的镜数/镜长及连续表演。',
    '用 audience_cue 标出本段关系发生转折、前因或结果必须独立看懂的关键镜，写出观众此时能从画面辨认的变化；有意隐去的事情只写当下应见的线索。其余镜填 null。',
    timeAfterAction,
    '场内来源事件和已采用拍法须得到覆盖。来源编号用于认出事件，实际镜号自行编排。特殊机位按全片镜数计，结合本段要求与已完成镜头选择。',
    '本段没有人物、对白或参考图时，以原作的形态、空间、光色、声音或节拍变化为准。若一个持续状态需要同一视点观看，可保留整镜。',
    '填写 timing_basis。visible_changes 按剧情读法从本段原文逐字摘录两处能够分别辨认的状态变化；只有一处时只给一处或留空。recut_request 仅在当前用户要求更改切点或节奏时逐字引述该要求。protected_timing 逐字引述用户或原稿明确锁定的镜数、等拍、固定切点或连续观察要求。没有相关要求填 null，保留引文原语言。',
    '用整数帧分配各镜，合计等于 total_frames，每镜在给定上限内。所有镜时长从其内容推导，既不机械填满上限，也不刻意凑非等长数列。按顺序返回完整的 cuts。',
    JSON.stringify(briefForStoryEdit(request,maxSeconds)),
  ].join('\n');
}

type EditBrief=ReturnType<typeof briefForStoryEdit>;

function lockedCutting(brief:EditBrief):boolean {
  if(brief.user_locked_prior_timing)return true;
  // The spoken lines themselves do not set a cutting rule.
  let source=brief.source||'';
  for(const line of brief.dialogue||[])if(line.text)source=source.replace(line.text,'');
  const number='(?:\\d+(?:\\.\\d+)?|[零一二两三四五六七八九十百]+)';
  const count=new RegExp('(?:(?:只(?:许|能|要|拍|用|保留)|锁定|保留|限定|固定|严格|共|须|必须|要求|规定|指定|不得超过|至多|最多|控制在|本段(?:为|用|拍成))[^，。；]{0,8}'+number+'(?:个)?(?:分?镜头|镜)(?!内)|'+number+'(?:个)?(?:分?镜头|镜)(?:到底|不变|不动|为限|封顶))','u');
  const perShot=new RegExp('(?:每(?:一)?镜|各镜|每个镜头)[\\s均各都为是]{0,5}'+number+'\\s*(?:帧|秒)|每'+number+'秒(?:一切|一镜|切(?:换)?一镜)','u');
  const englishLock=/\b(?:one (?:continuous|unbroken|uninterrupted) (?:shot|take)|(?:single|one) take|one[- ]shot|do not cut|without (?:a cut|cutting)|(?:keep|preserve|exactly|only|at most|limit to|fixed at)\s+(?:the (?:existing |original )?number of shots|the (?:existing |original )?cuts|(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten) (?:shots|cuts|takes))|(?:equal[- ]length|evenly[- ]spaced) (?:shots|cuts|beats))\b/iu;
  return [...brief.user_requirements,source].some(text=>text.split(/[，,。；;！？!?\n]/u).some((clause:string)=>{
    if(/不(?:再|必|应|用|要|需|可)?(?:一律|全部|继续)?(?:机械|按)?(?:等时|等长|均分|平均|等分|等节拍|一镜到底|锁定|固定|套用|沿用|保留)|打破(?:原有|原来)?(?:等长|均匀)|放开(?:原有|原来)?镜数/u.test(clause))return false;
    const untimed=clause.replace(/(?:每(?:一)?镜|各镜|每个镜头)(?:均|都)?(?:最多|最长|不超过|不得超过|上限(?:为)?|≤)\s*[\d.零一二三四五六七八九十]+\s*秒/gu,'');
    return englishLock.test(untimed)||count.test(untimed)||perShot.test(untimed)||
      /^(?:\s*(?:本段|全段|全片)?\s*)(?:[\d一二两三四五六七八九十百]+)(?:个)?(?:镜|镜头)(?:[。\s]|$)|保护(?:上版|原)?(?:镜数|切点)|(?:不动|不改|不增减)(?:上版|原有|现有|原)?(?:镜数|切点|镜头数)|(?:不拆|不可拆|不得拆|不能拆|不许拆)(?:分|开)?(?:这段|该段|本段|该动作|这一动作|这个动作|连续动作)|(?:单次|一次性|一次)(?:的)?连续(?:观察|观看|拍摄)/u.test(untimed)||
      /一镜到底|一个(?:连续)?镜头(?:拍完|到底)|全程(?:同一|单一|一个)机位|(?:全程|必须|始终)(?:只用|保持)?(?:单一|同一)?(?:连续观察|连续观看|连续拍摄)|(?:全程|中途|必须|禁止|不得|不要|不许|不能|不准)(?:不)?(?:中断(?:观察|拍摄)?|切(?:换镜头|开|镜|换机位))|(?:不|不得)(?:加|增|添|增加)(?:新)?镜(?:头)?/u.test(untimed)||
      /(?:保持|固定|维持|锁定|按|采用|要求|必须|严格|指定)(?:原有|原来|上一版|既有)?(?:等长|等时|等间隔|均匀|等距|等分|等节拍|平均分配)|(?:每镜|各镜|镜头)(?:时长)?(?:均|须|都|保持|必须)?(?:等长|等时|相等|相同)|(?:次|拍|镜)等(?:节拍|节奏|间隔|长|分)|(?:切点|镜数|镜长|镜头数)(?:须|必须|要|保持|维持)?(?:不变|不动|固定|锁定)/u.test(untimed);
  }));
}

function requiresAlternate(brief:EditBrief,cuts:readonly StoryEditCut[],maxSeconds:number,basis?:StoryEditBasis):boolean {
  if(!storyEditNeedsCapReview(cuts,brief.fps,maxSeconds)||!brief.source||cuts.length>=60||
    brief.total_frames<=cuts.length||cuts.length!==Math.ceil(brief.total_frames/frameCap(brief.fps,maxSeconds))||
    cuts.reduce((sum,cut)=>sum+cut.frames,0)!==brief.total_frames||lockedCutting(brief))return false;
  const reported=brief.previous_observations.length>0;
  if(!basis){
    // Legacy first drafts predate semantic evidence. Restrict forcing to two adopted events and a real review return.
    const actions=new Set(brief.events.map(event=>event.action?.trim()).filter(Boolean));
    return reported&&actions.size>1;
  }
  // The editor reads the meaning. The host checks attribution instead of guessing it from scene vocabulary.
  const requirements=brief.user_requirements;
  const protectedText=basis.protected_timing?.trim();
  if(protectedText&&[brief.source,...requirements].some(text=>text.includes(protectedText)))return false;
  const requested=basis.recut_request?.trim();
  if(!reported&&!(requested&&requirements.some(text=>text.includes(requested))))return false;
  const evidence=basis.visible_changes.map(text=>text.trim());
  if(evidence.length!==2||evidence.some(text=>!text||!brief.source!.includes(text)))return false;
  const [first,second]=evidence;
  // Nested excerpts may describe the same instant twice. Distinct occurrences must be separable in the source.
  return brief.source.indexOf(second,brief.source.indexOf(first)+first.length)>=0||
    brief.source.indexOf(first,brief.source.indexOf(second)+second.length)>=0;
}

export function isMechanicallySaturated(request:Json,cuts:readonly StoryEditCut[],maxSeconds?:number,basis?:StoryEditBasis):boolean {
  return maxSeconds!==undefined&&requiresAlternate(briefForStoryEdit(request,maxSeconds,true),cuts,maxSeconds,basis);
}

export function storyEditCapReviewSchema(request:Json,cuts:readonly StoryEditCut[],maxSeconds:number,basis?:StoryEditBasis):typeof storyEditSchema {
  if(!isMechanicallySaturated(request,cuts,maxSeconds,basis))return storyEditSchema;
  return {...storyEditSchema,properties:{...storyEditSchema.properties,cuts:{...storyEditSchema.properties.cuts,minItems:cuts.length+1}}};
}

export function assertStoryEditAlternative(request:Json,original:readonly StoryEditCut[],reviewed:readonly StoryEditCut[],maxSeconds:number,basis?:StoryEditBasis):void {
  const brief=briefForStoryEdit(request,maxSeconds,true);
  if(!requiresAlternate(brief,original,maxSeconds,basis))return;
  if(reviewed.length<=original.length)throw new Error(`这份备选仍是最低镜数。请给出至少 ${original.length+1} 镜，在原文可见变化或观察关系改变处增设切点。`);
  const previousBoundaries=new Set<number>();
  let boundary=0;
  for(const cut of original){boundary+=cut.frames;previousBoundaries.add(boundary);}
  boundary=0;
  for(let index=0;index+1<reviewed.length;index++){
    const outgoing=reviewed[index],incoming=reviewed[index+1];
    boundary+=outgoing.frames;
    if(previousBoundaries.has(boundary)||(outgoing.action===incoming.action&&outgoing.camera===incoming.camera))continue;
    const reasons=outgoing.cut_reason+'\n'+incoming.cut_reason;
    const quotes=Array.from(reasons.matchAll(/「([^「」]+)」|“([^“”]+)”|"([^"]+)"/gu),match=>(match[1]||match[2]||match[3]).trim());
    if(quotes.some(quote=>quote&&brief.source!.includes(quote)))return;
    if(basis?.visible_changes.some(quote=>quote.trim()&&brief.source!.includes(quote)&&reasons.includes(quote)))return;
  }
  throw new Error('请在新增切点相邻镜的 cut_reason 中用「」逐字引述本段原文，说明切换前后的可见动作或观察关系，并将变化落实在这两镜的 action 或 camera。');
}

export function storyEditCapReviewPrompt(request:Json,cuts:readonly StoryEditCut[],maxSeconds:number,basis?:StoryEditBasis):string {
  const brief=briefForStoryEdit(request,maxSeconds,true),required=requiresAlternate(brief,cuts,maxSeconds,basis);
  const untimed=(value:string)=>withoutOldFrameLabels(value)
    .replace(/(?:用|历时|持续|时长|停留)?\s*\d+(?:\.\d+)?\s*秒/gu,'').trim();
  const material=cuts.map(cut=>({visible_action:untimed(cut.action),cut_intent:untimed(cut.cut_reason),view:untimed(cut.camera)}));
  const minimum=Math.ceil(brief.total_frames/frameCap(brief.fps,maxSeconds));
  return [
    '请独立设计本段的备选剪辑。先从原文寻找一次状态变化、反应或需要换观察关系才能读懂的瞬间，决定前一镜观众先看到什么、下一镜揭示什么。既有稿仅给出可见动作与拍摄意图，镜号及帧数自行编排。',
    `本段共 ${brief.total_frames} 帧，每镜最多 ${frameCap(brief.fps,maxSeconds)} 帧，因此数学上至少需要 ${minimum} 镜。上限用于保护单镜时长。原稿、对白、连续动作及明确的锁镜要求优先。`,
    required?`上一稿以最低镜数将每镜铺满，且有待解决的叙事或画面问题。给出至少 ${minimum+1} 镜的独立备选。择一处原文支持的变化，把发生前与发生后、或需要不同观察位置的画面分别拍清。新增切点处在相邻镜的 cut_reason 中用「」逐字引用本段原文短句，说明该处更换观察的原因。禁止为填镜数重复动作或凭空添戏。`:
       '如原文确需同次连续观察、均等节拍，或已明确锁定切点，保留其镜数及用时。在各镜 cut_reason 中说明动作和切点依据。',
    timeAfterAction,
    '将每镜的整数帧合计到本段总帧数，按原 schema 返回完整 cuts。',
    JSON.stringify({brief,prior_visible_beats:material}),
  ].join('\n');
}
