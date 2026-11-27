import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {Store} from '../src/main/core/store';
import type {FrameStoryUpdateTask} from '../src/shared/frame-story-update';
import {createStoryUpdateRecords, type StoryUpdateRecordPort} from '../src/main/production/frame/story-update-records';
import {ensureFrameStory} from '../src/main/production/frame/story-versions';
import {framePreparationFixture} from './helpers/frame-preparation';

async function fixture(context:TestContext) {
  const {runtime,root}=await framePreparationFixture(context),project=runtime.getProject('p');
  const source=ensureFrameStory(runtime,project);runtime.saveProject(project);
  let changes=0;
  const port:StoryUpdateRecordPort={get:runtime.store.get.bind(runtime.store),put:runtime.store.put.bind(runtime.store),query:runtime.store.query.bind(runtime.store),transaction:runtime.store.transaction.bind(runtime.store)};
  const records=createStoryUpdateRecords(port,()=>{changes++;});
  const task=(id='update',projectId='p',requestId='request'):FrameStoryUpdateTask=>({id,projectId,requestId,requestSignature:'exact-inputs',revision:1,status:'pending',phase:'requirements',source:{...structuredClone(source),projectId},manualRequirements:[],budget:{maxModelCalls:6,modelCalls:0,maxMediaSubmissions:2,mediaSubmissions:0},requirements:[],matches:[],candidateAssetIds:[],candidateReferences:[],decisions:[],appliedDecisionIds:[],media:[],preservationConflicts:[],historical:false,createdAt:'created',updatedAt:'created'});
  return {runtime,root,port,records,task,changes:()=>changes};
}

test('story update records serialize optimistic writes across separate SQLite connections and reject stale checkpoints',async context=>{
  const f=await fixture(context),task=f.task();f.records.write(task);
  const second=new Store(path.join(f.root,'db'));context.after(()=>second.close());
  const other=createStoryUpdateRecords({get:second.get.bind(second),put:second.put.bind(second),query:second.query.bind(second),transaction:second.transaction.bind(second)},()=>{});
  const stale=other.read(task.id)!;
  f.records.write({...task,revision:2,phase:'candidates',budget:{...task.budget,modelCalls:1}},1);
  assert.throws(()=>other.write({...stale,revision:2,status:'paused'},1),/并发变化/);
  assert.equal(other.read(task.id)!.phase,'candidates');assert.equal(other.read(task.id)!.budget.modelCalls,1);assert.equal(f.changes(),2);
  assert.throws(()=>f.records.write({...f.records.read(task.id)!,revision:4},2),/并发变化/);
});

test('request IDs are unique within their project and cannot be moved or rebound on update',async context=>{
  const f=await fixture(context),task=f.task();f.records.write(task);
  assert.throws(()=>f.records.write(f.task('duplicate')),/请求已存在/);
  f.records.write(f.task('other-project','other'));assert.equal(f.records.find('p','request')!.id,'update');assert.equal(f.records.find('other','request')!.id,'other-project');
  for(const patch of [{projectId:'other'},{requestId:'different'},{requestSignature:'different'}])assert.throws(()=>f.records.write({...task,...patch,revision:2},1),/归属或请求依据/);
  assert.equal(f.records.read(task.id)!.revision,1);assert.equal(f.changes(),2);
});

test('a failed checkpoint write rolls back its real SQLite mutation and does not publish a change event',async context=>{
  const f=await fixture(context),task=f.task();let notifications=0;
  const failAfterWrite=createStoryUpdateRecords({...f.port,put(kind,id,value){f.port.put(kind,id,value);throw Error('Simulated disk failure after write');}},()=>{notifications++;});
  assert.throws(()=>failAfterWrite.write(task),/Simulated disk failure/);assert.equal(f.records.read(task.id),undefined);assert.equal(f.records.find('p','request'),undefined);assert.equal(notifications,0);
  f.records.write(task);
  assert.throws(()=>failAfterWrite.write({...task,revision:2,status:'running'},1),/Simulated disk failure/);
  assert.equal(f.records.read(task.id)!.status,'pending');assert.equal(f.records.read(task.id)!.revision,1);assert.equal(notifications,0);
});

test('budget counters remain cumulative and bounded through pause and recovery without silently increasing the authorization',async context=>{
  const f=await fixture(context),initial=f.task();f.records.write(initial);
  const used={...initial,revision:2,status:'running' as const,budget:{...initial.budget,modelCalls:3,mediaSubmissions:1}};f.records.write(used,1);
  for(const budget of [
    {...used.budget,modelCalls:0},{...used.budget,mediaSubmissions:0},{...used.budget,maxModelCalls:7},{...used.budget,maxMediaSubmissions:3},
    {...used.budget,modelCalls:7},{...used.budget,mediaSubmissions:3},{...used.budget,modelCalls:3.5},{...used.budget,maxModelCalls:Number.MAX_SAFE_INTEGER+1},
  ])assert.throws(()=>f.records.write({...used,revision:3,status:'interrupted',budget},2),/预算|用量/);
  f.records.write({...used,revision:3,status:'interrupted'},2);
  assert.deepEqual(f.records.read(used.id)!.budget,used.budget);assert.equal(f.records.read(used.id)!.status,'interrupted');
});

test('checkpoint recovery selects only active records and cannot rewrite its frozen story',async context=>{
  const f=await fixture(context);
  for(const status of ['pending','running','paused','waiting','interrupted','failed','completed'] as const)f.records.write({...f.task(status,'p',status),status});
  assert.deepEqual(f.records.recoverable().map(item=>item.status).sort(),['pending','running']);
  const pending=f.records.read('pending')!;
  assert.throws(()=>f.records.write({...pending,revision:2,source:{...pending.source,scriptText:'Replaced story'}},1),/故事快照不能替换/);
  assert.equal(f.records.read('pending')!.source.scriptText,pending.source.scriptText);
});

test('checkpoint updates cannot replace the frozen style concept',async context=>{
  const f=await fixture(context),task={...f.task(),styleConcept:'Practical classroom sets'};
  f.records.write(task);
  assert.throws(()=>f.records.write({...task,revision:2,styleConcept:'New live style'},1),/风格快照不能替换/);
  f.records.write({...task,revision:2,status:'paused'},1);
  assert.equal(f.records.read(task.id)?.styleConcept,task.styleConcept);
});

test('persistent task discovery filters project and story in SQLite and returns only paged summaries after reopening',async context=>{
  const f=await fixture(context);
  for(let index=0;index<4;index++){
    const task=f.task('page-'+index,'p','request-'+index);task.source.id=index<3?'story-a':'story-b';task.updatedAt='2026-11-17T00:00:0'+index+'Z';
    f.records.write(task);
  }
  f.records.write(f.task('foreign','other','foreign'));
  const second=new Store(path.join(f.root,'db'));context.after(()=>second.close());
  const records=createStoryUpdateRecords({get:second.get.bind(second),put:second.put.bind(second),query:second.query.bind(second),transaction:second.transaction.bind(second)},()=>{});
  const page=records.list({projectId:'p',storyId:'story-a',offset:1,limit:1});
  assert.equal(page.total,3);assert.equal(page.items.length,1);assert.equal(page.items[0].id,'page-1');assert.equal(page.items[0].storyId,'story-a');
  assert.equal(page.items[0].historical,false);assert.equal(page.items[0].budget.maxModelCalls,6);
  assert.equal('source' in page.items[0],false);assert.equal('requirements' in page.items[0],false);assert.equal('candidateProgramId' in page.items[0],false);
  assert.equal(records.list({projectId:'p'}).total,4);assert.throws(()=>records.list({projectId:'p',limit:101}),/分页/);
});
