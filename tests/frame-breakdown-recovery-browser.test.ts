import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

test('普通拆解失败保留修改要求和已有候选，重开后按当前要求重新生成',async t=>{
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React,{useState}from'react';import{createRoot}from'react-dom/client';import{Context}from'./src/renderer/production/shared';import{FrameShots}from'./src/renderer/production/frame/FrameScript';
    const at='2026-11-17T00:00:00Z',settings={count:1,targetDurationSec:90,density:'balanced',pacing:{stage_weights:[15,20,25,25,15]}};
    const candidate={id:'accepted',title:'已保留拆解',sourceText:'第一场 厨房。主角停下。',scriptSignature:'source',createdAt:at,settings,output:{schema_version:'1.0',scenes:[],shots:[],characters:[],locations:[],props:[]}};
    let latest={id:'project',title:'作品',script:candidate.sourceText,shots:[],assets:[],frame:{version:1,breakdownCandidates:[candidate],programs:[],scriptSettings:settings}};
    window.__recovery={calls:[],fail:true,project:()=>latest};window.studio={call:async(channel,input)=>{if(input.action==='workbench.project')return{selectedProject:structuredClone(latest)};throw Error(input.action)}};
    function App(){const[project,setProject]=useState(latest),[key,setKey]=useState(0);window.__recovery.remount=()=>{setProject(structuredClone(latest));setKey(value=>value+1)};
      const act=async(action,payload)=>{window.__recovery.calls.push({action,payload});if(action!=='frame.script.breakdown')throw Error(action);
        latest=structuredClone(latest);if(!window.__recovery.fail)latest.frame.breakdownCandidates.push({...candidate,id:'repaired',title:'补齐后的方案'});setProject(latest);return window.__recovery.fail?undefined:structuredClone(latest)};
      return<Context.Provider value={{project,act,busy:'',tasks:[],dirty(){},hasUnsaved:()=>false,actionError:()=>window.__recovery.fail?'拆解服务暂时不可用':undefined,goToStage(){}}}><FrameShots key={key}/></Context.Provider>}
    createRoot(document.getElementById('root')).render(<App/>);
  `},bundle:true,write:false,format:'iife',jsx:'automatic',loader:{'.css':'empty'},logLevel:'silent'});
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(process.cwd(),'resources/openfilm/browsers'))||chromium.executablePath()});t.after(()=>browser.close());
  const page=await browser.newPage();page.setDefaultTimeout(5000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<html><body><div id="root"></div></body></html>'}));await page.goto('http://fixture.local/');await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByRole('button',{name:'重新生成镜头 · 1 案',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'重新拆解镜头'});await dialog.getByRole('textbox',{name:'拆解修改要求'}).fill('保留已有动作，只补齐对白。');await dialog.getByRole('button',{name:'开始拆解',exact:true}).click();
  await dialog.getByRole('alert').getByText('拆解服务暂时不可用',{exact:true}).waitFor();assert.equal(await dialog.getByRole('textbox',{name:'拆解修改要求'}).inputValue(),'保留已有动作，只补齐对白。');
  await dialog.getByRole('button',{name:'取消',exact:true}).click();await page.evaluate(()=>(window as any).__recovery.remount());
  await page.getByRole('button',{name:'重新生成镜头 · 1 案',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:/继续处理|重试|同步/}).count(),0);
  await page.getByRole('button',{name:'重新生成镜头 · 1 案',exact:true}).click();assert.equal(await dialog.getByRole('textbox',{name:'拆解修改要求'}).inputValue(),'保留已有动作，只补齐对白。');await dialog.getByRole('textbox',{name:'拆解修改要求'}).fill('改为新要求重新拆解');
  await page.evaluate(()=>{(window as any).__recovery.fail=false});await dialog.getByRole('button',{name:'开始拆解',exact:true}).click();await page.getByRole('button',{name:'重新生成镜头 · 1 案',exact:true}).waitFor();
  const state=await page.evaluate(()=>({calls:(window as any).__recovery.calls,project:(window as any).__recovery.project()}));assert.equal(state.calls.length,2);assert.equal(state.calls[1].payload.instructions,'改为新要求重新拆解');assert.deepEqual(state.project.frame.breakdownCandidates.map((item:any)=>item.id),['accepted','repaired']);assert.equal(await page.getByText('查看拆解问题',{exact:true}).count(),0);assert.deepEqual(errors,[]);
});
