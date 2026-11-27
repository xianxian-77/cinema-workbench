import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {BoundedCache} from '../src/main/core/bounded-cache';
import {createModelPool} from '../src/main/core/model-pool';
import {Store} from '../src/main/core/store';
import {instrumentProductionCore,skillMetrics} from '../src/main/production/skill-metrics';
import {promptFileHash,promptHash} from '../src/main/production/prompt-compilation';
import {createBackgroundDiagnostics,recentBackgroundDiagnostics} from '../src/main/core/background-diagnostics';
import {createSettingsRuntime,handleSettingsAction} from '../src/main/production/handlers/settings';
import type {ProductionRuntime} from '../src/main/production/contracts';
import type {ProductionProject,ProductionSettings} from '../src/shared/production-types';
import type {ModelCallMetric,ModelTimingEvent} from '../src/shared/model-metrics';
import {withFrameAutomationContext} from '../src/main/production/frame/automation-context';

const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
test('cache retains recently used previews and expires idle capabilities',()=>{
  let now=0;
  const cache=new BoundedCache<string,string>(2,100,()=>now);
  cache.set('old','old.png');cache.set('active','active.mp4');
  assert.equal(cache.get('old'),'old.png');cache.set('new','new.png');
  assert.equal(cache.get('active'),undefined);assert.equal(cache.get('old'),'old.png');
  now=101;
  assert.equal(cache.get('new'),undefined);assert.equal(cache.size,0);
});

test('aborting queued work removes it while running workers retain their lifecycle and real capacity',async()=>{
  const pool=createModelPool(1),controller=new AbortController();
  let release!:()=>void,started=0,settled=false;
  const running=pool.run(()=>new Promise<string>(resolve=>{release=()=>resolve('late draft');}),controller.signal);
  void running.then(()=>{settled=true;});
  await turn();
  controller.abort(new Error('stopped'));await turn();
  assert.equal(settled,false,'the owning worker must observe its underlying completion, not an early synthetic rejection');
  const waiting=pool.run(async()=>{started++;});
  await turn();assert.equal(started,0);assert.equal(pool.active,1);
  const queuedController=new AbortController();
  const cancelled=pool.run(async()=>{throw Error('should not start');},queuedController.signal);
  const queuedRejection=assert.rejects(cancelled,/cancelled/);
  queuedController.abort(new Error('cancelled'));await queuedRejection;
  release();assert.equal(await running,'late draft');await waiting;await turn();
  assert.equal(started,1);assert.equal(pool.active,0);assert.equal(pool.waiting,0);
});

test('all production model entrypoints share capacity and reserve automatic call budgets',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'model-pool-')),store=new Store(path.join(directory,'db'));
  t.after(async()=>{store.close();await fs.rm(directory,{recursive:true,force:true});});
  let active=0,peak=0;
  const releases:Array<()=>void>=[];
  const run=async()=>{active++;peak=Math.max(peak,active);await new Promise<void>(resolve=>releases.push(resolve));active--;return {text:'{}'};};
  const core=instrumentProductionCore({call:async()=>undefined,runProduction:run,runFrame:run,runConversation:run},store,directory);
  const outputs=[core.runProduction(path.join(directory,'project'),'one',{}),core.runFrame!(path.join(directory,'project'),'two',{}),core.runConversation!(path.join(directory,'project'),'three',{})];
  await turn();assert.equal(active,2);assert.equal(releases.length,2);
  releases.shift()!();await turn();assert.equal(releases.length,2);
  releases.splice(0).forEach(release=>release());await Promise.all(outputs);assert.equal(peak,2);
  const baseline=store.query<{count:number}>("SELECT COUNT(*) AS count FROM records WHERE kind='model-call'")[0].count;
  store.put('project','project',{frame:{automation:{id:'run',status:'running',modelCallBaseline:baseline,maxModelCalls:1,budgetScope:'run'}}});
  const first=withFrameAutomationContext('project',()=>core.runProduction(path.join(directory,'project'),'four',{}),'run');
  const second=assert.rejects(withFrameAutomationContext('project',()=>core.runConversation!(path.join(directory,'project'),'five',{}),'run'),/预算已用完/);
  await turn();assert.equal(releases.length,1);releases.shift()!();await first;await second;
});

test('explicit execution context attributes assistant work outside project roots and enforces its project budget',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'model-explicit-context-')),store=new Store(path.join(directory,'db'));
  t.after(async()=>{store.close();await fs.rm(directory,{recursive:true,force:true});});
  let invocations=0;
  const core=instrumentProductionCore({call:async()=>undefined,runProduction:async()=>{invocations++;return {text:'{}'};},runConversation:async()=>{invocations++;return {text:'{}'};}},store,path.join(directory,'projects'));
  store.put('project','p',{frame:{automation:{id:'run',status:'running',modelCallBaseline:0,maxModelCalls:1,budgetScope:'run'}}});
  const executionContext={projectId:'p',sessionId:'session',stage:'助手规划',identity:'conversation-version'};
  await withFrameAutomationContext('p',()=>core.runConversation!(path.join(directory,'assistant','session','work'),'plan',{}, {executionContext}),'run');
  const metric=store.list<ModelCallMetric>('model-call')[0];
  assert.equal(metric.projectId,'p');assert.equal(metric.sessionId,'session');assert.equal(metric.stage,'助手规划');assert.equal(metric.identity,'conversation-version');
  await assert.rejects(withFrameAutomationContext('p',()=>core.runProduction(path.join(directory,'projects','wrong-project'),'next',{}, {executionContext}),'run'),/预算已用完/);
  assert.equal(invocations,1,'the explicit owner consumes the budget even when work is outside that directory');
});

test('queue timing includes waiting and cancellation without spending cancelled call budgets',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'model-queue-timing-')),store=new Store(path.join(directory,'db'));
  t.after(async()=>{store.close();await fs.rm(directory,{recursive:true,force:true});});
  const releases:Array<()=>void>=[],events:ModelTimingEvent[]=[];
  const run=async()=>{await new Promise<void>(resolve=>releases.push(resolve));return {text:'{}'};};
  const core=instrumentProductionCore({call:async()=>undefined,runProduction:run,runFrame:run},store,directory);
  const first=core.runProduction(path.join(directory,'p'),'one',{}),second=core.runProduction(path.join(directory,'p'),'two',{});
  await turn();
  const controller=new AbortController();
  const cancelled=core.runFrame!(path.join(directory,'p'),'cancelled',{}, {signal:controller.signal,onTiming:event=>events.push(event)});
  const rejection=assert.rejects(cancelled,/cancelled/);controller.abort(new Error('cancelled'));await rejection;
  assert.deepEqual(events.map(event=>event.state),['started','failed']);assert.equal(releases.length,2);
  const waitingEvents:ModelTimingEvent[]=[];
  const third=core.runFrame!(path.join(directory,'p'),'three',{}, {onTiming:event=>waitingEvents.push(event)});
  await turn();assert.deepEqual(waitingEvents.map(event=>event.state),['started']);
  releases.shift()!();await turn();assert.equal(releases.length,2);
  releases.splice(0).forEach(release=>release());await Promise.all([first,second,third]);
  assert.deepEqual(waitingEvents.map(event=>event.state),['started','completed']);
  const metrics=store.list<ModelCallMetric>('model-call');assert.equal(metrics.length,3);
  assert(metrics.every(metric=>metric.queueDurationMs!>=0&&Date.parse(metric.queuedAt!)<=Date.parse(metric.startedAt)));
});

test('streaming file fingerprint preserves exact content identity and errors on missing input',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'stream-hash-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const bytes=Buffer.alloc(8*1024*1024,137),filename=path.join(directory,'video.mp4');
  await fs.writeFile(filename,bytes);
  assert.equal(await promptFileHash(filename),promptHash(bytes));
  await assert.rejects(promptFileHash(path.join(directory,'missing.mp4')),{code:'ENOENT'});
});

test('background diagnostics aggregate failures, omit secret messages and cap history',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'background-diagnostics-')),store=new Store(directory);
  t.after(async()=>{store.close();await fs.rm(directory,{recursive:true,force:true});});
  const report=createBackgroundDiagnostics(store);
  report('task.query',new Error('sk-secret-and-private-prompt'));report('task.query',new Error('other private message'));
  assert.equal(store.get<{count:number}>('background-diagnostic','task.query')!.count,2);
  assert(!JSON.stringify(store.list('background-diagnostic')).includes('private'));
  for(let index=0;index<80;index++)report(`fixture.${index}`,Object.assign(new Error('hidden'),{code:'ECONNRESET'}));
  assert.equal(store.list('background-diagnostic').length,64);
});

test('diagnostics read channel exposes only safe aggregate fields, including legacy errors',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'background-diagnostics-read-')),store=new Store(directory);
  t.after(async()=>{store.close();await fs.rm(directory,{recursive:true,force:true});});
  const report=createBackgroundDiagnostics(store);
  report('tasks.query',Object.assign(new Error('PRIVATE_PROMPT'),{name:'PRIVATE_NAME',code:'PRIVATE_CODE'}));
  const diagnostic=store.get<Record<string,unknown>>('background-diagnostic','tasks.query')!;
  assert.equal(diagnostic.category,'UnknownError');assert.equal(diagnostic.code,undefined);
  store.put('background-diagnostic','tasks.query',{...diagnostic,category:'PRIVATE_NAME',code:'PRIVATE_CODE',error:'PRIVATE_ERROR',prompt:'PRIVATE_PROMPT',secret:'PRIVATE_SECRET'});
  const runtime={store,settings:{image:{hasKey:true}} as ProductionSettings} as ProductionRuntime;
  const port=createSettingsRuntime(runtime);
  for(const key of ['store','options','adapters','queue','getWechat'])assert.equal(key in port,false,key);
  assert.deepEqual(Object.keys(port.image),[]);
  assert.deepEqual(Object.keys(port.video).sort(),['videoLogin','videoLoginCheck','videoProbe']);
  assert.deepEqual(Object.keys(port.wechat).sort(),['cancelLogin','checkLogin','login','status']);
  const rows=await handleSettingsAction('diagnostics.recent',{},port);
  assert.deepEqual(rows,recentBackgroundDiagnostics(store));
  assert.doesNotMatch(JSON.stringify(rows),/PRIVATE|prompt|secret|error/);
  assert.deepEqual(Object.keys((rows as object[])[0]).sort(),['category','code','count','firstSeenAt','lastSeenAt','source']);
  assert.equal(await handleSettingsAction('settings.get',{},createSettingsRuntime(runtime)),runtime.settings);
});

test('metrics scope minimal projections to the project group and preserve usage and adoption totals',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'scoped-metrics-')),store=new Store(directory);
  t.after(async()=>{store.close();await fs.rm(directory,{recursive:true,force:true});});
  const project={id:'root',assets:[{adoptedRevisionId:'adopted',revisions:[{id:'adopted',imagePath:'selected.png'}]}],shots:[{adoptedTaskId:'video'}]} as ProductionProject;
  store.put('project','root',project);store.put('project','episode',{id:'episode',parentProjectId:'root',episodeNumber:2});
  for(const [id,projectId,stage,status,durationMs,usage] of [
    ['one','root','script','completed',100,{inputTokens:10,outputTokens:2,cachedInputTokens:3}],
    ['two','episode','script','failed',200,undefined],
    ['foreign','foreign','private','completed',999,{inputTokens:999,outputTokens:999}],
  ] as const)store.put('model-call',id,{id,projectId,stage,status,durationMs,usage,prompt:'PRIVATE_PROMPT',error:'PRIVATE_ERROR'});
  store.put('task','image',{id:'image',projectId:'root',kind:'image',filePath:'selected.png',status:'completed',skillApplication:{compilation:'compiled'},budgetReservation:{submission:1},retryOfTaskId:'old'});
  store.put('task','video',{id:'video',projectId:'episode',kind:'video',status:'completed',skillApplication:{compilation:'cached'}});
  store.put('task','foreign',{id:'foreign',projectId:'foreign',kind:'image',status:'completed',skillApplication:{compilation:'compiled'}});
  store.execute("INSERT INTO records VALUES('task','broken','not-json')");
  const originalList=store.list.bind(store);
  store.list=<T>(kind:string):T[]=>{assert(!['task','model-call'].includes(kind),'metrics must not deserialize unscoped task/call payloads');return originalList<T>(kind);};
  const metrics=skillMetrics({store,getProject:()=>project} as unknown as ProductionRuntime,'root');
  assert.deepEqual(metrics,{calls:2,durationMs:300,inputTokens:10,outputTokens:2,cachedInputTokens:3,unknownUsageCalls:1,stages:[{stage:'script',calls:2,durationMs:300,failed:1}],compiled:1,reused:1,submitted:1,completed:2,adopted:2,retries:1});
});
