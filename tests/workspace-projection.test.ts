import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import { workspaceGenerationTasksAsync,workspaceStoryboardPathsAsync, workspaceTaskSummariesAsync,workspaceTaskCountsAsync,workspaceTaskPageAsync,workspaceUsageAsync } from '../src/main/production/workspace-projection';
import type {WorkspaceTaskSummary} from '../src/shared/production-types';
import {taskNeedsAttention,taskIsProcessing,needsTaskResolution} from '../src/shared/task-state';
import {taskTimeRanges} from '../src/shared/workspace-task-usage';
import {parseProductionResult} from '../src/shared/production-command-validation';

test('home task projection spans active episodes while excluding prompts, errors and archived projects', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'workspace-projection-'));
  const store = new Store(directory);
  try {
    store.put('project', 'root', {id: 'root',assets:[{id:'segment',name:'红虫'}]});
    store.put('project', 'episode', {id: 'episode', parentProjectId: 'root'});
    store.put('project', 'archived', {id: 'archived', archivedAt: '2026-11-01'});
    for (const id of ['root', 'episode', 'archived']) store.put('task', id, {id, projectId: id, kind: 'video', status: 'unknown', targetId: 'segment', prompt: 'PRIVATE PROMPT', error: 'PRIVATE ERROR', executionSettings: {secret: 'PRIVATE'}, createdAt: '2026-11-05', updatedAt: '2026-11-05', events: [{status: 'running', createdAt: '2026-11-05T01:00:00Z', message: 'PRIVATE MESSAGE'}]});
    const tasks = await workspaceTaskSummariesAsync(store);
    assert.deepEqual(new Set(tasks.map(task => task.projectId)), new Set(['root', 'episode']));
    assert.ok(tasks.every(task => !Object.hasOwn(task,'events')));
    assert.ok(tasks.every(task => task.targetName === '红虫'),'跨项目摘要携带资产名称，分集资产从母项目查找');
    assert.doesNotMatch(JSON.stringify(tasks), /PRIVATE|prompt|executionSettings|message/);
  } finally {store.close(); await rm(directory, {recursive: true, force: true});}
});

test('workspace totals and paginated histories preserve every submission-state classification',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'workspace-history-')),store=new Store(directory);
  try{
    store.put('project','root',{id:'root',title:'Series'});
    store.put('project','episode',{id:'episode',parentProjectId:'root'});
    store.put('project','archived',{id:'archived',archivedAt:'now'});
    store.put('project','archived-episode',{id:'archived-episode',parentProjectId:'archived'});
    const tasks:WorkspaceTaskSummary[]=[];
    for(const kind of ['image','video','export'] as const)for(const status of ['queued','running','pending','unknown','completed','failed','cancelled'] as const)
      for(const submissionState of [undefined,'not-submitted','submitting','unknown','submitted','confirmed-not-submitted'] as const)
        for(const remoteResolution of [undefined,'completed'] as const)for(const remoteId of [undefined,'remote'])for(const queuePaused of [false,true]){
          const task={id:String(tasks.length),projectId:'episode',kind,targetId:'target',status,submissionState,remoteResolution,remoteId,queuePaused,createdAt:'2026-11-01T00:00:00Z',updatedAt:'2026-11-01T01:00:00Z'};
          store.put('task',task.id,{...task,prompt:'PRIVATE',events:[{status:'running',createdAt:task.createdAt,message:'PRIVATE'}]});tasks.push(task);
        }
    for(const projectId of ['archived','archived-episode'])store.put('task',projectId,{...tasks[0],id:projectId,projectId});
    const expected={attention:tasks.filter(taskNeedsAttention),processing:tasks.filter(taskIsProcessing),completed:tasks.filter(task=>task.status==='completed'&&!taskNeedsAttention(task))};
    assert.deepEqual(await workspaceTaskCountsAsync(store),Object.fromEntries(Object.entries(expected).map(([filter,rows])=>[filter,rows.length])));
    const ongoing=await workspaceTaskSummariesAsync(store);
    assert.deepEqual(new Set(ongoing.map(task=>task.id)),new Set(tasks.filter(task=>['queued','running','pending','unknown'].includes(task.status)||needsTaskResolution(task)).map(task=>task.id)));
    for(const filter of ['attention','processing','completed'] as const){
      const ids:string[]=[];
      for(let offset=0;;offset+=100){const page=await workspaceTaskPageAsync(store,{filter,offset,limit:100});parseProductionResult('workbench.tasks',page);ids.push(...page.items.map(task=>task.id));assert.equal(page.total,expected[filter].length);if(!page.hasMore)break;}
      assert.equal(ids.length,new Set(ids).size);assert.deepEqual(new Set(ids),new Set(expected[filter].map(task=>task.id)));
    }
    assert.doesNotMatch(JSON.stringify(ongoing),/PRIVATE|events/);
    await assert.rejects(()=>workspaceTaskPageAsync(store,{filter:'all'}),/筛选/);
    await assert.rejects(()=>workspaceTaskPageAsync(store,{filter:'completed',offset:-1}),/起始/);
    await assert.rejects(()=>workspaceTaskPageAsync(store,{filter:'completed',limit:101}),/数量/);
  }finally{store.close();await rm(directory,{recursive:true,force:true});}
});

test('usage aggregates complete observed intervals while paging selected-day rows and omitting raw events',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'workspace-usage-')),store=new Store(directory);
  try{
    store.put('project','root',{id:'root'});store.put('project','archived',{id:'archived',archivedAt:'now'});
    const start=new Date(2026,10,1).getTime(),next=new Date(2026,10,2).getTime(),end=new Date(2026,10,3).getTime(),now=end-3600000;
    const tasks:WorkspaceTaskSummary[]=[];
    for(let index=0;index<45;index++){
      const running=index%3===0,task:WorkspaceTaskSummary={id:String(index),projectId:'root',kind:'video',targetId:'target',status:running?'running':'completed',createdAt:new Date(start-3600000).toISOString(),updatedAt:new Date(next+3600000).toISOString(),events:[{status:'queued',createdAt:new Date(start-7200000).toISOString()},{status:'running',createdAt:new Date(start-3600000).toISOString()},{status:'unknown',createdAt:new Date(start+3600000).toISOString()},{status:'running',createdAt:new Date(next-3600000).toISOString()},...running?[]:[{status:'completed' as const,createdAt:new Date(next+3600000).toISOString()}]]};
      tasks.push(task);store.put('task',task.id,{...task,prompt:'PRIVATE',events:task.events?.map(event=>({...event,message:'PRIVATE'}))});
    }
    store.put('task','missing',{id:'missing',projectId:'root',kind:'image',targetId:'target',status:'completed',createdAt:new Date(start).toISOString(),updatedAt:new Date(start+1000).toISOString()});
    store.put('task','archived',{...tasks[0],id:'archived',projectId:'archived'});
    const ranges=taskTimeRanges(tasks,now),first=await workspaceUsageAsync(store,{boundaries:[start,next,end],dayStart:start,limit:20},now);
    parseProductionResult('workbench.usage',first);
    assert.deepEqual(first.days.map(day=>day.milliseconds),[start,next].map((day,index)=>ranges.reduce((sum,range)=>sum+Math.max(0,Math.min(range.end,[next,end][index])-Math.max(range.start,day)),0)));
    assert.equal(first.days[0].missing,1);assert.equal(first.days[1].missing,0);
    const all=[...first.ranges];let offset=all.length;
    while(offset<first.total){const page=await workspaceUsageAsync(store,{boundaries:[start,next,end],dayStart:start,offset,limit:20},now);all.push(...page.ranges);offset+=page.ranges.length;}
    assert.equal(all.length,90);assert.equal(first.total,90);assert.equal(new Set(all.map(range=>range.task.id+':'+range.start)).size,90);
    assert.ok(all.every(range=>range.start>=start&&range.end<=next));
    assert.doesNotMatch(JSON.stringify(first),/PRIVATE|"events"/);
    await assert.rejects(()=>workspaceUsageAsync(store,{boundaries:[start,start],dayStart:start}),/边界/);
    await assert.rejects(()=>workspaceUsageAsync(store,{boundaries:[start,next],dayStart:end}),/范围/);
  }finally{store.close();await rm(directory,{recursive:true,force:true});}
});

test('storyboard thumbnails prefer linked ready frames, then adopted scenes, with episode owner paths', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'workspace-artwork-'));
  const store = new Store(directory);
  try {
    const scene = {id: 'scene', kind: 'scene', adoptedRevisionId: 'selected', revisions: [{id: 'selected', imagePath: 'scene.png'}, {id: 'draft', imagePath: 'unadopted.png'}]};
    const hero = {id: 'hero', kind: 'character', adoptedRevisionId: 'hero-image', revisions: [{id: 'hero-image', imagePath: 'hero.png'}]};
    store.put('project', 'root', {id: 'root', assets: [scene, hero], referenceFrames: [{id: 'frame', status: 'ready', imagePath: 'frame.png'}, {id: 'failed', status: 'failed', imagePath: 'failed.png'}], shots: [{assetIds: ['hero', 'scene'], sourceFrameIds: ['failed', 'frame']}, {assetIds: ['scene'], sourceFrameIds: ['frame']}]});
    store.put('project', 'episode', {id: 'episode', parentProjectId: 'root', shots: [{assetIds: ['scene']}]});
    const result = await workspaceStoryboardPathsAsync(store, '/project-media');
    assert.deepEqual(result.get('root'), ['/project-media/root/frame.png', '/project-media/root/scene.png']);
    assert.deepEqual(result.get('episode'), ['/project-media/root/scene.png']);
    assert.doesNotMatch(JSON.stringify([...result]), /unadopted|hero\.png|failed/);
  } finally {store.close(); await rm(directory, {recursive: true, force: true});}
});

test('persistent generation activity queries only live media statuses without full project or task history',async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'workspace-generation-')),store=new Store(directory);
  try {
    store.put('project','root',{id:'root',title:'Series',script:'PRIVATE SCRIPT',assets:[{id:'hero',name:'Hero',prompt:'PRIVATE PROMPT'}]});
    store.put('project','episode',{id:'episode',parentProjectId:'root'});
    store.put('project','archived',{id:'archived',title:'Archived',archivedAt:'2026-11-01'});
    const put=(id:string,status:string,extra={})=>store.put('task',id,{id,projectId:'episode',kind:'image',targetId:'hero',status,createdAt:'2026-11-01',updatedAt:'2026-11-01',prompt:'PRIVATE PROMPT',error:'PRIVATE ERROR',events:[{message:'PRIVATE MESSAGE'}],...extra});
    put('pending','pending');put('unknown','unknown');put('completed','completed');put('failed','failed');
    put('cancelled-unresolved','cancelled',{submissionState:'submitted',remoteId:'remote'});
    put('cancelled-resolved','cancelled',{submissionState:'confirmed-not-submitted',remoteResolution:'confirmed-not-submitted'});
    put('archived','pending',{projectId:'archived'});put('export','running',{kind:'export'});
    store.execute("INSERT INTO records VALUES('task','broken','not-json')");
    const active=await workspaceGenerationTasksAsync(store);
    assert.deepEqual(new Set(active.map(task=>task.id)),new Set(['pending','unknown','cancelled-unresolved']));
    assert.ok(active.every(task=>task.projectTitle==='Series'&&task.targetName==='Hero'));
    assert.doesNotMatch(JSON.stringify(active),/PRIVATE|script|prompt|events|error/);
    put('pending','completed');
    assert.ok(!(await workspaceGenerationTasksAsync(store)).some(task=>task.id==='pending'));
  } finally {store.close();await rm(directory,{recursive:true,force:true});}
});
