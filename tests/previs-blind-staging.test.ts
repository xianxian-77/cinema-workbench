import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type {PrevisObject,PrevisScene,PrevisVector as Vec} from '../src/shared/previs-render-types';
import type {BlindResult} from '../src/main/production/previs-blind-review';
import {preparePrevisGeometry} from '../src/main/production/previs-geometry';
import {findBlender,runPrevisProcess} from '../src/main/production/previs-renderer';
import {applyBlindStaging,proposeBlindStaging,resolveBlindStagingEvidence,reviewPairedMountApproach} from '../src/main/production/frame/previs-blind-staging';

const v=(x=0,y=0,z=0):Vec=>[x,y,z];
const pose=(frame:number,position:Vec,rotation=v())=>({frame,position,rotation,scale:v(1,1,1)});
function proxy(id:string):PrevisObject{
  return {id,name:id,parentId:null,primitive:'cube',role:'actor',dimensions:v(1,1,1),keys:[pose(1,v())],color:v(.3,.6,.5)};
}
const makeShot=(id:string,a:number,b:number)=>({id,startFrame:a,endFrame:b,lens:50,description:'',keys:[a,b].map(frame=>
  ({frame,position:v(0,-3,2),target:v(),roll:0})),motionBeats:[{mode:'action' as const,startFrame:a,endFrame:b,objectIds:['body','tip'],reason:'转动'}]});
function fixture(){
  const body=proxy('body'),tip=proxy('tip');
  body.keys=[pose(1,v(),v(0,0,90)),pose(10,v(0,.2,0),v(0,0,90))];
  tip.physicalOwnerId='body';tip.keys=[pose(1,v(0,1)),pose(10,v(0,1.2))];
  tip.dimensions=v(.2,.2,.2);
  const unrelated=proxy('extra');
  const scene:PrevisScene={version:'1.0',fps:8,frameCount:16,width:320,height:240,unitScale:1,notes:[],
    objects:[body,tip,unrelated],shots:[makeShot('first',1,4),makeShot('mid',5,12),makeShot('last',13,16)],
    geometryChecks:[{kind:'dimension',axis:'x',subjectId:'body',otherId:'',start:1,end:16,expectedMeters:1,toleranceMeters:.005,source:'模型尺寸'}]};
  const context={source:'机器抬起部件。',plan:{assets:[{proxy_id:'body',source_asset_id:'idA',label:'机器'}]},references:[]};
  const row:BlindResult={id:'mid',readable:false,intent:'抬起部件',reason:'关节与躯体看似脱开',observation:'浮块沿直线上升',ambiguity:'连接处不可见',frames:[5,12]};
  return {scene,row,context};
}
const scope={shotId:'mid',quote:'抬起部件'};
const bridge={...scope,id:'link',from:{id:'body',offset:v()},to:{id:'tip',offset:v()},thickness:.12};
const base={reason:'轮廓连接到运动端点',poses:[],parts:[],bridges:[]};

test('逐帧的真实连接跨局部/世界坐标驱动；主体、本镜相机与尺寸检查不变',()=>{
 const {scene,row,context}=fixture(),old=structuredClone(scene);
 const {scene:fixed}=applyBlindStaging(scene,[row],context,{...base,bridges:[bridge]});
 assert.ok(fixed);assert.deepEqual(old,scene);assert.deepEqual(fixed.shots,old.shots);
 assert.deepEqual(fixed.geometryChecks,old.geometryChecks);assert.deepEqual(fixed.objects.slice(0,3),old.objects);
 const link=fixed.objects[3];assert.equal(link.parentId,'body');assert.equal(link.keys.length,16);
 for(const k of link.keys){
   assert.ok(Math.abs(k.position[0]-.5)<1e-8&&Math.abs(k.position[1])<1e-8);
   assert.ok(Math.abs(k.scale[2]*link.dimensions[2]-1)<1e-8);
   assert.ok(Math.abs(k.rotation[1]-90)<1e-8&&Math.abs(k.rotation[2])<1e-8);
 }
});
test('镜内补姿态冻结相邻切点及原缩放曲线，不影响其他主体',()=>{
 const {scene,row,context}=fixture();const old=scene.objects[0];
 const revised=applyBlindStaging(scene,[row],context,{...base,poses:[{...scope,id:'body',keys:[{frame:5,position:v(0,.15),rotation:v(0,0,95)},{frame:12,position:v(0,.27),rotation:v(0,0,97)}]}]}).scene!;
 const keys=revised.objects[0].keys;
 assert.ok(Math.abs(keys.find(k=>k.frame===4)!.position[1]-.2/3)<1e-10);assert.equal(keys.find(k=>k.frame===13)!.position[1],.2);
 assert.deepEqual(keys.find(k=>k.frame===10),old.keys[1]);assert.deepEqual(revised.objects.slice(1),scene.objects.slice(1));
 const noChange=applyBlindStaging(scene,[row],context,{...base,poses:[{...scope,id:'body',keys:[{frame:10,position:old.keys[1].position,rotation:old.keys[1].rotation}]}]});
 assert.equal(noChange.scene,undefined);
});
test('不允许无关镜号、其他角色、伪造原文、跨主体连接或直接改相机、物理检查',()=>{
 const {scene,context,row}=fixture();
 for(const link of [{...bridge,shotId:'last'},{...bridge,to:{id:'extra',offset:v()}},{...bridge,quote:'伪造'}, {...bridge,thickness:1},{...bridge,id:'body'}])
   assert.throws(()=>applyBlindStaging(scene,[row],context,{...base,bridges:[link]}));
 for(const extra of [{shots:[]},{geometryChecks:[]},{poses:[{...scope,id:'body',keys:[{frame:2,position:v(),rotation:v()}]}]},
   {poses:[{...scope,id:'body',keys:[{frame:6,position:v(),rotation:v(),scale:v(2,2,2)}]}]}, {poses:[{...scope,id:'extra',keys:[{frame:6,position:v(),rotation:v()}]}]}])
   assert.throws(()=>applyBlindStaging(scene,[row],context,{...base,...extra}));
 const part={...scope,id:'mount',parentId:'body',primitive:'cube',dimensions:v(.5,.2,.3),position:v(0,.52),rotation:v()};
 assert.ok(applyBlindStaging(scene,[row],context,{...base,parts:[part]}).scene?.objects.some(o=>o.id==='mount'&&o.parentId==='body'));
 assert.throws(()=>applyBlindStaging(scene,[row],context,{...base,parts:[{...part,position:v(0,80)}]}));
});
test('历史独立轨道仅用已绑定身份、唯一名称与命名空间恢复归属',()=>{
 const {scene,context,row}=fixture();const tip=scene.objects[1];
 delete tip.physicalOwnerId;tip.id='body_tip';tip.name='机器末端';
 const updated={...bridge,to:{id:'body_tip',offset:v()}};
 for(const s of scene.shots)s.motionBeats![0].objectIds=['body','body_tip'];
 const fixed=applyBlindStaging(scene,[row],context,{...base,bridges:[updated]}).scene;
 assert.equal(fixed?.objects[1].physicalOwnerId,'body');assert.deepEqual(fixed?.objects[1].keys,tip.keys);
 tip.name='其他';assert.throws(()=>applyBlindStaging(scene,[row],context,{...base,bridges:[updated]}));
});
test('返工实际发送参考图和原观察帧，模型不可应用的修改保留原版，API 故障传播',async t=>{
 const {scene,context,row}=fixture();
 const dir=await mkdtemp(path.join(os.tmpdir(),'previs-staging-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const files=['ref.png','000005.png','000012.png'].map(n=>path.join(dir,n));await Promise.all(files.map(f=>writeFile(f,'x')));
 const input={...context,references:[{filePath:files[0],label:'当前项目的机器'}]};
 const proposed=await proposeBlindStaging(scene,[row],files.slice(1).reverse(),input,async(prompt,_schema,images)=>{
   assert.deepEqual(images,files);assert.ok(prompt.includes(row.observation)&&prompt.includes(input.references[0].label));
   return JSON.stringify({...base,bridges:[bridge]});
 });
 assert.ok(proposed.scene);
 const invalid=await proposeBlindStaging(scene,[row],files,input,async()=>JSON.stringify({...base,shots:[]}));
 assert.equal(invalid.scene,undefined);assert.match(invalid.reason,/未应用/);
 await assert.rejects(proposeBlindStaging(scene,[row],files,input,async()=>{throw new Error('API 连接中断')}),/API 连接中断/);
});

test('源文涉及的工作面可有真实通口或单边缺口，保留外尺寸、既有支撑与时间',()=>{
 const {scene,row,context}=fixture();
 const plate=proxy('plate');plate.role='prop';scene.objects.push(plate);
 scene.geometryChecks!.push({kind:'support',subjectId:'body',otherId:'plate',axis:'z',start:5,end:12,source:'坐落在支点',expectedMeters:0,toleranceMeters:.002});
 const aperture={...scope,id:'plate',axis:'z',center:[0,-.35],size:[.25,.3]};
 const fixed=applyBlindStaging(scene,[row],context,{...base,apertures:[aperture]}).scene!;
 const {aperture:hole,...rest}=fixed.objects.find(o=>o.id==='plate')!;
 assert.deepEqual(hole,{axis:'z',center:[0,-.35],size:[.25,.3]});assert.deepEqual(rest,plate);
 assert.deepEqual(fixed.shots,scene.shots);assert.deepEqual(fixed.geometryChecks,scene.geometryChecks);
 for(const bad of [{...aperture,size:[1,.3]},{...aperture,center:[.45,.45],size:[.1,.1]},{...aperture,center:[.49,0]}, {...aperture,id:'body'}, {...aperture,id:'extra'}, {...aperture,axis:'w'}])
   assert.throws(()=>applyBlindStaging(scene,[row],context,{...base,apertures:[bad]}));
});

test('部分镜头候选无效时仍能单独复核其他镜头，拒绝跨批假镜号',async t=>{
 const {scene,context,row}=fixture();
 const dir=await mkdtemp(path.join(os.tmpdir(),'previs-staging-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const files=['000001.png','000004.png','000005.png','000012.png'].map(n=>path.join(dir,n));await Promise.all(files.map(f=>writeFile(f,'x')));
 const rows=[{...row,id:'first',frames:[1,4]},row];
 const bad={...scope,id:'extra',keys:[{frame:7,position:v(),rotation:v(0,2)}]};
 const packet={...base,poses:[bad],bridges:[{...bridge,shotId:'first'}]};
 const partial=await proposeBlindStaging(scene,rows,files,context,async()=>JSON.stringify(packet));
 assert.ok(partial.scene?.objects.find(o=>o.id==='link'));assert.match(partial.reason,/mid 未应用/);
 const other=await proposeBlindStaging(scene,rows,files,context,async()=>JSON.stringify({...packet,poses:[{...bad,shotId:'last'}]}));
 assert.equal(other.scene,undefined);
});

function mountFixture(){
 const {scene,context,row}=fixture();
 scene.objects=scene.objects.filter(o=>o.id!=='extra');
 const body=scene.objects[0];body.dimensions=v(.2,.2,.2);body.keys=[pose(1,v(0,-2))];
 const tip=scene.objects[1];tip.keys=[pose(1,v(),v(-5,0,0))];tip.dimensions=v(.3,.4,.02);
 scene.geometryChecks=[];
 for(const [id,x] of [['left',-.6],['right',.6]] as const){
   const base=proxy(id);base.role='prop';base.dimensions=v(.5,.1,.1);base.keys=[pose(1,v(x,0,.02))];
   scene.objects.push(base);
 }
 scene.shots[1].actionSightTargets=['tip','left','right'].map(objectId=>({objectId,frames:[8]}));
 const mount={...scope,id:'jaw',parentId:'left',subjectId:'tip',axis:'x',side:'negative',frame:8,start:7,end:10};
 return {scene,context,row,mount};
}
test('从真实物体表面生成静态安装座，两侧分别随各自装置运动，加入原生接触测量',()=>{
 const {scene,row,context,mount}=mountFixture();
 const fixed=applyBlindStaging(scene,[row],context,{...base,mounts:[mount,{...mount,id:'opposed',parentId:'right',side:'positive'}]}).scene!;
 const [left,right]=['jaw','opposed'].map(id=>fixed.objects.find(o=>o.id===id)!);
 assert.equal(left.parentId,'left');assert.equal(right.parentId,'right');assert.equal(left.keys.length,1);
 assert.ok(fixed.objects.some(o=>o.id==='jaw_seat'&&o.parentId==='left'));
 assert.ok(fixed.objects.some(o=>o.id==='opposed_seat'&&o.parentId==='right'));
 const rules=fixed.geometryChecks!;
 assert.deepEqual(rules.map(r=>[r.kind,r.subjectId,r.otherId,r.start,r.end]),
   [['support','tip','jaw',7,10],['support','opposed','tip',7,10]]);
 assert.deepEqual(fixed.shots,scene.shots);assert.deepEqual(fixed.objects.slice(0,scene.objects.length),scene.objects);
});
test('安装座拒绝跨镜接触、凭空远端支点、错误实体和虚构依据',()=>{
 const {scene,row,context,mount}=mountFixture();
 for(const edit of [{...mount,frame:15},{...mount,end:16},{...mount,parentId:'body'}, {...mount,quote:'编造台词'}, {...mount,subjectId:'left'},
   {...mount,side:'around'}, {...mount,id:'left'}])
   assert.throws(()=>applyBlindStaging(scene,[row],context,{...base,mounts:[edit]}));
 scene.objects.find(o=>o.id==='left')!.keys=[pose(1,v(-100))];
 assert.throws(()=>applyBlindStaging(scene,[row],context,{...base,mounts:[mount]}),/过远/);
});

test('Blender 实测带真实安装杆的两侧工作面共同接触倾斜部件',{skip:process.env.PREVIS_GEOMETRY_TEST!=='1'},async t=>{
 const {scene,context,row,mount}=mountFixture();
 const fixed=applyBlindStaging(scene,[row],context,{...base,mounts:[mount,{...mount,id:'opposed',parentId:'right',side:'positive'}]}).scene!;
 const input=preparePrevisGeometry(fixed,context);
 const dir=await mkdtemp(path.join(os.tmpdir(),'previs-contact-mount-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const sceneFile=path.join(dir,'scene.json');await writeFile(sceneFile,JSON.stringify(input));
 const signal=new AbortController().signal;
 const blender=await findBlender(signal),script=path.resolve('resources/frame/previs-render.py');
 const entry='import runpy, sys; sys.dont_write_bytecode=True; script=sys.argv.pop(sys.argv.index("--")+1); runpy.run_path(script)["main"](audit_only=True)';
 await runPrevisProcess(blender.path,['--background','--factory-startup','--disable-autoexec','--python-exit-code','1','--python-expr',entry,'--',script,sceneFile,dir],{cwd:dir,signal});
 const report=JSON.parse(await readFile(path.join(dir,'audit.json'),'utf8'));
 assert.equal(report.status,'passed');const checks=report.checks.filter((r:{kind:string})=>r.kind==='support');
 assert.equal(checks.length,2);assert.ok(checks.every((r:{framesChecked:number;violationCount:number})=>r.framesChecked===4&&r.violationCount===0));
});


test('同镜剪辑、计划和角色动作提供稳定证据编号；跨镜或通用自查不能授权装配',async()=>{
 const {row,scene,context}=fixture();
 const full={...context,cuts:[{id:'mid',action:'固定靠面贴住局部外缘。'},{id:'first',action:'抬起后放下。'}],
   plan:{...context.plan,shots:[{id:'mid',primary_action:'两侧靠面压住局部。',actor_states:[{
     actor_id:'body',contact_transition:'受力后回缩。'}]}],acceptance_checks:['任何部件都应增加托架。']}};
 const noAsk=async():Promise<string>=>{throw new Error('意外请求');};
 const {quote:_,...bind}=bridge;
 const patch={...base,bridges:[{...bind,evidenceId:'mid:E1'}]};
 const data=await resolveBlindStagingEvidence(patch,[row],full,noAsk);
 assert.deepEqual(data,{...base,bridges:[{...bind,quote:'固定靠面贴住局部外缘。'}]});
 assert.ok(applyBlindStaging(scene,[row],full,data).scene);
 for(const quote of ['两侧靠面压住局部。','受力后回缩。']){
   assert.ok(applyBlindStaging(scene,[row],full,{...base,bridges:[{...bind,quote}]}).scene);
 }
 for(const quote of ['任何部件都应增加托架。','抬起后放下。']){
   assert.throws(()=>applyBlindStaging(scene,[row],full,{...base,bridges:[{...bind,quote}]}),/本镜叙事/);
 }
 for(const response of [{...bind,evidenceId:'first:E1'},{...bind,evidenceId:'mid:E1',quote:'任意'}]){
   const result=await resolveBlindStagingEvidence({...base,bridges:[response]},[row,{...row,id:'first'}],full,noAsk);
   assert.throws(()=>applyBlindStaging(scene,[row],full,result),/格式无效/);
 }
});

test('旧提案仅重选不获授权的文本，可舍弃；模型不能借机改动构件或越镜',async()=>{
 const {row,context}=fixture();
 const full={...context,cuts:[{id:'mid',action:'夹住端点。'},{id:'first',action:'停止。'}]};
 const others=[row,{...row,id:'first'}],known={...bridge,quote:'夹住端点。'},missing={...bridge,id:'other',quote:'确认没有穿透'};
 const raw={...base,bridges:[known,missing]};
 for(const choice of ['mid:E1',null] as const){
   let calls=0;
   const resolved=await resolveBlindStagingEvidence(raw,others,full,async(prompt,_schema,images)=>{
     ++calls;assert.deepEqual(images,[]);assert.ok(prompt.includes('确认没有穿透')&&prompt.includes('夹住端点。'));
     return JSON.stringify({selections:[{key:'bridges[1]',evidenceId:choice}]});
   });
   assert.equal(calls,1);
   assert.deepEqual(resolved,{...raw,bridges:choice?[known,{...missing,quote:known.quote}]:[known]});
   assert.equal(raw.bridges[1].quote,'确认没有穿透');
 }
 for(const selection of [{key:'bridges[1]',evidenceId:'first:E1'},{key:'bridges[1]',evidenceId:'mid:E1',thickness:2}]){
   const resolved=await resolveBlindStagingEvidence(raw,others,full,async()=>JSON.stringify({selections:[selection]}));
   assert.deepEqual(resolved,raw);
 }
 await assert.rejects(resolveBlindStagingEvidence(raw,others,full,async()=>{throw new Error('请求取消');}),/请求取消/);
});


test('要求动态闭合时必须量得到两个真实安装面相向合拢；静止托持、插入仍可成立',async()=>{
 const {scene,row,context,mount}=mountFixture();
 const packet={...base,mounts:[mount,{...mount,id:'other',side:'positive',parentId:'right'}]};
 const choose=(event:string,orientation:string|null)=>async()=>JSON.stringify({decisions:[{pair:0,event,orientation,evidenceId:'mid:E1',reason:'按本镜的工作面检查。'}]});
 for(const event of ['insertion','hold','closing','uncertain']){
   const result=await reviewPairedMountApproach(scene,[row],context,packet,choose(event,'x/negative'));
   assert.equal((result.data as typeof packet).mounts.length,['insertion','hold'].includes(event)?2:0);
 }
 const left=scene.objects.find(o=>o.id==='left')!;
 left.keys=[pose(1,v(-.75,0,.02)),pose(5,v(-.75,0,.02)),pose(7,v(-.6,0,.02))];
 const corrected=await reviewPairedMountApproach(scene,[row],context,packet,choose('closing','x/negative'));
 assert.equal((corrected.data as typeof packet).mounts.length,2);
 const wrong=await reviewPairedMountApproach(scene,[row],context,packet,choose('closing','x/positive'));
 assert.equal((wrong.data as typeof packet).mounts.length,0);
 const otherAxis=await reviewPairedMountApproach(scene,[row],context,packet,choose('closing','z/negative'));
 assert.equal((otherAxis.data as typeof packet).mounts.length,0);
 // World translation without relative closing is not a cause.
 const right=scene.objects.find(o=>o.id==='right')!;
 right.keys=[pose(1,v(.45,0,.02)),pose(5,v(.45,0,.02)),pose(7,v(.6,0,.02))];
 const together=await reviewPairedMountApproach(scene,[row],context,packet,choose('closing','x/negative'));
 assert.equal((together.data as typeof packet).mounts.length,0);
});

test('同一提案调整装置、受力件或其祖先时，用实际候选姿态测间距并且只应用一次',async()=>{
 for(const mode of ['装置','装置祖先','受力件','受力件祖先','新增安装座'] as const){
   const {scene,row,context,mount}=mountFixture();
   const subjectEdit=mode.startsWith('受力件');
   const target=scene.objects.find(o=>o.id===(subjectEdit?'tip':'left'))!;
   let driven=target;
   if(mode.endsWith('祖先')){
     driven=proxy('rig');driven.role=subjectEdit?'actor':'prop';target.parentId=driven.id;
     delete target.physicalOwnerId;
     scene.objects.push(driven);
     scene.shots[1].actionSightTargets!.push({objectId:driven.id,frames:[8]});
   }
   const position=driven.keys[0].position;
   const xyz=(x:number):Vec=>[position[0]+x,position[1],position[2]];
   const poses=[{...scope,id:driven.id,keys:subjectEdit?
     [{frame:5,position,rotation:v()},{frame:7,position,rotation:v(0,0,30)},{frame:8,position,rotation:v(0,0,30)}]:
     [{frame:5,position:xyz(-.15),rotation:v()},{frame:7,position,rotation:v()}]}];
   const parts=mode==='新增安装座'?[{...scope,id:'bracket',parentId:'left',primitive:'cube',position:v(.1),rotation:v(),dimensions:v(.45,.09,.09)}]:[];
   const source=structuredClone(scene),mounts=[{...mount,parentId:parts.length?'bracket':'left'},
     {...mount,id:'opposed',parentId:'right',side:'positive'}];
   const full={...base,poses,parts,mounts};
   const trajectory=applyBlindStaging(scene,[row],context,{...base,poses,parts}).scene!;
   type Option={id:string;closes:boolean;approachMillimeters:number;contactGapMillimeters:number};
   async function review(candidate:PrevisScene,packet:unknown){
     let measurement:Option|undefined;
     const result=await reviewPairedMountApproach(candidate,[row],context,packet,async prompt=>{
       const input=JSON.parse(prompt.split('\n').at(-1)!);
       measurement=input.pairs[0].options.find((o:Option)=>o.id==='x/negative');
       return JSON.stringify({decisions:[{pair:0,event:subjectEdit?'hold':'closing',orientation:'x/negative',
         evidenceId:'mid:E1',reason:'使用本镜动作。'}]});
     });
     assert.ok(measurement,mode);
     return {data:result.data,measurement};
   }
   const measured=await review(scene,full);
   const explicit=await review(trajectory,{...base,mounts});
   assert.deepEqual(measured.measurement,explicit.measurement,mode);
   if(subjectEdit)assert.ok(Math.abs(measured.measurement.contactGapMillimeters-300*Math.cos(Math.PI/6))<1e-4,mode);
   else assert.ok(measured.measurement.closes&&Math.abs(measured.measurement.approachMillimeters-150)<1e-4,mode);
   const final=applyBlindStaging(scene,[row],context,measured.data).scene!;
   const expected=applyBlindStaging(trajectory,[row],context,explicit.data).scene!;
   assert.deepEqual(final,expected,mode);assert.deepEqual(scene,source,mode);
   if(mode==='装置祖先'){
     const atStart={...scope,id:driven.id,keys:[5,7,8].map(frame=>({frame,position,rotation:v()}))};
     const stopped=await review(trajectory,{...base,poses:[atStart],mounts});
     assert.equal(stopped.measurement.closes,false);
     assert.equal((stopped.data as typeof full).mounts.length,0);
   }
 }
});
