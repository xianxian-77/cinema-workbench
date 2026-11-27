import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import path from 'node:path';

test('图片队列入口打开原任务浮窗，恢复只使用原任务 id，不另建任务',{timeout:30000},async t=>{
 const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
 import React,{useState}from'react';import{createRoot}from'react-dom/client';
 import{Context}from'./src/renderer/production/shared';import{TaskPanel}from'./src/renderer/production/panels/TaskPanel';
 window.__calls=[];window.studio={call:async()=>'',onEvent:()=>()=>{}};
 function App(){const[tasks,setTasks]=useState([{id:'original',projectId:'p',kind:'image',targetId:'a',status:'queued',submissionState:'not-submitted',queuePaused:true,prompt:'人物',inputRevisionIds:[],createdAt:'2026-11-07T00:00:00Z',updatedAt:'2026-11-07T00:00:00Z'}]);
 const value={tasks,batches:[],busy:'',project:{id:'p',assets:[{id:'a',name:'主角',revisions:[]}],shots:[]},settings:{image:{},video:{}},act:async(action,payload)=>{window.__calls.push({action,payload});setTasks(t=>t.map(task=>({...task,queuePaused:false})));return true;}};
 return <Context.Provider value={value}><button onClick={()=>window.dispatchEvent(new CustomEvent("production:open-task-queue"))}>查看队列</button><TaskPanel showSummary={false}/></Context.Provider>;}
 createRoot(document.getElementById('root')).render(<App/>);`},bundle:true,write:false,format:'iife',jsx:'automatic',loader:{'.css':'empty'},logLevel:'silent'});
 const browser=await chromium.launch({headless:true,executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(process.cwd(),'resources/openfilm/browsers'))||chromium.executablePath()});t.after(()=>browser.close());
 const page=await browser.newPage();page.setDefaultTimeout(5000);await page.route('**/*',r=>r.abort());await page.setContent('<div id="root"></div>');await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.getByRole('button',{name:'查看队列',exact:true}).click();const dialog=page.getByRole('dialog',{name:'任务队列'});await dialog.waitFor();
 await dialog.getByRole('button',{name:'恢复任务',exact:true}).click();await page.waitForFunction(()=>(window as any).__calls.length===1);
 assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[{action:'tasks.resume',payload:{id:'original'}}]);
 await dialog.getByRole('button',{name:'关闭任务队列',exact:true}).click();assert.equal(await dialog.count(),0);
});
