import assert from 'node:assert/strict';
import test from 'node:test';
import {frameSceneSegmentCounts} from '../src/shared/frame-scene-progress';
import {framePromptTask} from '../src/main/production/frame/prompts';

const scene = {adopted_scene_slot:true};
const part = (start_sec:number,end_sec:number,duration_sec:number) => ({...scene,scene_part:{start_sec,end_sec,duration_sec}});

test('分场计数使用已采用的分场顺序，能读取旧方案的场内时间段', () => {
  const slots=[scene,part(0,30,61),part(30,55,61),part(55,61,61),scene];
  assert.deepEqual(frameSceneSegmentCounts(slots),[1,3,1]);
  assert.deepEqual(frameSceneSegmentCounts(slots.map((s,i)=>({...s,scene_index:[1,2,2,2,3][i]}))),[1,3,1]);
});

test('没有分场映射、时间段断开或旧方案未保留完整分场时，只汇报全片进度', () => {
  for(const slots of [undefined, [], [{}], [part(0,30,55)], [part(0,30,55),part(35,55,55)], [{...scene,scene_index:2}]]){
    assert.equal(frameSceneSegmentCounts(slots),undefined);
  }
});

test('恢复任务时从实际规划读取分场映射；白模按本场已经采用的结果计数', async () => {
  const parts=[scene,part(0,24,56),part(24,44,56),part(44,56,56)];
  const saved={status:'running',outline:{segments:parts},segments:[]};
  const summary=framePromptTask({getProject:()=>{throw Error('不需要加载项目')},store:{get:<T>()=>saved as T}},'task');
  assert.deepEqual(summary?.sceneSegmentCounts,[1,3]);
  const {previsProgress}=await import(new URL('../studio-3d/src/scheme-progress.js',import.meta.url).href);
  const segments=parts.map((slot,id)=>({id,executionPlan:{part:slot},...(id===0||id===3?{prompt:'已生成',previs:{}}:{})}));
  const progress=previsProgress({segments},{status:'rendering',segmentId:1});
  assert.deepEqual(progress.scene,{number:2,completed:1,total:3});
  assert.equal(progress.completed,2);
});

test('按实际覆盖场显示单场、跨场范围及未映射片段，合并片段只计数一次',async()=>{
  const parts=[{...scene,scene_index:1},{...scene,scene_indices:[1,2]},{...scene,scene_index:2},{...scene,scene_indices:[]}];
  const saved={status:'running',phase:'segment',segmentIndex:1,outline:{segments:parts},segments:[{}],completedSegments:1,totalSegments:4};
  const summary=framePromptTask({getProject:()=>{throw Error('不需要加载项目')},store:{get:<T>()=>saved as T}},'task')!;
  assert.deepEqual(summary.segmentSceneIndices,[[1],[1,2],[2],[]]);
  assert.equal(summary.sceneSegmentCounts,undefined);
  const {promptProgress,progressLabels,previsProgress}=await import(new URL('../studio-3d/src/scheme-progress.js',import.meta.url).href);
  assert.deepEqual(progressLabels(promptProgress(summary)),{stage:'逐段生成 · 第 1–2 场 · 已完成 1 / 3 段',count:'全片 1 / 4 段'});
  assert.deepEqual(promptProgress({...summary,completedSegments:2,segmentIndex:2}).scene,{number:2,completed:1,total:2});
  assert.equal(promptProgress({...summary,completedSegments:3,segmentIndex:3}).scene,undefined);
  const segments=parts.map((part,id)=>({id,executionPlan:{part},...(id===0||id===2?{prompt:'已生成',previs:{}}:{})}));
  const white=previsProgress({segments},{status:'rendering',segmentId:1});
  assert.deepEqual(progressLabels(white),{stage:'白模预演 · 第 1–2 场 · 已完成 2 / 3 段',count:'全片 2 / 4 段'});
});
