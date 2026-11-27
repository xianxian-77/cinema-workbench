import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {Store} from '../src/main/core/store';
import {createTaskRepository,createSessionRepository} from '../src/main/production/repositories';
import {workspaceFrameActivity} from '../src/main/production/workspace-projection';
import type {ProductionTask,ProductionProject} from '../src/shared/production-types';

async function fixture(t:{after(fn:()=>Promise<void>):void}){
  const root=await mkdtemp(path.join(os.tmpdir(),'production-repository-')),store=new Store(root);
  t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
  return store;
}
const task=(id:string,projectId:string,updatedAt:string):ProductionTask=>({id,projectId,updatedAt,createdAt:'',targetId:'asset',kind:'image',status:'pending',prompt:'large prompt',inputRevisionIds:[]});

test('task queries scope records and preserve legacy insertion and updated time order before limiting',async t=>{
  const store=await fixture(t);
  store.put('task','first',task('first','p','2099'));
  store.put('task','foreign',task('foreign','q','2100'));
  store.put('task','last',task('last','p','2000'));
  const repository=createTaskRepository(store);
  assert.deepEqual(repository.project('p'),store.list<ProductionTask>('task').filter(row=>row.projectId==='p'));
  assert.deepEqual(repository.query({projectIds:['p'],limit:1}).map(row=>row.id),['last']);
  assert.deepEqual(repository.query({projectIds:['p'],order:'newest',limit:1}).map(row=>row.id),['first']);
  assert.deepEqual(repository.query({projectIds:['p'],order:'oldest',limit:1}).map(row=>row.id),['first']);
  assert.deepEqual(repository.query({projectIds:[],limit:10}),[]);
  assert.deepEqual(repository.query({limit:0}),[]);
  assert.deepEqual(repository.blocking(['p'],'video'),[]);
  assert.deepEqual(repository.blocking(['p'],'image').map(row=>row.id),['last','first']);
  store.put('project','p',{frame:{selectedProgramId:'program',programs:[{id:'program',segments:[{adoptedTaskId:'first'},{adoptedTaskId:'first'}]}]}});
  assert.deepEqual(repository.adopted(store.get<ProductionProject>('project','p')!).map(row=>row.id),['first']);
});

test('damaged historical task/session/batch JSON cannot break scoped and global queries',async t=>{
  const store=await fixture(t);
  store.put('task','safe',task('safe','p','now'));
  for(const kind of ['task','batch','assistant-session'])store.execute('INSERT INTO records(kind,id,payload) VALUES(?,?,?)',[kind,'broken','{broken']);
  const tasks=createTaskRepository(store),sessions=createSessionRepository(store);
  assert.deepEqual(tasks.query().map(row=>row.id),['safe']);
  assert.deepEqual(tasks.project('p').map(row=>row.id),['safe']);
  assert.deepEqual(tasks.batches(['p']),[]);
  assert.deepEqual(sessions.query(),[]);
  store.put('assistant-session','storage-key',{id:'public-session',senderId:'sender',ownerId:'owner',projectId:'p',updatedAt:'then'});
  store.put('assistant-session','other-key',{id:'other-session',senderId:'other',ownerId:'owner',updatedAt:'now'});
  assert.equal(sessions.byId('public-session')?.senderId,'sender');
  assert.equal(sessions.query({ownerId:'owner',projectIds:['p'],limit:1})[0].id,'public-session');
  assert.equal(sessions.query({ownerId:'owner',withoutProject:true,limit:1})[0].id,'other-session');
  assert.deepEqual(sessions.project('q'),[]);
});

test('SQL applies limit before deserializing payloads',()=>{
  let query='';let parameters:Array<string|number|null>=[];
  const repository=createTaskRepository({get:()=>undefined,query:<T,>(sql:string,params:Array<string|number|null>=[])=>{query=sql;parameters=params;return [{payload:JSON.stringify(task('selected','p','now'))}] as T[];}});
  assert.equal(repository.query({projectIds:['p'],limit:1})[0].id,'selected');
  assert.match(query,/ORDER BY rowid DESC LIMIT \?$/);assert.deepEqual(parameters,['p',1]);
});

test('frame activity reads active prompt/previs summaries without rich project or task payloads',async t=>{
  const store=await fixture(t);
  store.put('project','owner',{id:'owner',title:'Film',script:'PRIVATE_SOURCE',assets:[]});
  store.put('project','episode',{id:'episode',parentProjectId:'owner',title:'Episode'});
  store.put('project','archived',{id:'archived',title:'Archived',archivedAt:'now'});
  const entries=[['frame-prompt-task','prompt','episode','running'],['frame-previs-task','previs','episode','rendering'],['frame-previs-task','review','episode','review'],['frame-prompt-task','complete','episode','completed'],['frame-prompt-task','archived','archived','running']];
  for(const [kind,id,projectId,status] of entries)store.put(kind,id,{id,projectId,status,phase:'Preparing',updatedAt:'now',privateModelHistory:'PRIVATE_HISTORY'});
  store.execute('INSERT INTO records(kind,id,payload) VALUES(?,?,?)',['frame-prompt-task','broken','{broken']);
  const values=workspaceFrameActivity(store);
  assert.deepEqual(values.map(row=>row.id).sort(),['frame-previs:previs','frame-prompt:prompt']);
  assert.ok(values.every(row=>row.project==='Film'&&row.projectId==='episode'));
  assert.equal(values.find(row=>row.id==='frame-prompt:prompt')?.action,'frame.program.generate');
  assert.equal(JSON.stringify(values).includes('PRIVATE'),false);
  assert.deepEqual(workspaceFrameActivity(store,'other'),[]);
});

test('polling and submission budget read scoped SQL evidence without full task scans',async t=>{
  const store=await fixture(t),repository=createTaskRepository(store);
  const rows=[
    {...task('poll','p','now'),kind:'video',remoteId:'original'},
    {...task('paused','p','now'),remoteId:'paused-remote',queuePaused:true},
    {...task('no-remote','p','now')},
    {...task('export','p','now'),kind:'export',remoteId:'export-remote'},
    {...task('retry','p','now'),status:'unknown',retryOfTaskId:'root',automation:{rootTaskId:'root'},budgetReservation:{submission:1}},
    {...task('foreign-retry','q','now'),retryOfTaskId:'root',automation:{rootTaskId:'root'},budgetReservation:{submission:1}},
    {...task('unreserved-retry','p','now'),retryOfTaskId:'root',automation:{rootTaskId:'root'}},
    {...task('frame','p','now'),kind:'video',targetType:'segment',frame:{inputSignature:'native'},remoteId:'frame-remote'},
    {...task('import','p','now'),kind:'video',targetType:'segment',frame:{inputSignature:'imported:fixture'},remoteId:'import-remote'},
  ];
  for(const row of rows)store.put('task',row.id,row);
  store.transaction(()=>{for(let index=0;index<1000;index++)store.put('task',`old-${index}`,{...task(`old-${index}`,'foreign','then'),status:'completed',prompt:'history'.repeat(1024)});});
  store.list=()=>{throw new Error('No full payload list');};
  store.entries=()=>{throw new Error('No full payload entries');};
  assert.deepEqual(repository.pendingRemoteIds(),['poll','frame','import']);
  assert.equal(repository.reservedRetryCount('p','root','new-task'),1);
  assert.equal(repository.reservedRetryCount('p','root','retry'),0);
  assert.deepEqual(repository.unreservedFrameSubmissions('p').map(row=>row.id),['frame']);
  assert.deepEqual(repository.unreservedFrameSubmissions('other'),[]);
});

test('queue projection omits unrelated completed history while retaining all batch and unresolved evidence',async t=>{
  const store=await fixture(t),repository=createTaskRepository(store);
  const rows=[
    {...task('history','p','now'),status:'completed'},
    {...task('member','p','now'),status:'completed'},
    {...task('cancelled-remote','p','now'),status:'cancelled',submissionState:'submitted'},
    {...task('cancelled-legacy','p','now'),kind:'video',status:'cancelled'},
    {...task('cancelled-resolved','p','now'),status:'cancelled',submissionState:'submitted',remoteResolution:'failed'},
    {...task('unknown-resolved','p','now'),status:'unknown',remoteResolution:'failed'},
    {...task('queued','p','now'),status:'queued',inputImagePaths:[]},
  ];
  for(const row of rows)store.put('task',row.id,row);
  store.put('batch','batch',{id:'batch',taskIds:['member','absent','member']});
  assert.deepEqual(repository.queueProjection().map(row=>row.id),['member','cancelled-remote','cancelled-legacy','unknown-resolved','queued']);
  assert.deepEqual(repository.blocking(['p']).map(row=>row.id),['queued','unknown-resolved','cancelled-legacy','cancelled-remote']);
  assert.equal(repository.queueProjection().find(row=>row.id==='queued')?.hasInputs,1);
  assert.equal(JSON.stringify(repository.queueProjection()).includes('large prompt'),false);
});
