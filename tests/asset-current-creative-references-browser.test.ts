import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

test('打开资产后剧本参考图变化沿用现有编写入口提交当前选择，保留人工图片和方案',async t=>{
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React,{useState}from'react';import{createRoot}from'react-dom/client';import{Context}from'./src/renderer/production/shared';import{FrameAssets}from'./src/renderer/production/frame/FrameAssets';
    const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBU0AAAAASUVORK5CYII=';
    const reference=id=>({id,type:'character',name:id,note:'角色身份',scope:'project',imagePath:id+'.png',contentHash:id});
    let latest={id:'project',title:'作品',script:'修改中的剧本',shots:[],assets:[{id:'actor',name:'主角',kind:'character',description:'原角色',prompt:'人工保存提示词',adoptedRevisionId:'manual',revisions:[{id:'manual',number:1,imagePath:'manual.png',prompt:'人工成图',createdAt:''}]}],frame:{creativeReferences:[reference('原角色卡')],assetReferences:{},programs:[{id:'satisfied-plan',revision:1,segments:[{id:'segment',prompt:'已满意的视频提示词'}]}]}};
    window.__currentReferences={calls:[],project:()=>latest};window.studio={call:async(method,input)=>{if(method==='production.asset')return image;if(input?.action==='frame.library.read')return {subjects:[],requirements:[],total:0};throw Error(method+' '+input?.action)}};
    function App(){const[project,setProject]=useState(latest);window.__currentReferences.change=()=>{latest=structuredClone(latest);latest.frame.creativeReferences=[reference('新版角色卡'),reference('新增表演图')];setProject(latest)};
      const act=async(action,payload)=>{window.__currentReferences.calls.push({action,payload});latest=structuredClone(latest);if(action==='frame.asset.updateReferences')latest.frame.assetReferences.actor={assetIds:payload.referenceAssetIds,creativeReferenceIds:payload.creativeReferenceIds,excludedProjectCreativeReferenceIds:latest.frame.creativeReferences.filter(item=>!payload.creativeReferenceIds.includes(item.id)).map(item=>item.id),notes:payload.notes};else if(action==='assets.update')Object.assign(latest.assets[0],payload.patch);else if(action==='frame.asset.plan')latest.assets[0].prompt='使用当前参考图的新提示词';else throw Error(action);setProject(latest);return structuredClone(latest)};
      return<Context.Provider value={{project,act,busy:'',tasks:[],batches:[],dirty(){},hasUnsaved:()=>false,hasUnsavedScope:()=>false,goToStage(){}}}><FrameAssets ready/></Context.Provider>}
    createRoot(document.getElementById('root')).render(<App/>);
  `},bundle:true,write:false,format:'iife',jsx:'automatic',loader:{'.css':'empty'},logLevel:'silent'});
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(process.cwd(),'resources/openfilm/browsers'))||chromium.executablePath()});t.after(()=>browser.close());
  const page=await browser.newPage();page.setDefaultTimeout(5000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>route.abort());await page.setContent('<div id="root"></div>');await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByRole('button',{name:'编辑主角',exact:true}).click();const editor=page.getByRole('dialog',{name:'主角',exact:true});
  await editor.getByRole('button',{name:'全新生成',exact:true}).click();await editor.getByRole('button',{name:'移除参考图 原角色卡',exact:true}).waitFor();
  await page.evaluate(()=>(window as any).__currentReferences.change());
  await editor.getByRole('button',{name:'移除参考图 新版角色卡',exact:true}).waitFor();await editor.getByRole('button',{name:'移除参考图 新增表演图',exact:true}).waitFor();
  assert.equal(await editor.getByRole('button',{name:'移除参考图 原角色卡',exact:true}).count(),0);
  await editor.getByRole('button',{name:'直接编辑提示词',exact:true}).click();await editor.getByRole('textbox',{name:'提示词',exact:true}).fill('人工保留的提示词草稿');
  assert.equal(await editor.getByRole('button',{name:'移除参考图 新版角色卡',exact:true}).count(),1,'确认生图步骤也显示实际参考选择');
  await editor.getByRole('button',{name:'移除参考图 新增表演图',exact:true}).click();
  await editor.getByRole('button',{name:'编写提示词',exact:true}).click();await page.waitForFunction(()=>document.querySelector<HTMLTextAreaElement>('#asset-prompt-input')?.value==='使用当前参考图的新提示词');
  const result=await page.evaluate(()=>({calls:(window as any).__currentReferences.calls,project:(window as any).__currentReferences.project()}));
  const saved=result.calls.find((item:any)=>item.action==='frame.asset.updateReferences');assert.deepEqual(saved.payload.creativeReferenceIds,['新版角色卡']);
  assert.equal(result.calls.filter((item:any)=>item.action==='frame.asset.plan').length,1);assert.equal(result.calls.some((item:any)=>item.action==='assets.generate'),false);
  assert.equal(result.project.assets[0].adoptedRevisionId,'manual');assert.equal(result.project.assets[0].revisions[0].imagePath,'manual.png');assert.equal(result.project.frame.programs[0].segments[0].prompt,'已满意的视频提示词');assert.equal(await editor.getByRole('button',{name:/继续|同步/}).count(),0);assert.deepEqual(errors,[]);
});

test('剧本参考图入口仅显示项目上传图，移除文字明确且保留资产专用参考',async t=>{
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React,{useState}from'react';import{createRoot}from'react-dom/client';import{Context}from'./src/renderer/production/shared';import{FrameInputReferences}from'./src/renderer/production/frame/FrameInputReferences';
    const refs=[{id:'screenplay',name:'剧本角色卡',scope:'project'},{id:'private',name:'资产专用表演图',scope:'asset',ownerAssetId:'actor'}].map(item=>({...item,type:'character',note:'',imagePath:item.id+'.png'}));
    let latest={id:'project',assets:[{id:'actor',name:'主角',kind:'character',adoptedRevisionId:'manual',revisions:[{id:'manual',imagePath:'manual.png'}]}],frame:{creativeReferences:refs,assetReferences:{actor:{creativeReferenceIds:['private']}},programs:[{id:'satisfied-plan'}]}};
    window.__referenceDesk={calls:[],project:()=>latest};window.studio={call:async()=> 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBU0AAAAASUVORK5CYII='};
    function App(){const[project,setProject]=useState(latest);const act=async(action,payload)=>{window.__referenceDesk.calls.push({action,payload});latest=structuredClone(latest);latest.frame.creativeReferences=latest.frame.creativeReferences.filter(item=>item.id!==payload.id);setProject(latest);return latest};return<Context.Provider value={{project,act,busy:'',dirty(){},hasUnsavedScope:()=>false}}><FrameInputReferences/></Context.Provider>};createRoot(document.getElementById('root')).render(<App/>);
  `},bundle:true,write:false,format:'iife',jsx:'automatic',loader:{'.css':'empty'},logLevel:'silent'});
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(process.cwd(),'resources/openfilm/browsers'))||chromium.executablePath()});t.after(()=>browser.close());
  const page=await browser.newPage();page.setDefaultTimeout(5000);await page.route('**/*',route=>route.abort());await page.setContent('<div id="root"></div>');await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByRole('heading',{name:'剧本参考图',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'资产专用表演图',exact:true}).count(),0);
  const remove=page.getByRole('button',{name:'移除剧本参考图',exact:true});assert.equal(await remove.getAttribute('title'),'移除剧本参考图，保留资产图片和已有方案');await remove.click();await page.getByRole('button',{name:'选择图片',exact:true}).waitFor();
  const result=await page.evaluate(()=>({calls:(window as any).__referenceDesk.calls,project:(window as any).__referenceDesk.project()}));assert.deepEqual(result.calls,[{action:'frame.references.remove',payload:{projectId:'project',id:'screenplay'}}]);assert.deepEqual(result.project.frame.creativeReferences.map((item:any)=>item.id),['private']);assert.equal(result.project.assets[0].adoptedRevisionId,'manual');assert.equal(result.project.frame.programs[0].id,'satisfied-plan');
});

test('无法自动归属的剧本参考图不阻断单张资产生成',async t=>{
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React,{useState}from'react';import{createRoot}from'react-dom/client';import{Context}from'./src/renderer/production/shared';import{FrameAssets}from'./src/renderer/production/frame/FrameAssets';
    let latest={id:'project',title:'作品',script:'红虫和灰壳米虫争抢米饭。',shots:[],assets:[{id:'red',name:'红虫',kind:'character',description:'',prompt:'',revisions:[]},{id:'gray',name:'灰壳米虫',kind:'character',description:'',prompt:'',revisions:[]}],frame:{creativeReferences:[{id:'ambiguous',name:'角色参考',type:'character',note:'参考画面构图与视觉关系',scope:'project',imagePath:'ambiguous.png'}],assetReferences:{},programs:[]}};
    window.__unboundReference={calls:[]};window.studio={call:async(method,input)=>{if(method==='production.asset')return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBU0AAAAASUVORK5CYII=';if(input?.action==='frame.library.read')return {subjects:[],requirements:[],total:0};throw Error(method+' '+input?.action)}};
    function App(){const[project,setProject]=useState(latest);const act=async(action,payload)=>{window.__unboundReference.calls.push({action,payload});setProject(latest);return latest};return<Context.Provider value={{project,act,busy:'',tasks:[],batches:[],dirty(){},hasUnsaved:()=>false,hasUnsavedScope:()=>false,goToStage(){}}}><FrameAssets ready/></Context.Provider>};createRoot(document.getElementById('root')).render(<App/>);
  `},bundle:true,write:false,format:'iife',jsx:'automatic',loader:{'.css':'empty'},logLevel:'silent'});
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(process.cwd(),'resources/openfilm/browsers'))||chromium.executablePath()});t.after(()=>browser.close());
  const page=await browser.newPage();page.setDefaultTimeout(5000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>route.abort());await page.setContent('<div id="root"></div>');await page.addScriptTag({content:bundle.outputFiles[0].text});
  const generate=page.getByRole('button',{name:'生成图片',exact:true}).first();
  await generate.click();
  const calls=await page.evaluate(()=>(window as any).__unboundReference.calls);
  assert.deepEqual(calls,[{action:'frame.asset.generate',payload:{projectId:'project',assetId:'red'}}]);
  assert.deepEqual(errors,[]);
});
