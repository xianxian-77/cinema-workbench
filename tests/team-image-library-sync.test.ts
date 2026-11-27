import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import sharp from 'sharp';
import {Store} from '../src/main/core/store';
import type {ProductionRuntime} from '../src/main/production/contracts';
import {assetLibrary} from '../src/main/production/handlers/storage';
import type {LibraryAssetEntry} from '../src/main/production/library-assets';
import {handleTaskHistory} from '../src/main/production/task-history';
import {listTaskCenter} from '../src/main/production/task-list';
import {libraryAssetLocator,libraryCategories,librarySubjectFolders,type LibraryAsset} from '../src/shared/library-assets';
import type {ProductionAsset,ProductionProject} from '../src/shared/production-types';

type Classifier=NonNullable<ProductionRuntime['options']['core']['runFrame']>;
type Client=ReturnType<typeof createClient>;
type Share={root:string;id:string};
const projectId='team-project';
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');

function createClient(directory:string,initialShare:Share,classify:Classifier,initialClock:number){
  const store=new Store(directory);
  let share=initialShare,connected=true,closed=false,clock=initialClock;
  const active=new Map<string,AbortController>();
  if(!store.get('project',projectId)){
    store.put('project',projectId,{id:projectId,title:'测试影片',assets:[],brief:'资料库归档验收'});
  }
  const getProject=(id:string)=>{
    const project=store.get<ProductionProject>('project',id);
    assert.ok(project,`Unknown fixture project ${id}`);
    return project;
  };
  const runtime={
    store,active,root:path.join(directory,'production'),getProject,
    isClosed:()=>closed,closeStoreWhenIdle(){},
    timestamp:()=>new Date(Date.UTC(2026,0,1)+1000*clock++).toISOString(),
    assetOf(project:ProductionProject,id:string){
      const asset=project.assets.find(row=>row.id===id);
      assert.ok(asset,`Unknown fixture asset ${id}`);
      return asset;
    },
    resolveAsset:async(_projectId:string,file:string)=>({filename:file}),
    options:{dataDir:directory,emit(){},core:{
      runFrame:classify,
      settings:()=>({nasId:share.id}),
      call:async()=>({settings:{nasId:share.id},jobs:[],skills:[]}),
    }},
  } as unknown as ProductionRuntime;
  const access=async()=>{
    if(!connected)throw Error('测试资料库离线');
    const selected=share;
    return {root:selected.root,nasId:selected.id,guard:async()=>{
      if(!connected||share!==selected)throw Error('测试资料库连接已变化');
    }};
  };
  return {
    service:assetLibrary({store,active,root:runtime.root,getProject:runtime.getProject,assetOf:runtime.assetOf,
      resolveAsset:runtime.resolveAsset,timestamp:runtime.timestamp,isClosed:runtime.isClosed,closeStoreWhenIdle:runtime.closeStoreWhenIdle,
      emit:runtime.options.emit,runFrame:classify,readNasSettings:runtime.options.core.settings},access),store,runtime,
    connect(value:boolean){connected=value},
    selectShare(target:Share,online:boolean){share=target;connected=online},
    async close(){closed=true;while(active.size)await pause(5);store.close()},
  };
}

async function fixture(t:TestContext,classify:Classifier){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'team-image-library-sync-'));
  const clients:Client[]=[];
  t.after(async()=>{
    await Promise.all(clients.map(client=>client.close()));
    await fs.rm(directory,{recursive:true,force:true});
  });
  async function share(id:string){
    const root=path.join(directory,id);
    await fs.mkdir(root);
    return {root,id};
  }
  function client(name:string,target:Share,classifier=classify,initialClock=0){
    const instance=createClient(path.join(directory,name),target,classifier,initialClock);
    clients.push(instance);
    return instance;
  }
  return {directory,share,client};
}

async function waitForEntries(client:Client,ids:string[],state:LibraryAsset['status']){
  let seen:LibraryAsset[]=[];
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){
    await client.service.tick();
    const {entries}=await client.service.catalog();
    seen=entries.filter(entry=>ids.includes(entry.id));
    if(seen.length===ids.length&&seen.every(entry=>entry.status===state))return seen;
    if(state!=='failed')assert.ok(!seen.some(entry=>entry.status==='failed'),JSON.stringify(seen));
    await pause(10);
  }
  assert.fail(`Expected ${ids.length} ${state} entries, got ${JSON.stringify(seen)}`);
}

async function waitForSyncedCatalog(client:Client,count:number){
  const deadline=Date.now()+5000;
  let last;
  do{
    await client.service.tick();
    last=await client.service.catalog(true);
    if(last.sync.pending===0&&last.entries.length===count&&last.entries.every(row=>row.status==='completed'))return last;
    assert.ok(!last.entries.some(row=>row.status==='failed'),JSON.stringify(last.entries));
    await pause(10);
  }while(Date.now()<deadline);
  assert.fail(`Expected ${count} completed entries with no pending work: ${JSON.stringify(last)}`);
}

async function physicalOriginals(share:Share){
  const names=await fs.readdir(share.root,{recursive:true});
  return names.filter(filename=>path.basename(filename)==='original.png').sort();
}

async function waitForFolder(sender:Client,receiver:Client,id:string,name:string){
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){
    await sender.service.tick();
    const {folders}=await receiver.service.catalog(true);
    if(folders.find(folder=>folder.id===id)?.name===name)return;
    await pause(10);
  }
  assert.fail(`Expected folder ${id} to synchronize as ${name}`);
}

async function waitForImageName(sender:Client,receiver:Client,id:string,name:string){
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){
    await sender.service.tick();
    if((await receiver.service.catalog(true)).entries.find(row=>row.id===id)?.displayName===name)return;
    await pause(10);
  }
  assert.fail(`Expected image ${id} to synchronize as ${name}`);
}

function locator(row:LibraryAsset){
  assert.ok(row.category);
  return libraryAssetLocator({...row,category:row.category});
}

function card(category:string,subject:string,context:string,index:number){
  const colors:Record<string,string>={'角色':'#803d19','场景':'#2a5168','道具':'#365630','氛围图':'#754970'};
  const shapes:Record<string,string>={
    '角色':'<ellipse cx="47" cy="32" rx="27" ry="12"/><circle cx="72" cy="32" r="10"/><path d="M34 42v10h-7m20-9v9h-6m20-12v10h-6" fill="none" stroke="#e9bb65" stroke-width="3"/>',
    '场景':'<path d="M8 41 34 19l33 23H8zm49-14 18-11 13 21H65z"/><rect x="39" y="34" width="10" height="8" fill="#e9bb65"/>',
    '道具':'<path d="M39 17h14v12l11 12v13H29V41l10-12z"/><path d="M40 35h12m-15 11h20" stroke="#e9bb65" stroke-width="3"/>',
    '氛围图':'<path d="M0 37q17-15 34 0t34 0t34 0v12H0z"/><path d="M8 45q14-8 29 0t29 0t27 0" fill="none" stroke="#e9bb65" stroke-width="3"/>',
  };
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="116" height="76"><rect width="116" height="76" fill="${colors[category]}"/><g fill="#f4d491" transform="translate(${index%13} 0)">${shapes[category]}</g><text x="7" y="66" font-size="8" fill="#fff">${subject} · ${context} · ${index}</text></svg>`)).png().toBuffer();
}

test('两个独立客户端共享测试资料库，空文件夹和改名可见，离线归档与手动上传同步原图', {timeout:20000},async t=>{
  let classifications=0;
  const env=await fixture(t,async(_directory,_prompt,_schema,options)=>{
    assert.equal(options?.images?.length,1);
    classifications++;
    return {text:JSON.stringify({category:'场景',contextLabel:'雨夜'})};
  });
  const share=await env.share('team'),b=env.client('client-b',share);
  let a=env.client('client-a',share);
  assert.notEqual(a.store,b.store);
  const original=await card('场景','修鞋铺','雨夜',0),localFile=path.join(env.directory,'asset-revision.png');
  await fs.writeFile(localFile,original);
  const asset:ProductionAsset={id:'shop',name:'修鞋铺',kind:'scene',description:'',prompt:'',adoptedRevisionId:'original',
    revisions:[{id:'original',number:1,imagePath:localFile,changeRequest:'雨夜',prompt:'',createdAt:'2026-01-01T00:00:00Z'}]};
  const project=a.store.get<ProductionProject>('project',projectId)!;
  a.store.put('project',projectId,{...project,assets:[asset]});

  const empty=await a.service.createFolder(projectId,'道具','玻璃瓶');
  await waitForFolder(a,b,empty.id,'玻璃瓶');
  assert.ok(!(await b.service.catalog()).entries.some(row=>row.subjectId===empty.id));
  const renamed=await b.service.renameFolder(projectId,'道具',empty.id,'漂流瓶');
  assert.equal(renamed.id,empty.id);
  await waitForFolder(b,a,empty.id,'漂流瓶');
  assert.equal((await a.service.createFolder(projectId,'道具','  漂流瓶  ')).id,empty.id);

  a.connect(false);
  const revision=a.service.enqueue({projectId,assetId:asset.id,revisionId:'original'});
  await waitForEntries(a,[revision.id],'waiting');
  assert.equal(classifications,1);
  assert.ok(!(await b.service.catalog(true)).entries.some(row=>row.id===revision.id));
  assert.equal((await a.service.catalog()).sync.pending,1);
  await fs.unlink(localFile);
  await a.close();
  a=env.client('client-a',share);
  a.connect(false);
  assert.equal((await a.service.catalog()).entries.find(row=>row.id===revision.id)?.status,'waiting');
  a.connect(true);
  await a.service.catalog(true);
  await waitForEntries(a,[revision.id],'completed');
  const sharedRevision=(await b.service.catalog(true)).entries.find(row=>row.id===revision.id);
  assert.ok(sharedRevision);
  assert.deepEqual(await fs.readFile(await b.service.source(locator(sharedRevision))),original);
  assert.equal(classifications,1,'重连发送本机留存原图');

  b.connect(false);
  const disconnected=await b.service.catalog();
  assert.ok(disconnected.entries.some(row=>row.id===revision.id&&row.status==='completed'));
  assert.equal(disconnected.folders.find(folder=>folder.id===empty.id)?.name,'漂流瓶');
  const uploaded=await card('角色','试验素材','手动指定到道具目录',1),uploadFile=path.join(env.directory,'manual.png');
  await fs.writeFile(uploadFile,uploaded);
  const [queued]=await b.service.importImages(projectId,[uploadFile],empty.id);
  await waitForEntries(b,[queued.id],'waiting');
  assert.deepEqual(await fs.readFile(await b.service.source(locator(queued))),uploaded);
  assert.equal(classifications,1,'手动选择的目标文件夹直接决定归档位置');
  b.connect(true);
  await b.service.catalog(true);
  await waitForEntries(b,[queued.id],'completed');
  const imported=(await a.service.catalog(true)).entries.find(row=>row.id===queued.id);
  assert.ok(imported);
  assert.equal(imported.category,'道具');
  assert.equal(imported.subjectId,empty.id);
  assert.deepEqual(await fs.readFile(await a.service.source(locator(imported))),uploaded);
  const [duplicate]=await a.service.importImages(projectId,[uploadFile],empty.id);
  assert.equal(duplicate.id,imported.id);
  assert.equal((await a.service.catalog(true)).entries.filter(row=>row.id===imported.id).length,1);

  b.connect(false);
  assert.equal(await a.service.remove(locator(imported)),true);
  b.connect(true);
  assert.ok(!(await b.service.catalog(true)).entries.some(row=>row.id===imported.id),'任务来源设备同样应看到删除结果');
  assert.ok((await b.service.catalog()).folders.some(folder=>folder.id===empty.id),'删除最后一张图时保留手动文件夹');
  assert.deepEqual(await fs.readFile(uploadFile),uploaded);
});

const samples=[
  ['角色','红虫','沙漠里'],['角色','红虫','沙漠里'],['角色','红虫','沙漠里'],
  ['角色','红虫','水池边'],['角色','红虫','水池边'],['角色','黄虫','白底'],['角色','黄虫','白底'],
  ['场景','修鞋铺','雨夜'],['场景','修鞋铺','雨夜'],['场景','洗碗池','清晨'],['场景','洗碗池','日落'],
  ['道具','漂流瓶','礁岸边'],['道具','漂流瓶','礁岸边'],['氛围图','晨雾','海岸'],['氛围图','晨雾','海岸'],
] as const;

test('15 张独立彩色测试卡的模拟视觉分类可重放，分组和同场景后缀一致，重传去重', {timeout:25000},async t=>{
  const replies=new Map<string,{category:string;subjectName:string;contextLabel:string}>();
  const seen:string[]=[];
  const env=await fixture(t,async(_directory,prompt,_schema,options)=>{
    assert.equal(options?.images?.length,1);
    const hash=digest(await fs.readFile(options!.images![0]));
    const label=replies.get(hash);
    assert.ok(label,'分类器收到一张完整且可识别的原图');
    const context=JSON.parse(prompt.split('\n').at(-1)||'{}');
    assert.equal(context.项目简介,'资料库归档验收');
    if(label.subjectName==='红虫'&&seen.length%15===3){
      assert.equal(context.已有文件夹.length,1);
      assert.match(context.已有文件夹[0].文件夹标识,/^folder-/);
      assert.deepEqual(context.已有文件夹[0].已有场景或造型,['沙漠里']);
    }
    seen.push(hash);
    const destination=context.已有文件夹.find((folder:{类别:string;主体:string})=>folder.类别===label.category&&folder.主体===label.subjectName);
    return {text:JSON.stringify({...label,folderId:destination?.文件夹标识||''})};
  });
  const paths=await Promise.all(samples.map(async([category,subjectName,contextLabel],index)=>{
    const bytes=await card(category,subjectName,contextLabel,index);
    const filename=path.join(env.directory,`card-${index+1}.png`);
    replies.set(digest(bytes),{category,subjectName,contextLabel});
    await fs.writeFile(filename,bytes);
    return filename;
  }));
  assert.equal(replies.size,15);

  async function replay(id:string){
    const share=await env.share(id),a=env.client(id+'-a',share),b=env.client(id+'-b',share);
    const queued=await a.service.importImages(projectId,paths);
    const ids=queued.map(row=>row.id);
    assert.equal(new Set(ids).size,15);
    await waitForEntries(a,ids,'completed');
    const {entries}=await b.service.catalog(true);
    assert.equal(entries.length,15);
    for(const row of entries){
      const bytes=await fs.readFile(await b.service.source(locator(row)));
      const reply=replies.get(digest(bytes));
      assert.ok(reply);
      assert.equal(row.category,reply.category);
      assert.equal(row.subjectName,reply.subjectName);
      assert.equal(row.contextLabel,reply.contextLabel);
    }
    const previousCalls=seen.length;
    assert.deepEqual((await a.service.importImages(projectId,paths)).map(row=>row.id),ids);
    assert.deepEqual((await b.service.importImages(projectId,paths)).map(row=>row.id),ids);
    await Promise.all([waitForEntries(a,ids,'completed'),waitForEntries(b,ids,'completed')]);
    assert.equal(seen.length,previousCalls,'相同原图从任一客户端重传都复用已归档条目');
    assert.equal((await b.service.catalog(true)).entries.length,15);
    return Object.fromEntries(libraryCategories.flatMap(category=>librarySubjectFolders(entries.filter(row=>row.category===category))
      .map(folder=>[`${category}/${folder.name}`,folder.images.map(image=>image.label)])));
  }
  const first=await replay('replay-1');
  assert.equal(seen.length,15);
  const second=await replay('replay-2');
  assert.equal(seen.length,30);
  assert.deepEqual(second,first);
  assert.deepEqual(first['角色/红虫'],['沙漠里的红虫1','沙漠里的红虫2','沙漠里的红虫3','水池边的红虫1','水池边的红虫2']);
  assert.deepEqual(first['场景/修鞋铺'],['雨夜的修鞋铺1','雨夜的修鞋铺2']);
  assert.deepEqual(first['道具/漂流瓶'],['礁岸边的漂流瓶1','礁岸边的漂流瓶2']);
  assert.deepEqual(first['氛围图/晨雾'],['海岸的晨雾1','海岸的晨雾2']);
});

test('分类暂时失败后保留导入原图，重试同一任务即可归档', {timeout:10000},async t=>{
  const bytes=await card('角色','红虫','水池边',1);
  let calls=0;
  const env=await fixture(t,async(_directory,_prompt,_schema,options)=>{
    assert.deepEqual(await fs.readFile(options!.images![0]),bytes);
    if(++calls===1)throw Error('模拟模型连接中断');
    return {text:JSON.stringify({category:'角色',subjectName:'红虫',contextLabel:'水池边'})};
  });
  const share=await env.share('team'),a=env.client('a',share),b=env.client('b',share);
  const filename=path.join(env.directory,'original.png');
  await fs.writeFile(filename,bytes);
  const [queued]=await a.service.importImages(projectId,[filename]);
  await fs.unlink(filename);
  const [failed]=await waitForEntries(a,[queued.id],'failed');
  assert.match(failed.error??'',/模拟模型连接中断/);
  assert.equal((await b.service.catalog(true)).entries.length,0);
  assert.equal((await a.service.retryImport(queued.id)).id,queued.id);
  await waitForEntries(a,[queued.id],'completed');
  const [entry]=(await b.service.catalog(true)).entries;
  assert.equal(entry.id,queued.id);
  assert.deepEqual(await fs.readFile(await b.service.source(locator(entry))),bytes);
  assert.equal(calls,2);
});


test('单图名称离线保存并在重连后共享，不改变文件夹、自动分类或原图', {timeout:20000},async t=>{
  const env=await fixture(t,async()=>({text:JSON.stringify({category:'角色',subjectName:'红虫',contextLabel:'水池边'})}));
  const share=await env.share('team-names'),b=env.client('name-client-b',share);
  let a=env.client('name-client-a',share);
  const original=await card('角色','红虫','水池边',1),file=path.join(env.directory,'虫卡.png');
  await fs.writeFile(file,original);
  const [image]=await a.service.importImages(projectId,[file]);
  await waitForEntries(a,[image.id],'completed');
  const remote=(await b.service.catalog(true)).entries.find(row=>row.id===image.id);
  assert.ok(remote);
  const key=locator(remote);
  const renamed=await b.service.renameImage({...key,name:'  水池：红虫定帧  '});
  assert.equal(renamed.displayName,'水池：红虫定帧');
  assert.deepEqual(locator(renamed),key);
  assert.equal(renamed.name,remote.name);
  assert.equal(renamed.contextLabel,'水池边');
  await waitForImageName(b,a,image.id,'水池：红虫定帧');
  assert.deepEqual(await fs.readFile(await b.service.source(key)),original);
  await assert.rejects(()=>a.service.renameImage({...key,subjectId:'some-other-subject',name:'不应保存'}),/找不到该资料库图片/);
  await assert.rejects(()=>a.service.renameImage({...key,name:' '}),/有效的图片名称/);

  a.connect(false);
  await a.service.renameImage({...key,name:'雨后定帧'});
  assert.equal((await a.service.catalog()).entries.find(row=>row.id===image.id)?.displayName,'雨后定帧');
  await a.close();
  a=env.client('name-client-a',share);
  a.connect(false);
  assert.equal((await a.service.catalog()).entries.find(row=>row.id===image.id)?.displayName,'雨后定帧');
  assert.equal((await b.service.catalog(true)).entries.find(row=>row.id===image.id)?.displayName,'水池：红虫定帧');
  a.connect(true);
  await a.service.catalog(true);
  await waitForImageName(a,b,image.id,'雨后定帧');
  assert.equal((await a.service.catalog()).sync.pending,0);
  await b.service.remove(key);
  assert.ok(!(await a.service.catalog(true)).entries.some(row=>row.id===image.id));
  assert.deepEqual(await fs.readFile(file),original);

  const folder=await a.service.createFolder(projectId,'角色','红虫');
  await waitForFolder(a,b,folder.id,'红虫');
  a.connect(false);
  const [waiting]=await a.service.importImages(projectId,[file],folder.id);
  await waitForEntries(a,[waiting.id],'waiting');
  const waitingKey=locator(waiting);
  await a.service.renameImage({...waitingKey,name:'归档前改名'});
  assert.equal((await a.service.catalog()).entries.find(row=>row.id===waiting.id)?.displayName,'归档前改名');
  a.connect(true);
  await a.service.catalog(true);
  await waitForEntries(a,[waiting.id],'completed');
  await waitForImageName(a,b,waiting.id,'归档前改名');
  assert.deepEqual(await fs.readFile(await b.service.source(waitingKey)),original);
});

for(const reconnect of ['同时重连','先后重连'])test(`双端在${reconnect}时合并同字节图片及其不同分类建议`,{timeout:15000},async t=>{
  let classifications=0;
  const original=await card('角色','红虫','水池边',7);
  const classify=(subjectName:string):Classifier=>async(_directory,_prompt,_schema,options)=>{
    assert.deepEqual(await fs.readFile(options!.images![0]),original);
    classifications++;
    return {text:JSON.stringify({category:'角色',subjectName,contextLabel:'水池边'})};
  };
  const env=await fixture(t,classify('红虫'));
  const share=await env.share('same-image'),a=env.client('client-a',share),b=env.client('client-b',share,classify('小红虫'),15);
  const fileA=path.join(env.directory,'a.png'),fileB=path.join(env.directory,'b.png');
  await Promise.all([fs.writeFile(fileA,original),fs.writeFile(fileB,original),a.service.catalog(true),b.service.catalog(true)]);
  a.connect(false);
  b.connect(false);
  const [[queuedA],[queuedB]]=await Promise.all([a.service.importImages(projectId,[fileA]),b.service.importImages(projectId,[fileB])]);
  const [[localA],[localB]]=await Promise.all([waitForEntries(a,[queuedA.id],'waiting'),waitForEntries(b,[queuedB.id],'waiting')]);
  assert.equal(localA.subjectName,'红虫');
  assert.equal(localB.subjectName,'小红虫');
  assert.notEqual(localA.subjectId,localB.subjectId);
  assert.equal(classifications,2);
  assert.deepEqual(await physicalOriginals(share),[]);
  await Promise.all([fs.unlink(fileA),fs.unlink(fileB)]);
  const caption='手工命名 · 水池边的红虫';
  if(reconnect==='先后重连'){
    await b.service.renameImage({...locator(localB),name:caption});
    a.connect(true);
    await waitForSyncedCatalog(a,1);
    b.connect(true);
    await waitForSyncedCatalog(b,1);
  }else{
    a.connect(true);
    b.connect(true);
    await Promise.all([waitForSyncedCatalog(a,1),waitForSyncedCatalog(b,1)]);
  }
  const [catalogA,catalogB]=await Promise.all([a.service.catalog(true),b.service.catalog(true)]);
  const originals=await physicalOriginals(share);
  assert.equal(originals.length,1,`共享目录应只落一份原图：${originals.join(', ')}`);
  const [[entryA],[entryB]]=[catalogA.entries,catalogB.entries];
  assert.deepEqual(locator(entryA),locator(entryB));
  assert.equal(entryA.subjectName,entryB.subjectName);
  if(reconnect==='先后重连'){
    assert.equal(entryA.subjectName,'红虫');
    await waitForImageName(b,a,entryA.id,caption);
    assert.equal((await b.service.catalog(true)).entries[0].displayName,caption);
  }
  for(const [client,entry] of [[a,entryA],[b,entryB]] as const){
    assert.deepEqual(await fs.readFile(await client.service.source(locator(entry))),original);
  }
  assert.deepEqual(await fs.readFile(path.join(share.root,originals[0])),original);
  assert.equal(classifications,2,'重连只需核对已归档内容');
});

test('切换 NAS 并重启后分别恢复相同图片版本的离线队列，删除也按 NAS 隔离',{timeout:20000},async t=>{
  const env=await fixture(t,async()=>({text:JSON.stringify({category:'场景',contextLabel:'雨夜'})}));
  const [shareA,shareB]=await Promise.all([env.share('nas-a'),env.share('nas-b')]);
  let client=env.client('switching-client',shareA);
  const original=await card('场景','修鞋铺','雨夜',7),extra=await card('场景','水池','雨夜',8);
  const firstFile=path.join(env.directory,'shop.png'),extraFile=path.join(env.directory,'pool.png');
  await Promise.all([fs.writeFile(firstFile,original),fs.writeFile(extraFile,extra)]);
  const makeAsset=(id:string,name:string,imagePath:string):ProductionAsset=>({id,name,kind:'scene',description:'',prompt:'',adoptedRevisionId:'v1',
    revisions:[{id:'v1',number:1,imagePath,changeRequest:'雨夜',prompt:'',createdAt:'2026-01-01T00:00:00Z'}]});
  const project=client.store.get<ProductionProject>('project',projectId)!;
  client.store.put('project',projectId,{...project,assets:[makeAsset('shop','修鞋铺',firstFile),makeAsset('pool','水池',extraFile)]});
  const sharedVersion={projectId,assetId:'shop',revisionId:'v1'},onlyA={...sharedVersion,assetId:'pool'};
  await client.service.catalog(true);
  client.connect(false);
  const queuedA=await client.service.enqueue(sharedVersion);
  await waitForEntries(client,[queuedA.id],'waiting');
  const extraA=await client.service.enqueue(onlyA);
  await waitForEntries(client,[queuedA.id,extraA.id],'waiting');
  const attention=(await listTaskCenter({filter:'attention'},client.runtime)).items;
  const taskA=attention.find(row=>row.kind==='library'&&row.source.assetId==='shop');
  assert.ok(taskA);

  client.selectShare(shareB,true);
  const freshB=await client.service.catalog(true);
  assert.deepEqual(freshB.entries,[]);
  assert.equal(await client.service.status(sharedVersion),'available');
  client.connect(false);
  const queuedB=await client.service.enqueue(sharedVersion);
  await waitForEntries(client,[queuedB.id],'waiting');
  const staleRetry={...sharedVersion,taskId:taskA.key.slice('library:'.length)};
  await assert.rejects(async()=>client.service.enqueue(staleRetry,{nasId:shareB.id}),/请切回原团队资料库重试/);
  await Promise.all([fs.unlink(firstFile),fs.unlink(extraFile)]);
  await client.close();

  client=env.client('switching-client',shareB);
  client.connect(false);
  const offlineB=await client.service.catalog();
  assert.equal(offlineB.sync.pending,1);
  assert.deepEqual(offlineB.entries.map(row=>row.assetId),['shop']);
  assert.equal(await client.service.status(sharedVersion),'waiting');
  client.connect(true);
  const b=await waitForSyncedCatalog(client,1);
  assert.equal(b.entries[0].assetId,'shop');
  assert.deepEqual(await fs.readFile(await client.service.source(locator(b.entries[0]))),original);
  assert.deepEqual(await physicalOriginals(shareA),[]);
  assert.equal((await physicalOriginals(shareB)).length,1);

  client.selectShare(shareA,false);
  const offlineA=await client.service.catalog();
  assert.equal(offlineA.sync.pending,2);
  assert.deepEqual(offlineA.entries.map(row=>row.assetId).sort(),['pool','shop']);
  assert.equal(await client.service.status(sharedVersion),'waiting');
  client.connect(true);
  const a=await waitForSyncedCatalog(client,2);
  assert.deepEqual(a.entries.map(row=>row.assetId).sort(),['pool','shop']);
  assert.equal(a.entries.find(row=>row.assetId==='shop')?.id,b.entries[0].id);
  for(const row of a.entries)assert.deepEqual(await fs.readFile(await client.service.source(locator(row))),row.assetId==='shop'?original:extra);
  assert.equal((await physicalOriginals(shareA)).length,2);
  assert.equal((await physicalOriginals(shareB)).length,1);

  async function completedShopKeys(){
    const page=await listTaskCenter({filter:'done'},client.runtime);
    return page.items.filter(row=>row.kind==='library'&&row.source.assetId==='shop').map(row=>row.key);
  }
  const keys=await completedShopKeys();
  assert.equal(keys.length,2);
  assert.notEqual(keys[0],keys[1]);
  await handleTaskHistory('taskHistory.archive',{keys:[keys[0]]},client.runtime);
  assert.deepEqual(await completedShopKeys(),[keys[1]]);
  await handleTaskHistory('taskHistory.restore',{keys:[keys[0]]},client.runtime);
  assert.deepEqual(await completedShopKeys(),keys);

  client.selectShare(shareB,true);
  await waitForSyncedCatalog(client,1);
  assert.equal(await client.service.remove(locator(b.entries[0])),true);
  assert.equal((await client.service.catalog(true)).entries.length,0);
  assert.deepEqual(await physicalOriginals(shareB),[]);
  client.selectShare(shareA,true);
  const restoredA=await waitForSyncedCatalog(client,2);
  const sharedA=restoredA.entries.find(row=>row.assetId==='shop');
  assert.ok(sharedA);
  assert.deepEqual(await fs.readFile(await client.service.source(locator(sharedA))),original);
  assert.equal((await physicalOriginals(shareA)).length,2);
});


test('旧版未上传的归档保留离线原图，切回原 NAS 后继续上传',{timeout:12000},async t=>{
  const env=await fixture(t,async()=>{throw Error('已完成分类的旧任务不应重复分类');});
  const [a,b]=await Promise.all([env.share('legacy-nas'),env.share('other-nas')]);
  const name='legacy-client';
  let client=env.client(name,b);
  await client.service.catalog(true);
  const original=await card('角色','红虫','水池边',11),contentHash=digest(original);
  const id=createHash('sha256').update(JSON.stringify(['direct-image',a.id,projectId,'',contentHash])).digest('hex');
  const folder=path.join(env.directory,name,'production','library-assets',id);
  await fs.mkdir(folder,{recursive:true});
  await Promise.all([fs.writeFile(path.join(folder,'original.png'),original),sharp(original).jpeg().toFile(path.join(folder,'thumbnail.jpg'))]);
  const entry:LibraryAssetEntry={id,projectId,episodeId:projectId,assetId:id,revisionId:id,version:1,projectName:'测试影片',name:'旧版图片',
    origin:'import',category:'角色',subjectId:'red',subjectName:'红虫',contextLabel:'水池边',source:'original.png',hint:'角色',status:'waiting',
    nasId:a.id,digest:contentHash,updatedAt:'2026-01-01T00:00:00Z',retryAt:Date.now()+60_000};
  // The previous build stores archives by their public ID and keeps the media in that same directory.
  client.store.put('library-asset',id,entry);
  assert.deepEqual((await client.service.catalog(true)).entries,[]);
  await assert.rejects(()=>client.service.retryImport(id,id),/找不到图片库任务|请切回原团队资料库重试/);
  await client.close();

  client=env.client(name,a);
  client.connect(false);
  const offline=await client.service.catalog();
  assert.equal(offline.sync.pending,1);
  assert.deepEqual(await fs.readFile(await client.service.source(locator(offline.entries[0]))),original);
  client.connect(true);
  const [synced]=(await waitForSyncedCatalog(client,1)).entries;
  assert.equal(synced.id,id);
  const [archive]=await physicalOriginals(a);
  assert.ok(archive);
  assert.deepEqual(await fs.readFile(path.join(a.root,archive)),original);
  assert.deepEqual(await physicalOriginals(b),[]);
});
