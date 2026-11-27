export interface FrameCreativeReference {
  id: string;
  type: 'character' | 'scene' | 'prop' | 'atmosphere' | 'form';
  designMode?: 'adapt' | 'preserve';
  name: string;
  note: string;
  imagePath: string;
  /** SHA-256 of the copied source image; used to avoid duplicate project references. */
  contentHash?: string;
  scope?: 'project' | 'asset';
  ownerAssetId?: string;
}

export type FrameCreativeReferenceSnapshot = Pick<FrameCreativeReference,'id'|'type'|'name'|'note'|'imagePath'|'contentHash'|'designMode'>;

export function frameScriptReferenceAssetId(projectId:string,referenceId:string):string {
  return `script-ref:${encodeURIComponent(projectId)}:${encodeURIComponent(referenceId)}`;
}

export function frameScriptReferenceRevisionId(contentHash:string):string {
  return 'script-image:'+contentHash;
}

export function framePlanningScriptReferences(project:ReferenceProject):FrameCreativeReference[] {
  return frameProjectCreativeReferences(project).filter(reference=>reference.type==='scene'||reference.type==='prop');
}

export function frameAllowsReferenceDrafts(project: ReferenceProject, route: 'direct'|'previs'): boolean {
  return route==='direct'&&project.frame?.assetWorkflow==='simple'||framePlanningScriptReferences(project).length>0;
}

/** On project restore both the episode and its source upload may receive a new ID. */
export function restoreFrameScriptReferenceId(value:string,projects:ReadonlyMap<string,string>,references?:ReadonlyMap<string,string>):string|undefined {
  if(!value.startsWith('script-ref:'))return;
  const parts=value.split(':');
  if(parts.length!==3)return;
  try {
    const episode=decodeURIComponent(parts[1]),ref=decodeURIComponent(parts[2]),restored=projects.get(episode);
    if(restored&&ref&&value===frameScriptReferenceAssetId(episode,ref))return frameScriptReferenceAssetId(restored,references?.get(ref)||ref);
  }catch{return undefined;}
}

type ReferenceSubject = {id:string;name:string;aliases?:string[]};
type ReferenceProject = {
  assets?: ReferenceSubject[];
  frame?: {
    assetWorkflow?: 'simple';
    creativeReferences?: FrameCreativeReference[];
    assetReferences?: Record<string,{creativeReferenceIds?:string[];excludedProjectCreativeReferenceIds?:string[]}>;
    referenceAssetHistory?: Record<string,{contentHash:string;type:FrameCreativeReference['type'];assetIds:string[];updatedAt:string}>;
  };
};
const referenceTypeLabels:Record<FrameCreativeReference['type'],string>={character:'角色',scene:'场景',prop:'道具',atmosphere:'氛围',form:'构图'};

export function frameReferenceTypeLabel(type:FrameCreativeReference['type']):string {
  return referenceTypeLabels[type]||referenceTypeLabels.form;
}

export function frameReferenceNameNeedsRepair(reference:Pick<FrameCreativeReference,'id'|'name'|'contentHash'>):boolean {
  const name=reference.name.trim();
  return name===reference.id||(
    name.length>0&&(
      name===reference.contentHash||
      /^[a-f0-9]{32}$/i.test(name)||
      /^[a-f0-9]{64}$/i.test(name)||
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(name)
    )
  );
}

export function frameReferenceNameIsAutomatic(name:string):boolean {
  return /^参考图\s*\d+$/u.test(name.trim())||/^(?:角色|场景|道具|氛围|构图)参考\s*\d+$/u.test(name.trim());
}

export function frameReferenceDefaultName(references:FrameCreativeReference[],index:number,type=references[index]?.type||'form'):string {
  const ordinal=references.slice(0,Math.max(0,index)+1).filter(reference=>reference.type===type).length||1;
  return `${frameReferenceTypeLabel(type)}参考 ${ordinal}`;
}

export function frameReferenceDisplayName(reference:FrameCreativeReference,references:FrameCreativeReference[],index:number):string {
  return frameReferenceNameNeedsRepair(reference)?frameReferenceDefaultName(references,index,reference.type):reference.name;
}

export function frameProjectCreativeReferences(project:ReferenceProject):FrameCreativeReference[] {
  const linked=new Set(Object.values(project.frame?.assetReferences||{}).flatMap(settings=>settings.creativeReferenceIds||[]));
  return (project.frame?.creativeReferences||[]).filter(reference=>reference.scope==='project'||reference.scope===undefined&&!linked.has(reference.id));
}

function referenceSubjectNames(subject:ReferenceSubject):string[] {
  return [subject.name,...(subject.aliases||[])].map(value=>value.trim()).filter(Boolean);
}

function referenceMatchText(reference:FrameCreativeReference):string {
  return `${reference.name} ${reference.note}`.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
}

export function frameCreativeReferenceHistoryKey(reference:Pick<FrameCreativeReference,'contentHash'|'type'>):string|undefined {
  return reference.contentHash?`${reference.type}:${reference.contentHash}`:undefined;
}

export function frameRememberedCreativeReferenceAssetIds(project:ReferenceProject,reference:FrameCreativeReference):string[] {
  const key=frameCreativeReferenceHistoryKey(reference);
  return key?project.frame?.referenceAssetHistory?.[key]?.assetIds||[]:[];
}

function referenceSubjectScore(reference:FrameCreativeReference,subject:ReferenceSubject):number {
  const text=referenceMatchText(reference);
  const note=reference.note.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
  return Math.max(...referenceSubjectNames(subject).flatMap(name=>{
    const normalized=name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
    if(normalized.length<2)return 0;
    if(text.includes(normalized))return normalized.length;
    if(note.length>=2&&(normalized.startsWith(note)||note.startsWith(normalized)))return normalized.length;
    return 0;
  }));
}

function projectReferenceBelongsTo(project:ReferenceProject,kind:'character'|'scene'|'prop',reference:FrameCreativeReference,subject:ReferenceSubject):boolean {
  // Composition references describe framing and spatial relationships, not one
  // identity. They are intentionally shareable across every matching asset.
  if(reference.type==='form')return true;
  const candidates=(project.assets||[]).filter(asset=>{
    const purpose=kind==='character'?'identity':kind==='scene'?'environment':'prop';
    const tagged=asset as ReferenceSubject&{kind?:string;purpose?:string;parentAssetId?:string};
    return asset.id===subject.id||!tagged.parentAssetId&&tagged.kind===kind&&(!tagged.purpose||tagged.purpose===purpose);
  });
  if(candidates.length<=1)return true;
  const ranked=candidates.map(asset=>({id:asset.id,score:referenceSubjectScore(reference,asset)})).sort((left,right)=>right.score-left.score);
  const matched=ranked.filter(item=>item.score>0);
  return matched.length===1&&matched[0].id===subject.id;
}

/** Project references uploaded with the screenplay flow into matching asset work without replacing explicit choices. */
export function frameInheritedCreativeReferenceIds(project:ReferenceProject,kind:'character'|'scene'|'prop'|'atmosphere',subject?:ReferenceSubject):string[] {
  const accepted=new Set(kind==='atmosphere'?['character','scene','prop','atmosphere','form']:kind==='character'?['character','form']:kind==='scene'?['scene','atmosphere','form']:kind==='prop'?['prop','form']:['form']);
  return frameProjectCreativeReferences(project)
    .filter(reference=>accepted.has(reference.type))
    .filter(reference=>!subject||kind==='atmosphere'||reference.type==='atmosphere'||frameRememberedCreativeReferenceAssetIds(project,reference).includes(subject.id)||projectReferenceBelongsTo(project,kind,reference,subject))
    .map(reference=>reference.id);
}

export function frameApplicableProjectCreativeReferenceIds(project:ReferenceProject,kind:'character'|'scene'|'prop'|'atmosphere',subject?:ReferenceSubject):string[] {
  const accepted=new Set(kind==='atmosphere'?['character','scene','prop','atmosphere','form']:kind==='character'?['character','form']:kind==='scene'?['scene','atmosphere','form']:kind==='prop'?['prop','form']:['form']);
  return frameProjectCreativeReferences(project)
    .filter(reference=>accepted.has(reference.type))
    .filter(reference=>!subject||kind==='atmosphere'||reference.type==='atmosphere'||frameRememberedCreativeReferenceAssetIds(project,reference).includes(subject.id)||projectReferenceBelongsTo(project,kind,reference,subject))
    .map(reference=>reference.id);
}

export function frameEffectiveCreativeReferenceIds(project:ReferenceProject,asset:ReferenceSubject&{kind:'character'|'scene'|'prop';purpose?:string}):string[] {
  if(asset.purpose==='atmosphere')return [];
  const previous=project.frame?.assetReferences?.[asset.id];
  const inherited=frameInheritedCreativeReferenceIds(project,asset.kind,asset);
  const excluded=new Set(previous?.excludedProjectCreativeReferenceIds||[]);
  // Every saved ID is an explicit, user-visible selection. Scope only controls
  // whether an image is shared at project level; it must not silently discard
  // a project reference that the user attached to this asset.
  const retained=(previous?.creativeReferenceIds||[]).filter(id=>{
    const reference=project.frame?.creativeReferences?.find(item=>item.id===id);
    return !!reference&&!excluded.has(id);
  });
  return [...new Set([...retained,...inherited.filter(id=>!excluded.has(id))])];
}

/** Labels cannot safely assign every uploaded image when a category has multiple assets. */
export function frameUnboundProjectReferenceIds(project:ReferenceProject,kind:'character'|'scene'|'prop',subject:ReferenceSubject):string[] {
  const settings=project.frame?.assetReferences?.[subject.id];
  const remembered=new Set(frameProjectCreativeReferences(project).filter(reference=>frameRememberedCreativeReferenceAssetIds(project,reference).includes(subject.id)).map(reference=>reference.id));
  const inherited=new Set(frameInheritedCreativeReferenceIds(project,kind,subject));
  const explicitlyResolved=new Set([...(settings?.creativeReferenceIds||[]),...(settings?.excludedProjectCreativeReferenceIds||[])]);
  return frameProjectCreativeReferences(project).filter(reference=>(reference.type===kind||reference.type==='form'||kind==='scene'&&reference.type==='atmosphere')&&!remembered.has(reference.id)&&!inherited.has(reference.id)&&!explicitlyResolved.has(reference.id)).map(reference=>reference.id);
}

export function frameNormalizeReferenceScopes(project:ReferenceProject):void {
  const projectIds=new Set(frameProjectCreativeReferences(project).map(reference=>reference.id));
  for(const reference of project.frame?.creativeReferences||[])if(reference.scope===undefined)reference.scope=projectIds.has(reference.id)?'project':'asset';
}

export function frameCreativeReferenceSnapshots(project:ReferenceProject,ids:string[]):FrameCreativeReferenceSnapshot[] {
  return ids.flatMap(id=>{
    const reference=project.frame?.creativeReferences?.find(item=>item.id===id);
    return reference?[{id:reference.id,type:reference.type,name:reference.name,note:reference.note,imagePath:reference.imagePath,...(reference.contentHash?{contentHash:reference.contentHash}:{}),...(reference.designMode?{designMode:reference.designMode}:{})}]:[];
  });
}
