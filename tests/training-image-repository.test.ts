import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../src/main/core/store';
import {createTrainingImageRepository} from '../src/main/production/training-image-repository';
import type {TrainingImageTask} from '../src/shared/training-image-types';

async function fixture(t:{after(work:()=>Promise<void>):void}) {
  const root=await mkdtemp(path.join(os.tmpdir(),'training-image-repository-'));
  const store=new Store(root);
  t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
  const save=(id:string,patch:Partial<TrainingImageTask>={})=>{
    const task={id,status:'completed',scope:'same',source:{skillId:'skill',projectId:'project',requestKey:id},
      actualPrompt:'fixture',referencePaths:[],referenceHashes:[],inputHash:'hash',executionSettings:{},
      outputDir:'/fixture',createdAt:'',updatedAt:'',...patch} as TrainingImageTask;
    store.put('training-image-task',id,task);
    return task;
  };
  return {store,save,repository:createTrainingImageRepository({query:store.query.bind(store)})};
}

test('training image SQL keeps scope, filter order and every unresolved submission without reading unrelated rich history',async t=>{
  const f=await fixture(t);
  f.save('first');
  f.save('unknown',{status:'unknown',scope:'other-input'});
  f.save('last',{source:{skillId:'skill',projectId:'project',requestKey:'last'}});
  f.store.transaction(()=>{for(let index=0;index<1000;index++)f.save(`history-${index}`,{
    scope:'unrelated',source:{skillId:'unrelated',projectId:'unrelated',requestKey:'unrelated'},actualPrompt:'rich-history'.repeat(1024),
  });});
  f.store.list=()=>{throw new Error('No training full list');};
  f.store.entries=()=>{throw new Error('No training full entries');};
  assert.deepEqual(f.repository.scope('same').map(task=>task.id),['last','first']);
  assert.deepEqual(f.repository.list({skillId:'skill',projectId:'project'}).map(task=>task.id),['last','unknown','first']);
  assert.deepEqual(f.repository.list({requestKey:'first'}).map(task=>task.id),['first']);
  assert.deepEqual(f.repository.list({skillId:{invalid:true}}),[]);
  assert.equal(f.repository.projectBusy(['project']),true);
  assert.equal(f.repository.projectBusy(['missing']),false);
  assert.equal(f.repository.projectBusy([]),false);
  assert.equal(f.repository.blocked('other-input')?.id,'unknown');
  assert.equal(f.repository.blocked('other-input','unknown'),undefined);
});

test('training image SQL preserves paused recovery and cancellation reservation/resolution gates',async t=>{
  const f=await fixture(t);
  const reservation={ledgerKind:'training-image-ledger' as const,ledgerId:'skill',submission:1,reservedAt:''};
  const rows: Array<[string,Partial<TrainingImageTask>,boolean,boolean]>=[
    ['preparing',{status:'preparing'},true,true],
    ['paused',{status:'paused'},true,false],
    ['submitting',{status:'submitting'},true,true],
    ['pending',{status:'pending'},true,true],
    ['unknown',{status:'unknown'},true,true],
    ['cancelled-local',{status:'cancelled'},false,false],
    ['cancelled-reserved',{status:'cancelled',budgetReservation:reservation},true,true],
    ['cancelled-resolved',{status:'cancelled',budgetReservation:reservation,resolution:'not-submitted'},false,false],
    ['failed',{status:'failed'},false,false],
    ['completed',{status:'completed',resolution:'completed'},false,false],
  ];
  for(const [id,patch]of rows)f.save(id,{...patch,scope:id,source:{skillId:'skill',projectId:id,requestKey:id}});
  for(const [id,,blocked,busy]of rows){
    assert.equal(Boolean(f.repository.blocked(id)),blocked,id);
    assert.equal(f.repository.projectBusy([id]),busy,id);
    assert.equal(Boolean(f.repository.blocked(id,undefined,true)),busy&&id!=='preparing',id);
  }
  assert.deepEqual(f.repository.interrupted().map(task=>task.id),['pending','submitting','preparing']);
});

test('malformed training history still fails closed rather than silently bypassing unresolved checks',async t=>{
  const f=await fixture(t);
  f.store.execute('INSERT INTO records(kind,id,payload) VALUES(?,?,?)',['training-image-task','broken','{broken']);
  assert.throws(()=>f.repository.list({}));
  assert.throws(()=>f.repository.scope('current'));
  assert.throws(()=>f.repository.blocked('current'));
  assert.throws(()=>f.repository.projectBusy(['project']));
});
