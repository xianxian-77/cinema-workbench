import assert from 'node:assert/strict';
import test from 'node:test';
import Ajv2020 from 'ajv/dist/2020';
import {assessPrevisShots,previsShotReviewSchema} from '../src/main/production/previs-shot-review';

const relation='从蓝色门板上的圆孔向外看踏板';
const aperture={id:'first',camera:{viewpoint:relation},special_camera:{kind:'aperture',anchor:'圆孔',target:'踏板',relation}};
const ordinary={id:'second'};
const plans=[aperture,ordinary];
const cuts=[{id:'first',startFrame:1,endFrame:20,qaFrames:{start:4,contact:10,end:18}},{id:'second',startFrame:21,endFrame:30}];
const samples=[{shot:'first',frame:4},{shot:'first',frame:10},{shot:'first',frame:18},{shot:'second',frame:22},{shot:'second',frame:28}];
const observation='蓝色圆孔的内缘包住踏板，靴底从上方落到踏板上。';
const first={shotId:'first',frames:[18,4,10],action:'visible',specialCamera:'visible',observation};
const second={shotId:'second',frames:[22,28],action:'visible',specialCamera:'not_requested',observation:'女孩右脚落地，停在门槛前。'};
const assess=(raw:unknown)=>assessPrevisShots(plans,cuts,samples,raw);

test('逐镜评估按实际完整图绝对帧核对，模型行顺序不影响动作与机位统计',()=>{
  const validate=new Ajv2020().compile(previsShotReviewSchema);
  assert(validate([second,first]),JSON.stringify(validate.errors));
  assert(!validate([{...first,action:'good'}]));
  const result=assess([second,first]);
  assert.deepEqual(result,{shotCount:2,plannedSpecialShotCount:1,confirmedSpecialShotCount:1,shots:[
    {...first,frames:[4,10,18]},second,
  ]});
  assert.deepEqual(first.frames,[18,4,10]);
});

test('缺少已编排的动作帧仅影响动作核对，申报的特殊关系仍由实际可见帧单独核对',()=>{
  const row={...first,frames:[10]};
  const result=assess([row]);
  assert.deepEqual(result.shots[0],{...row,action:'unclear'});
  assert.equal(result.confirmedSpecialShotCount,1);
  const coincident=assessPrevisShots(plans,[{...cuts[0],qaFrames:{start:10,contact:10,end:10}}],samples,[row]);
  assert.equal(coincident.shots[0].action,'visible');
});

test('空景、无镜号采样、未提交帧、其他镜和重复帧均不能用于确认',()=>{
  const evidence=[{shot:'first',frame:4},{frame:10},{shot:'first',frame:10,pairedImage:4},{shot:'first',frame:22}];
  for(const frames of [[],[10],[4,10],[18],[22],[4,4],['4'],[1.5]]){
    const result=assessPrevisShots(plans,cuts,evidence,[{...first,frames}]);
    assert.equal(result.confirmedSpecialShotCount,0);
    assert.deepEqual(result.shots[0],{shotId:'first',frames:[],action:'unclear',specialCamera:'unclear',observation:''});
  }
});

test('固定于载体的相机需比较本镜至少两张不同完整帧，单帧仍保留观察记录',()=>{
  const relation='摄影机固定在蓝色推车上，随推车后退拍到门框。';
  const planned={id:'first',camera:{viewpoint:relation},special_camera:{kind:'attached',anchor:'蓝色推车',target:'门框',relation}};
  const observation='车沿在画面底部，门框逐渐变小。';
  const check=(frames:number[],evidence:Parameters<typeof assessPrevisShots>[2]=samples)=>
    assessPrevisShots([planned],[cuts[0]],evidence,[{...first,frames,observation}]);
  const still=check([10]);
  assert.equal(still.confirmedSpecialShotCount,0);assert.equal(still.shots[0].specialCamera,'unclear');
  assert.equal(still.shots[0].observation,observation);
  assert.equal(check([10,10]).confirmedSpecialShotCount,0);
  assert.equal(check([10,18],[{shot:'first',frame:10},{shot:'first',frame:18,pairedImage:2}]).confirmedSpecialShotCount,0);
  assert.equal(check([10,18]).confirmedSpecialShotCount,1);
  assert.equal(check([10,18]).shots[0].action,'unclear');
});

test('旧镜头缺少动作时点，单张可描述姿态，两张不同完整帧才可支持动作判断',()=>{
  const row={...second,frames:[22],observation:'女孩右脚位于门槛前。'};
  const still=assess([row]).shots[1];
  assert.deepEqual(still,{...row,action:'unclear'});
  assert.equal(assess([second]).shots[1].action,'visible');
});

test('缺失、重复或空泛的评语不作证据，错误镜号不会挪给其他镜头',()=>{
  const empty={shotId:'first',frames:[],action:'unclear',specialCamera:'unclear',observation:''};
  for(const raw of [undefined,'text',[],[first,{...first,specialCamera:'unclear'}],[{...first,shotId:'other'}],
    ...['','  ','。','N/A','通过','动作可见'].map(observation=>[{...first,observation}])]){
    assert.deepEqual(assess(raw).shots[0],empty);
  }
  const result=assess([first,first,second]);
  assert.deepEqual(result.shots[1],second);
});

test('仅将实际申报且有摄影依据的类别计入计划。模糊观察、普通镜与标签自评不算已确认',()=>{
  const ordinaryClaim={...second,specialCamera:'visible'};
  const unclear=assess([{...first,specialCamera:'unclear',observation:'踏板被蓝板遮住，只见鞋尖。'},ordinaryClaim]);
  assert.equal(unclear.plannedSpecialShotCount,1);assert.equal(unclear.confirmedSpecialShotCount,0);
  assert.equal(unclear.shots[1].specialCamera,'not_requested');
  for(const invalid of [{...aperture,camera:{viewpoint:'低角度'}},{...aperture,special_camera:{...aperture.special_camera,kind:'other'}}]){
    const result=assessPrevisShots([invalid],cuts.slice(0,1),samples,[first]);
    assert.equal(result.plannedSpecialShotCount,0);assert.equal(result.confirmedSpecialShotCount,0);
  }
});
