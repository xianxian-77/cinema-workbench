import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type {PrevisObject,PrevisScene,PrevisVector} from '../src/shared/previs-render-types';
import {preparePrevisGeometry,PrevisGeometryFailure} from '../src/main/production/previs-geometry';
import {renderPrevis} from '../src/main/production/previs-renderer';
import {applyPrevisStructureRepair,structureFailures} from '../src/main/production/frame/previs-structure-repair';

const source='沿墙慢慢侧移，肩垫抵住侧壁，双脚踏在地面。';
const key=(position:PrevisVector,frame=1)=>({frame,position,rotation:[0,0,0] as PrevisVector,scale:[1,1,1] as PrevisVector});
const proxy=(id:string,role:PrevisObject['role'],dimensions:PrevisVector,position:PrevisVector,parentId:string|null=null):PrevisObject=>({
 id,name:id,role,primitive:'cube',dimensions,color:[.2,.8,.4],parentId,keys:[key(position)],
});
function fixture(){
 const actor=proxy('body','actor',[1,1,1],[0,0,.5]);actor.keys.push(key([0,.4,.5],9));
 const wall=proxy('wall','environment',[1,3,2],[-1,0,1]),ground=proxy('floor','environment',[6,6,.2],[0,0,-.1]);
 const raw:PrevisScene={version:'1.0',unitScale:1,fps:8,frameCount:9,width:192,height:144,notes:[],objects:[actor,wall,ground],
   shots:[{id:'side',startFrame:1,endFrame:9,lens:42,description:source,
     keys:[{frame:1,position:[3,-4,2],target:[0,0,.8],roll:0},{frame:9,position:[3,-4,2],target:[0,.1,.8],roll:0}],
     motionBeats:[{mode:'action',startFrame:1,endFrame:9,objectIds:['body'],reason:'沿墙侧移'}]}]};
 const context={plan:{assets:[{proxy_id:'body',source_asset_id:'current-revision',label:'主体'},{proxy_id:'wall',source_asset_id:'wall-image',label:'侧壁'}],
   shots:[{id:'side',actor_states:[{actor_id:'body',start_support:'wall',end_support:'floor'}]}]}};
 const base=preparePrevisGeometry(raw,context);
 const index=base.geometryChecks!.findIndex(rule=>rule.source==='side 支点'&&rule.otherId==='wall');
 const row=base.geometryChecks![index],violation={frame:1,reason:'support-too-low',measuredMeters:-2};
 const error=new PrevisGeometryFailure({version:'1.0',status:'failed',unitScale:1,checkedFrames:9,
   checks:[{...row,framesChecked:1,violationCount:1,firstViolation:violation,worstViolation:violation}]},'audit.json');
 const pad=proxy('pad','actor',[.05,.2,.2],[-.475,0,0],'body');
 const patch={edits:[],parts:[pad],contacts:[{checkIndex:index,subjectId:'pad',otherId:'wall',axis:'x',groundedOn:'floor',sourceQuote:'肩垫抵住侧壁，双脚踏在地面'}]};
 const apply=(value:unknown=patch)=>applyPrevisStructureRepair(base,context,structureFailures(base,error),value,source);
 return {patch,apply,base,context,checkIndex:index};
}
test('side bracing preserves the measured pair, vertical footing, project identities and camera',()=>{
 const {apply,base,context}=fixture(),fixed=apply();
 assert.deepEqual(fixed.scene.shots,base.shots);assert.deepEqual(fixed.plan.assets,context.plan.assets);
 assert.deepEqual(fixed.scene.objects.slice(0,base.objects.length),base.objects);
 assert.equal(fixed.plan.shots![0].actor_states![0].start_support,'floor');
 assert.equal(context.plan.shots[0].actor_states[0].start_support,'wall');
 assert.ok(fixed.scene.geometryChecks!.some(r=>r.kind==='support'&&r.subjectId==='pad'&&r.otherId==='wall'&&r.axis==='x'&&r.start===1));
 assert.ok(fixed.scene.geometryChecks!.some(r=>r.kind==='support'&&r.subjectId==='body'&&r.otherId==='floor'&&r.axis==='z'&&r.start===1));
 assert.ok(fixed.scene.geometryChecks!.some(r=>r.kind==='collision'&&[r.otherId,r.subjectId].includes('pad')&&[r.otherId,r.subjectId].includes('wall')));
});
test('rejects fabricated sources, ungrounded transfers, regrouping and shrinking a formal asset',()=>{
 const {patch,apply,base,checkIndex}=fixture(),c=patch.contacts[0];
 for(const contact of [{...c,groundedOn:null},{...c,groundedOn:'pad'},{...c,otherId:'floor'},{...c,sourceQuote:'悬浮'},{...c,checkIndex:checkIndex+1}]){
   assert.throws(()=>apply({...patch,contacts:[contact]}));
 }
 const obj=base.objects[0],edit={id:obj.id,primitive:obj.primitive,dimensions:obj.dimensions,keys:obj.keys};
 for(const invalid of [{...edit,parentId:'wall'},{...edit,dimensions:[.8,.8,.8]},{...edit,keys:[{...obj.keys[0],scale:[1,.1,1]}]}]){
   assert.throws(()=>apply({...patch,edits:[invalid]}));
 }
 assert.throws(()=>apply({...patch,parts:[{...patch.parts[0],role:'effect'}]}));
 assert.throws(()=>apply({...patch,shots:[]}));
});
test('a source-required grip adds an independently measured pair exactly over its shot interval',()=>{
 const {patch,apply}=fixture(),grip={shotId:'side',subjectId:'pad',otherId:'wall',axis:'x',start:2,end:7,sourceQuote:'肩垫抵住侧壁'};
 const verified=apply({...patch,additionalContacts:[grip]}).scene;
 assert.ok(verified.geometryChecks?.some(r=>r.source===grip.sourceQuote&&r.subjectId==='pad'&&r.otherId==='wall'&&r.start===2&&r.end===7));
 for(const invalid of [{...grip,end:10},{...grip,otherId:'body'},{...grip,sourceQuote:'编造动作'}]){
   assert.throws(()=>apply({...patch,additionalContacts:[invalid]}));
 }
});
test('explicit source-authored vertical support cannot be silently reclassified as side contact',()=>{
 const {base,context,patch,checkIndex}=fixture();const rule=base.geometryChecks![checkIndex];
 rule.source='双脚踏在地面';const findings=[{...rule,checkIndex,framesChecked:1,violationCount:1,firstViolation:null,worstViolation:null}];
 assert.throws(()=>applyPrevisStructureRepair(base,context,findings,patch,source),/侧向支点/);
});
test('real Blender rejects vertical misclassification and publishes corrected side contact only after all checks', {skip:process.env.PREVIS_SMOKE!=='1',timeout:180_000},async t=>{
 const {base,context,patch}=fixture(),root=await fs.mkdtemp(path.join(os.tmpdir(),'previs-structure-'));
 t.after(()=>fs.rm(root,{force:true,recursive:true}));
 const options={allowedRoot:root,resourcesDir:path.resolve('resources'),ffmpeg:path.resolve('node_modules/ffmpeg-static/ffmpeg'),
   ffprobe:path.resolve('node_modules/@ffprobe-installer/darwin-arm64/ffprobe'),signal:new AbortController().signal};
 let measured:PrevisGeometryFailure|undefined;
 await assert.rejects(renderPrevis({...options,directory:path.join(root,'before'),scene:base}),error=>{
   if(!(error instanceof PrevisGeometryFailure))return false;measured=error;return true;
 });
 assert.ok(measured);
 const failures=structureFailures(base,measured);assert.ok(failures.some(row=>row.subjectId==='body'&&row.otherId==='wall'));
 const added={shotId:'side',subjectId:'pad',otherId:'wall',axis:'x',start:2,end:7,sourceQuote:'肩垫抵住侧壁'};
 const {scene}=applyPrevisStructureRepair(base,context,failures,{...patch,additionalContacts:[added]},source);
 const done=await renderPrevis({...options,directory:path.join(root,'after'),scene,sightTargets:[{shotId:'side',target:'主体肩部',objectId:'body'}]});
 const audit=JSON.parse(await fs.readFile(path.join(path.dirname(done.reportPath),'audit.json'),'utf8'));
 assert.equal(audit.status,'passed');assert.equal(audit.checkedFrames,9);
 assert.ok(audit.checks.some((r:{source:string;framesChecked:number})=>r.source===added.sourceQuote&&r.framesChecked===6));
 assert.ok(done.videoHash&&done.blendHash);assert.equal(done.frameEnd,9);
});
