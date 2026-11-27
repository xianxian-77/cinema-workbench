import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';

const load = (file:string) => import(pathToFileURL(path.resolve('resources/frame',file)).href);

test('可定位的分场拒绝借用别镜剧情，但相邻场合段、共用设定及未映射旧镜仍可编写', async () => {
  const director = await load('video-director.mjs');
  const planner = await load('video-program-director.mjs');
  const lines = ['窗外下雨。','小陈打开柜门。','老周到路口收起雨伞。'];
  const request = director.videoDirectorInput({
    scope:'script', model:'seedance2.5', source_script:{title:'雨伞',text:lines.join('\n')},
    production_context:{
      target_duration_sec:30,
      approved_shots:lines.slice(1).map((text,i)=>({id:'shot-'+i,source_text:text,action:text})),
      narrative_scenes:[{heading:'柜边',shot_ids:['shot-0']},{heading:'路口',shot_ids:['shot-1']}],
    },
    visual_references:[{id:'a',kind:'character',alias:'@图片1',subject:'小陈',purpose:'身份',adopt:'身份',exclude:'文字'}],
  });
  const [setting, first, second] = request.source_units.map((unit:{id:string})=>unit.id);
  const plan = {
    overview:'从柜边转至路口', visual_bible:'同一个雨天', assets:[{index:1,description:'小陈'}], source_dialogue:[],
    segments:[
      {title:'柜边',brief:lines[1],duration_sec:16,reference_indices:[1],approved_shot_indices:[1],source_unit_ids:[setting,first]},
      {title:'路口',brief:lines[2],duration_sec:14,reference_indices:[1],approved_shot_indices:[2],source_unit_ids:[setting,second]},
    ],
  };
  const valid = planner.validateVideoProgramOutline(plan,request);
  assert.ok(valid.valid,JSON.stringify(valid.errors));

  const spill = structuredClone(plan);
  spill.segments[0].source_unit_ids.push(second);
  const rejected = planner.validateVideoProgramOutline(spill,request);
  assert.equal(rejected.valid,false);
  assert.equal(rejected.errors[0].path,'/segments/0');
  assert.match(rejected.errors[0].message,/其他镜头的原文「老周到路口收起雨伞。」/);

  const shared = structuredClone(request);
  shared.production_context.approved_shots[0].source_text=lines.slice(1).join('\n');
  assert.equal(planner.validateVideoProgramOutline(spill,shared).valid,true);
  const legacy=structuredClone(request);
  legacy.production_context.approved_shots[0].source_text='旧镜概括，无法重新定位';
  assert.equal(planner.validateVideoProgramOutline(spill,legacy).valid,true);
  const combined = {...plan,segments:[{...spill.segments[0],approved_shot_indices:[1,2],duration_sec:30}]};
  const all = planner.validateVideoProgramOutline(combined,request);
  assert.ok(all.valid,JSON.stringify(all.errors));
  assert.deepEqual(all.output.segments[0].scene_indices,[1,2]);
});
