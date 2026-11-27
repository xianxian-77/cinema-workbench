import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {FrameContentControls} from '../src/renderer/production/frame/FrameCreationParameters';
import {moveFiveSceneBoundary,resizePacingStages} from '../src/renderer/production/frame/pacing';
import {frameSourceUnits,readFrameBreakdownCandidates} from '../src/main/production/frame/content-validation';
import {initialFrameSettings} from '../src/renderer/create-project/creation-draft';
import {frameProductionContext} from '../src/main/production/frame/production-context';
import type {ProductionProject} from '../src/shared/production-types';

test('editing a boundary preserves zero weight stages and can collapse a stage',()=>{
 assert.deepEqual(moveFiveSceneBoundary([100,0,0,0,0],0,100,90),[100,0,0,0,0]);
 assert.deepEqual(moveFiveSceneBoundary([20,20,20,20,20],0,0,90),[0,40,20,20,20]);
});
test('phase count changes conserve existing weights and only merge explicitly removed phases',()=>{
 assert.deepEqual(resizePacingStages([100,0],4),[100,0,0,0]);
 assert.deepEqual(resizePacingStages([10,20,0,30,40],3),[10,20,70]);
 assert.deepEqual(resizePacingStages([0,100,0],1),[100]);
 const html=renderToStaticMarkup(React.createElement(FrameContentControls,{scope:'script',settings:initialFrameSettings(),onChange:()=>{}}));
 assert.match(html,/aria-label="叙事阶段数"/);
});

test('breakdown ID normalization updates every reference, preserves the raw receipt and refuses ambiguity',()=>{
 const output=JSON.parse(readFileSync('resources/frame/content/script-breakdown/examples/output.json','utf8'));
 const request=JSON.parse(readFileSync('resources/frame/content/script-breakdown/examples/request.json','utf8'));
 const schema=JSON.parse(readFileSync('resources/frame/content/script-breakdown/assets/output.schema.json','utf8'));
 const raw=structuredClone(output);
 const maps:Record<string,Map<string,string>>={};
 for(const key of ['characters','locations','props','scenes','shots'])maps[key]=new Map(raw[key].map((item:{id:string},index:number)=>[item.id,`${key}-${index+17}`]));
 for(const key of ['characters','locations','props','scenes','shots'])for(const item of raw[key]){
  item.id=maps[key].get(item.id);if(item.scene_id)item.scene_id=maps.scenes.get(item.scene_id);
  if(item.location_id)item.location_id=maps.locations.get(item.location_id);
  if(item.character_ids)item.character_ids=item.character_ids.map((id:string)=>maps.characters.get(id));
  if(item.prop_ids)item.prop_ids=item.prop_ids.map((id:string)=>maps.props.get(id));
 }
 raw.shots[0].character_ids=[raw.characters[0].id];raw.shots[0].prop_ids=[raw.props[0].id];raw.shots[0].location_id=raw.locations[0].id;
 // This example has no narrative stage division, so it uses the single-stage
 // budget that owns the whole 30 seconds.
 raw.shots.forEach((shot:{stage:number})=>{shot.stage=1;});
 const original=structuredClone(raw),units=frameSourceUnits(request.source_text);
 const result=readFrameBreakdownCandidates(raw,schema,units);
 assert.equal(result.rejected.length,0);assert.equal(result.accepted.length,1);assert.deepEqual(raw,original);
 assert.equal(result.accepted[0].shots[0].scene_id,'SC001');assert.deepEqual(result.accepted[0].shots[0].character_ids,['C001']);
 assert.equal(result.accepted[0].shots[0].location_id,'L001');assert.deepEqual(result.accepted[0].shots[0].prop_ids,['P001']);
 const duplicate=structuredClone(raw);duplicate.locations[1].id=duplicate.locations[0].id;
 assert.throws(()=>readFrameBreakdownCandidates(duplicate,schema,units),/编号重复/);
 const collision=structuredClone(raw);collision.scenes[0].character_ids=['C001'];
 assert.throws(()=>readFrameBreakdownCandidates(collision,schema,units),/不存在/);
});

test('adopted scenes preserve the creative target while forwarding exact shot durations',()=>{
 const output=JSON.parse(readFileSync('resources/frame/content/script-breakdown/examples/output.json','utf8'));
 output.shots.forEach((shot:{stage:number})=>shot.stage=2);
 const project={script:'原稿',assets:[],shots:output.shots.map((shot:{id:string;duration_sec:number},index:number)=>({id:`shot${index}`,sourceBreakdownShotId:shot.id,duration:shot.duration_sec,assetIds:[]})),frame:{selectedBreakdownId:'b',breakdownCandidates:[{id:'b',sourceText:'原稿',settings:{...initialFrameSettings(),targetDurationSec:3600,pacing:{stage_weights:[0,100]}},output}]}} as unknown as ProductionProject;
 const context=frameProductionContext(project);
 assert.equal(context.target_duration_sec,30);assert.equal(context.creative_target_duration_sec,3600);assert.equal(context.exact_shot_duration_sec,30);
 assert.deepEqual(context.narrative_scenes!.map(scene=>scene.stage),[2,2]);
 assert.ok(context.narrative_scenes!.every(scene=>'stage_budget_sec' in scene&&scene.stage_budget_sec===3600&&!Object.hasOwn(scene,'budget_sec')));
});
test('breakdown preserves complete scenes when stage counts differ and rejects broken source references',()=>{
 const output=JSON.parse(readFileSync('resources/frame/content/script-breakdown/examples/output.json','utf8'));
 const request=JSON.parse(readFileSync('resources/frame/content/script-breakdown/examples/request.json','utf8'));
 const schema=JSON.parse(readFileSync('resources/frame/content/script-breakdown/assets/output.schema.json','utf8'));
 output.shots.forEach((shot:{stage:number})=>{shot.stage=1;});
 const units=frameSourceUnits(request.source_text);
 assert.equal(readFrameBreakdownCandidates(output,schema,units).accepted[0].scenes.length,2);
 const invalid=structuredClone(output);invalid.shots[0].source_ids=['S99999'];
 assert.throws(()=>readFrameBreakdownCandidates(invalid,schema,units),/不存在的原稿/);
});
