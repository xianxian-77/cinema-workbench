import {test} from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {emptyCreationDraft,readCreationDraft,writeCreationDraft} from '../src/renderer/create-project/creation-draft';
import {ShotDesk,type DeskShot} from '../src/renderer/production/frame/ShotDesk';
import {pacingDeliveredStages, pacingSeconds} from '../src/renderer/production/frame/pacing';
import {frameStageBudgets} from '../src/main/production/frame/content-validation';
import {frameDeliveredStages} from '../src/shared/frame-types';

function withStorage<T>(run:(storage:Storage)=>T):T {
  const values=new Map<string,string>();
  const storage={
    getItem:(key:string)=>values.get(key)??null,
    setItem:(key:string,value:string)=>{values.set(key,String(value));},
    removeItem:(key:string)=>{values.delete(key);},
    clear:()=>values.clear(),
    key:(index:number)=>[...values.keys()][index]??null,
    get length(){return values.size;},
  } as unknown as Storage;
  const previous=globalThis.localStorage;
  Object.defineProperty(globalThis,'localStorage',{value:storage,configurable:true,writable:true});
  try{return run(storage);}finally{Object.defineProperty(globalThis,'localStorage',{value:previous,configurable:true,writable:true});}
}

test('创作草稿接受任意正长度的阶段权重，非法权重仍被判无效',()=>{
 withStorage(()=>{
  const key='project-creation-draft:v1:test';
  const draft=emptyCreationDraft();
  draft.title='七阶段';
  draft.paramsSaved=true;
  draft.options.settings={...draft.options.settings,pacing:{stage_weights:[10,10,15,15,15,15,20]}};
  assert.equal(writeCreationDraft(key,draft),true);

  const restored=readCreationDraft(key);
  assert.equal(restored.paramsSaved,true,'a seven-stage draft keeps its saved parameters');
  assert.deepEqual(restored.options.settings.pacing.stage_weights,[10,10,15,15,15,15,20]);

  // A total other than 100 is still invalid and falls back to the default settings.
  const invalid={...draft,options:{...draft.options,settings:{...draft.options.settings,pacing:{stage_weights:[20,20,20,20,19]}}}};
  writeCreationDraft(key,invalid);
  assert.equal(readCreationDraft(key).paramsSaved,false);
  assert.deepEqual(readCreationDraft(key).options.settings.pacing.stage_weights,[15,20,25,25,15]);

  // An empty weight list is invalid too.
  writeCreationDraft(key,{...draft,options:{...draft.options,settings:{...draft.options.settings,pacing:{stage_weights:[]}}}});
  assert.equal(readCreationDraft(key).paramsSaved,false);
 });
});

test('镜头台按实际阶段数承载第六阶段及之后的镜头归属',()=>{
 const rows:DeskShot[]=[
  {id:'a',stage:6,groupId:'g1',scene:'第 6 场',title:'第六场镜头',source:'原文',action:'动作',duration:3,dialogue:[]},
  {id:'b',stage:7,groupId:'g2',scene:'第 7 场',title:'第七场镜头',source:'原文',action:'动作',duration:4,dialogue:[]},
 ];
 const html=renderToStaticMarkup(React.createElement(ShotDesk,{rows,stageCount:7,children:'footer'})); assert.match(html,/阶段6/,'the sixth stage keeps its label');
 assert.match(html,/阶段7/,'the seventh stage keeps its label');
 assert.equal((html.match(/data-narrative-stage="6"/g)||[]).length>0,true);
 assert.equal((html.match(/data-narrative-stage="7"/g)||[]).length>0,true);
 assert.doesNotMatch(html,/五阶段分场/,'the scrubber no longer claims a fixed stage count');
 assert.match(html,/叙事阶段分场/);

 // A stage beyond the configured count is not shown as a narrative stage.
 const limited=renderToStaticMarkup(React.createElement(ShotDesk,{rows,stageCount:5,children:'footer'}));
 assert.doesNotMatch(limited,/data-narrative-stage="6"/);
 assert.doesNotMatch(limited,/data-narrative-stage="7"/);
});

test('零权重塌缩时镜头台只显示实际交付的阶段，其余阶段不占位',()=>{
 const rows:DeskShot[]=[
  {id:'a',stage:5,groupId:'g1',scene:'第 5 场',title:'第五场镜头',source:'原文',action:'动作',duration:3,dialogue:[]},
 ];
 // The main process delivers only stage 5 here: stages 1–4 carry zero seconds.
 const html=renderToStaticMarkup(React.createElement(ShotDesk,{rows,stageCount:5,stages:[5],children:'footer'}));
 assert.equal((html.match(/class="shot-phase-cell"/g)||[]).length,1,'only the delivered stage gets a scrubber cell');
 assert.doesNotMatch(html,/data-narrative-stage="1"/,'a skipped stage never appears');
 assert.doesNotMatch(html,/data-narrative-stage="2"/);
 assert.doesNotMatch(html,/data-narrative-stage="3"/);
 assert.doesNotMatch(html,/data-narrative-stage="4"/);
 assert.match(html,/data-narrative-stage="5"/,'the delivered stage keeps its real number');
 assert.match(html,/余韵/,'the fifth stage keeps the label of the fifth stage');
 assert.doesNotMatch(html,/建立|推进|变化|高潮/,'no label shifts onto a skipped stage');
});

test('交付阶段与主进程推导一致：零权重阶段跳过，正权重阶段按时长预算跳过',()=>{
 assert.deepEqual(pacingDeliveredStages([0,0,0,0,100],90),[5],'a zero-weight stage is skipped');
 assert.deepEqual(pacingDeliveredStages([0,0,0,0,100],null),[5],'an automatic length still skips the zero-weight stage');
 assert.deepEqual(pacingDeliveredStages([15,20,25,25,15],90),[1,2,3,4,5],'the default five stages are all delivered');
 assert.deepEqual(pacingDeliveredStages([10,10,15,15,15,15,20],90),[1,2,3,4,5,6,7],'a seven-stage project delivers seven stages');
 // 3 seconds spread over five stages leaves the last two stages without a second.
 assert.deepEqual(pacingDeliveredStages([20,20,20,20,20],3),[1,2,3],'a stage that cannot carry a second is not delivered');
 assert.deepEqual(pacingDeliveredStages([20,20,20,20,20],2),[1,2],'the budget decides which stages carry seconds');
 assert.deepEqual(pacingDeliveredStages([100],15),[1]);
 // The renderer and the main process must agree stage for stage.
 for(const [weights,duration] of [[[0,0,0,0,100],90],[[15,20,25,25,15],90],[[6,15,25,39,15],120],[[10,10,15,15,15,15,20],70]] as [number[],number][]){
  const budgets=frameStageBudgets(duration,weights);
  assert.deepEqual(pacingDeliveredStages(weights,duration),frameDeliveredStages({pacing:{stage_weights:weights}},budgets),'the renderer derives the same delivered stages as the main process');
 }
});

test('渲染层与主进程的秒数预算逐秒一致：余数必须用整数运算',()=>{
 // A floating point remainder such as 59.9999999999999943 sorts below an exact 60
 // and hands the extra second to another stage, so the renderer would offer a stage
 // the main process never delivers. The two budgets must match second for second.
 for(const [weights,duration] of [[[81,3,0,16],160],[[11,20,61,1,6,1,0],220],[[1,56,23,14,6],42],[[15,20,25,25,15],90],[[0,0,0,0,100],90]] as [number[],number][]){
  assert.deepEqual(pacingSeconds(duration,weights),frameStageBudgets(duration,weights),`the renderer budget must equal the main process budget for ${duration}s of ${weights.join('/')}`);
 }
});
