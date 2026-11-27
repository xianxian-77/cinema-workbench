import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, {type TestContext} from 'node:test';
import {applyPrevisStructureRepair} from '../src/main/production/frame/previs-structure-repair';
import {preparePrevisGeometry, readPrevisAudit, untouchedPrevisFailures} from '../src/main/production/previs-geometry';
import {findBlender, runPrevisProcess, validatePrevisScene} from '../src/main/production/previs-renderer';
import {previsSightTargets,type PrevisOcclusion,type PrevisSightTarget} from '../src/main/production/previs-visibility';
import type {PrevisGeometryCheck, PrevisObject, PrevisScene, PrevisTransformKey, PrevisVector} from '../src/shared/previs-render-types';

const frames = 9;
type Check = PrevisGeometryCheck;
type Example = PrevisScene & {geometryChecks: Check[]};
type Violation = {frame: number; reason: string; measuredMeters: number|null; subjectTranslationWorldMeters?: PrevisVector;
  subjectTranslationLocalUnits?:PrevisVector;supportBoundsWorldMeters?:{subject:[number,number];other:[number,number]};
  footprintSeparationMeters?:Partial<Record<Check['axis'],number>>};
type Result = Check & {framesChecked: number; violationCount: number; firstViolation: Violation|null; worstViolation: Violation|null};
type Audit = {status: 'passed'|'failed'; unitScale: number; checks: Result[]};

function key(frame: number, position: PrevisVector, rotation: PrevisVector = [0,0,0], scale: PrevisVector = [1,1,1]): PrevisTransformKey {
  return {frame, position, rotation, scale};
}

function prop(id: string, name: string, primitive: PrevisObject['primitive'], dimensions: PrevisVector, keys: PrevisTransformKey[], parentId: string|null = null): PrevisObject {
  return {id, name, role: 'prop', primitive, dimensions, keys, parentId, color: [.5,.7,.8]};
}

function check(kind: Check['kind'], subjectId: string, otherId: string, source: string, values: Partial<Check> = {}): Check {
  return {kind, subjectId, otherId, axis: 'z', expectedMeters: 0, toleranceMeters: .00001, start: 1, end: frames, source, ...values};
}

function scene(unitScale: number, objects: PrevisObject[], geometryChecks: Check[], description: string): Example {
  const camera = {position: [4,-6,3] as PrevisVector, target: [0,0,0] as PrevisVector, roll: 0};
  return {
    version: '1.0', fps: 8, frameCount: frames, width: 96, height: 64, unitScale, objects, geometryChecks,
    shots: [{id: 'detail', startFrame: 1, endFrame: frames, lens: 35, description, keys: [{...camera,frame:1},{...camera,frame:frames}]}], notes: [],
  };
}

async function run(t: TestContext, example: Example, expected: Audit['status'], sight?: {objectId:string; blocker:string|null;reason?:PrevisOcclusion['reason'];target?:Partial<PrevisSightTarget>;probe?:number}): Promise<Audit> {
  const root = await fs.mkdtemp(path.join(process.env.PREVIS_SMOKE_DIR || os.tmpdir(), 'geometry-'));
  if (!process.env.PREVIS_SMOKE_DIR) t.after(() => fs.rm(root, {recursive: true, force: true}));
  const input = preparePrevisGeometry(validatePrevisScene(example));
  const source = path.join(root, 'scene.json');
  await fs.writeFile(source, JSON.stringify(input));
  const targets=sight?[{shotId:example.shots[0].id,target:'视点目标',objectId:sight.objectId,...sight.target}]:[];
  if(sight)await fs.writeFile(path.join(root,'sight-targets.json'),JSON.stringify(targets));
  const signal = new AbortController().signal;
  const blender = await findBlender(signal);
  const script = path.resolve('resources/frame/previs-render.py');
  // Production mesh creation, baking and audit only. This path never creates a GPU context.
  const entry = [
    'import runpy, sys',
    'sys.dont_write_bytecode = True',
    'script = sys.argv[sys.argv.index("--") + 1]',
    'sys.argv.remove(script)',
    'runpy.run_path(script)["main"](audit_only=True)',
  ].join('\n');
  const execution = runPrevisProcess(blender.path, [
    '--background','--factory-startup','--disable-autoexec','--python-exit-code','1','--python-expr',entry,
    '--',script,source,root,
  ], {cwd: root,signal});
  if (expected === 'failed'||sight?.blocker||sight?.reason) await assert.rejects(execution);
  else await execution;
  if(sight){
    const findings=JSON.parse(await fs.readFile(path.join(root,'occlusion.json'),'utf8'));
    if(sight.reason){
      assert.equal(findings.length,1);assert.equal(findings[0].reason,sight.reason);assert.equal(findings[0].objectId,sight.objectId);
      if(sight.probe)assert.equal(findings[0].probeFrame,sight.probe);
    }else assert.deepEqual(findings,sight.blocker?[{...targets[0],blockerId:sight.blocker,firstFrame:1,lastFrame:frames}]:[]);
  }
  const auditPath = path.join(root, 'audit.json');
  const audit = await readPrevisAudit(auditPath,input);
  if (process.env.PREVIS_SMOKE_DIR) t.diagnostic(example.shots[0].description + ' ' + expected + ' ' + auditPath);
  assert.equal(audit.status, expected);
  assert.equal(audit.unitScale, example.unitScale);
  const declaredResults = example.geometryChecks.map(declared => {
    const result = audit.checks.find(check => check.source === declared.source && check.subjectId === declared.subjectId &&
      check.otherId === declared.otherId && check.kind === declared.kind && check.axis === declared.axis &&
      check.start === declared.start && check.end === declared.end);
    assert.ok(result, 'expected a result for ' + declared.source);
    for (const field of Object.keys(declared) as (keyof Check)[]) assert.equal(result[field], declared[field]);
    assert.equal(result.framesChecked, declared.end - declared.start + 1);
    return result;
  });
  if (expected === 'passed') audit.checks.forEach(passed);
  const files = await fs.readdir(root);
  assert(!files.includes('frames') && !files.includes('preview.mp4'), 'CPU audit must not render images or video');
  return {status: expected, unitScale: audit.unitScale, checks: declaredResults};
}

function passed(result: Result) {
  assert.equal(result.violationCount, 0);
  assert.equal(result.firstViolation, null);
  assert.equal(result.worstViolation, null);
}

function singleViolation(result: Result, frame: number): Violation {
  assert.equal(result.violationCount, 1);
  assert.equal(result.firstViolation?.frame, frame);
  assert.equal(result.worstViolation?.frame, frame);
  assert.ok(result.firstViolation.reason);
  return result.firstViolation;
}

const blender = {skip: process.env.PREVIS_GEOMETRY_TEST === '1' ? false : 'Set PREVIS_GEOMETRY_TEST=1 to run the local Blender CPU audit'};

test('装配连接处和两个支点之间的实际运动保持独立检查',async t=>{
  const shelf=prop('shelf','支架底板','cube',[4,2,.2],[key(1,[0,0,-.1])]);
  const wall=prop('wall','支架侧板','cube',[.2,2,1],[key(1,[-1.9,0,.4])],'shelf');
  const cart=prop('cart','移动滑块','cube',[.2,.2,.2],[
    key(1,[0,0,.2]),key(3,[.8,0,.2]),key(5,[1.8,0,1]),key(7,[3,0,.2]),key(9,[3.1,0,.2]),
  ],'shelf');
  const second=prop('landing','独立承台','cube',[2,2,.2],[key(1,[3.1,0,-.1])]);
  const context={plan:{assets:[shelf,cart,second].map(o=>({proxy_id:o.id,label:o.name,source_asset_id:o.id})),shots:[
    {id:'detail',actor_states:[{actor_id:'cart',start_support:'shelf',end_support:'landing'}]},
  ]}};
  const input=scene(1,[shelf,wall,cart,second],[
    check('support','cart','shelf','前段承重',{end:3}),
    check('support','cart','landing','后段承重',{start:7}),
  ],'跃过支架间隙');
  const current=preparePrevisGeometry(input,context),rules=current.geometryChecks!;
  const intersects=(a:string,b:string)=>rules.some(rule=>rule.kind==='collision'&&[a,b].every(id=>id===rule.subjectId||id===rule.otherId));
  assert(!intersects('shelf','wall'),'固定接合件属于同一实物');
  assert(intersects('cart','shelf')&&intersects('cart','wall'),'同车架上的独立滑块与侧板仍须避碰');
  assert.deepEqual(rules.filter(r=>r.kind==='support').map(r=>[r.otherId,r.start,r.end]),[['shelf',1,3],['landing',7,9]]);
  assert.deepEqual(preparePrevisGeometry(current,context),current);
  if(process.env.PREVIS_GEOMETRY_TEST==='1')await run(t,{...current,geometryChecks:rules},'passed');
});

test('母体移动时仍按项目实际尺寸检查其独立资产，并包含自己的装配件',async t=>{
  const cradle=prop('cradle','装配台','cube',[.3,.2,.02],[key(1,[0,0,-.01])]);
  const module=prop('module','固定在台上的模组底部','cube',[.06,.04,.02],[key(1,[0,0,.02])],'cradle');
  const cap=prop('cap','模组盖','cube',[.06,.04,.01],[key(1,[0,0,.015])],'module');
  const input=scene(1,[cradle,module,cap],[],'带装配盖的独立模组');
  const context={anchors:[{name:'测量模组',quantity:1,heightCm:3,source:'user' as const}],
    assets:[{id:'module-asset',name:'测量模组'}],plan:{assets:[{proxy_id:'module',source_asset_id:'module-asset',label:'模组'}]}};
  const current=preparePrevisGeometry(input,context);
  const dims=current.geometryChecks!.filter(rule=>rule.kind==='dimension');
  const unmapped=preparePrevisGeometry(input,{...context,plan:{assets:[{proxy_id:'module',source_asset_id:null,label:'测量模组'}]}});
  assert(!unmapped.geometryChecks!.some(rule=>rule.kind==='dimension'));
  assert.equal(dims.length,1);assert.equal(dims[0].subjectId,'module');assert.equal(dims[0].expectedMeters,.03);
  if(process.env.PREVIS_GEOMETRY_TEST==='1'){
    await run(t,{...current,geometryChecks:current.geometryChecks!},'passed');
    const short=structuredClone(current);short.objects[2].dimensions[2]=.006;
    const measured=preparePrevisGeometry(short,context);
    const audit=await run(t,{...measured,geometryChecks:measured.geometryChecks!},'failed');
    assert.equal(audit.checks.find(r=>r.kind==='dimension')!.firstViolation?.reason,'dimension-mismatch');
  }
});

test('世界轨迹肢体的来源归属只消除同角色误检，对外接触、已声明的内部检查和原轨迹保留',async t=>{
  const actor={...prop('puppet','木偶躯干','cube',[.3,.3,.3],[key(1,[0,0,.2])]),role:'actor' as const};
  const foot={...prop('rightfoot','独立控制的靴子','cube',[.1,.1,.1],[key(1,[0,0,.05])]),role:'actor' as const};
  const peer={...prop('peer','另一位木偶','cube',[.3,.3,.3],[key(1,[1,0,.2])]),role:'actor' as const};
  const floor=prop('stage','剧台','cube',[3,2,.1],[key(1,[0,0,-.05])]);
  const source='木偶把靴子踩在剧台上。';
  const context={plan:{assets:[actor,peer].map(o=>({proxy_id:o.id,label:o.name,source_asset_id:o.id})),
    shots:[{id:'detail',actor_states:[{actor_id:actor.id,start_support:floor.id,end_support:floor.id}]}]},
    assets:[actor,peer].map(o=>({id:o.id,name:o.name})),anchors:[{name:actor.name,source:'user' as const,heightCm:35,quantity:1}]};
  const base=preparePrevisGeometry(scene(1,[actor,foot,peer,floor],[check('support',foot.id,floor.id,source)],source),context);
  const conflicts=base.geometryChecks!.filter(r=>r.subjectId===actor.id&&r.otherId===foot.id)
    .map(r=>({...r,checkIndex:base.geometryChecks!.indexOf(r),framesChecked:9,violationCount:9,firstViolation:null,worstViolation:null}));
  const proposal={partId:foot.id,ownerId:actor.id,sourceQuote:source};
  const patch={edits:[],parts:[],contacts:[],ownerships:[proposal]};
  const next=applyPrevisStructureRepair(base,context,conflicts,patch,source).scene;
  const rules=next.geometryChecks!,pair=(a:string,b:string)=>rules.some(r=>r.kind==='collision'&&[r.subjectId,r.otherId].includes(a)&&[r.subjectId,r.otherId].includes(b));
  assert(!pair(actor.id,foot.id));assert(pair(foot.id,peer.id));assert(pair(foot.id,floor.id));
  assert.equal(rules.filter(r=>r.kind==='support').length,1);
  assert.deepEqual(next.objects[1].keys,foot.keys);assert.equal(next.objects[1].parentId,null);
  assert.deepEqual(preparePrevisGeometry(next,context),next);
  assert.throws(()=>applyPrevisStructureRepair(base,context,conflicts,{...patch,ownerships:[{...proposal,partId:peer.id}]},source));
  assert.throws(()=>applyPrevisStructureRepair(base,context,conflicts,{...patch,ownerships:[{...proposal,sourceQuote:'别人的动作'}]},source));
  const alias=structuredClone(next);alias.objects[2].physicalOwnerId=actor.id;
  assert.throws(()=>preparePrevisGeometry(alias,context),/独立资产不可合并/);
  const cycle=structuredClone(next);cycle.objects[0].parentId=foot.id;
  assert.throws(()=>validatePrevisScene(cycle),/循环/);
  const explicit={...next,geometryChecks:[...rules,check('collision',actor.id,foot.id,'指定关节不得穿入此部位')]};
  assert(preparePrevisGeometry(explicit,context).geometryChecks!.some(r=>r.source==='指定关节不得穿入此部位'));
  if(process.env.PREVIS_GEOMETRY_TEST!=='1')return;
  await run(t,{...next,geometryChecks:rules},'passed');
  const foreign=structuredClone(next);
  foreign.objects[2].dimensions=[.03,.03,.03];
  foreign.objects[2].keys=[key(1,[1,0,.025]),key(4,[1,0,.025]),key(5,[.02,0,.025]),key(6,[1,0,.025])];
  const measured=preparePrevisGeometry(foreign,context);
  const external=await run(t,{...measured,geometryChecks:measured.geometryChecks!},'failed');
  const hit=external.checks.find(r=>r.kind==='collision'&&[r.subjectId,r.otherId].includes(foot.id)&&[r.subjectId,r.otherId].includes(peer.id));
  assert.equal(hit?.violationCount,1);assert.equal(hit?.firstViolation?.frame,5);
  const wrongSize=structuredClone(next);wrongSize.objects[1].keys=[key(1,[0,0,-.05])];
  const dimensions=await run(t,{...wrongSize,geometryChecks:rules},'failed');
  const badSize=dimensions.checks.find(r=>r.kind==='dimension'&&r.subjectId===actor.id);
  assert.ok(badSize&&badSize.violationCount);
  assert.deepEqual(untouchedPrevisFailures(wrongSize,new Set([foot.id]),[badSize]),[]);
  const internal=await run(t,explicit,'failed');
  assert.equal(internal.checks.find(r=>r.source==='指定关节不得穿入此部位')?.violationCount,frames);
});

test('独立脚部代理跨镜支撑：核对角色、底面、垂直轴和覆盖帧，重试可移除对应的旧躯干检查',async t=>{
  const input=scene(1,[
    {...prop('staff','站务员躯干','cube',[.4,.3,.7],[key(1,[0,0,1.02])]),role:'actor'},
    {...prop('staff_leftfoot','站务员左脚','cube',[.12,.24,.1],[key(1,[0,0,.05])]),role:'actor'},
    prop('floor','站台地面','cube',[4,3,.2],[key(1,[0,0,-.1])]),
  ],[check('support','staff_leftfoot','floor','站务员左脚全程支撑')],'失约的末班车站台支撑');
  input.shots=[{...input.shots[0],id:'first',endFrame:4},{...input.shots[0],id:'second',startFrame:5}].map(shot=>({
    ...shot,keys:[{...shot.keys[0],frame:shot.startFrame},{...shot.keys[1],frame:shot.endFrame}],
  }));
  const actor_states=[{actor_id:'staff',start_support:'floor',end_support:'floor'}];
  const context={plan:{assets:[{proxy_id:'staff',label:'站务员',source_asset_id:'staff-image'}],shots:input.shots.map(s=>({id:s.id,actor_states}))}};
  // Reproduce an old partially processed scene with the original per-shot fallback rules.
  const cached=preparePrevisGeometry(input,{plan:{shots:context.plan.shots}});
  const torso=(s:PrevisScene)=>s.geometryChecks!.filter(r=>r.kind==='support'&&r.subjectId==='staff').map(r=>r.start);
  assert.deepEqual(torso(cached),[1,4,5,9]);
  const current=preparePrevisGeometry(cached,context);
  assert.deepEqual(torso(current),[]);
  assert.deepEqual(current.geometryChecks!.filter(r=>r.kind==='collision'),cached.geometryChecks!.filter(r=>r.kind==='collision'));
  assert.deepEqual(preparePrevisGeometry(current,context),current);
  // A foot with a different owner, time range, axis, or surface cannot replace the torso.
  const uncovered=structuredClone(input);uncovered.geometryChecks[0].end=4;
  assert.deepEqual(torso(preparePrevisGeometry(uncovered,context)),[5,9]);
  const wrongName=structuredClone(input);wrongName.objects[1].name='旅客左脚';
  assert.deepEqual(torso(preparePrevisGeometry(wrongName,context)),[1,4,5,9]);
  const wrongRole=structuredClone(input);wrongRole.objects[1].role='prop';
  assert.deepEqual(torso(preparePrevisGeometry(wrongRole,context)),[1,4,5,9]);
  const differentActor=structuredClone(input);
  differentActor.objects.push({...prop('passenger','旅客','cube',[.3,.3,.5],[key(1,[2,0,.7])]),role:'actor'});
  differentActor.objects[1].parentId='passenger';
  assert.deepEqual(torso(preparePrevisGeometry(differentActor,{plan:{...context.plan,assets:[...context.plan.assets,
    {proxy_id:'passenger',label:'旅客',source_asset_id:'passenger-image'}]}})),[1,4,5,9]);
  const lateral=structuredClone(input);lateral.geometryChecks[0].axis='x';
  assert.deepEqual(torso(preparePrevisGeometry(lateral,context)),[1,4,5,9]);
  const differentSurface=structuredClone(input);differentSurface.objects.push(prop('train','车厢地板','cube',[4,3,.2],[key(1,[8,0,-.1])]));
  differentSurface.geometryChecks[0].otherId='train';
  assert.deepEqual(torso(preparePrevisGeometry(differentSurface,context)),[1,4,5,9]);
  const onTrain=structuredClone(input);
  onTrain.objects[0].parentId=onTrain.objects[1].parentId='floor';
  onTrain.objects[1].name='用作支撑的脚';
  assert.deepEqual(torso(preparePrevisGeometry(onTrain,context)),[]);
  if(process.env.PREVIS_GEOMETRY_TEST!=='1')return;
  await run(t,{...current,geometryChecks:current.geometryChecks!},'passed');
  const floating=structuredClone(current);floating.objects[1].keys[0].position[2]+=.02;
  const fault=await run(t,{...floating,geometryChecks:floating.geometryChecks!},'failed');
  assert.equal(fault.checks.find(r=>r.kind==='support'&&r.subjectId==='staff_leftfoot')?.violationCount,9);
});

test('直通孔和单边缺口的外形维持尺寸，只对保留的实体测量穿入与承托',blender,async t=>{
  const plate=prop('plate','定位板','cube',[2,2,.5],[key(1,[0,0,0])]);
  plate.aperture={axis:'z',center:[0,0],size:[.4,.4]};
  const pin=prop('pin','探针','cube',[.16,.16,.5],[key(1,[0,0,0])]);
  const input=scene(1,[plate,pin],[
    check('collision','pin','plate','探针通过开口'),
    check('dimension','plate','','定位板宽度',{axis:'x',expectedMeters:2}),
  ],'开口实测');
  await run(t,input,'passed');
  pin.keys=[key(1,[.45,0,0])];
  let audit=await run(t,input,'failed');
  assert.ok(audit.checks[0].violationCount>0);
  plate.aperture={axis:'z',center:[.3,0],size:[.4,.4]};
  pin.keys=[key(1,[.98,0,0])];
  await run(t,input,'passed');
  pin.keys=[key(1,[.62,0,.5])];
  input.geometryChecks.push(check('support','pin','plate','确认下方确有支承面'));
  audit=await run(t,input,'failed');
  assert.equal(audit.checks[2].firstViolation?.reason,'missing-support');
});

test('钟表修复：轴穿环孔、工具落在环孔上方和面接触使用真实网格判断', blender, async t => {
  function clock(fault: boolean) {
    const axle = [key(1,[0,0,0]),key(4,[0,0,0]),key(5,[fault ? .8 : 0,0,0]),key(6,[0,0,0])];
    const stylus = [key(1,[.8,0,.3]),key(4,[.8,0,.3]),key(5,[fault ? 0 : .8,0,.3]),key(6,[.8,0,.3])];
    return scene(.01, [
      prop('ring','轴套','torus',[2,2,.4],[key(1,[0,0,0])]),
      prop('axle','表轴','cylinder',[.12,.12,1],axle),
      prop('stylus','检测头','cube',[.12,.12,.2],stylus),
      prop('bench','工作台','cube',[2,2,1],[key(1,[5,0,-.5])]),
      prop('plate','背板','cube',[1,1,.25],[key(1,[5,0,.125])]),
    ], [
      check('collision','axle','ring','修理单：细轴应穿过轴套中心，运动全程避开环壁。',{toleranceMeters:.000001}),
      check('support','stylus','ring','维修分镜：探针放在环壁顶面。',{toleranceMeters:.000001}),
      check('collision','plate','bench','装配图：背板可以贴在台面上。',{toleranceMeters:0}),
    ], '钟表修复');
  }
  const fault = await run(t, clock(true), 'failed');
  const collision = singleViolation(fault.checks[0],5);
  assert.equal(collision.reason, 'penetration');
  const vector = collision.subjectTranslationWorldMeters;
  assert.ok(vector && Math.hypot(...vector) >= collision.measuredMeters! - 1e-9);
  const missing = singleViolation(fault.checks[1],5);
  assert.equal(missing.reason, 'missing-support');
  assert.equal(missing.measuredMeters, null);
  assert.equal(missing.subjectTranslationWorldMeters, undefined);
  assert.deepEqual(missing.footprintSeparationMeters,{x:0,y:0},'位于环孔内时没有可承托的实体面');
  passed(fault.checks[2]);
  await run(t, clock(false), 'passed');
  const displaced=clock(true);
  const axleKey=displaced.objects[1].keys.find(p=>p.frame===5)!;
  axleKey.position=axleKey.position.map((p,i)=>p+vector[i]/displaced.unitScale) as PrevisVector;
  // The probe's independently missing support is intentionally left in place.
  passed((await run(t, displaced, 'failed')).checks[0]);
});

test('木偶剧：支撑只检查落地时段，找出落地后单帧 2.5 厘米悬空', blender, async t => {
  function puppet(fault: boolean) {
    const boot = [key(1,[0,0,.5]),key(3,[0,0,.5]),key(4,[0,0,1]),key(5,[0,0,2]),key(6,[0,0,1]),
      key(7,[0,0,.5]),key(8,[0,0,fault ? .525 : .5]),key(9,[0,0,.5])];
    return scene(1, [
      prop('stage','舞台','cube',[5,5,.5],[key(1,[0,0,-.25])]),
      prop('boot','木偶靴底','cube',[.4,.3,1],boot),
    ], [
      check('support','boot','stage','分镜一：前三帧站稳，再吊起。',{end:3}),
      check('support','boot','stage','分镜一：第七帧回到舞台并保持到结束。',{start:7}),
    ], '木偶剧吊索起落');
  }
  const fault = await run(t, puppet(true), 'failed');
  passed(fault.checks[0]);
  const slip = singleViolation(fault.checks[1],8);
  assert.equal(slip.reason, 'support-gap');
  const gap = slip.measuredMeters;
  assert.ok(gap !== null && Math.abs(gap-.025) < .000001, 'support must report the measured gap in metres');
  assert.deepEqual(slip.subjectTranslationWorldMeters,[0,0,-gap]);
  await run(t, puppet(false), 'passed');
});

test('微距仪器：父级有旋转与非均匀缩放，在毫米场景核对标尺本地轴的实际长度', blender, async t => {
  function microscope(fault: boolean) {
    const poses = [1,4,5,6].map(frame => key(frame,[0,0,0],[0,0,90],[fault && frame === 5 ? 1.1 : 1,1,1]));
    return scene(.001, [
      prop('mount','显微镜台架','cube',[1,1,1],[key(1,[2,1,0],[0,0,90],[2,4,1])]),
      prop('ruler','旋转标尺','cube',[1.5,.25,.1],poses,'mount'),
    ], [
      check('dimension','ruler','','仪器图纸：横标尺长 6 毫米，允许误差 0.01 毫米。',{axis:'x',expectedMeters:.006}),
    ], '显微镜标定');
  }
  const fault = await run(t, microscope(true), 'failed');
  const expansion = singleViolation(fault.checks[0],5);
  assert.equal(expansion.reason, 'dimension-mismatch');
  const length = expansion.measuredMeters;
  assert.ok(length !== null && Math.abs(length-.0066) < 1e-7, 'local x measures 6.6 mm after both transforms');
  assert.equal(expansion.subjectTranslationWorldMeters,undefined);
  await run(t, microscope(false), 'passed');
});

test('侧向贴合与足下承重分开测量；旋转父级的纠正量可直接回写本地关键帧',blender,async t=>{
  const mount={...prop('rig','运动坐标系','cube',[.01,.01,.01],[key(1,[0,0,0],[90,0,0],[1,2,1])]),role:'effect' as const};
  const foot=prop('foot','落脚处','cube',[.2,.2,.2],[
    key(1,[0,.1,0]),key(4,[0,.1,0]),key(5,[0,.15,0]),key(6,[0,.1,0]),
  ],'rig');
  const floor=prop('floor','承台','cube',[2,2,.2],[key(1,[0,0,-.1])]);
  const rail=prop('rail','侧向接触面','cube',[.2,1,1],[key(1,[-.2,0,.5])]);
  const example=scene(.001,[mount,foot,floor,rail],[
    check('support','foot','floor','足部落在横面',{toleranceMeters:.000001}),
    check('support','foot','rail','外侧抵轨',{axis:'x',toleranceMeters:.000001}),
  ],'有侧挡的微型承台');
  const result=await run(t,example,'failed'),fault=singleViolation(result.checks[0],5);
  passed(result.checks[1]);
  assert.ok(Math.abs(fault.measuredMeters!-.0001)<1e-8);
  assert.ok(Math.abs(fault.supportBoundsWorldMeters!.subject[0]-.0001)<1e-8);
  assert.ok(Math.abs(fault.supportBoundsWorldMeters!.other[1])<1e-8);
  const delta=fault.subjectTranslationLocalUnits!;
  assert.ok(Math.abs(delta[1]+.05)<1e-6&&Math.abs(delta[2])<1e-6);
  const at5=foot.keys[2];
  at5.position=at5.position.map((v,i)=>v+delta[i]) as PrevisVector;
  await run(t,example,'passed');
  foot.keys.forEach(k=>{k.position[0]=2;});
  const missing=(await run(t,example,'failed')).checks[0].firstViolation!;
  assert.ok(Math.abs(missing.footprintSeparationMeters!.x!-.0009)<1e-7);
  assert.equal(missing.measuredMeters,null);
});

test('港口工程：核对用户给定的沉箱总长，检出第五帧完全进入沉箱的配重', blender, async t => {
  function harbour(fault: boolean) {
    const weight = [key(1,[4,0,0]),key(4,[4,0,0]),key(5,[fault ? 0 : 4,0,0]),key(6,[4,0,0])];
    const input = scene(10, [
      prop('caisson','码头沉箱','cube',[3.8,3,2],[key(1,[0,0,0])]),
      prop('nose','沉箱鼻端','cube',[.2,1,1],[key(1,[fault ? 1.96 : 2,0,0])],'caisson'),
      prop('counterweight','吊车配重','cube',[.2,.3,.4],weight),
    ], [
      check('collision','counterweight','caisson','吊装表：配重在沉箱外全程通过。'),
    ], '港口吊装');
    const prepared = preparePrevisGeometry(input, {
      anchors: [{name:'码头沉箱',quantity:1,lengthCm:4000,source:'user'}],
    });
    assert.ok(prepared.geometryChecks);
    return {...prepared, geometryChecks: prepared.geometryChecks};
  }
  const fault = await run(t, harbour(true), 'failed');
  const dimensions = fault.checks.find(r => r.kind === 'dimension');
  assert.ok(dimensions);
  assert.equal(dimensions.expectedMeters, 40);
  assert.match(dimensions.source, /4000 cm/);
  const length = singleViolation(dimensions,1).measuredMeters;
  assert.ok(length !== null && Math.abs(length-39.6) < .0001, 'assembled length includes the projecting nose');
  assert.equal(singleViolation(fault.checks[0],5).reason, 'penetration');
  await run(t, harbour(false), 'passed');
});

test('斜面穿入：沿世界空间的最小分离轴移开被检部件，符号与毫米单位均正确', blender, async t=>{
  const input=scene(.001,[
    prop('guide','导向板','cube',[4,.2,1],[key(1,[0,0,0],[0,0,45])]),
    prop('slider','滑块','cube',[3,.2,1],[key(1,[-.08,.08,0],[0,0,45])]),
  ],[check('collision','slider','guide','滑块应沿着导向板的外缘移动',{toleranceMeters:0})],'斜面');
  const result=(await run(t,input,'failed')).checks[0];
  const vector=result.firstViolation?.subjectTranslationWorldMeters;
  assert.ok(vector && vector[0]<0 && vector[1]>0 && Math.abs(vector[2])<1e-12);
  assert.ok(Math.abs(vector[0]+vector[1])<1e-10);
  assert.ok(Math.abs(Math.hypot(...vector)-result.firstViolation!.measuredMeters!)<1e-10);
  assert.deepEqual(result.worstViolation?.subjectTranslationWorldMeters,vector);
  input.objects[1].keys[0].position=input.objects[1].keys[0].position.map((p,i)=>p+vector[i]/input.unitScale) as PrevisVector;
  await run(t,input,'passed');
});

test('白模构图：整镜穿过前景实心板看不见主体，暂时遮挡、窄前景和可见子对象均可通过',blender,async t=>{
 const full=prop('front','前景板','cube',[8,.12,8],[key(1,[0,-3,0])]);
 const target=prop('target','目标物','cube',[.2,.2,.2],[key(1,[0,0,0])]);
 const camera=(objects:PrevisObject[])=>{
   const value=scene(1,objects,[],'检查叙事目标可见性');
   for(const c of value.shots[0].keys){c.position=[0,-4,0];c.target=[0,0,0];}
   return value;
 };
 await run(t,camera([full,target]),'passed',{objectId:'target',blocker:'front'});
 const transient={...full,keys:[...full.keys,key(frames,[9,-3,0])]};
 await run(t,camera([transient,target]),'passed',{objectId:'target',blocker:null});
 const narrow={...full,dimensions:[.08,.12,.8] as PrevisVector};
 await run(t,camera([narrow,target]),'passed',{objectId:'target',blocker:null});
 await run(t,camera([full,target]),'passed',{objectId:'front',blocker:null});
 const hand=prop('hand','前伸的手','cube',[.2,.2,.2],[key(1,[0,-3.5,0])],'target');
 await run(t,camera([full,target,hand]),'passed',{objectId:'target',blocker:null});
});

test('叙事目标出画或九帧只见一帧触发校验，明确的一闪而过可通过',blender,async t=>{
  const outside=prop('vase','花瓶','cube',[1,1,1],[key(1,[50,0,0])]);
  const value=scene(1,[outside],[check('dimension','vase','','花瓶宽一米',{expectedMeters:1})],'固定机位拍柜台上的花瓶');
  for(const pose of value.shots[0].keys){pose.position=[0,-5,0];pose.target=[0,0,0];}
  await run(t,value,'passed',{objectId:'vase',blocker:null,reason:'offscreen',probe:5});
  outside.keys.push(key(8,[50,0,0]),key(9,[0,0,0]));
  await run(t,value,'passed',{objectId:'vase',blocker:null,reason:'intermittent'});
  await run(t,value,'passed',{objectId:'vase',blocker:null,target:{allowBriefReveal:true}});
});

test('主体表面占满画幅只在要求可见空间时失败，保留同构图的静态特写',blender,async t=>{
  const facade=prop('tram','电车主体','cube',[4,1,4],[key(1,[0,0,0])]);
  const value=scene(1,[facade],[check('dimension','tram','','车体宽四米',{expectedMeters:4})],'固定机位拍电车轮廓与街道');
  for(const pose of value.shots[0].keys){pose.position=[0,-.6,0];pose.target=[0,0,0];}
  await run(t,value,'passed',{objectId:'tram',blocker:null,target:{needsSurroundings:true},reason:'featureless-target'});
  await run(t,value,'passed',{objectId:'tram',blocker:null});
  for(const pose of value.shots[0].keys)pose.position=[0,-9,3];
  await run(t,value,'passed',{objectId:'tram',blocker:null,target:{needsSurroundings:true}});
});

test('逐镜观察部件按声明的实际帧校验，老稿保留已命名子体与主取景关系，反射和未指明对象不派生硬要求',()=>{
  const parts=[prop('shell','仪表外壳','cube',[2,2,1],[key(1,[0,0,1])]),prop('tab','止挡片','cube',[.2,.2,.1],[key(1,[0,-1.2,0])],'shell')];
  const src=scene(1,parts,[],'止挡片移动'),cut=src.shots[0];
  cut.qaFrames={start:1,contact:5,end:9};
  const description={id:cut.id,primary_action:'止挡片先露出后收回',camera:{focus_and_readability:'可见止挡片的前缘'},special_camera:{kind:'attached',target:'仪表外壳'}};
  assert.deepEqual(previsSightTargets(src,{shots:[description]}).map(t=>[t.objectId,t.directFrames]),[['shell',undefined],['tab',[1,5,9]]]);
  cut.actionSightTargets=[{objectId:'tab',frames:[5]}];
  assert.deepEqual(validatePrevisScene(src).shots[0].actionSightTargets,cut.actionSightTargets);
  const targets=previsSightTargets(src,{shots:[description]});
  assert.deepEqual(targets[1],{shotId:'detail',objectId:'tab',target:'止挡片',directFrames:[5],requireEveryFrame:true});
  for(const invalid of [[{objectId:'missing',frames:[5]}],[{objectId:'tab',frames:[10]}],[{objectId:'tab',frames:[5,5]}],[{objectId:'tab',frames:[]}]]){
    assert.throws(()=>validatePrevisScene({...src,shots:[{...cut,actionSightTargets:invalid}]}));
  }
  assert.deepEqual(previsSightTargets(src,{shots:[{...description,special_camera:{kind:'reflection',target:'仪表外壳'}}]}),[]);
  cut.actionSightTargets=[];assert.deepEqual(previsSightTargets(src,{shots:[description]}).map(row=>row.objectId),['shell']);
  delete cut.actionSightTargets;
  const brief={...description,camera:{focus_and_readability:'止挡片仅在最后一帧短暂可见'}};
  assert(!previsSightTargets(src,{shots:[brief]}).some(row=>row.directFrames));
  const ordinary=previsSightTargets(src,{shots:[{id:cut.id,camera:{focus_and_readability:'止挡片露出后的特写'}}]});
  assert(ordinary.some(row=>row.objectId==='tab'&&row.directFrames?.includes(5)));
  const hidden={...description,camera:{focus_and_readability:'止挡片有意被遮挡；只在画外发声。'}};
  assert.deepEqual(previsSightTargets(src,{shots:[hidden]}),[]);
  assert(!previsSightTargets(src,{shots:[description]},'other').some(row=>row.directFrames));
});

test('小遮挡物足以遮住功能面，即使根可见、背景不占满画面；只检要求的帧，局部可见与短暂露出可通过',blender,async t=>{
  const shell=prop('shell','机箱','cube',[1.5,.4,1],[key(1,[0,0,0])]);
  const tab=prop('tab','青色拨片','cube',[.16,.08,.12],[key(1,[.4,-.35,.1])],'shell');
  const blocker=prop('cover','遮盖片','cube',[.3,.05,.3],[key(1,[.38,-.65,.1]),key(5,[.38,-.65,.1]),key(6,[1.1,-.65,.1])]);
  const value=scene(1,[shell,tab,blocker],[],'机箱仍完整可辨、窗口曾被遮住');
  for(const pose of value.shots[0].keys){pose.position=[0,-4,0];pose.target=[0,0,0];}
  value.shots[0].qaFrames={start:1,contact:5,end:9};
  await run(t,value,'passed',{objectId:'shell',blocker:null});
  await run(t,value,'passed',{objectId:'tab',blocker:'cover',reason:'occluded',probe:5,target:{directFrames:[5],requireEveryFrame:true}});
  await run(t,value,'passed',{objectId:'tab',blocker:null,target:{directFrames:[9],requireEveryFrame:true}});
  await run(t,value,'passed',{objectId:'tab',blocker:null,target:{directFrames:[1,5,9]}});
  blocker.dimensions=[.03,.05,.3];
  await run(t,value,'passed',{objectId:'tab',blocker:null,target:{directFrames:[5],requireEveryFrame:true}});
});
