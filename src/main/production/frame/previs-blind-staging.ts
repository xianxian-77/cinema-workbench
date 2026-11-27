import Ajv from 'ajv';
import {stat} from 'node:fs/promises';
import path from 'node:path';
import {ensure} from '../../core/files';
import {previsEvidenceByteLimit} from '../previs-camera-samples';
import type {PrevisObject,PrevisScene,PrevisTransformKey,PrevisVector as Vec} from '../../../shared/previs-render-types';
import type {GeometryContext} from '../previs-geometry';
import type {BlindResult} from '../previs-blind-review';
import {previsSceneForEvidence} from '../previs-camera-samples';
import {previsSceneSchema,validatePrevisScene} from '../previs-renderer';

type PlannedShot=NonNullable<NonNullable<GeometryContext['plan']>['shots']>[number];
type StoryPlan=Omit<NonNullable<GeometryContext['plan']>,'shots'>&{shots?:Array<PlannedShot&{
  primary_action?:string;
  actor_states?:Array<NonNullable<PlannedShot['actor_states']>[number]&{route_and_force?:string;contact_transition?:string;start_end_pose?:string}>;
}>};
type Context={source:string;plan?:StoryPlan;cuts?:readonly {id:string;action:string}[];references:ReadonlyArray<{filePath:string;label:string}>};
type Ask=(prompt:string,schema:unknown,images:string[])=>Promise<string>;
type Evidence={shotId:string;quote:string};
type Pose={frame:number;position:Vec;rotation:Vec};
type Anchor={id:string;offset:Vec};
type Bridge=Evidence&{id:string;from:Anchor;to:Anchor;thickness:number};
type Part=Evidence&{id:string;parentId:string;primitive:PrevisObject['primitive'];dimensions:Vec;position:Vec;rotation:Vec};
type Aperture=Evidence&{id:string;axis:'x'|'y'|'z';center:[number,number];size:[number,number]};
type Mount=Evidence&{id:string;parentId:string;subjectId:string;axis:'x'|'y'|'z';side:'positive'|'negative';frame:number;start:number;end:number};
type Patch={reason:string;mounts?:Mount[];apertures?:Aperture[];poses:Array<Evidence&{id:string;keys:Pose[]}>;parts:Part[];bridges:Bridge[]};

const props=previsSceneSchema.properties.objects.items.properties;
const obj=(properties:Record<string,unknown>)=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const array=(items:unknown,maxItems:number)=>({type:'array',items,maxItems});
const point=props.keys.items.properties.position;
const {frame,rotation}=props.keys.items.properties;
const anchor=obj({id:props.id,offset:{...point,items:{type:'number',minimum:-0.5,maximum:0.5}}});
const normalizedPair=(min:number,max:number)=>({type:'array',minItems:2,maxItems:2,items:{type:'number',minimum:min,maximum:max}});
function patchSchema(scope:Record<string,unknown>){return {...obj({
  reason:{type:'string',minLength:1,maxLength:1200},
  mounts:array(obj({...scope,id:props.id,parentId:props.id,subjectId:props.id,axis:{enum:['x','y','z']},side:{enum:['positive','negative']},frame,start:frame,end:frame}),8),
  apertures:array(obj({...scope,id:props.id,axis:{enum:['x','y','z']},center:normalizedPair(-.5,.5),size:normalizedPair(0,1)}),8),
  poses:array(obj({...scope,id:props.id,keys:{...array(obj({frame,position:point,rotation}),32),minItems:1}}),32),
  parts:array(obj({...scope,id:props.id,parentId:props.id,primitive:props.primitive,dimensions:props.dimensions,position:point,rotation}),12),
  bridges:array(obj({...scope,id:props.id,from:anchor,to:anchor,thickness:{type:'number',exclusiveMinimum:0,maximum:100000}}),12),
}),required:['reason','poses','parts','bridges']};}
const schema=patchSchema({shotId:props.id,quote:{type:'string',minLength:2,maxLength:2400}});
const valid=new Ajv({strict:false}).compile<Patch>(schema);
const editGroups=['mounts','apertures','poses','parts','bridges'] as const;

function shotEvidence(rows:BlindResult[],context:Context){
  return rows.filter(row=>!row.readable).flatMap(row=>{
    const shot=context.plan?.shots?.find(item=>item.id===row.id);
    const facts=new Map<string,string>();
    function add(field:string,value:unknown){
      if(typeof value==='string'&&value.trim().length>=2&&value.length<=2400&&!facts.has(value.trim()))facts.set(value.trim(),field);
    }
    add('cut.action',context.cuts?.find(cut=>cut.id===row.id)?.action);
    add('shot.primary_action',shot?.primary_action);
    add('cut.audience_cue',row.intent);
    for(const state of shot?.actor_states??[]){
      add(state.actor_id+'.route_and_force',state.route_and_force);
      add(state.actor_id+'.contact_transition',state.contact_transition);
      add(state.actor_id+'.start_end_pose',state.start_end_pose);
    }
    return [...facts].map(([text,field],index)=>({id:row.id+':E'+(index+1),shotId:row.id,field,text}));
  });
}
type StagingFact=ReturnType<typeof shotEvidence>[number];
function citedFact(facts:StagingFact[],shotId:string,quote:string){
  return quote.trim().length>=2&&facts.some(fact=>fact.shotId===shotId&&fact.text.includes(quote));
}

/** Disambiguate older model responses without allowing source repair to invent geometry. */
export async function resolveBlindStagingEvidence(raw:unknown,missed:BlindResult[],context:Context,ask:Ask):Promise<unknown>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return raw;
  const facts=shotEvidence(missed,context),byId=new Map(facts.map(fact=>[fact.id,fact]));
  const data=structuredClone(raw) as Record<string,unknown>;
  for(const group of editGroups){
    const edits=data[group];
    if(!Array.isArray(edits))continue;
    for(const edit of edits){
      if(!edit||typeof edit!=='object'||!Object.hasOwn(edit,'evidenceId'))continue;
      const fact=byId.get(edit.evidenceId);
      if(!fact||fact.shotId!==edit.shotId||Object.hasOwn(edit,'quote'))return data;
      delete edit.evidenceId;
      edit.quote=fact.text;
    }
  }
  if(!valid(data))return data;
  const available=new Set(facts.map(fact=>fact.shotId));
  const unresolved:Array<{key:string;group:typeof editGroups[number];index:number;edit:Evidence}>=[];
  for(const group of editGroups){
    for(const [index,edit] of (data[group]??[]).entries()){
      if(!available.has(edit.shotId))return data;
      if(!citedFact(facts,edit.shotId,edit.quote))unresolved.push({key:group+'['+index+']',group,index,edit});
    }
  }
  if(!unresolved.length)return data;
  const reselectSchema=obj({selections:{type:'array',minItems:unresolved.length,maxItems:unresolved.length,items:obj({
    key:{enum:unresolved.map(item=>item.key)},evidenceId:{enum:[...facts.map(f=>f.id),null]}
  })}});
  const reply=await ask([
    '只核对已有局部造型提案的剧情授权。逐项选择一个与镜号相同、实质支持该部件和接触/动作关系的 evidenceId；若无这样的叙事依据填 null，由宿主舍弃该项。不得用旧 quote、全局检查、盲审观察或者其他镜号授权。不要修改结构、数量、实体或帧。',
    JSON.stringify({edits:unresolved.map(({key,edit})=>({key,edit})),evidence:facts})
  ].join('\n'),reselectSchema,[]);
  let result:unknown;
  try{result=JSON.parse(reply);}catch{return data;}
  const validateSelections=new Ajv({strict:false}).compile<{selections:Array<{key:string;evidenceId:string|null}>}>(reselectSchema);
  if(!validateSelections(result))return data;
  const selections=new Map(result.selections.map(choice=>[choice.key,choice.evidenceId]));
  if(selections.size!==unresolved.length)return data;
  for(const {key,edit} of unresolved){
    const id=selections.get(key);
    if(id!==null&&byId.get(id??'')?.shotId!==edit.shotId)return data;
  }
  for(const {key,edit,group,index} of unresolved.reverse()){
    const id=selections.get(key);
    if(id)edit.quote=byId.get(id)!.text;
    else data[group]?.splice(index,1);
  }
  return data;
}
const one:Vec=[1,1,1];
const map=(fn:(n:number)=>number):Vec=>[fn(0),fn(1),fn(2)];
function poseAt(o:PrevisObject,f:number):PrevisTransformKey{
  const i=o.keys.findIndex(k=>k.frame>=f);
  if(i<0)return {...o.keys[o.keys.length-1],frame:f};
  const b=o.keys[i];
  if(i===0||b.frame===f)return {...b,frame:f};
  const a=o.keys[i-1],t=(f-a.frame)/(b.frame-a.frame);
  const sample=(field:'position'|'rotation'|'scale')=>map(n=>a[field][n]+(b[field][n]-a[field][n])*t);
  return {frame:f,position:sample('position'),rotation:sample('rotation'),scale:sample('scale')};
}

// Blender bakes XYZ Euler transforms and parent-local positions every frame.
function turn(v:Vec,angles:Vec,inverse=false):Vec{
  const p:Vec=[...v];
  for(const axis of inverse?[2,1,0]:[0,1,2]){
    const j=(axis+1)%3,k=(axis+2)%3;
    const a=angles[axis]*Math.PI/180*(inverse?-1:1),c=Math.cos(a),s=Math.sin(a);
    [p[j],p[k]]=[c*p[j]-s*p[k],s*p[j]+c*p[k]];
  }
  return p;
}
function throughChain(chain:PrevisObject[],point:Vec,f:number,inverse=false){
  let v=point;
  for(const item of inverse?[...chain].reverse():chain){
    const pose=poseAt(item,f);
    if(inverse){
      v=turn(map(n=>v[n]-pose.position[n]),pose.rotation,true);
      v=map(n=>v[n]/pose.scale[n]);
    }else{
      v=turn(map(n=>v[n]*pose.scale[n]),pose.rotation);
      v=map(n=>v[n]+pose.position[n]);
    }
  }
  return v;
}

const cross=(a:Vec,b:Vec):Vec=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=(a:Vec):Vec=>map(n=>a[n]/Math.hypot(...a));
const dot=(a:Vec,b:Vec)=>a.reduce((s,v,n)=>s+v*b[n],0);
function frameBasis(directions:Vec[],axis:number,sign:number){
  const [i,j]=[0,1,2].filter(n=>n!==axis),x=unit(directions[i]);
  let z=unit(cross(x,directions[j]));
  if(dot(z,directions[axis])*sign<0)z=map(n=>-z[n]);
  const y=cross(z,x);
  return [x,y,z];
}
function angles(x:Vec,y:Vec,z:Vec):Vec{
  const pitch=Math.asin(Math.max(-1,Math.min(1,-x[2]))),free=Math.abs(Math.cos(pitch))>1e-8;
  return map(n=>[free?Math.atan2(y[2],z[2]):0,pitch,free?Math.atan2(x[1],x[0]):Math.atan2(-y[0],y[1])][n]*180/Math.PI);
}

// The foot is seated inside real material (including beveled borders), not hung from
// an identity-only parent. Hollow panels expose four separately solid wall pieces.
function mountSeat(obj:PrevisObject,near:Vec):Vec{
  const half=map(n=>obj.dimensions[n]/2),inset=Math.min(...obj.dimensions)*.06;
  const clamp=(x:number,low:number,high:number)=>Math.max(low,Math.min(high,x));
  if(obj.primitive==='cylinder'){
    // Use its inscribed cross-section: Blender's preview cylinder has 24 radial facets.
    const h=map(n=>half[n]-inset),rho=Math.hypot(near[0]/h[0],near[1]/h[1]);
    const factor=Math.min(1,Math.cos(Math.PI/24)/Math.max(rho,1e-10));
    return [near[0]*factor,near[1]*factor,clamp(near[2],-h[2],h[2])];
  }
  const low=map(n=>-half[n]),high:Vec=[...half];
  const boxes:Array<[Vec,Vec]>=[];
  if(obj.aperture){
    const ap=obj.aperture,normal='xyz'.indexOf(ap.axis),[u,v]=[0,1,2].filter(n=>n!==normal);
    const holeLow=ap.center.map((c,i)=>(c-ap.size[i]/2)*obj.dimensions[[u,v][i]]);
    const holeHigh=ap.center.map((c,i)=>(c+ap.size[i]/2)*obj.dimensions[[u,v][i]]);
    for(const [i,axis] of [u,v].entries())for(const end of [0,1]){
      const a:Vec=[...low],b:Vec=[...high];
      if(end)a[axis]=holeHigh[i];else b[axis]=holeLow[i];
      if(b[axis]>a[axis])boxes.push([a,b]);
    }
  }else boxes.push([low,high]);
  return boxes.map(([low,high])=>map(n=>{
    const margin=Math.min(inset,(high[n]-low[n])/4);
    return clamp(near[n],low[n]+margin,high[n]-margin);
  })).sort((a,b)=>Math.hypot(...map(n=>a[n]-near[n]))-Math.hypot(...map(n=>b[n]-near[n])))[0];
}

// Project the visible contact proxies into nearby plate coordinates at the decisive frame.
// Coordinates are measurements for the planner, never a license to remove a surface.
function contactCoordinates(scene:PrevisScene,row:BlindResult){
  const shot=scene.shots.find(s=>s.id===row.id);
  if(!shot)return [];
  const f=shot.qaFrames?.contact??row.frames[Math.floor(row.frames.length/2)];
  const byId=new Map(scene.objects.map(o=>[o.id,o]));
  function family(o:PrevisObject){
    const result=[o];
    while(o.parentId){const parent=byId.get(o.parentId);if(!parent)break;result.push(parent);o=parent;}
    return result;
  }
  const focus=shot.actionSightTargets?.map(target=>target.objectId)??[];
  const subjectIds=new Set(focus.length?focus:(shot.motionBeats??[]).flatMap(b=>b.objectIds));
  const plates=scene.objects.filter(p=>p.primitive==='cube'&&p.role!=='effect'&&p.role!=='actor');
  return [...subjectIds].flatMap(id=>{
    const subject=byId.get(id);
    if(!subject||subject.role==='effect')return [];
    const world=throughChain(family(subject),[0,0,0],f);
    const radius=Math.hypot(...subject.dimensions)/2;
    return plates.filter(o=>o!==subject).map(plate=>{
      const center=throughChain(family(plate),world,f,true);
      const distance=Math.hypot(...center.map((v,i)=>Math.max(0,Math.abs(v)-plate.dimensions[i]/2)));
      return {frame:f,subject:id,surface:plate.id,centerNormalized:center.map((v,i)=>Number((v/plate.dimensions[i]).toPrecision(4))),distance};
    }).filter(r=>r.distance<=radius*3).sort((a,b)=>a.distance-b.distance).slice(0,4)
      .map(({distance:_,...coords})=>coords);
  });
}

export function applyBlindStaging(scene:PrevisScene,missed:BlindResult[],context:Context,raw:unknown){
  ensure(valid(raw),'盲看表演修订格式无效：'+(valid.errors||[]).slice(0,3).map(e=>e.instancePath+' '+e.message).join('；'));
  const evidence=shotEvidence(missed,context);
  const next=structuredClone(scene);
  const objects=new Map(next.objects.map(o=>[o.id,o]));
  const formal=new Set((context.plan?.assets||[]).map(a=>a.proxy_id));
  function chain(id:string,physical=false){
    const family:PrevisObject[]=[];
    let o=objects.get(id);
    while(o){
      family.push(o);
      if(physical&&formal.has(o.id))break;
      const parent=physical?(o.physicalOwnerId||o.parentId):o.parentId;
      o=parent?objects.get(parent):undefined;
    }
    return family;
  }
  // Legacy files sometimes baked an actor's endpoint in world coordinates. Infer its owner
  // only when both the ID namespace and the formal label match a single source-bound actor.
  function legacyOwner(part:PrevisObject){
    if(part.role!=='actor'||part.parentId||part.physicalOwnerId||formal.has(part.id))return undefined;
    const matches=(context.plan?.assets||[]).filter(a=>a.source_asset_id&&objects.get(a.proxy_id)?.role==='actor'&&
      a.label.trim()&&part.name.startsWith(a.label)&&[a.proxy_id+'_',a.proxy_id+'-'].some(prefix=>part.id.startsWith(prefix)));
    return matches.length===1?matches[0].proxy_id:undefined;
  }
  function owner(id:string){
    const top=chain(id,true).at(-1);
    return top?(legacyOwner(top)??top.id):undefined;
  }
  const groups=new Map(missed.filter(row=>!row.readable).map(row=>{
    const shot=scene.shots.find(s=>s.id===row.id);
    ensure(shot,'盲看修订没有对应镜头');
    const planned=context.plan?.shots?.find(s=>s.id===shot.id);
    const targets=new Set([...(shot.motionBeats||[]).flatMap(b=>b.objectIds),...(shot.actionSightTargets||[]).map(t=>t.objectId)]);
    for(const state of planned?.actor_states||[])for(const id of [state.actor_id,state.start_support,state.end_support])if(id)targets.add(id);
    const roots=new Set([...targets].map(owner));
    for(const rule of scene.geometryChecks||[]){
      if(rule.kind==='support'&&rule.end>=shot.startFrame&&rule.start<=shot.endFrame&&roots.has(owner(rule.subjectId)))targets.add(rule.otherId);
    }
    return [row.id,{shot,roots:new Set([...targets].map(owner)),row}] as const;
  }));
  function scope(edit:Evidence,id:string){
    const group=groups.get(edit.shotId),o=objects.get(id);
    ensure(group&&o&&o.role!=='effect'&&group.roots.has(owner(id)),'盲看修订超出失败镜头的实体范围：'+id);
    ensure(citedFact(evidence,edit.shotId,edit.quote),'盲看修订缺少已核定的本镜叙事依据');
    return {shot:group.shot,o};
  }
  const tracks=new Set<string>(),changedShots=new Set<string>();
  for(const edit of raw.poses){
    const {shot,o}=scope(edit,edit.id),key=shot.id+':'+o.id;
    const visible=new Set([...(shot.motionBeats||[]).flatMap(b=>b.objectIds),...(shot.actionSightTargets||[]).map(t=>t.objectId)]);
    ensure(visible.has(o.id)||chain(o.id,true).some(p=>visible.has(p.id)),
      '关键姿态只能修改该镜动作主体或其部件');
    ensure(!tracks.has(key),'同一镜头的姿态轨道重复');tracks.add(key);
    const a=shot.startFrame,b=shot.endFrame;
    const frames=new Map(o.keys.map(k=>[k.frame,k]));
    // Guard interpolated samples immediately outside this cut. Keep old scale keyframes,
    // replacing only position/rotation at explicitly proposed instants.
    for(const f of [a-1,b+1])if(f>=1&&f<=scene.frameCount)frames.set(f,poseAt(o,f));
    let last=a-1;
    for(const k of edit.keys){
      ensure(k.frame>=a&&k.frame<=b&&k.frame>last,'关键姿态须按帧序留在本镜');last=k.frame;
      const original=poseAt(o,k.frame);
      if(k.position.some((v,n)=>v!==original.position[n])||k.rotation.some((v,n)=>v!==original.rotation[n]))changedShots.add(shot.id);
      frames.set(k.frame,{...original,...k});
    }
    o.keys=[...frames.values()].sort((a,b)=>a.frame-b.frame);
  }
  const split=new Set<string>();
  for(const edit of raw.apertures??[]){
    const {o}=scope(edit,edit.id);
    ensure(o.role!=='actor'&&o.primitive==='cube'&&!o.aperture&&!split.has(o.id),'通口仅可施加于尚未开孔的方形工作面');
    const epsilon=1e-9;
    ensure(edit.size.every((s,i)=>s>0&&s<1&&Math.abs(edit.center[i])+s/2<=.5+epsilon),'通口尺寸或位置超出工作面');
    const openEdges=edit.center.filter((c,i)=>Math.abs(c)+edit.size[i]/2>=.5-epsilon).length;
    ensure(openEdges<=1,'通口至多连接一条外边');
    o.aperture={axis:edit.axis,center:edit.center,size:edit.size};
    split.add(o.id);changedShots.add(edit.shotId);
  }
  function attach(id:string,parent:PrevisObject,primitive:PrevisObject['primitive'],dimensions:Vec,keys:PrevisTransformKey[]){
    ensure(!objects.has(id),'部件 ID 已占用：'+id);
    const part:PrevisObject={id,name:id,parentId:parent.id,role:parent.role,primitive,dimensions,keys,color:[...parent.color]};
    next.objects.push(part);objects.set(id,part);return part;
  }
  for(const p of raw.parts){
    const {o}=scope(p,p.parentId);
    // A static piece is a mounted work surface, not an independent remote prop.
    ensure(p.position.every((v,n)=>Math.abs(v)<=o.dimensions[n]/2+Math.hypot(...p.dimensions)/2)
      &&Math.max(...p.dimensions)<=Math.hypot(...o.dimensions),'局部工作面尺寸或安装位置超出父实体');
    attach(p.id,o,p.primitive,p.dimensions,[{frame:1,position:p.position,rotation:p.rotation,scale:one}]);
    changedShots.add(p.shotId);
  }
  for(const mount of raw.mounts??[]){
    const {o:parent,shot}=scope(mount,mount.parentId),{o:subject}=scope(mount,mount.subjectId);
    ensure(owner(parent.id)!==owner(subject.id)&&parent.role!=='actor'&&subject.primitive==='cube'&&!subject.aperture&&
      (parent.primitive==='cube'||parent.primitive==='cylinder'),'工作面需安装在独立实体的真实板面或柱面，并抵达可测量的实心局部面');
    ensure(shot.startFrame<=mount.start&&mount.start<=mount.frame&&mount.frame<=mount.end&&mount.end<=shot.endFrame,
      '工作面接触检查必须包含决定帧并在对应镜内');
    const pc=chain(parent.id),sc=chain(subject.id),axis='xyz'.indexOf(mount.axis),sign=mount.side==='positive'?1:-1;
    const world=(local:Vec)=>throughChain(sc,local,mount.frame),origin=world([0,0,0]);
    const basis=[0,1,2].map(i=>{
      const edge=world(map(n=>i===n?1:0));return map(n=>edge[n]-origin[n]);
    });
    // Select the face with the closest normal to the requested WORLD side. Place a coplanar
    // patch inside the flat facial interior, away from native bevels and non-coplanar rims.
    const k=[0,1,2].sort((i,j)=>Math.abs(basis[j][axis])/Math.hypot(...basis[j])-Math.abs(basis[i][axis])/Math.hypot(...basis[i]))[0];
    const faceSign=sign*Math.sign(basis[k][axis]),others=[0,1,2].filter(i=>i!==k);
    const local=(p:Vec)=>throughChain(pc,p,mount.frame,true);
    const center=local(world(map(n=>n===k?faceSign*subject.dimensions[n]/2:0)));
    const dirs=basis.map(d=>{
      const v=local(map(n=>origin[n]+d[n])),o=local(origin);return map(n=>v[n]-o[n]);
    });
    const [x,y,z]=frameBasis(dirs,k,faceSign);
    const span=(index:number)=>Math.hypot(...dirs[index])*subject.dimensions[index];
    const width=span(others[0])*.55,height=span(others[1])*.55;
    const depth=Math.min(width,height,Math.max(span(k),Math.min(width,height)/4));
    const pos=map(n=>center[n]+z[n]*depth/2),dimensions:Vec=[width,height,depth];
    const pad=attach(mount.id,parent,'cube',dimensions,[{frame:1,position:pos,rotation:angles(x,y,z),scale:one}]);pad.edgeStyle='sharp';
    const outer=map(n=>center[n]+z[n]*depth);
    const root=mountSeat(parent,outer),d=map(n=>outer[n]-root[n]),length=Math.hypot(...d);
    ensure(length<=Math.hypot(...parent.dimensions)&&length<=4*Math.max(...subject.dimensions,...dimensions),
      '安装座距受力面过远，请选择紧邻的真实构件');
    if(length>depth*.02){
      const shaftWidth=Math.min(width,height,depth)*.75;
      const rotation:Vec=[0,Math.atan2(Math.hypot(d[0],d[1]),d[2])*180/Math.PI,Math.atan2(d[1],d[0])*180/Math.PI];
      const stem=attach(mount.id+'_seat',parent,'cylinder',[shaftWidth,shaftWidth,length],
        [{frame:1,position:map(n=>(root[n]+outer[n])/2),rotation,scale:one}]);stem.edgeStyle='sharp';
    }
    (next.geometryChecks??=[]).push({kind:'support',subjectId:sign>0?pad.id:subject.id,otherId:sign>0?subject.id:pad.id,axis:mount.axis,
      expectedMeters:0,toleranceMeters:Math.min(...dimensions,...subject.dimensions)*scene.unitScale*.005,start:mount.start,end:mount.end,source:mount.quote});
    changedShots.add(shot.id);
  }
  for(const link of raw.bridges){
    const {o:start}=scope(link,link.from.id),{o:end}=scope(link,link.to.id);
    ensure(start.id!==end.id&&owner(start.id)===owner(end.id),'连接部件只能属于同一物理实体');
    for(const endpoint of [start,end]){
      const inferred=legacyOwner(endpoint);
      if(inferred)endpoint.physicalOwnerId=inferred;
    }
    ensure(link.thickness<=Math.min(Math.max(...start.dimensions),Math.max(...end.dimensions)),'连接部件直径超出锚点尺寸');
    const startChain=chain(start.id),endChain=chain(end.id);
    const startPt=map(n=>link.from.offset[n]*start.dimensions[n]),endPt=map(n=>link.to.offset[n]*end.dimensions[n]);
    const keys:PrevisTransformKey[]=[];
    const width=link.thickness;
    for(let frame=1;frame<=scene.frameCount;frame++){
      const target=throughChain(startChain,throughChain(endChain,endPt,frame),frame,true);
      const d=map(n=>target[n]-startPt[n]),length=Math.hypot(...d);
      ensure(length>1e-8,'连接部件的两个锚点重合，无法定向');
      const degrees=180/Math.PI;
      // The unit cylinder's local +Z follows the segment. Both anchors stay attached while posing.
      keys.push({frame,position:map(n=>(startPt[n]+target[n])/2),
        rotation:[0,Math.atan2(Math.hypot(d[0],d[1]),d[2])*degrees,Math.atan2(d[1],d[0])*degrees],scale:[1,1,length/width]});
    }
    attach(link.id,start,'cylinder',[width,width,width],keys);
    changedShots.add(link.shotId);
  }
  return {scene:changedShots.size?validatePrevisScene(next):undefined,reason:raw.reason,changedShotIds:[...changedShots]};
}

/** A static receiving slot and an active closing pair both touch at the decisive frame.
 * Infer which event was requested from this cut before using the measured approach as a gate. */
export async function reviewPairedMountApproach(scene:PrevisScene,rows:BlindResult[],context:Context,raw:unknown,ask:Ask){
  if(!valid(raw)||!raw.mounts?.length)return {data:raw,reason:''};
  const groups=new Map<string,Mount[]>();
  for(const m of raw.mounts){
    const key=JSON.stringify([m.shotId,m.subjectId,m.frame,m.start,m.end]);
    groups.set(key,[...(groups.get(key)??[]),m]);
  }
  const pairs=[...groups.values()].filter(g=>g.length===2&&g[0].parentId!==g[1].parentId&&g[0].axis===g[1].axis&&g[0].side!==g[1].side);
  if(!pairs.length)return {data:raw,reason:''};
  // Mounts are fitted after poses, cuts in the material and existing-part extensions
  // in applyBlindStaging. Measure that exact arrangement on a disposable snapshot.
  const preparation={reason:raw.reason,poses:raw.poses,parts:raw.parts,apertures:raw.apertures??[],bridges:[]};
  let mountBase=scene;
  const invalidShots=new Set<string>();
  if(preparation.poses.length||preparation.parts.length||preparation.apertures.length){
    try{mountBase=applyBlindStaging(scene,rows,context,preparation).scene??scene;}
    catch{
      // Match the per-cut recovery in proposeBlindStaging if one independent cut is invalid.
      for(const row of rows){
        const inCut=(edit:Evidence)=>edit.shotId===row.id;
        const subpatch={...preparation,poses:preparation.poses.filter(inCut),parts:preparation.parts.filter(inCut),
          apertures:preparation.apertures.filter(inCut)};
        try{mountBase=applyBlindStaging(mountBase,[row],context,subpatch).scene??mountBase;}
        catch{invalidShots.add(row.id);}
      }
    }
  }
  const evidence=shotEvidence(rows,context),allOptions=pairs.map(([first,second])=>{
    const shot=scene.shots.find(shot=>shot.id===first.shotId);
    if(!shot||invalidShots.has(shot.id))return [];
    // Only observations taken during this cut and no later than first contact can
    // establish an approach. Earlier shots and the duration of a static hold cannot.
    const from=shot.startFrame,to=first.start;
    const candidates=[];
    for(const axis of ['x','y','z'] as const)for(const side of ['negative','positive'] as const){
      const mounts=[{...first,axis,side},{...second,axis,side:side==='negative'?'positive' as const:'negative' as const}];
      let result;
      try{result=applyBlindStaging(mountBase,rows,context,{reason:'核对原工作面的相对运动',mounts,parts:[],poses:[],bridges:[]});}catch{continue;}
      if(!result.scene)continue;
      const objects=new Map(result.scene.objects.map(o=>[o.id,o]));
      const paths=mounts.map(m=>{
        const family:PrevisObject[]=[];
        for(let o=objects.get(m.id);o;o=o.parentId?objects.get(o.parentId):undefined)family.push(o);
        return family;
      });
      // The inner face is local -Z for both installed pads. Sample its real center,
      // including any original local offsets, rotation, and full parent transforms.
      const normal='xyz'.indexOf(axis),sign=side==='negative'?1:-1;
      const inners=paths.map(path=>[0,0,-path[0].dimensions[2]/2] as Vec);
      const gap=(f:number)=>sign*(throughChain(paths[1],inners[1],f)[normal]-throughChain(paths[0],inners[0],f)[normal]);
      const contactGap=gap(to);
      let maxGap=contactGap,peak=to;
      for(let f=from;f<to;f++){const g=gap(f);if(g>maxGap){maxGap=g;peak=f;}}
      const tolerance=Math.max(1e-8/scene.unitScale,Math.abs(contactGap)*.02);
      const closes=to>from&&maxGap-contactGap>tolerance&&gap(to-1)>contactGap+tolerance*.01;
      candidates.push({id:axis+'/'+side,axis,side,closes,openFrame:peak,
        approachMillimeters:(maxGap-contactGap)*scene.unitScale*1000,contactGapMillimeters:contactGap*scene.unitScale*1000});
    }
    return candidates;
  });
  const decision=obj({pair:{type:'integer',minimum:0,maximum:pairs.length-1},event:{enum:['closing','insertion','hold','uncertain']},
    orientation:{enum:['x/positive','x/negative','y/positive','y/negative','z/positive','z/negative',null]},evidenceId:{enum:[...evidence.map(f=>f.id),null]},
    reason:{type:'string',minLength:1,maxLength:480}});
  const format=obj({decisions:{type:'array',minItems:pairs.length,maxItems:pairs.length,items:decision}});
  const input=pairs.map(([a,b],i)=>({pair:i,shotId:a.shotId,subject:a.subjectId,firstParent:a.parentId,secondParent:b.parentId,
    originalOrientation:a.axis+'/'+a.side,firstContact:a.start,options:allOptions[i]}));
  const reply=await ask([
    '独立按已核定的本镜动作区分事件因果。工作面相向合拢造成夹住属于 closing；对象进入开口大小固定的通道属于 insertion；本镜开始已夹住并保持属于 hold。根据故事选择，不能为满足几何而将动态夹持解释成静态放入。依据无法区分，填 uncertain。',
    '对 closing，选出同时符合本镜动作、两个原部件身份、来源明确的方向和实际进入运动的一个 orientation（方向为第一父部件相对受力点所在的世界轴/侧）。不得将明确的上下压合改成侧向夹持。无法同时满足则填 null。insertion/hold 仅在原设计方向符合原动作时保留原方向。给出本镜原叙事 evidenceId 和理由。不得增加机构或修改原运动。',
    JSON.stringify({evidence,pairs:input,referenceLabels:context.references.map(r=>r.label)})
  ].join('\n'),format,context.references.map(r=>r.filePath));
  const validate=new Ajv({strict:false}).compile<{decisions:Array<{pair:number;event:string;orientation:string|null;evidenceId:string|null;reason:string}>}>(format);
  let result:unknown;
  try{result=JSON.parse(reply);}catch{result=null;}
  const decided=new Map<number,{event:string;orientation:string|null;evidenceId:string|null;reason:string}>();
  if(validate(result))for(const item of result.decisions)decided.set(item.pair,item);
  const replace=new Map<Mount,Mount|null>(),notes:string[]=[];
  for(const [i,pair] of pairs.entries()){
    const d=decided.get(i),o=allOptions[i].find(o=>o.id===d?.orientation);
    const scoped=evidence.some(f=>f.shotId===pair[0].shotId&&f.id===d?.evidenceId);
    const original=pair[0].axis+'/'+pair[0].side;
    if(!o||!scoped||!d||decided.size!==pairs.length||d.event==='uncertain'||
        (d.event==='closing'?!o.closes:d.orientation!==original)){
      for(const mount of pair)replace.set(mount,null);
      notes.push(pair[0].shotId+'：两工作面的进场运动未能证实原动作。'+(d?.reason??''));continue;
    }
    replace.set(pair[0],{...pair[0],axis:o.axis,side:o.side});
    replace.set(pair[1],{...pair[1],axis:o.axis,side:o.side==='positive'?'negative':'positive'});
    notes.push(pair[0].shotId+'：'+d.reason);
  }
  return {data:{...raw,mounts:raw.mounts.flatMap(m=>replace.has(m)?replace.get(m)??[]:m)},reason:notes.join('；')};
}

export async function proposeBlindStaging(scene:PrevisScene,missed:BlindResult[],previewPaths:string[],context:Context,ask:Ask){
  const failed=missed.filter(row=>!row.readable);
  if(!failed.length)return {scene:undefined,reason:'',changedShotIds:[]};
  const byFrame=new Map(previewPaths.map(f=>[path.basename(f),f]));
  const refs=context.references.map(r=>r.filePath);
  async function size(file:string){
    const info=await stat(file);ensure(info.isFile()&&info.size>0,'盲看返工输入缺失：'+path.basename(file));return info.size;
  }
  const refBytes=(await Promise.all(refs.map(size))).reduce((a,b)=>a+b,0);
  const batches:Array<{rows:BlindResult[];images:string[]}>=[];
  let rows:BlindResult[]=[],images:string[]=[...refs],bytes=refBytes;
  for(const row of failed){
    const frames=row.frames.map(f=>byFrame.get(String(f).padStart(6,'0')+'.png'));
    ensure(frames.length&&frames.every((v):v is string=>!!v),'缺少独立观众所见的真实画格');
    const count=(await Promise.all(frames.map(size))).reduce((a,b)=>a+b,0);
    if(count+refBytes>=previsEvidenceByteLimit||frames.length+refs.length>18)
      return {scene:undefined,reason:'单镜的原参考图和盲看画格超出输入容量',changedShotIds:[]};
    if(rows.length&&(bytes+count>=previsEvidenceByteLimit||images.length+frames.length>18)){
      batches.push({rows,images});rows=[];images=[...refs];bytes=refBytes;
    }
    rows.push(row);images.push(...frames);bytes+=count;
  }
  if(rows.length)batches.push({rows,images});
  const reasons:string[]=[],changedShots=new Set<string>();let candidate:PrevisScene|undefined;
  for(const batch of batches){
    const original=candidate??scene;
    const evidence=shotEvidence(batch.rows,context);
    if(!evidence.length){reasons.push('本镜缺少可核对的叙事依据');continue;}
    const proposalSchema=patchSchema({shotId:{enum:batch.rows.map(row=>row.id)},evidenceId:{enum:evidence.map(fact=>fact.id)}});
    const prompt=[
      '你是白模现场的动作指导和装配师。独立观众没有从画面读出以下变化。结合实际参考和连续画格，用最少实体与关键姿态，使观众看清谁接近谁、力如何通过相连部件传递，以及前后状态有何改变。优先解决工作面、实体连接与轮廓，保留项目真实设定和机位。不要添加图例、字幕、符号或灯光暗号。',
      '附件首先是正式参考图（按提供的标签顺序），随后是各镜 frames 所列真实画格。每个修改仅填写本镜 evidence 列表中能支持该项动作的 evidenceId。原稿、观察结果和实测数据供理解，不可自行添加创作依据。逐镜检查，能修复的动作先提交，尚不能处理的镜头在 reason 注明。所有镜头都无依据才能全部留空。',
      'poses：原代理的局部 position 与 XYZ 角度，只写该镜实际需要调整的帧。parts：属于既有父级、接在其表面的固定实体，局部坐标和 dimensions 用场景单位。bridges：供同一既有实体内的两个运动锚点之间持续连接，为保持身份这些部件贯穿全段；用 from/to.id 指定已有物体，offset 相对于该物体尺寸，中心 [0,0,0]，边界 ±0.5；thickness 为连接件直径。宿主按每个真实帧计算姿态。避免跨主体搭桥、穿模、移动正式资产去消除实际间隙。',
      'mounts：需要清楚的实体对夹、抵靠或托持但承力面缺失时，指定工作面 id、parentId（真实设备上独立于受力件的临近已有承力部件）、subjectId（被作用的实心方形局部，例如端点而非整个主体）、world axis x/y/z、side positive/negative（工作面位于该部件的哪一侧）、frame 决定帧、start/end 必须接触的实际帧区间、shotId 和 evidenceId。由宿主计算安装尺寸与轨迹并逐帧实测。若剧情需要两个工作面对合，用两条 mounts 以同一轴两侧分别明确固定部件和移动部件，或只补足真实存在的另一侧；不要在同一底座上凭空添加两个静止面。优先选确实接近受力点的子构件。只需给出 ID 与帧，不写世界坐标。',
      'contactCoordinates 是关键帧主体中心在附近工作面中的实测归一化局部坐标（表面范围 -0.5 到 0.5），仅用于定位，不代表已经接触。',
      'apertures：若原文要求可见的贯穿通道、缺口或开口，且实际已有方形工作面是连续实心方块，可在原实体贯穿一个有证据的局部矩形净空，保留实体身份与外尺寸。axis 是贯穿的局部轴；center=[u,v] 是其余两轴按 x,y,z 顺序的相对中心（-0.5 至 0.5）；size=[宽比例,高比例] 均在 0 与 1 之间。开口可通至一条外边，不可移去整个面、转移支点或新增别的资产。按实际端点与材料在对应帧的位置计算开口，使接近、接触和其余实体变得可辨。若缺单镜其它条件，仍可提交不同镜头中能确认的连接或姿态。',
      '一个部件只创建一次。已有部件与独立世界轨迹的物理归属见 objects。优先看清真实接近、接触、受限或分离的因果关系。保留原时间、引用和未涉及的动作。',
      JSON.stringify({source:context.source,referenceLabels:context.references.map(r=>r.label),blind:batch.rows,
        evidence,contactCoordinates:batch.rows.flatMap(r=>contactCoordinates(original,r)),assets:context.plan?.assets,objects:previsSceneForEvidence(original,batch.rows.flatMap(r=>r.frames)).objects,
        shots:original.shots.filter(s=>batch.rows.some(r=>r.id===s.id)),unitScale:original.unitScale})
    ].join('\n');
    const reply=await ask(prompt,proposalSchema,batch.images);
    let parsed:unknown;
    try{parsed=JSON.parse(reply);}catch{reasons.push('未应用局部返工：模型返回格式无效');continue;}
    const bound=await resolveBlindStagingEvidence(parsed,batch.rows,context,ask);
    const proof=await reviewPairedMountApproach(original,batch.rows,context,bound,ask);
    if(proof.reason)reasons.push(proof.reason);
    const data=proof.data;
    try{
      const patch=applyBlindStaging(original,batch.rows,context,data);
      if(patch.scene)candidate=patch.scene;
      for(const id of patch.changedShotIds)changedShots.add(id);
      reasons.push(patch.reason);
    }catch(error){
      const message=error instanceof Error?error.message:String(error);
      if(!valid(data)||batch.rows.length===1){
        reasons.push('未应用局部返工：'+message);
        continue;
      }
      // Reject an out-of-scope or fabricated shot ID outright. Otherwise retry independent
      // cuts as atomic subpatches so one bad mount does not discard an unrelated repair.
      const ids=new Set(batch.rows.map(r=>r.id));
      if([...(data.mounts??[]),...data.poses,...data.parts,...data.bridges,...(data.apertures??[])].some(e=>!ids.has(e.shotId))){
        reasons.push('未应用局部返工：'+message);
        continue;
      }
      reasons.push(data.reason);
      for(const row of batch.rows){
        const thisShot=(entry:Evidence)=>entry.shotId===row.id;
        const subpatch={reason:data.reason,mounts:data.mounts?.filter(thisShot)??[],poses:data.poses.filter(thisShot),parts:data.parts.filter(thisShot),
          bridges:data.bridges.filter(thisShot),apertures:data.apertures?.filter(thisShot)??[]};
        try{
          const fixed=applyBlindStaging(candidate??original,[row],context,subpatch);
          if(fixed.scene)candidate=fixed.scene;
          for(const id of fixed.changedShotIds)changedShots.add(id);
        }catch(subError){
          reasons.push(row.id+' 未应用：'+(subError instanceof Error?subError.message:String(subError)));
        }
      }
    }
  }
  return {scene:candidate,reason:reasons.join('；'),changedShotIds:[...changedShots]};
}
