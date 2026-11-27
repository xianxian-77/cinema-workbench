import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {promises as fs} from 'node:fs';
import sharp from 'sharp';
import {Store} from '../src/main/core/store';
import {assetLibrary,type AssetLibraryPort} from '../src/main/production/handlers/storage';
import type {ProductionAsset} from '../src/shared/production-types';
import {librarySubjectFolders} from '../src/shared/library-assets';

test('上传固定所选版本，分类后台进行；断线重连及再次上传不会重复分类，另一台设备也能读团队缩略图',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'asset-library-test-'));
  const store=new Store(path.join(dir,'first')),remoteStore=new Store(path.join(dir,'second'));
  const project={id:'episode',parentProjectId:'parent',title:'第2集'};
  store.put('project','parent',{id:'parent',title:'修鞋铺'});store.put('project','episode',project);
  remoteStore.put('project','parent',{id:'parent',title:'修鞋铺'});remoteStore.put('project','episode',project);
  const original=path.join(dir,'v1.png'),nas=path.join(dir,'nas');await fs.mkdir(nas);
  await sharp({create:{width:30,height:20,channels:3,background:'#f80'}}).png().toFile(original);
  let selected='v1',calls=0,connected=false,finish!:()=>void;
  const deferred=new Promise<void>(done=>{finish=done});
  const runtime={store,root:path.join(dir,'production'),active:new Map(),isClosed:()=>false,closeStoreWhenIdle(){},timestamp:()=>new Date().toISOString(),
    getProject:(id:string)=>store.get('project',id),assetOf:()=>({id:'shop',name:'修鞋铺',kind:'scene',purpose:'atmosphere',adoptedRevisionId:selected,revisions:[{id:'v1',number:1,imagePath:original}]}),
    resolveAsset:async()=>({filename:original}),emit(){},runFrame:async(_dir:string,_prompt:string,_schema:unknown,opts:{images:string[]})=>{
      calls++;assert.deepEqual(await fs.readFile(opts.images[0]),await fs.readFile(original));await deferred;return {text:'{"category":"氛围图"}'};
    }} as unknown as AssetLibraryPort;
  const access=async()=>{if(!connected)throw Error('离线');return {root:nas,guard:async()=>{},nasId:'team'}};
  try{
    const service=assetLibrary(runtime,access);
    const input={projectId:'episode',assetId:'shop',revisionId:'v1'};
    const first=service.enqueue(input);selected='v2';assert.equal(first.status,'queued');assert.equal(first.projectId,'parent');
    assert.equal(service.enqueue(input).id,first.id);
    const processing=service.tick();finish();await processing;
    const [waiting]=await service.list();assert.equal(waiting.status,'waiting');assert.equal(waiting.category,'氛围图');
    connected=true;service.enqueue(input);await service.tick();
    const [done]=await service.list();assert.equal(done.status,'completed');assert.equal(calls,1);
    const folder=path.join(nas,'assets','parent','氛围图','shop',first.id);
    assert.deepEqual(await fs.readFile(path.join(folder,'original.png')),await fs.readFile(original));
    const other=assetLibrary({...runtime,store:remoteStore},access);assert.equal((await other.list())[0].revisionId,'v1');
    const locator={groupId:'parent',category:'氛围图',subjectId:'shop',id:first.id};
    assert.match(await other.thumbnail(locator),/^data:image\/jpeg;base64,/);
    assert.deepEqual(await fs.readFile(await other.source(locator)),await fs.readFile(original));
    assert.equal(await other.status(input),'completed');
    assert.equal(service.enqueue(input).status,'completed');
    connected=false;
    await assert.rejects(service.remove(locator),/离线/);
    assert.match(await service.thumbnail(locator),/^data:image\/jpeg;base64,/);
    assert.deepEqual(await fs.readFile(path.join(folder,'original.png')),await fs.readFile(original));
    connected=true;
    await assert.rejects(service.remove({...locator,subjectId:'another-subject'}),/找不到该资料库图片/);
    const originalBytes=await fs.readFile(original);
    assert.equal(await service.remove(locator),true);
    assert.equal((await service.list()).length,0);
    assert.equal((await other.list()).length,0);
    assert.equal(await service.status(input),'available');
    await assert.rejects(other.source(locator),/找不到该资料库图片/);
    assert.deepEqual(await fs.readFile(original),originalBytes);
  }finally{await new Promise(done=>setImmediate(done));store.close();remoteStore.close();await fs.rm(dir,{recursive:true,force:true})}
});

test('15 张图片经过后台分类、同场景命名、按主体分目录和另一台设备调取原图',async()=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'library-subject-test-'));
  const store=new Store(path.join(directory,'store')),remoteStore=new Store(path.join(directory,'remote-store'));
  const nas=path.join(directory,'nas');await fs.mkdir(nas);
  const samples=[
    ['red','红虫','character','沙漠里','角色'],
    ['red','红虫','character','在沙漠中的红虫 V3','场景'],
    ['red-look','雨衣','character','沙漠里面','角色'],
    ['red','红虫','character','水池旁','角色'],
    ['red','红虫','character','水池边','角色'],
    ['yellow','黄虫','character','白底','角色'],
    ['yellow','黄虫','character','白底的黄虫1','道具'],
    ['shop','修鞋铺','scene','雨夜','场景'],
    ['shop','修鞋铺','scene','雨夜','氛围图'],
    ['sink','洗碗池','scene','清晨','场景'],
    ['sink','洗碗池','scene','日落','场景'],
    ['bottle','漂流瓶','prop','礁岸边','道具'],
    ['bottle','漂流瓶','prop','礁岸旁','角色'],
    ['mist','晨雾','scene','晨雾中的海岸','氛围图'],
    ['mist','晨雾','scene','晨雾中的海岸','场景'],
  ] as const;
  const assets=new Map<string,ProductionAsset>();
  const project={id:'demo',title:'独立归档测试',brief:'角色和道具出现在两个环境中',assets:[] as ProductionAsset[]};
  const sourceByRevision=new Map<string,string>();
  let calls=0;
  try{
    for(const [index,[assetId,name,kind,context,reported]] of samples.entries()){
      const image=path.join(directory,'sample-'+index+'.png');
      await sharp({create:{width:64+index,height:48,channels:3,background:{r:20+index*12,g:110,b:180-index*6}}}).png().toFile(image);
      const revisionId='r'+index;sourceByRevision.set(revisionId,image);
      const asset=assets.get(assetId)||{id:assetId,name,kind,prompt:'',description:'',revisions:[],...(assetId==='red-look'?{parentAssetId:'red'}:{}),...(assetId==='mist'?{purpose:'atmosphere' as const}:{})};
      asset.revisions.push({id:revisionId,number:asset.revisions.length+1,imagePath:image,changeRequest:context,prompt:JSON.stringify({context,reported}),createdAt:new Date(index).toISOString()});
      assets.set(assetId,asset);
    }
    project.assets=[...assets.values()];store.put('project',project.id,project);remoteStore.put('project',project.id,project);
    const access=async()=>({root:nas,guard:async()=>{},nasId:'test'});
    const runtime={store,root:path.join(directory,'production'),active:new Map(),isClosed:()=>false,closeStoreWhenIdle(){},timestamp:()=>new Date(Date.now()+calls*1000).toISOString(),
      getProject:()=>project,assetOf:(_project:unknown,id:string)=>assets.get(id),resolveAsset:async(_project:unknown,filename:string)=>({filename}),
      emit(){},runFrame:async(_dir:string,prompt:string,schema:{required:string[]},opts:{images:string[]})=>{
        assert.ok(schema.required.includes('contextLabel'));
        const sample=samples[calls++];assert.match(prompt,/同主体已有短语/);
        if(calls===2)assert.match(prompt,/"同主体已有短语":\["沙漠里"\]/);
        assert.deepEqual(await fs.readFile(opts.images[0]),await fs.readFile(sourceByRevision.get('r'+(calls-1))!));
        return {text:JSON.stringify({contextLabel:sample[3],category:sample[4]})};
      }} as unknown as AssetLibraryPort;
    const service=assetLibrary(runtime,access);
    for(const [index,[assetId]] of samples.entries()){
      const request={projectId:'demo',assetId,revisionId:'r'+index};
      const entry=service.enqueue(request);
      await service.tick();
      assert.equal(await service.status(request),'completed',entry.revisionId);
    }
    assert.equal(calls,15);
    const other=assetLibrary({...runtime,store:remoteStore},access),rows=await other.list();
    assert.equal(rows.length,15);
    assert.deepEqual(rows.reduce<Record<string,number>>((counts,row)=>{counts[row.category!]=(counts[row.category!]||0)+1;return counts},{}),{'角色':7,'场景':4,'道具':2,'氛围图':2});
    const red=librarySubjectFolders(rows.filter(row=>row.category==='角色')).find(group=>group.id==='red')!;
    assert.deepEqual(red.images.map(image=>image.label),['沙漠里的红虫1','沙漠里的红虫2','沙漠里的红虫3','水池边的红虫1','水池边的红虫2']);
    for(const row of rows){
      assert.equal(await other.status({projectId:'demo',assetId:row.assetId,revisionId:row.revisionId}),'completed');
      const source=await other.source({id:row.id,groupId:row.projectId,category:row.category,subjectId:row.subjectId});
      assert.deepEqual(await fs.readFile(source),await fs.readFile(sourceByRevision.get(row.revisionId)!));
    }
    const subject=assets.get('red')!;
    subject.library={role:'subject',traits:{},mergedIntoId:'canonical-red'};
    project.assets.push({...subject,id:'canonical-red',library:{role:'subject',traits:{}},revisions:[]});
    const archivedVariant={projectId:'demo',assetId:'red-look',revisionId:'r2'};
    assert.equal(await other.status(archivedVariant),'completed','升级前的归档仍能以固定版本找到');
    other.enqueue(archivedVariant);
    await other.tick();
    assert.equal(await other.status(archivedVariant),'completed');
    assert.equal(calls,15,'已归档图片不重复请求模型');
  }finally{await new Promise(done=>setImmediate(done));store.close();remoteStore.close();await fs.rm(directory,{recursive:true,force:true})}
});
