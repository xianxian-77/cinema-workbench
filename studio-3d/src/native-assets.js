import {desktopCall,invoke} from './production-link.js';

const kinds={character:'角色',scene:'场景',prop:'道具'};
const mediaURLs=new Map();
let mediaProject;
async function assetURL(projectId,path){
  if(mediaProject!==projectId){mediaURLs.clear();mediaProject=projectId}
  if(!mediaURLs.has(path)){
    const request=desktopCall('production.asset',{projectId,path}).catch(e=>{if(mediaProject===projectId)mediaURLs.delete(path);throw e});
    mediaURLs.set(path,request);
  }
  return mediaURLs.get(path);
}
export async function nativeAssetRevisionURL(projectId,revision){
  if(revision?.file)return revision.file;
  if(!revision?.imagePath)return undefined;
  return assetURL(projectId,revision.imagePath);
}
export async function nativeAssetEntries(project,{video=false,boundIds}={}){
  const inEpisode=project.assets.filter(a=>
    a.kind==='character'&&!['expression','action'].includes(a.purpose)
    ||a.purpose==='atmosphere'&&a.sourceEpisodeId===project.id&&(video||!a.atmospherePanel)
    ||video&&boundIds?.has(a.id)&&a.purpose!=='atmosphere'&&(a.kind==='scene'||a.kind==='prop'));
  return inEpisode.map(a=>{
    const revisions=a.revisions.map(v=>({...v,name:v.changeRequest||a.name,hasImage:!!v.imagePath}));
    return {id:a.id,projectId:project.id,parentAssetId:a.parentAssetId,kind:a.atmospherePanel?'氛围宫格':a.purpose==='atmosphere'?'氛围图':kinds[a.kind],name:a.name,
      note:a.description,prompt:a.prompt,active:a.adoptedRevisionId,revisions};
  });
}
export function groupNativeAssets(items){
  const parents=new Set(items.filter(a=>a.kind==='角色'&&!a.parentAssetId).map(a=>a.id));
  return items.filter(a=>!parents.has(a.parentAssetId)).map(a=>({...a,branches:items.filter(child=>parents.has(a.id)&&child.parentAssetId===a.id)}));
}
const planCache=new Map();
function planKey(project,id){return 'ink-image-plan:'+JSON.stringify([project.id,id])}
function basis(revisionId){return revisionId?{revisionId,useRevisionAsBase:true}:{useRevisionAsBase:false}}
function signature(asset){return asset.promptReferenceSignature||asset.promptPlan?.fingerprint}
export function atmosphereInputSummary(project,record){
  const plan=record?.promptPlan,basis=plan?.imageBasis,inputs=basis?.inputs;
  if(record?.purpose!=='atmosphere'||plan?.prompt!==record.prompt||!Array.isArray(inputs?.inputImagePaths))return null;
  const labels=inputs.referenceLabels??[
    ...(basis.revisionId?[{kind:'base',name:record.name,version:record.revisions.find(revision=>revision.id===basis.revisionId)?.number}]:[]),
    ...(inputs.creativeReferences||[]).map(reference=>({kind:'scene',name:reference.name})),
    ...(inputs.assetIds||[]).map((id,index)=>{
      const asset=project.assets.find(item=>item.id===id),revisionId=inputs.revisionIds?.[index+(basis.revisionId?1:0)];
      return {kind:'role',name:asset?.name||'历史角色图',version:asset?.revisions.find(item=>item.id===revisionId)?.number};
    }),
  ];
  return {count:inputs.inputImagePaths.length,labels,skippedSceneReferenceNames:inputs.skippedSceneReferenceNames||[]};
}
export function reviewedImagePlan(project,id){
  const record=project.assets.find(a=>a.id===id);
  if(!record?.prompt)return null;
  const basis=record.promptPlan?.prompt===record.prompt?record.promptPlan.imageBasis:undefined;
  if(basis?.inputs)return {baseId:basis.revisionId||null,notes:basis.inputs.notes,prompt:record.prompt,signature:record.promptPlan.fingerprint,boundInputs:true,referenceSummary:atmosphereInputSummary(project,record)};
  const key=planKey(project,id);
  let saved=planCache.get(key);
  try{saved=JSON.parse(localStorage.getItem(key))||saved}catch{}
  const notes=project.frame.assetReferences?.[id]?.notes||'';
  if(saved&&saved.signature===signature(record)&&saved.notes===notes&&saved.prompt===record.prompt&&
      (!saved.baseId||record.revisions.some(r=>r.id===saved.baseId)))return saved;
  if(!record.revisions.length&&signature(record))return {baseId:null,notes,prompt:record.prompt,signature:signature(record)};
  if(!signature(record))return {baseId:null,notes,prompt:record.prompt,manual:true};
  return null;
}
export async function planAssetImage(project,id,baseId,notes){
  const target={projectId:project.id,assetId:id};
  const {selectedProject}=await invoke('workbench.project',{projectId:project.id});
  const references=selectedProject.frame.assetReferences?.[id];
  if(notes!==(references?.notes||'')){
    await invoke('frame.asset.updateReferences',{...target,referenceAssetIds:references?.assetIds||[],
      assetRevisionIds:references?.assetRevisionIds,notes});
  }
  const updated=await invoke('frame.asset.plan',{...target,...basis(baseId),notes});
  const record=updated.assets.find(a=>a.id===id);
  if(!record?.prompt?.trim())throw Error('没有收到图片提示词，请重试。');
  const plan=reviewedImagePlan(updated,id)||{baseId,notes:updated.frame?.assetReferences?.[id]?.notes??notes,prompt:record.prompt,signature:signature(record)};
  const key=planKey(updated,id);planCache.set(key,plan);
  try{localStorage.setItem(key,JSON.stringify(plan))}catch{}
  return {project:updated,plan};
}
export async function submitAssetImage(projectId,id,plan,prompt,{reroll=false}={}){
  if(plan.editSelectedRevision){
    return invoke('assets.generate',{projectId,assetId:id,...basis(plan.baseId),editSelectedRevision:true,changeRequest:prompt});
  }
  const target={projectId,assetId:id};
  const {selectedProject}=await invoke('workbench.project',{projectId});
  const record=selectedProject.assets.find(a=>a.id===id);
  if(!record||record.prompt!==plan.prompt||(!plan.manual&&(signature(record)!==plan.signature||
    (!plan.boundInputs&&(selectedProject.frame.assetReferences?.[id]?.notes||'')!==plan.notes)))){
    throw Error('提示词或参考已更新，请返回并重新核对。');
  }
  if(reroll){
    if(prompt!==record.prompt)throw Error('请先保存提示词修改，再重新生成图片。');
    return invoke('assets.generate',{...target,reroll:true});
  }
  if(prompt!==plan.prompt){
    const updated=await invoke('assets.update',{...target,patch:{prompt},expected:{prompt:plan.prompt}});
    // Keep retries on the reviewed text even if the image service is offline.
    const saved=plan.boundInputs?reviewedImagePlan(updated,id):null;
    if(saved?.boundInputs)Object.assign(plan,saved);
    else{plan.prompt=prompt;delete plan.signature;delete plan.boundInputs;plan.notes=selectedProject.frame?.assetReferences?.[id]?.notes||'';}
    const key=planKey(selectedProject,id);planCache.set(key,plan);
    try{localStorage.setItem(key,JSON.stringify(plan))}catch{}
  }
  return invoke('assets.generate',{...target,...(plan.boundInputs?{}:basis(plan.baseId)),reviewedPrompt:prompt,
    ...(plan.boundInputs&&record.purpose==='atmosphere'?{expectedReferenceFingerprint:plan.signature}:{})});
}
