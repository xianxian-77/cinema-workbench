import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {Library} from '../src/main/core/library';
import {createProductionService} from '../src/main/production/service';
import type {Settings} from '../src/shared/types';
import type {ProductionProject} from '../src/shared/production-types';
import type {LibraryAsset,LibraryFolder,LibraryImageCatalog} from '../src/shared/library-assets';
import type {FrameAssetLibraryView} from '../src/shared/frame-asset-library';

test('桌面命令允许另一端在未恢复本地工程的项目库中新建目录、改名和导入',async()=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shared-images-dispatch-')));
  const share=path.join(root,'share');
  await fs.mkdir(share);
  let settings:Settings={author:'',workspacePath:root,nasPath:'',nasId:'',movieSearchUrl:'',
    provider:{baseUrl:'',model:'',hasKey:false},keyStorage:'none'};
  const nas=new Library({settings:()=>settings,saveSettings:value=>{settings=value},secret:async()=>undefined});
  const secrets={get:async()=>undefined,set:async()=>{}};
  const open=(name:string)=>createProductionService({
    dataDir:path.join(root,name),ffmpeg:'',ffprobe:'',imageSecrets:secrets,wechatSecrets:secrets,emit(){},
    core:{settings:()=>settings,call:async()=>({settings}),runProduction:async()=>{throw Error('手动归档无需模型');}},
  });
  let first:Awaited<ReturnType<typeof open>>|undefined,second:typeof first;
  try{
    assert.equal((await nas.test(share)).passed,true);
    first=await open('first');second=await open('second');
    const firstClient=first,secondClient=second;
    const project=await first.dispatch({action:'projects.create',payload:{title:'独立项目库'}}) as ProductionProject;
    const episode=await first.dispatch({action:'episodes.create',payload:{projectId:project.id,title:'第二集'}}) as ProductionProject;
    const fromEpisode=await first.dispatch({action:'storage.assetCatalog',payload:{projectId:episode.id}}) as LibraryImageCatalog;
    assert.equal(fromEpisode.preferredProjectId,project.id);
    assert.deepEqual(fromEpisode.projects.map(item=>item.id),[project.id]);
    const base=await first.dispatch({action:'storage.assetFolderCreate',payload:{projectId:project.id,category:'角色',name:'共享目录'}}) as LibraryFolder;
    let known:LibraryImageCatalog|undefined;
    for(let attempt=0;attempt<100;attempt++){
      known=await secondClient.dispatch({action:'storage.assetCatalog',payload:{refresh:true}}) as LibraryImageCatalog;
      if(known.folders.some(folder=>folder.id===base.id))break;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.ok(known?.folders.some(folder=>folder.id===base.id));
    const remoteContext=await secondClient.dispatch({action:'storage.assetCatalog',payload:{projectId:project.id}}) as LibraryImageCatalog;
    assert.equal(remoteContext.preferredProjectId,project.id);
    const next=await secondClient.dispatch({action:'storage.assetFolderCreate',payload:{projectId:project.id,category:'道具',name:'另一个目录'}}) as LibraryFolder;
    assert.equal(next.projectId,project.id);
    const folder=await secondClient.dispatch({action:'storage.assetFolderRename',payload:{projectId:project.id,category:'道具',id:next.id,name:'手工置景'}}) as LibraryFolder;
    assert.equal(folder.name,'手工置景');
    const filename=path.join(root,'玻璃瓶.png');
    await sharp({create:{width:40,height:30,channels:3,background:'#159987'}}).png().toFile(filename);
    const [image]=await secondClient.dispatch({action:'storage.assetImport',payload:{projectId:project.id,paths:[filename],folderId:folder.id}}) as LibraryAsset[];
    assert.equal(image.subjectId,folder.id);
    assert.equal(image.category,'道具');
    assert.equal((await firstClient.dispatch({action:'storage.assetCatalog',payload:{}}) as LibraryImageCatalog).projects[0].id,project.id);
  }finally{
    first?.close();second?.close();
    await fs.rm(root,{force:true,recursive:true});
  }
});

test('资产工位在切换资料库后无需先打开目录，即可按新设置排队同一图片',async()=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shared-images-dispatch-switch-')));
  const firstShare=path.join(root,'first-share'),secondShare=path.join(root,'second-share');
  let settings:Settings={author:'',workspacePath:root,nasPath:'',nasId:'',movieSearchUrl:'',
    provider:{baseUrl:'',model:'',hasKey:false},keyStorage:'none'};
  const nas=new Library({settings:()=>settings,saveSettings:value=>{settings=value},secret:async()=>undefined});
  const secrets={get:async()=>undefined,set:async()=>{}};
  let client:Awaited<ReturnType<typeof createProductionService>>|undefined;
  try{
    await Promise.all([firstShare,secondShare].map(share=>fs.mkdir(share)));
    assert.equal((await nas.test(firstShare)).passed,true);
    const firstSettings=settings;
    client=await createProductionService({dataDir:path.join(root,'client'),ffmpeg:'',ffprobe:'',imageSecrets:secrets,wechatSecrets:secrets,emit(){},
      core:{settings:()=>settings,call:async()=>({settings}),runProduction:async()=>{throw Error('无需生成媒体');},
        runFrame:async()=>({text:'{"category":"角色","contextLabel":"夜景"}'})},
    });
    const dispatcher=client;
    const project=await dispatcher.dispatch({action:'projects.create',payload:{title:'测试影片',workflow:'frame-v1'}}) as ProductionProject;
    const shelf=await dispatcher.dispatch({action:'frame.library.read',payload:{projectId:project.id}}) as FrameAssetLibraryView;
    const created=await dispatcher.dispatch({action:'frame.library.saveSubject',payload:{projectId:project.id,expectedRevision:shelf.expectedRevision,
      kind:'character',name:'走夜路的人',description:'角色参考',prompt:'夜间角色',aliases:[]}}) as FrameAssetLibraryView;
    const subject=created.entries[0];
    const image=path.join(root,'portrait.png');
    await sharp({create:{width:40,height:30,channels:3,background:'#159987'}}).png().toFile(image);
    const uploaded=await dispatcher.dispatch({action:'assets.upload',payload:{projectId:project.id,assetId:subject.id,path:image}}) as ProductionProject;
    const payload={projectId:project.id,assetId:subject.id,revisionId:uploaded.assets[0].revisions[0].id};
    const catalog=async()=>dispatcher.dispatch({action:'storage.assetCatalog',payload:{refresh:true}}) as Promise<LibraryImageCatalog>;
    assert.equal((await catalog()).sync.status,'online');
    await fs.rename(firstShare,firstShare+'-offline');
    const a=await dispatcher.dispatch({action:'storage.assetUpload',payload}) as LibraryAsset;
    assert.equal((await nas.test(secondShare)).passed,true);
    const secondSettings=settings;
    assert.notEqual(firstSettings.nasId,secondSettings.nasId);
    await fs.rename(secondShare,secondShare+'-offline');
    // The upload action can be the first thing used after a settings change.
    const b=await dispatcher.dispatch({action:'storage.assetUpload',payload}) as LibraryAsset;
    assert.equal(a.id,b.id);
    assert.deepEqual((await catalog()).entries.map(entry=>entry.id),[b.id]);
    settings=firstSettings;
    assert.deepEqual((await catalog()).entries.map(entry=>entry.id),[a.id]);
    settings=secondSettings;
    assert.deepEqual((await catalog()).entries.map(entry=>entry.id),[b.id]);
  }finally{
    client?.close();
    await fs.rm(root,{recursive:true,force:true});
  }
});
