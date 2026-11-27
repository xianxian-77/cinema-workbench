import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

const source=`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {LibraryAssetShelf} from './src/renderer/pages/library/LibraryAssetShelf';
  import {bindProject} from './studio-3d/src/production-link';
  import {scriptWindow} from './studio-3d/src/script-window';
  import './src/renderer/styles/library.css';
  const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBUwAAAAASUVORK5CYII=';
  const project={id:'studio-project',title:'资料测试项目',script:'她看见了海。',shots:[],assets:[],frame:{creativeReferences:[],programs:[]}};
  const entry={id:'archive-one',assetId:'bug',projectId:project.id,episodeId:project.id,projectName:project.title,
    revisionId:'rev-one',version:1,name:'红虫',subjectName:'红虫',subjectId:'bug',contextLabel:'海边',category:'角色',status:'completed',updatedAt:''};
  const catalog={projects:[{id:project.id,name:project.title},{id:'second',name:'远程项目'}],
    entries:[entry,{...entry,id:'archive-remote',projectId:'second',projectName:'远程项目',assetId:'team-bug',subjectId:'team-bug',contextLabel:'沙漠里'}],folders:[
      {id:'bug',projectId:project.id,projectName:project.title,category:'角色',name:'红虫',updatedAt:''},
      {id:'team-bug',projectId:'second',projectName:'远程项目',category:'角色',name:' 红虫 ',updatedAt:''},
      {id:'scene-bug',projectId:'second',projectName:'远程项目',category:'场景',name:'红虫',updatedAt:''},
    ],
    sync:{status:'offline',pending:0}};
  const calls=[],listeners=new Set();
  function emit(){listeners.forEach(listener=>listener({type:'production'}));}
  window.libraryFixture={calls,openScript:async()=>{await bindProject(project.id);return scriptWindow(()=>{},()=>{}).open(()=>true,10,10);}};
  window.inkConfirm=async()=>true;
  window.studio.call=async(method,data)=>{
    if(method==='library.assetImportFiles'){calls.push({action:method});return ['/users/海岸.png','/users/损坏.png'];}
    if(method==='library.assetPreview')return image;
    if(method==='library.assetDownload')return '/users/保存.png';
    if(method==='production.asset'){calls.push({action:method,payload:data});return image;}
    const {action,payload}=data;calls.push({action,payload});
    if(action==='workbench.project')return {selectedProject:structuredClone(project)};
    if(action==='storage.assetCatalog')return structuredClone({...catalog,...(payload.projectId==='episode-fixture'?{preferredProjectId:project.id}:{})});
    if(action==='storage.assetThumbnail')return image;
    if(action==='storage.assetSource')return '/test-nas/红虫.png';
    if(action==='storage.assetRename'){
      const row=catalog.entries.find(item=>item.id===payload.id&&item.projectId===payload.groupId&&item.category===payload.category&&item.subjectId===payload.subjectId);
      if(!row)throw Error('找不到要重命名的图片');
      row.displayName=payload.name;emit();return row;
    }
    if(action==='frame.references.upload'){
      project.frame.creativeReferences.push({id:'project-copy',type:payload.type,name:payload.name,note:'',scope:'project',imagePath:'/isolated/frame/references/project-copy.png'});
      return structuredClone(project);
    }
    if(action==='storage.assetFolderCreate'){
      const folder={...payload,id:'new-folder',projectName:catalog.projects.find(row=>row.id===payload.projectId).name,updatedAt:''};
      catalog.folders.push(folder);return folder;
    }
    if(action==='storage.assetFolderRename'){
      const folder=catalog.folders.find(item=>item.id===payload.id);folder.name=payload.name;return folder;
    }
    if(action==='storage.assetImport'){
      const accepted=payload.paths.filter(path=>!path.includes('损坏')).map(path=>({
        ...entry,id:path,origin:'import',name:path.split('/').at(-1).split('.')[0],subjectId:payload.folderId||'bug',
        projectId:payload.projectId,projectName:catalog.projects.find(row=>row.id===payload.projectId).name,
        status:'waiting',contextLabel:'',
      }));
      const failed={...entry,id:'invalid',name:'损坏.png',status:'failed',origin:'import',category:undefined,error:'图片损坏'};
      catalog.entries.push(...accepted);
      if(payload.paths.includes('/users/损坏.png')){
        catalog.entries.push({...failed,id:'persisted',name:'另一张图片',error:'分类服务暂不可用'});
      }
      catalog.sync.pending=accepted.length;
      emit();
      return payload.paths.includes('/users/损坏.png')?[...accepted,failed]:accepted;
    }
    if(action==='storage.assetImportRetry'){
      const row=catalog.entries.find(item=>item.id===payload.id);row.status='queued';row.error=undefined;
      emit();return row;
    }
    if(action==='storage.assetDelete'){
      catalog.entries=catalog.entries.filter(entry=>entry.id!==payload.id);
      emit();return true;
    }
    throw Error(action);
  };
  window.studio.onEvent=listener=>{listeners.add(listener);return ()=>listeners.delete(listener);};
  window.studio.pathForFile=file=>'/drops/'+file.name;
  const root=createRoot(document.getElementById('root'));
  root.render(<LibraryAssetShelf onConnect={()=>{}}/>);
  window.libraryFixture.useEpisode=()=>root.render(<LibraryAssetShelf preferredProjectId="episode-fixture" onConnect={()=>{}}/>);
`;

test('图片资料库跨项目归类、原位改名、选择上传归属和调取项目参考图',{timeout:30000},async t=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath();
  const output=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,outdir:'work/team-image-library-browser',format:'iife'});
  const browser=await chromium.launch({executablePath});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:980,height:700},reducedMotion:'reduce'});page.setDefaultTimeout(6500);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  t.after(()=>assert.deepEqual(errors,[]));
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><div id="root"></div></html>'}));
  await page.goto('http://studio-library.test');
  await page.evaluate(()=>{Object.defineProperty(window,'studio',{value:{call(){}}});});
  for(const file of output.outputFiles)await (file.path.endsWith('.css')?page.addStyleTag({content:file.text}):page.addScriptTag({content:file.text}));
  for(const name of ['studio.css','workstation-ui.css','control-feedback.css','manuscript.css','script-reference-window.css'])await page.addStyleTag({path:path.resolve('studio-3d',name)});

  const categories=page.getByRole('navigation',{name:'资产分类'});
  assert.deepEqual(await categories.getByRole('button').allTextContents(),['角色','场景','道具','氛围图']);
  assert.equal(await page.getByRole('navigation',{name:'项目目录'}).count(),0);
  const sharedFolder=page.getByRole('button',{name:'红虫 2 张',exact:true});
  await sharedFolder.waitFor();
  assert.equal(await page.locator('.library-folder').count(),1);
  await categories.getByRole('button',{name:'场景',exact:true}).click();
  await page.getByRole('button',{name:'红虫 0 张',exact:true}).waitFor();
  await categories.getByRole('button',{name:'角色',exact:true}).click();
  await sharedFolder.click();
  assert.equal(await page.locator('.library-browser').getByText('远程项目',{exact:true}).count(),0);
  const rename=page.getByRole('button',{name:'重命名图片 · 沙漠里的红虫',exact:true});
  await rename.dblclick();
  const imageName=page.getByRole('textbox',{name:'图片名称',exact:true});
  await imageName.fill('取消这次改名');
  await imageName.press('Escape');
  await rename.waitFor();
  await rename.dblclick();
  await imageName.fill('红虫1');
  await imageName.press('Enter');
  await page.getByRole('button',{name:'查看原图 · 红虫1',exact:true}).waitFor();
  assert.equal(await page.getByRole('dialog',{name:'素材大图预览'}).count(),0);
  await page.evaluate(()=>{
    const transfer=new DataTransfer();
    transfer.items.add(new File(['bytes'],'混合项目.png',{type:'image/png'}));
    document.querySelector('.library-asset-shelf')!.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
  });
  await page.getByRole('combobox',{name:'归属项目'}).selectOption('second');
  await page.locator('#image-library-action').getByRole('button',{name:'上传图片'}).click();
  await page.getByRole('button',{name:'查看原图 · 混合项目'}).waitFor();
  await page.getByRole('button',{name:'返回分类'}).click();
  assert.equal(await page.getByRole('combobox',{name:'归属项目'}).count(),0);
  await page.getByRole('button',{name:'新建文件夹',exact:true}).click();
  await page.getByRole('combobox',{name:'归属项目'}).selectOption('second');
  await page.getByRole('textbox',{name:'文件夹名称'}).fill('虫类设定');
  await page.getByRole('button',{name:'创建',exact:true}).click();
  await page.getByText('文件夹为空',{exact:true}).waitFor();
  await page.getByRole('button',{name:'重命名文件夹'}).click();
  await page.getByRole('textbox',{name:'文件夹名称'}).fill('海边虫类');
  await page.getByRole('button',{name:'保存名称'}).click();
  await page.getByText('海边虫类',{exact:true}).waitFor();
  assert.equal(await page.locator('.library-folder-crumb').getByText('远程项目',{exact:true}).count(),0);
  await page.getByRole('button',{name:'上传图片',exact:true}).click();
  await page.getByText('已加入 1 张图片',{exact:true}).waitFor();
  await page.getByText('损坏.png · 图片损坏',{exact:true}).waitFor();
  const preview=page.getByRole('button',{name:'查看原图 · 海岸',exact:true});
  await preview.waitFor();
  await page.getByLabel('同步详情').click();
  await page.getByRole('button',{name:'重试',exact:true}).click();
  await page.getByLabel('同步详情').click();
  await page.evaluate(()=>{
    const transfer=new DataTransfer();
    transfer.items.add(new File(['bytes'],'拖入.png',{type:'image/png'}));
    document.querySelector('.library-asset-shelf')!.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
  });
  await page.getByRole('button',{name:'查看原图 · 拖入',exact:true}).waitFor();
  await preview.click();
  const viewer=page.getByRole('dialog',{name:'素材大图预览'});
  await viewer.getByRole('button',{name:'下载图片'}).click();
  await viewer.getByText('已保存',{exact:true}).waitFor();
  await viewer.getByRole('button',{name:'关闭预览'}).click();
  const search=page.getByRole('searchbox',{name:'搜索文件夹和图片'});
  await search.fill('不存在的文件名');
  await page.getByText('没有匹配的图片或文件夹').waitFor();
  await search.clear();
  await preview.hover();
  await page.getByRole('button',{name:'删除 · 海岸',exact:true}).click();
  await preview.waitFor({state:'detached'});

  await page.getByRole('button',{name:'返回分类'}).click();
  await page.evaluate(()=>{(window as any).libraryFixture.useEpisode();});
  await page.waitForFunction(()=>(window as any).libraryFixture.calls.some((row:any)=>row.action==='storage.assetCatalog'&&row.payload.projectId==='episode-fixture'));
  await page.evaluate(()=>{
    const transfer=new DataTransfer();
    transfer.items.add(new File(['bytes'],'当前项目.png',{type:'image/png'}));
    document.querySelector('.library-asset-shelf')!.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
  });
  await page.getByText('已加入 1 张图片',{exact:true}).waitFor();
  assert.equal(await page.getByRole('combobox',{name:'归属项目'}).count(),0);

  await page.evaluate(async()=>await (window as any).libraryFixture.openScript());
  const script=page.locator('.script-window[open]');
  await script.getByRole('navigation',{name:'剧本工作区'}).getByRole('button',{name:'参考图',exact:true}).click();
  await script.getByRole('button',{name:'从资料库调取',exact:true}).click();
  const chooser=page.getByRole('dialog',{name:'从资料库调取',exact:true});
  assert.equal(await chooser.getByRole('navigation',{name:'项目目录'}).count(),0);
  await chooser.getByRole('button',{name:'红虫 · 4 张',exact:true}).click();
  await chooser.getByRole('searchbox',{name:'搜索文件夹和图片'}).fill('红虫1');
  await chooser.getByRole('button',{name:'红虫1',exact:true}).click();
  await script.getByRole('button',{name:'查看 红虫1',exact:true}).waitFor();
  const results=await page.evaluate(()=>(window as any).libraryFixture.calls as {action:string;payload?:unknown}[]);
  assert.deepEqual(results.filter(call=>call.action==='storage.assetImport').map(call=>call.payload),[
    {projectId:'second',paths:['/drops/混合项目.png'],folderId:'team-bug'},
    {projectId:'second',paths:['/users/海岸.png','/users/损坏.png'],folderId:'new-folder'},
    {projectId:'second',paths:['/drops/拖入.png'],folderId:'new-folder'},
    {projectId:'studio-project',paths:['/drops/当前项目.png']},
  ]);
  assert.deepEqual(results.find(call=>call.action==='storage.assetImportRetry')?.payload,{id:'persisted'});
  assert.deepEqual(results.filter(call=>call.action==='storage.assetRename').map(call=>call.payload),[
    {id:'archive-remote',groupId:'second',category:'角色',subjectId:'team-bug',name:'红虫1'},
  ]);
  assert.deepEqual(results.find(call=>call.action==='storage.assetSource')?.payload,{
    id:'archive-remote',groupId:'second',category:'角色',subjectId:'team-bug',
  });
  assert.deepEqual(results.find(call=>call.action==='frame.references.upload')?.payload,{
    projectId:'studio-project',path:'/test-nas/红虫.png',scope:'project',type:'character',name:'红虫1',
  });
  assert.deepEqual(results.find(call=>call.action==='production.asset')?.payload,{
    projectId:'studio-project',path:'/isolated/frame/references/project-copy.png',
  });

  const library=script.getByRole('region',{name:'参考图库',exact:true});
  const inspector=script.getByRole('region',{name:'参考图信息',exact:true});
  const files=Array.from({length:6},(_,i)=>({
    name:'剧照'+(i+1)+'.svg',mimeType:'image/svg+xml',
    buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="20"><rect width="32" height="20" fill="red"/></svg>'),
  }));
  const chosen=page.waitForEvent('filechooser');
  await library.getByRole('button',{name:'上传参考图'}).click();
  await (await chosen).setFiles(files);
  await library.getByRole('button',{name:'查看 剧照6'}).waitFor();
  await library.getByRole('button',{name:'上一页参考图'}).click();
  await library.getByRole('button',{name:'查看 剧照1'}).click();
  await inspector.getByRole('textbox',{name:'名称',exact:true}).fill('暴雨前挡');
  await inspector.getByRole('radio',{name:'场景',exact:true}).check();
  await inspector.getByRole('textbox',{name:'图片用途'}).fill('车内看向前方的角度');
  await library.getByRole('button',{name:'查看 红虫1'}).click();
  await library.getByRole('button',{name:'查看 暴雨前挡'}).click();
  assert.equal(await inspector.getByRole('radio',{name:'场景',exact:true}).isChecked(),true);
  assert.equal(await inspector.getByRole('textbox',{name:'图片用途'}).inputValue(),'车内看向前方的角度');
  assert.equal(await inspector.getByRole('img',{name:'暴雨前挡'}).evaluate(async(img:HTMLImageElement)=>{await img.decode();return img.naturalWidth}),32);
  for(const width of [1280,390]){
    await page.setViewportSize({width,height:720});
    const a=await library.boundingBox(),b=await inspector.boundingBox();
    assert.ok(a&&b&&(width>720?b.x>=a.x+a.width:b.y>=a.y+a.height));
    assert.equal(await script.locator('.script-content').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  }
  await library.evaluate(async el=>{
    const canvas=document.createElement('canvas');
    canvas.width=24;canvas.height=20;
    const blob=await new Promise<Blob>(resolve=>canvas.toBlob(b=>resolve(b!),'image/png'));
    const transfer=new DataTransfer();transfer.items.add(new File([blob],'雨夜拖入.png',{type:'image/png'}));
    el.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:transfer}));
    if(!el.hasAttribute('data-file-drop'))throw Error('拖入区域未响应');
    el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
  });
  const dropped=library.getByRole('button',{name:'查看 雨夜拖入',exact:true});
  await dropped.waitFor();
  assert.equal(await inspector.getByRole('textbox',{name:'名称',exact:true}).inputValue(),'雨夜拖入');
  await dropped.hover();
  await library.getByRole('button',{name:'删除参考图 雨夜拖入',exact:true}).click();
  await dropped.waitFor({state:'detached'});
  assert.equal(await inspector.getByRole('textbox',{name:'名称',exact:true}).inputValue(),'剧照6');
});
