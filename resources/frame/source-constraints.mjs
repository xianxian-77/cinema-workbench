const numberValue = value => {
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value);
  const digits = {零:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
  if (value === '十') return 10;
  if (value.includes('十')) {const [tens,ones]=value.split('十');return (digits[tens]||1)*10+(digits[ones]||0);}
  return digits[value];
};
const quantity = '[\\d.零一二两三四五六七八九十]+';
const negated = text => /(?:不|无|没有|不得|禁止|避免|无需|勿|未)(?:使用|添加|出现|播放|加入|安排|显示)?\s*$/u.test(text);
const positiveMatch = (text, pattern) => [...text.matchAll(pattern)].some(match=>!negated(text.slice(Math.max(0,match.index-12),match.index)));
const staticEvent = /静止|静立|站立不动|保持不动|一动不动|纹丝不动|停住|保持静止/u;
const clauseBoundary = /[。！？!?；;，,\n\r]/u;
// A requirement to specify a one-take exception later is not that exception.
// Match the entire qualifier: “需单独说明时长” still requires the stated one take.
const deferredOneTake = /^\s*[（(]?\s*(?:须|需(?:要)?|必须|应(?:当)?)\s*(?:另行|单独|额外)\s*(?:明确|说明|指定|确认|声明)(?:要求|是否(?:采用|使用))?\s*[）)]?\s*$/u;

/** Constraints are derived from source, never accepted from model assertions. */
export function sourceConstraints(request) {
  const units = request.source_units || [{id:'source',text:request.source_script?.text || request.shot?.description || ''}];
  const allIds = units.map(unit=>unit.id);
  const inputs = [...units.map(unit=>({...unit,origin:'script'})),...(request.notes?[{id:'current-notes',text:request.notes,origin:'notes'}]:[])];
  const constraints = [];
  const add = (unit,kind,value,global=false) => {
    const identity=JSON.stringify([unit.id,kind,value]);
    if(constraints.some(item=>item.identity===identity))return;
    constraints.push({identity,id:'C'+String(constraints.length+1).padStart(4,'0'),kind,source:{unit_id:unit.id,text:unit.text,origin:unit.origin},value,scope:global?'program':'source',unit_ids:global?allIds:[unit.id]});
  };
  for (const unit of inputs) {
    let text=unit.text;
    const speech=(request.source_dialogue||[]).filter(line=>line.unit_id===unit.id);
    for(const line of [...authoredDialogue(text),...speech])text=text.replace(line.text,' '.repeat(line.text.length));
    for (const match of text.matchAll(/(?:屏幕文字|画面文字|字幕|叠字|屏幕显示|屏幕上(?:写着|显示))\s*[:：为]?\s*[“「『"']([^”」』"'\n]+)[”」』"']/gu)) {
      if (!negated(text.slice(Math.max(0,match.index-12),match.index))) add(unit,'screen_text',match[1]);
    }
    text=text.replace(/[“「『"']([^”」』"'\n]+)[”」』"']/gu,match=>' '.repeat(match.length));
    for(const match of text.matchAll(/一镜到底|单一长镜头|全片不切镜/gu)){
      // Scope cannot borrow “每段” from an earlier clause. Keep the existing
      // conditional window so “如果需要，一镜到底” remains conditional.
      const prefix=text.slice(Math.max(0,match.index-16),match.index),scopePrefix=prefix.split(clauseBoundary).at(-1),suffix=text.slice(match.index+match[0].length).split(clauseBoundary)[0];
      if(!negated(prefix)&&!/(?:除|除了|若|如果)[^。；;]{0,12}$/u.test(prefix)&&!/^\s*(?:外|不是必须|可选|仅供参考)/u.test(suffix)&&!deferredOneTake.test(suffix))add(unit,'one_take',/(?:每段|各段|每个片段)/u.test(scopePrefix)?'per_segment':1,true);
    }
    if (/(?:无|不加|不要|不得添加|禁止使用|不使用|没有)(?:任何)?(?:配乐|音乐)|(?:配乐|音乐)\s*[:：]\s*无/u.test(text)) add(unit,'no_music','none',true);
    for (const match of text.matchAll(new RegExp(`([^。！？!?；;：:\\n]{1,45}?(?:静止|静立|保持不动|一动不动|站立不动|停住|凝视|等待|奔跑|行走|走路))\\s*(?:持续|保持|约)?\\s*(${quantity})\\s*(秒|分钟)`,'gu'))) {
      const seconds=numberValue(match[2])*(match[3]==='分钟'?60:1);
      if(Number.isFinite(seconds)&&seconds>0)add(unit,'event_duration',JSON.stringify({event:match[1].trim(),seconds}));
    }
    for (const match of text.matchAll(new RegExp(`([^。！？!?；;：:\\n]{0,20}?(?:钟|铃|敲门|枪|掌|鼓))\\s*(?:响|声|敲响|响起|敲击|击打)?\\s*(${quantity})\\s*(?:声|次|下)`,'gu'))) {
      const count=numberValue(match[2]);
      if(Number.isFinite(count)&&count>0)add(unit,'sound_count',JSON.stringify({event:match[1].trim(),count}));
    }
  }
  return constraints.map(({identity,...constraint})=>constraint);
}

function applies(constraint, ids) {return constraint.scope==='program'||!ids||constraint.unit_ids.some(id=>ids.includes(id));}
function sourceError(constraint, detail, path) {
  return {code:'source_constraint.'+constraint.kind,path,source:constraint.source,constraint_id:constraint.id,message:`${detail}；原文 ${constraint.source.unit_id}「${constraint.source.text}」`};
}
function musicPresent(text) {
  return positiveMatch(text, /(?:配乐渐入|背景音乐响起|音乐渐入)/gu) ||
    [...text.matchAll(/(?:配乐|音乐)\s*[:：]\s*([^。；;\n]+)/gu)].some(match=>! /^(?:无|不|没有|禁止|静音|关闭|none\b)/iu.test(match[1]));
}
function eventPattern(event) {
  if (/钟/u.test(event)) return /钟(?:响|声)|敲钟|钟鸣/gu;
  if (/铃/u.test(event)) return /铃(?:响|声)|响铃/gu;
  if (/敲门/u.test(event)) return /敲门/gu;
  if (/枪/u.test(event)) return /枪(?:响|声)|开枪/gu;
  if (/掌/u.test(event)) return /掌声|鼓掌|拍掌/gu;
  return /鼓声|击鼓|敲鼓/gu;
}

/** Passing text checks never certify generated frames, speech, sound or actual cuts. */
export function validateSourceConstraints(value, request, {phase='program',sourceUnitIds,sourceRanges,kinds}={}) {
  const whole=sourceConstraints(request);
  const scoped=sourceRanges?sourceConstraints(segmentSourceRequest(request,{source_unit_ids:sourceUnitIds,source_ranges:sourceRanges})):whole;
  const constraints=[...whole.filter(constraint=>constraint.scope==='program'),...scoped.filter(constraint=>constraint.scope!=='program'&&(!sourceRanges||constraint.kind!=='event_duration'))].filter(constraint=>applies(constraint,sourceUnitIds)&&(!kinds||kinds.includes(constraint.kind)));
  const errors=[],checks=[];
  const segments=phase==='segment'?[{output:value,source_unit_ids:sourceUnitIds}]:value.segments||[];
  for(const constraint of constraints){
    const relevant=segments.filter(segment=>applies(constraint,segment.source_unit_ids));
    const timeline=relevant.flatMap(segment=>segment.output?.timeline || segment.timeline || []);
    const plans=relevant.flatMap(segment=>segment.shot_plan || []);
    const path=phase==='segment'?'/timeline':'/segments';
    let checked=false;
    const reject=message=>errors.push(sourceError(constraint,message,path));
    if(constraint.kind==='one_take'){
      const counts=relevant.map(segment=>(phase==='outline'?segment.shot_plan:segment.output?.timeline||segment.timeline)?.length);
      if(constraint.value==='per_segment'){
        if(counts.some(count=>count>1))reject('明确每段一镜到底，但片段内安排了多个镜头');
        else checked=counts.length>0&&counts.every(count=>count===1);
      }else if(relevant.length>1 || (phase==='outline'?plans.length:timeline.length)>1)reject('明确一镜到底被拆为多个视频段或镜头');
      else checked=phase==='outline'?plans.length===1:timeline.length===1;
    }
    if(phase!=='outline'&&constraint.kind==='no_music'){
      const audio=timeline.map(shot=>shot.audio||'').join('\n');
      if(musicPresent(audio))reject('明确无配乐，却安排了音乐');
      else checked=/(?:无|不加|不要|不使用|没有)(?:配乐|音乐)|(?:配乐|音乐)\s*[:：]\s*无/u.test(audio);
    }
    if(phase!=='outline'&&constraint.kind==='screen_text'){
      const policies=timeline.map(shot=>shot.text_policy||'');
      const preserved=policies.some(text=>{
        const offset=text.indexOf(String(constraint.value));
        return offset>=0&&!/(?:不显示|不出现|去掉|删去|禁止)[^。；;]{0,12}$/u.test(text.slice(0,offset));
      });
      if(!preserved)reject(`缺少明确要求的画面文字「${constraint.value}」`);
      else checked=true;
    }
    if(constraint.kind==='event_duration'){
      const {event,seconds}=JSON.parse(constraint.value);
      const shots=phase==='outline'?plans:timeline;
      const matching=shots.filter(shot=>{
        const action=shot.action||shot.event||'';
        return staticEvent.test(event)?staticEvent.test(action):action.includes(event);
      });
      if(matching.length){
        const duration=matching.reduce((sum,shot)=>sum+(Number.isFinite(shot.duration_sec)?shot.duration_sec:shot.end_sec-shot.start_sec),0);
        if(!Number.isFinite(duration)||Math.abs(duration-seconds)>0.001)reject(`明确事件「${event}」须保留 ${seconds} 秒，当前为 ${duration} 秒`);
        else checked=true;
      }else if(staticEvent.test(event)&&shots.some(shot=>positiveMatch(shot.action||shot.event||'',/推开|走向|离开|奔跑|跑向|走动|移动|转身/gu)))reject(`明确静止事件「${event}」被改成移动动作`);
    }
    if(phase!=='outline'&&constraint.kind==='sound_count'){
      const {event,count}=JSON.parse(constraint.value);
      const audio=timeline.map(shot=>shot.audio||'').join('\n');
      if(positiveMatch(audio,eventPattern(event))){
        const pattern=new RegExp(`(?:${eventPattern(event).source})[^。；;\\n]{0,12}?(${quantity})\\s*(?:声|次|下)`,'gu');
        const counts=[...audio.matchAll(pattern)].filter(match=>!negated(audio.slice(Math.max(0,match.index-12),match.index))).map(match=>numberValue(match[1]));
        const actual=counts.reduce((sum,value)=>sum+value,0);
        if(counts.length&&actual!==count)reject(`音效「${event}」明确要求 ${count} 次，当前为 ${actual} 次`);
        else checked=counts.length>0&&actual===count;
      }else if(/安静|无音效|没有声音|全程静音/u.test(audio))reject(`明确音效「${event}」${count} 次被删除或静音`);
    }
    checks.push({constraint_id:constraint.id,status:checked?'text_checked':'unresolved',detail:checked?'仅核对文本中的安排；实际声画仍须人工核验。':'当前文本不能确定满足此原文要求，须人工对照核验，不能视为内容通过。'});
  }
  return {valid:errors.length===0,errors,review:{scope:'text_only',status:'advisory',constraints,checks},warnings:constraints.map(constraint=>`原稿约束待人工核验 ${constraint.source.unit_id}「${constraint.source.text}」：${constraint.kind}；文本检查不证明实际声画。`)};
}
import {authoredDialogue} from './authored-dialogue.mjs';
import {segmentSourceRequest} from './source-ranges.mjs';
