import {getProject,invoke} from './production-link.js';
import {defaults,stages,stored} from './studio-data.js';
import {signature} from './board-data.js';
import {pendingScriptSkills,saveScriptSkill,scriptSkillIdentity} from './script-skills.js';
import {pacingSeconds} from './pacing-track.js';
import {authoredRuntimeSeconds} from '../../resources/frame/script-runtime.mjs';

const densityNames={relaxed:'舒缓',balanced:'均衡',brisk:'紧凑'};
const types={character:'角色',scene:'场景',prop:'道具',atmosphere:'氛围',form:'构图'};
const keyFor=(map,value)=>Object.keys(map).find(key=>map[key]===value);
const stageIndex=n=>Math.max(0,(n||1)-1);
function settings(value){
  return {duration:value?.targetDurationSec??90,density:densityNames[value?.density]||'均衡',weights:value?.pacing?.stage_weights||[...defaults]};
}
function references(project){
  const linked=new Set(Object.values(project.frame.assetReferences||{}).flatMap(item=>item.creativeReferenceIds||[]));
  return (project.frame.creativeReferences||[]).filter(ref=>ref.scope==='project'||!ref.scope&&!linked.has(ref.id));
}
export function manuscriptReferences(project){
  return references(project).map(r=>({id:r.id,imagePath:r.imagePath,name:r.name,kind:types[r.type],note:r.note||''}));
}
function previewRows(candidate){
  const scenes=new Map(candidate.output.scenes.map(row=>[row.id,row.heading]));
  const source=new Map((candidate.sourceUnits||[]).map(row=>[row.id,row.text]));
  return candidate.output.shots.map(s=>({sceneId:s.scene_id,scene:scenes.get(s.scene_id)||s.scene_id,source:s.source_ids.map(id=>source.get(id)).filter(Boolean).join('\n'),action:s.visual,
    dialogue:s.dialogue.map(row=>row.speaker+'：'+row.text).join('\n'),camera:[s.shot_size,s.camera_angle,s.camera_movement].filter(Boolean).join(' · '),
    sound:s.sound.join(' · '),duration:s.duration_sec,stage:stageIndex(s.stage)}));
}
function adoptedRows(project,candidate){
  const sceneIds=new Map(candidate?.output.shots.map(shot=>[shot.id,shot.scene_id]));
  return project.shots.map(s=>({shotId:s.id,assetIds:s.assetIds,sceneId:sceneIds.get(s.sourceBreakdownShotId),scene:s.scene||s.title,source:s.scriptSegment,action:s.action||s.prompt||'',dialogue:s.dialogue||'',
    camera:[s.shotSize,s.cameraAngle,s.cameraMovement].filter(Boolean).join(' · '),sound:(s.sound||[]).join(' · '),duration:s.duration,stage:stageIndex(s.narrativeStage)}));
}
export function productionManuscript(project,state){
  const frame=project.frame,body=project.script||'',saved=frame.scriptSettings??frame.breakdownSettings,declared=authoredRuntimeSeconds(body);
  const params=settings(saved);
  const durationSource=saved?.durationSource??(params.duration!==90&&params.duration!==declared?'manual':'script');
  const source={body,...params,duration:durationSource==='script'?(declared??params.duration):params.duration,durationSource,refs:manuscriptReferences(project),result:null,skillChoices:null,skillBinding:scriptSkillIdentity(project)};
  const candidates=frame.breakdownCandidates||[];
  const selected=candidates.find(candidate=>candidate.id===frame.selectedBreakdownId);
  const versions=candidates.map((c,i)=>({id:c.id,number:i+1,createdAt:c.createdAt,body:c.sourceText,
    ...(c.stageSheet?{stageSheet:c.stageSheet,rows:[]}:{signature:signature(settings(c.settings)),params:settings(c.settings),rows:previewRows(c),notes:breakdownTimingNote(c)})}));
  const available=state?.breakdownAvailable??(selected?.stageSheet
    ?!!selected.output.scenes.length&&!!selected.sourceText&&selected.sourceText===source.body.trim()
    :project.shots.length>0);
  const current=available&&(selected?.stageSheet||project.shots.length)?(versions.find(v=>v.id===frame.selectedBreakdownId)||{id:frame.selectedBreakdownId||'adopted-shots',number:1}):null;
  if(current){
    if(!versions.includes(current))versions.push(current);
    if(!current.stageSheet){
      current.rows=adoptedRows(project,selected);current.signature=signature(source);current.body=source.body;
    }
    source.result={...(current.stageSheet?{stageSheet:current.stageSheet}:{shots:current.rows.map(s=>[s.scene,s.action])}),
      assets:project.assets.map(a=>[(a.purpose==='atmosphere'?'氛围图':types[a.kind])+' / '+a.name,a.description,a.id])};
  }
  return {source,book:{versions,adopted:current?.id||null},current};
}
export async function syncManuscript(db,project,state){
  const result=productionManuscript(project,state);
  result.source.title=(db?await stored(db,false,null,'script-title'):undefined)??project.title??'';
  if(db)await new Promise((resolve,reject)=>{const tx=db.transaction('studio','readwrite'),store=tx.objectStore('studio');
    store.put(result.source,'script');store.put(result.book,'breakdown-versions');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});
  return result;
}
export async function useBreakdown(project,candidateId){
  const projectId=project.id;
  return invoke('frame.script.breakdown.select',{projectId,candidateId});
}
function breakdownTimingNote(candidate){
  const duration=candidate.settings?.targetDurationSec,weights=candidate.settings?.pacing?.stage_weights;
  if(!Number.isInteger(duration)||duration<1||!Array.isArray(weights)||
    !weights.every(weight=>Number.isInteger(weight)&&weight>=0)||weights.reduce((sum,weight)=>sum+weight,0)!==100)return '';
  const {shots}=candidate.output,budgets=pacingSeconds(duration,weights);
  const actual=new Map();
  for(const shot of shots)actual.set(shot.stage,(actual.get(shot.stage)||0)+shot.duration_sec);
  const notes=budgets.flatMap((seconds,index)=>{
    const delivered=actual.get(index+1)||0;
    return delivered===seconds?[]:[`「${stages[index]||`阶段 ${index+1}`}」设定 ${seconds} 秒，本版 ${delivered} 秒`];
  });
  if(shots.some((shot,index)=>index>0&&shot.stage<shots[index-1].stage))notes.push('本版镜头顺序与叙事阶段顺序有差异');
  return notes.length?`${notes.join('。')}。`:'';
}
async function saveProductionReferences(project,draft,fresh){
  if(draft.refs.some(ref=>!ref.name.trim()))throw Error('请填写参考图名称。');
  const call=(action,fields)=>invoke(action,{projectId:project.id,...fields});
  const original=new Map(references(project).map(ref=>[ref.id,ref]));
  const current=new Map(references(fresh).map(ref=>[ref.id,ref]));
  const retained=new Set(draft.refs.map(ref=>ref.id));
  const conflict=ref=>Object.assign(Error(`参考图「${ref.name}」已在别处修改，当前草稿已保留。`),{referenceConflict:true});
  const fieldsFor=ref=>({name:ref.name.trim(),note:ref.note?.trim()||'',type:keyFor(types,ref.kind)});
  const fields=['name','note','type'];
  const sameImage=(before,after)=>before.imagePath===after.imagePath&&before.contentHash===after.contentHash;
  const updates=new Map(),removals=[];
  for(const [id,before] of original){
    if(retained.has(id))continue;
    const latest=current.get(id);
    if(!latest)continue;
    if(!sameImage(before,latest)||[...fields,'designMode'].some(key=>before[key]!==latest[key]))throw conflict(before);
    removals.push(id);
  }
  for(const ref of draft.refs){
    const before=original.get(ref.id);
    if(!before)continue;
    const desired=fieldsFor(ref),changed=fields.filter(key=>desired[key]!==before[key]);
    if(!changed.length)continue;
    const latest=current.get(ref.id);
    if(!latest||!sameImage(before,latest)||changed.some(key=>latest[key]!==before[key]&&latest[key]!==desired[key]))throw conflict(before);
    const patch=Object.fromEntries(changed.filter(key=>latest[key]!==desired[key]).map(key=>[key,desired[key]]));
    if(Object.keys(patch).length)updates.set(ref.id,patch);
  }
  const knownIds=new Set(current.keys());
  for(const ref of draft.refs){
    if(!ref.id){
      if(!ref.path)throw Error('请重新选择本机参考图片。');
      fresh=await call('frame.references.upload',{...fieldsFor(ref),path:ref.path,scope:'project'});
      const returned=references(fresh);
      let saved=returned.find(r=>!knownIds.has(r.id)&&r.name===ref.name.trim());
      if(!saved&&ref.file){
        const bytes=await crypto.subtle.digest('SHA-256',await ref.file.arrayBuffer());
        const hash=Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
        saved=returned.find(r=>r.contentHash===hash);
      }
      if(!saved)throw Error('参考图未写入项目。');
      knownIds.add(saved.id);ref.id=saved.id;ref.imagePath=saved.imagePath;
      retained.add(saved.id);
    }else if(updates.has(ref.id))fresh=await call('frame.references.update',{...updates.get(ref.id),id:ref.id});
  }
  for(const id of removals)if(!retained.has(id))fresh=await call('frame.references.remove',{id});
  return fresh;
}
export async function saveProductionScript(project,draft,produce,onSourceSaved,onReferenceIssue){
  const id=project.id,call=(action,fields)=>invoke(action,{projectId:id,...fields});
  let fresh=await getProject(id);
  if(fresh.id!==id||fresh.script!==project.script)throw Error('项目原稿已更新，请重新打开剧本核对。');
  const body=draft.body.trim();
  const timing={targetDurationSec:draft.duration,density:keyFor(densityNames,draft.density),pacing:{stage_weights:draft.weights}};
  const sourceChanged=(draft.durationSource==='manual')!==(fresh.frame.scriptSettings?.durationSource==='manual');
  if(body&&(produce||body!==fresh.script||sourceChanged||signature(draft)!==signature(settings(fresh.frame.scriptSettings)))){
    fresh=await call('frame.script.draft',{text:body,expectedText:project.script,timing:{...timing,durationSource:draft.durationSource==='manual'?'manual':'script'}});onSourceSaved(fresh);
  }
  if(pendingScriptSkills(draft)!==null){fresh=await saveScriptSkill(fresh,draft);onSourceSaved(fresh,'skills')}
  let saved;
  try{saved=await saveProductionReferences(project,draft,fresh)}
  catch(error){
    if(!produce||!onReferenceIssue||error.referenceConflict){error.referenceSave=true;throw error}
    saved=await getProject(id);
    onReferenceIssue(error);
  }
  if(!produce)return saved;
  if(saved.script!==body)throw Error('参考图保存期间剧本已更新，未生成分场。');
  const valid=c=>c.sourceText===body;
  const previousIds=new Set((saved.frame.breakdownCandidates||[]).map(item=>item.id));
  const expectedBreakdownId=saved.frame.selectedBreakdownId??null;
  saved=await call('frame.script.breakdown',{...timing,count:1,expectedText:body});
  const choice=saved.frame.breakdownCandidates?.slice().reverse().find(candidate=>!previousIds.has(candidate.id)&&valid(candidate));
  if(!choice)throw Error('分场未生成，请重试。');
  if(saved.script!==body||(saved.frame.selectedBreakdownId??null)!==expectedBreakdownId)return saved;
  return call('frame.script.breakdown.select',{candidateId:choice.id,expectedBreakdownId});
}
