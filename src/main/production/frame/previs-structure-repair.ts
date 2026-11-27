import Ajv from 'ajv/dist/2020';
import {ensure} from '../../core/files';
import type {PrevisGeometryCheck,PrevisObject,PrevisScene} from '../../../shared/previs-render-types';
import {preparePrevisGeometry,type GeometryContext,type PrevisGeometryFailure} from '../previs-geometry';
import {previsSceneSchema,validatePrevisScene} from '../previs-renderer';

const object=(properties:Record<string,unknown>)=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const proxy=previsSceneSchema.properties.objects.items;
const {id,primitive,dimensions,keys}=proxy.properties;
const contact=object({checkIndex:{type:'integer',minimum:0},subjectId:id,otherId:id,axis:{enum:['x','y','z']},
  groundedOn:{anyOf:[id,{type:'null'}]},sourceQuote:{type:'string',minLength:2,maxLength:500}});
const newContact=object({shotId:id,start:previsSceneSchema.properties.frameCount,end:previsSceneSchema.properties.frameCount,
  subjectId:id,otherId:id,axis:{enum:['x','y','z']},sourceQuote:{type:'string',minLength:2,maxLength:500}});
const ownership=object({partId:id,ownerId:id,sourceQuote:{type:'string',minLength:2,maxLength:500}});
const editGroups=['edits','parts','contacts','additionalContacts','ownerships'] as const;
export const structureRepairSchema={...object({unresolved:{type:'string',minLength:2,maxLength:500},ownerships:{type:'array',maxItems:32,items:ownership},edits:{type:'array',maxItems:128,items:object({id,primitive,dimensions,keys})},
  parts:{type:'array',maxItems:32,items:proxy},contacts:{type:'array',maxItems:128,items:contact},additionalContacts:{type:'array',maxItems:128,items:newContact}}),required:['edits','parts','contacts'],anyOf:[
    ...editGroups.map(group=>({required:[group],properties:{[group]:{minItems:1}}})),
    {required:['unresolved']},
  ]};
type Contact={checkIndex:number;subjectId:string;otherId:string;axis:PrevisGeometryCheck['axis'];groundedOn:string|null;sourceQuote:string};
type AddedContact=Pick<Contact,'subjectId'|'otherId'|'sourceQuote'|'axis'>&{shotId:string;start:number;end:number};
type Ownership={partId:string;ownerId:string;sourceQuote:string};
type Patch={unresolved?:string;ownerships?:Ownership[];additionalContacts?:AddedContact[];edits:Array<Pick<PrevisObject,'id'|'primitive'|'dimensions'|'keys'>>;parts:PrevisObject[];contacts:Contact[]};
const validatePatch=new Ajv({strict:false}).compile<Patch>(structureRepairSchema);
type Plan=NonNullable<GeometryContext['plan']>;
export function structureFailures(scene:PrevisScene,error:PrevisGeometryFailure){
  return error.audit.checks.filter(row=>row.violationCount>0).map(row=>{
    const checkIndex=scene.geometryChecks?.findIndex(check=>check.kind===row.kind&&check.subjectId===row.subjectId&&
      check.otherId===row.otherId&&check.axis===row.axis&&check.start===row.start&&check.end===row.end&&check.source===row.source)??-1;
    ensure(checkIndex>=0||row.kind==='collision'&&row.source==='独立实体'&&[row.subjectId,row.otherId].every(id=>scene.objects.some(obj=>obj.id===id)),'白模几何测量与结构基线不一致');return {checkIndex,...row};
  });
}
export function readStructureRepair(text:string){
  const patch:unknown=JSON.parse(text);
  ensure(validatePatch(patch),'白模结构修订必须包含可执行的修改，或明确说明哪项实测暂时无法修复');
  ensure(!patch.unresolved||!editGroups.some(group=>patch[group]?.length),'同一修订不能同时提交修改和声明无法执行');
  return patch;
}
export const structureRepairInstructions='至少提交一项有依据的结构修改。若依据不足，返回空修改和 unresolved，明确写出涉及的实体、失败帧与所缺依据。这一轮处理代理结构或错误的承力面，使用逐帧测量和真实剧本。保留摄影、切点、人物身份、独立实体、项目尺寸、剧情关系和正式素材。优先复用已有构件；需要孔、槽或侧向支点时，可把覆盖通道的子网格改为实际壁片，再添加同一父级的其他壁片或足部（parts 用完整对象；edits 用完整轨迹）。不得通过缩小正式物体、删除真实接触、换父级、隐身或假造远端支点来过检。修改几何不需要改接触时 contacts 留空。仅对失败支撑条件，用 checkIndex 选择该条件，subjectId/otherId 必须是原本两方或其真正承力子部件；正轴检查 subject 较低面接 other 较高面，侧向负侧交换两者。sourceQuote 逐字引用本段原稿明确的承力动作。若将自动推断的垂直支点纠正为侧向抵靠，同时在 groundedOn 指明确实从下方承托主体的另一独立表面；其他情形用 null。依据不足请保持原关系，改变实际几何。若原稿写明抓、夹或推抵而这两个实体的实际接触尚未受测，在 additionalContacts 新增对应镜内的接触区间和实际部件（明确到手、爪或接触面）；以可达的动作轨迹在接触帧满足该测量。不得靠相机遮挡代替真实可见接触。已有独立世界轨迹的身体部件若缺少物理归属，可以在 ownerships 写入 partId、ownerId 以及本段原文中说明身份或该身体动作的 sourceQuote。保留二者原来的时间与世界坐标。不同角色、可分离的道具不可这样合并；各自受力的部位须继续被测。实测的间隙、尺寸、逐帧检查会原样重跑。';

/** Structure repair is a delta: no interface for replacing cameras, cuts, IDs, source bindings or tolerances. */
export function applyPrevisStructureRepair(scene:PrevisScene,context:GeometryContext,failures:ReturnType<typeof structureFailures>,raw:unknown,source:string){
  ensure(validatePatch(raw),'白模结构修订返回格式无效');
  ensure(!raw.unresolved,'白模结构未解决：'+raw.unresolved);
  const next=structuredClone(scene),plan:Plan=structuredClone(context.plan??{}),rules=next.geometryChecks??[];
  const byId=new Map(next.objects.map(obj=>[obj.id,obj])),assets=new Set((plan.assets??[]).map(a=>a.proxy_id));
  const parentChain=(id:string)=>{
    const chain:string[]=[];let current=byId.get(id);
    while(current){
      chain.push(current.id);
      const parentId=current.physicalOwnerId||current.parentId;
      if(!parentId||assets.has(current.id))break;
      current=byId.get(parentId);
    }
    return chain;
  };
  const affected=new Set(failures.flatMap(row=>[...parentChain(row.subjectId),...parentChain(row.otherId)]));
  const related=(id:string)=>parentChain(id).some(parent=>affected.has(parent));
  const seen=new Set<string>();let changed=false;
  for(const edit of raw.edits){
    const obj=byId.get(edit.id);ensure(obj&&related(edit.id)&&!seen.has(edit.id),'白模结构修订对象未对应失败的实体');seen.add(edit.id);
    if(assets.has(obj.id)||!obj.parentId){
      // Formal root proxies keep their authored size; an independently measured size mismatch may be corrected to its target.
      for(const [i,axis] of ['x','y','z'].entries())if(edit.dimensions[i]!==obj.dimensions[i]){
        const target=failures.find(r=>r.kind==='dimension'&&r.subjectId===obj.id&&r.axis===axis);
        ensure(target&&Math.abs(edit.dimensions[i]*scene.unitScale-target.expectedMeters)<=target.toleranceMeters,'白模结构修订不得改变资产根尺寸');
      }
      const scaleAt=(frame:number)=>{
        const right=obj.keys.findIndex(k=>k.frame>=frame);if(right===-1)return obj.keys.at(-1)!.scale;
        if(right===0)return obj.keys[0].scale;const a=obj.keys[right-1],b=obj.keys[right];
        return a.scale.map((s,i)=>s+(b.scale[i]-s)*(frame-a.frame)/(b.frame-a.frame));
      };
      for(const k of edit.keys)ensure(k.scale.every((s,i)=>Math.abs(s-scaleAt(k.frame)[i])<1e-8),'白模结构修订不得缩放资产根');
      for(const key of obj.keys)if(!edit.keys.some(k=>k.frame===key.frame)){
        const right=edit.keys.findIndex(k=>k.frame>key.frame),a=right===-1?edit.keys.at(-1)!:edit.keys[Math.max(0,right-1)],b=right===-1?a:edit.keys[right];
        ensure(key.scale.every((s,i)=>Math.abs(s-(a===b?a.scale[i]:a.scale[i]+(b.scale[i]-a.scale[i])*(key.frame-a.frame)/(b.frame-a.frame)))<1e-8),'白模结构修订不得改变资产根缩放轨迹');
      }
    }
    if(obj.primitive!==edit.primitive||JSON.stringify(obj.dimensions)!==JSON.stringify(edit.dimensions)||JSON.stringify(obj.keys)!==JSON.stringify(edit.keys))changed=true;
    Object.assign(obj,edit);
  }
  for(const part of raw.parts){
    const parent=part.parentId&&byId.get(part.parentId);
    ensure(parent&&related(parent.id)&&!byId.has(part.id)&&part.role===parent.role&&part.role!=='effect','白模新增结构须属于受影响的原实体');
    next.objects.push(part);byId.set(part.id,part);changed=true;
  }
  const owners=new Set<string>();
  for(const o of raw.ownerships??[]){
    const part=byId.get(o.partId),owner=byId.get(o.ownerId);
    const mapped=plan.assets?.find(a=>a.proxy_id===o.ownerId);
    ensure(part?.role==='actor'&&owner?.role==='actor'&&part!==owner&&!part.parentId&&!part.physicalOwnerId&&
      !assets.has(part.id)&&mapped?.source_asset_id&&context.assets?.some(a=>a.id===mapped.source_asset_id)&&
      related(part.id)&&related(owner.id)&&!owners.has(part.id),'白模独立部件归属需对应实测问题和本段已采用的角色');
    ensure(o.sourceQuote.trim().length>=2&&source.includes(o.sourceQuote),'白模部件归属缺少原文依据');
    part.physicalOwnerId=owner.id;owners.add(part.id);changed=true;
  }
  const replaced=new Set<number>();
  for(const proposal of raw.contacts){
    const old=rules[proposal.checkIndex];
    ensure(old?.kind==='support'&&failures.some(row=>row.checkIndex===proposal.checkIndex)&&!replaced.has(proposal.checkIndex),'白模结构修订只能重新定位失败的支点');
    replaced.add(proposal.checkIndex);
    const {subjectId,otherId,axis,sourceQuote,groundedOn}=proposal;
    ensure(sourceQuote.trim().length>=2&&source.includes(sourceQuote),'白模支点修订缺少本段原文');
    const same=parentChain(subjectId).includes(old.subjectId)&&parentChain(otherId).includes(old.otherId);
    const reversed=parentChain(subjectId).includes(old.otherId)&&parentChain(otherId).includes(old.subjectId);
    ensure(same||reversed,'白模支点修订必须保留原接触的两个独立实体');
    const shot=plan.shots?.find(s=>s.id+' 支点'===old.source),cut=next.shots.find(s=>s.id===shot?.id);
    const state=shot?.actor_states?.find(s=>s.actor_id===old.subjectId);
    const endpoints=(['start_support','end_support'] as const).filter((k,i)=>state&&cut&&state[k]===old.otherId&&old.start===old.end&&old.start===(i?cut.endFrame:cut.startFrame));
    if(axis!==old.axis||reversed){
      ensure(old.axis==='z'&&axis!=='z'&&endpoints.length&&groundedOn&&byId.get(groundedOn)?.role!=='effect'&&byId.has(groundedOn)&&
        parentChain(groundedOn).at(-1)!==parentChain(old.subjectId).at(-1),'白模侧向支点需保留源文接触与实际垂直承托');
    }else ensure(!groundedOn,'白模原有垂直支点不可替换为无关支撑');
    if(state&&same&&axis==='z')for(const endpoint of endpoints)state[endpoint]=otherId;
    if(state&&groundedOn)for(const endpoint of endpoints)state[endpoint]=groundedOn;
    ensure(subjectId!==old.subjectId||otherId!==old.otherId||axis!==old.axis,'白模支点没有实际变动');
    rules[proposal.checkIndex]={...old,subjectId,otherId,axis,source:sourceQuote};changed=true;
  }
  for(const c of raw.additionalContacts??[]){
    const shot=scene.shots.find(s=>s.id===c.shotId),a=byId.get(c.subjectId),b=byId.get(c.otherId);
    ensure(shot&&shot.startFrame<=c.start&&c.start<=c.end&&c.end<=shot.endFrame,'白模新增接触不在对应动作镜内');
    ensure(a&&b&&a.role!=='effect'&&b.role!=='effect'&&parentChain(a.id).at(-1)!==parentChain(b.id).at(-1),'白模新增接触须涉及两个独立的实体');
    ensure(c.sourceQuote.trim().length>=2&&source.includes(c.sourceQuote),'白模新增接触缺少本段原文');
    const toleranceMeters=Math.min(...a.dimensions,...b.dimensions)*scene.unitScale*.005;
    rules.push({kind:'support',subjectId:a.id,otherId:b.id,axis:c.axis,expectedMeters:0,toleranceMeters,
      start:c.start,end:c.end,source:c.sourceQuote});
    changed=true;
  }
  next.geometryChecks=rules;
  ensure(changed,'白模结构修订未修改网格、姿态或支点');
  return {plan,scene:validatePrevisScene(preparePrevisGeometry(validatePrevisScene(next),{...context,plan})),contacts:raw.contacts,additionalContacts:raw.additionalContacts??[],ownerships:raw.ownerships??[]};
}
