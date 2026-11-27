import {promises as fs} from 'node:fs';
import type {PrevisGeometryCheck as Rule,PrevisObject,PrevisScene} from '../../shared/previs-render-types';
import type {ProjectScaleAnchor} from '../../shared/project-framework';

type ActorState={actor_id:string;start_support?:string|null;end_support?:string|null};
export interface GeometryContext {
  anchors?:ProjectScaleAnchor[];
  assets?:Array<{id:string;name:string;aliases?:string[]}>;
  plan?:{assets?:Array<{proxy_id:string;source_asset_id:string|null;label:string}>;shots?:Array<{id:string;actor_states?:ActorState[]}>};
}
const metricTolerance=(size:number)=>Math.max(1e-10,size*.005);
function key(r:Rule){
  const ids=r.kind==='collision'?[r.subjectId,r.otherId].sort():[r.subjectId,r.otherId];
  return JSON.stringify([r.kind,...ids,r.kind==='collision'?null:r.axis,r.start,r.end,r.expectedMeters]);
}

/** Materialize measurable constraints independent of what the planner remembered to request. */
export function preparePrevisGeometry(input:PrevisScene,context:GeometryContext={}):PrevisScene {
  const scene=structuredClone(input),objs=scene.objects,byId=new Map(objs.map(o=>[o.id,o]));
  const thickness=(o:PrevisObject)=>Math.min(...o.dimensions)*scene.unitScale;
  const rules=new Map<string,Rule>();
  function add(rule:Rule){
    // A permissive model-authored tolerance must not mask an incorrect mesh.
    let size=rule.kind==='dimension'?rule.expectedMeters:thickness(byId.get(rule.subjectId)!);
    if(rule.kind!=='dimension')size=Math.min(size,thickness(byId.get(rule.otherId)!));
    const normalized={...rule,toleranceMeters:Math.min(rule.toleranceMeters,metricTolerance(size))};
    const prior=rules.get(key(rule));
    if(!prior||normalized.toleranceMeters<prior.toleranceMeters)rules.set(key(rule),normalized);
  }
  const assetRoots=new Set((context.plan?.assets||[]).map(asset=>asset.proxy_id));
  for(const part of objs){
    if(!part.physicalOwnerId)continue;
    const owner=byId.get(part.physicalOwnerId);
    const mapped=context.plan?.assets?.find(asset=>asset.proxy_id===owner?.id);
    if(!owner||context.plan&&(!mapped?.source_asset_id||assetRoots.has(part.id)||
      context.assets&&!context.assets.some(asset=>asset.id===mapped.source_asset_id)))
      throw new Error('白模部件只能归属于当前计划实际采用的角色，独立资产不可合并：'+part.id);
  }
  const actors=(context.plan?.assets||[]).filter(a=>byId.get(a.proxy_id)?.role==='actor');
  function belongsTo(contact:PrevisObject,actor:PrevisObject,surfaceId:string):boolean{
    let parent:PrevisObject|undefined=contact;
    while(parent){
      if(parent.id===actor.id)return true;
      if(parent.physicalOwnerId)return parent.physicalOwnerId===actor.id;
      const parentId=parent.id;
      if(actors.some(a=>a.proxy_id===parentId))return false;
      parent=parent.parentId?byId.get(parent.parentId):undefined;
    }
    // Older rigs sometimes animate limbs independently, or attach both torso
    // and limb directly to the same moving support. Require an actor namespace
    // and corroboration from its plan label or this specific moving support.
    const named=contact.role==='actor'?actors.filter(a=>{
      const owner=byId.get(a.proxy_id)!;
      const sameLabel=!!a.label.trim()&&contact.name.startsWith(a.label);
      return owner.parentId===contact.parentId&&(sameLabel||contact.parentId===surfaceId)&&
        [a.proxy_id+'_',a.proxy_id+'-'].some(prefix=>contact.id.startsWith(prefix));
    }):[];
    return named.length===1&&named[0].proxy_id===actor.id;
  }
  for(const part of objs)if(part.physicalOwnerId)assetRoots.add(part.physicalOwnerId);
  function assemblyRoot(obj:PrevisObject):string{
    if(obj.physicalOwnerId)return obj.physicalOwnerId;
    if(!obj.parentId||assetRoots.has(obj.id))return obj.id;
    // Older mounted rigs attach the torso and feet separately to the moving support.
    const owner=actors.find(a=>byId.get(a.proxy_id)?.parentId===obj.parentId&&belongsTo(obj,byId.get(a.proxy_id)!,obj.parentId!));
    return owner?.proxy_id??assemblyRoot(byId.get(obj.parentId)!);
  }
  const rootIds=new Map(objs.map(o=>[o.id,assemblyRoot(o)]));
  function hasDeclaredOwner(id:string){
    for(let p=byId.get(id);p;p=p.parentId?byId.get(p.parentId):undefined)if(p.physicalOwnerId)return true;
    return false;
  }
  for(const rule of scene.geometryChecks||[]){
    // A saved scene may already carry the automatic independent-pair rule from before a verified ownership amendment.
    const previousIndependentPair=rule.kind==='collision'&&rule.source==='独立实体'&&rule.start===1&&rule.end===scene.frameCount;
    if(previousIndependentPair&&rootIds.get(rule.subjectId)===rootIds.get(rule.otherId)&&
      (hasDeclaredOwner(rule.subjectId)||hasDeclaredOwner(rule.otherId)))continue;
    add(rule);
  }

  function pair(kind:'collision'|'support',subject:PrevisObject,other:PrevisObject,start:number,end:number,source:string){
    add({kind,subjectId:subject.id,otherId:other.id,axis:'z',start,end,expectedMeters:0,
      toleranceMeters:metricTolerance(Math.min(thickness(subject),thickness(other))),source});
  }
  // Independent solid bodies, including moving parts of different assemblies. Rig overlaps,
  // set construction seams and non-solid FX are not collisions between actors/props.
  for(let i=0;i<objs.length;i++)for(let j=i+1;j<objs.length;j++){
    const a=objs[i],b=objs[j];
    if(rootIds.get(a.id)===rootIds.get(b.id)||a.role==='effect'||b.role==='effect'||(a.role==='environment'&&b.role==='environment'))continue;
    pair('collision',a,b,1,scene.frameCount,'独立实体');
  }
  // Check only grounded endpoints from the shot, never presume continuous contact
  // across two endpoints: a jump can start and end on the same platform.
  for(const shot of context.plan?.shots||[]){
    const frames=scene.shots.find(s=>s.id===shot.id);if(!frames)continue;
    for(const state of shot.actor_states||[]){
      const actor=byId.get(state.actor_id);
      for(const [surfaceId,frame] of [[state.start_support,frames.startFrame],[state.end_support,frames.endFrame]] as const){
        if(!surfaceId)continue;
        const surface=byId.get(surfaceId);
        if(!actor||!surface||actor===surface)throw new Error('白模支撑计划未对应实际接触代理：'+state.actor_id+' / '+surfaceId);
        const source=shot.id+' 支点';
        const fallback={kind:'support' as const,subjectId:actor.id,otherId:surfaceId,axis:'z' as const,start:frame,end:frame,expectedMeters:0,toleranceMeters:metricTolerance(Math.min(thickness(actor),thickness(surface))),source};
        const fallbackKey=key(fallback),prior=rules.get(fallbackKey);
        const declared=(scene.geometryChecks||[]).some(r=>r.kind==='support'&&r.axis==='z'&&r.otherId===surfaceId&&
          !(r.source===source&&key(r)===fallbackKey)&&r.start<=frame&&r.end>=frame&&belongsTo(byId.get(r.subjectId)!,actor,surfaceId));
        if(!declared)add(fallback);
        else if(prior?.source===source&&prior.toleranceMeters===fallback.toleranceMeters)rules.delete(fallbackKey);
      }
    }
  }
  // A user-defined metric anchor overrides the generated geometry as an independent
  // ruler. Measure the neutral pose of the complete assembly, not every moving pose.
  for(const obj of objs){
    const mapped=context.plan?.assets?.find(a=>a.proxy_id===obj.id);
    const asset=context.assets?.find(a=>a.id===mapped?.source_asset_id);
    if(obj.parentId&&!asset)continue;
    const names=[asset?.name,...asset?.aliases||[],mapped?.label,obj.name,obj.id].filter(Boolean);
    const matches=(context.anchors||[]).filter(a=>a.source==='user'&&[a.name,...a.aliases||[]].some(n=>names.includes(n)));
    if(matches.length!==1)continue;
    const a=matches[0];
    for(const [axis,cm] of [['x',a.lengthCm??a.diameterCm],['y',a.widthCm??a.diameterCm],['z',a.heightCm]] as const){
      if(!cm||!Number.isFinite(cm)||cm<=0)continue;
      add({kind:'dimension',subjectId:obj.id,otherId:obj.id,axis,start:1,end:1,expectedMeters:cm/100,
        toleranceMeters:metricTolerance(cm/100),source:'项目尺寸：'+a.name+'（'+cm+' cm）'});
    }
  }
  scene.geometryChecks=[...rules.values()];return scene;
}

interface Violation {
  frame:number;reason:string;measuredMeters:number|null;
  subjectTranslationWorldMeters?:[number,number,number];
  subjectTranslationLocalUnits?:[number,number,number];
  supportBoundsWorldMeters?:{subject:[number,number];other:[number,number]};
  footprintSeparationMeters?:Partial<Record<Rule['axis'],number>>;
}
interface AuditCheck extends Rule {framesChecked:number;violationCount:number;firstViolation:Violation|null;worstViolation:Violation|null}
interface Audit {version:string;status:'passed'|'failed'|'unassessed';unitScale:number;checkedFrames:number;checks:AuditCheck[]}

/** A pair that neither body's transform nor mesh can change will fail the very same measurement again. */
export function untouchedPrevisFailures(scene:PrevisScene, changed:Set<string>, failures:AuditCheck[]):AuditCheck[] {
  const objects=new Map(scene.objects.map(o=>[o.id,o]));
  const ancestors=(id:string,includeAssembly=false)=>{
    const ids:string[]=[];
    for(let obj=objects.get(id);obj;){
      ids.push(obj.id);
      const parent=obj.parentId||(includeAssembly?obj.physicalOwnerId:undefined);
      obj=parent?objects.get(parent):undefined;
    }
    return ids;
  };
  return failures.filter(rule=>{
    const inputs=[...ancestors(rule.subjectId),...ancestors(rule.otherId)];
    if(rule.kind==='dimension' && rule.subjectId===rule.otherId){
      for(const id of changed)if(ancestors(id,true).includes(rule.subjectId))return false;
    }
    return !inputs.some(id=>changed.has(id));
  });
}

/** Refuse missing/truncated reports; a partial run must not be published as a successful self-check. */
export async function readPrevisAudit(filename:string,scene:PrevisScene):Promise<Audit>{
  const audit:Audit=JSON.parse(await fs.readFile(filename,'utf8'));
  const expected=scene.geometryChecks||[],ranges=new Int32Array(scene.frameCount+2);
  for(const r of expected){ranges[r.start]++;ranges[r.end+1]--;}
  let coverage=0,active=0;for(let i=1;i<=scene.frameCount;i++){active+=ranges[i];if(active>0)coverage++;}
  if(audit?.version!=='1.0'||audit.unitScale!==scene.unitScale||audit.checkedFrames!==coverage||
    !Array.isArray(audit.checks)||audit.checks.length!==expected.length||
    audit.checks.some((row,i)=>key(row)!==key(expected[i])||row.toleranceMeters!==expected[i].toleranceMeters||
      row.framesChecked!==row.end-row.start+1||!Number.isInteger(row.violationCount)||row.violationCount<0||row.violationCount>row.framesChecked||
      (row.violationCount>0&&(!row.firstViolation||!row.worstViolation)))||
    audit.status!==(audit.checks.some(r=>r.violationCount>0)?'failed':expected.length?'passed':'unassessed'))
    throw new Error('白模几何自查记录不完整，未发布预览');
  return audit;
}
export class PrevisGeometryFailure extends Error {
  constructor(readonly audit:Audit,readonly auditPath:string){
    const first=audit.checks.find(r=>r.violationCount>0)!;
    super(`白模几何自查未通过：${{collision:'穿模',support:'支撑偏差',dimension:'尺寸偏差'}[first.kind]} · ${first.subjectId} · 第 ${first.firstViolation?.frame??first.start} 帧`);
  }
}
