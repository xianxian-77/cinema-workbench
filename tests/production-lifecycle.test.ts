import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../src/main/core/store';
import {ProductionLifecycle,type ProductionBackgroundWork} from '../src/main/production/runtime-lifecycle';
import {createTaskRepository} from '../src/main/production/repositories';

function deferred(){let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};}

async function fixture(t:{after(work:()=>Promise<void>):void}) {
  const root=await mkdtemp(path.join(os.tmpdir(),'production-lifecycle-'));
  const store=new Store(root);
  let workerBusy=false,closes=0;
  const lifecycle=new ProductionLifecycle({
    pendingRemoteIds:createTaskRepository(store).pendingRemoteIds,
    closeStore:()=>{closes++;store.close();},
  },()=>workerBusy);
  t.after(async()=>{if(!lifecycle.storeClosed)store.close();await rm(root,{recursive:true,force:true});});
  return {store,lifecycle,closes:()=>closes,workerBusy:(value:boolean)=>{workerBusy=value;}};
}

test('shutdown waits for background queries and deduplicates the same original remote task',async t=>{
  const f=await fixture(t),query=deferred(),started:string[]=[],errors:unknown[]=[];
  f.store.put('task','pending',{id:'pending',kind:'video',status:'pending',remoteId:'original'});
  const work:ProductionBackgroundWork={tickAssistant:async()=>{},tickAutomation(){},pollNotifications:async()=>{},
    queryTask:async id=>{started.push(id);await query.promise;f.store.put('result',id,{remoteId:'original'});},onError:(_scope,error)=>errors.push(error)};
  await f.lifecycle.poll(work);await f.lifecycle.poll(work);
  assert.deepEqual(started,['pending']);
  let stopped=0;
  f.lifecycle.close(()=>{stopped++;});f.lifecycle.close(()=>{stopped++;});
  assert.equal(stopped,1);assert.equal(f.closes(),0);
  assert.deepEqual(f.store.get('task','pending'),{id:'pending',kind:'video',status:'pending',remoteId:'original'});
  query.resolve();await query.promise;await Promise.resolve();await Promise.resolve();
  assert.equal(f.lifecycle.storeClosed,true);assert.equal(f.closes(),1);assert.deepEqual(errors,[]);
  await f.lifecycle.poll(work);assert.deepEqual(started,['pending']);
});

test('shutdown during assistant polling never queries media and waits for the assistant to settle',async t=>{
  const f=await fixture(t),assistant=deferred();
  const polling=f.lifecycle.poll({tickAssistant:()=>assistant.promise,tickAutomation(){},pollNotifications:async()=>{assert.fail('No notifications after close');},
    queryTask:async()=>assert.fail('No media query after close'),onError:()=>assert.fail('No failure expected')});
  f.lifecycle.close(()=>{});assert.equal(f.closes(),0);
  assistant.resolve();await polling;assert.equal(f.closes(),1);
});

test('all operation owners retain database access until their shutdown work finishes',async t=>{
  const f=await fixture(t),active=new AbortController(),query=new AbortController();
  f.lifecycle.active.set('media',active);f.lifecycle.queryControllers.set('query',query);
  f.lifecycle.busyProjects.add('project');f.lifecycle.busyScopes.add('frame:project:script');
  f.lifecycle.beginChat();f.workerBusy(true);
  f.lifecycle.close(()=>{});
  assert.equal(active.signal.aborted,true);assert.equal(query.signal.aborted,true);
  f.lifecycle.active.clear();f.lifecycle.closeStoreWhenIdle();assert.equal(f.closes(),0);
  f.lifecycle.queryControllers.clear();f.lifecycle.closeStoreWhenIdle();assert.equal(f.closes(),0);
  f.lifecycle.busyProjects.clear();f.lifecycle.closeStoreWhenIdle();assert.equal(f.closes(),0);
  f.lifecycle.busyScopes.clear();f.lifecycle.closeStoreWhenIdle();assert.equal(f.closes(),0);
  f.lifecycle.endChat();assert.equal(f.closes(),0);
  f.workerBusy(false);f.lifecycle.closeStoreWhenIdle();assert.equal(f.closes(),1);
});
