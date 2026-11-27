import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

const headings=['第1场 · 日光温室 · 日：争入纸盒','第 2 场 DAY咖啡店 DAY','第3场 · 月台 · 时间未指定','第4场 · 夜市入口 · 夜','第5场 · 微波炉门口与厨房台面 · 日'];
const labels=['第1场 · 日光温室 · 争入纸盒','第 2 场 DAY咖啡店','第3场 · 月台','第4场 · 夜市入口','第5场 · 微波炉门口与厨房台面'];
const narrative='他在纸条上写下“日”和“DAY”，日光照着台面。';
const source=headings.map(heading=>heading+'\n'+narrative).join('\n\n');

test('剧本与镜头仅精简场标题，编辑和原文引用保留完整时段',{timeout:60000},async t=>{
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React,{useState} from 'react';import{createRoot}from'react-dom/client';
    import{FrameScript}from'./src/renderer/production/frame/FrameScript';
    import{ShotDesk}from'./src/renderer/production/frame/ShotDesk';
    import{Context}from'./src/renderer/production/shared';
    import'./src/renderer/styles.css';import'./src/renderer/production.css';
    import'./src/renderer/production/frame/frame.css';import'./src/renderer/production/frame/screenplay-workspace.css';import'./src/renderer/production/frame/shots-desk.css';
    const source=${JSON.stringify(source)},headings=${JSON.stringify(headings)},narrative=${JSON.stringify(narrative)};
    const project={id:'scene-display-only',title:'场标题预览',brief:source,styleGoal:'',script:source,scriptRevisions:[],references:[],assets:[],shots:[{id:'shot',order:1,title:headings[4]+' · 1',scene:headings[4],timeOfDay:'日',scriptSegment:source,duration:3,prompt:narrative,assetIds:[],stale:false}],timeline:[],musicVolume:1,createdAt:'now',updatedAt:'now',frame:{version:1,programs:[]}};
    window.__sceneLabelSnapshot=()=>JSON.stringify(project);
    window.studio={call:async()=>{throw Error('只读显示测试不得调用服务')}};
    const context={project,tasks:[],batches:[],busy:'',settings:{image:{baseUrl:'',model:'mock',hasKey:false},video:{model:'mock'},wechat:{enabled:false},movieSearchUrl:''},act:async()=>{throw Error('只读显示测试不得提交')},dirty(){},hasUnsaved:()=>false,scriptVersion:null,goToStage(){},loadScriptVersion(){}};
    function Fixture(){const[shots,setShots]=useState(false);return <Context.Provider value={context}><button onClick={()=>setShots(!shots)}>切换预览</button><main className={'production-root'+(shots?' shot-workspace':'')}>{shots?<ShotDesk rows={headings.map((scene,i)=>({id:'shot-'+i,groupId:'scene-'+i,scene,title:scene+' · '+(i+1),source,action:narrative,duration:3,dialogue:[]}))}><button>确认并进入资产</button></ShotDesk>:<FrameScript/>}</main></Context.Provider>;}
    createRoot(document.getElementById('root')).render(<Fixture/>);
  `},bundle:true,write:false,outdir:'work/scene-heading-bundle',format:'iife',jsx:'automatic',logLevel:'silent'});
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath();
  const browser=await chromium.launch({headless:true,executablePath});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1380,height:920},reducedMotion:'reduce'}),errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));await page.route('**/*',route=>route.abort());
  await page.setContent('<div id="root"></div>');
  for(const css of bundle.outputFiles.filter(file=>file.path.endsWith('.css')))await page.addStyleTag({content:css.text});
  await page.addStyleTag({content:'body{padding:24px;box-sizing:border-box}.production-root{max-width:1200px;margin:20px auto}'});
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.locator('.script-prose').waitFor();
  const snapshot=await page.evaluate(()=>JSON.parse((window as any).__sceneLabelSnapshot()));
  assert.deepEqual(await page.locator('.script-scene-heading').allTextContents(),labels);
  assert.equal((await page.locator('.script-prose').textContent())!.split(narrative).length-1,5,'正文不能被标题格式化器改写');
  await mkdir('work/acceptance',{recursive:true});
  for(const width of [960,1380]){
    await page.setViewportSize({width,height:width===960?680:920});
    await page.locator('.script-scene-heading').last().scrollIntoViewIfNeeded();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.screenshot({path:`work/acceptance/scene-heading-script-${width}.png`});
  }
  await page.getByRole('button',{name:'编辑当前剧本',exact:true}).click();
  assert.equal(await page.getByRole('textbox',{name:'剧本正文',exact:true}).inputValue(),source,'编辑必须得到原稿，不能保存显示用标题');
  await page.getByRole('button',{name:'切换预览',exact:true}).click();
  const index=page.getByRole('navigation',{name:'分场镜序'});
  for(let i=0;i<headings.length;i++){
    await index.getByRole('button').nth(i).click();
    assert.equal(await page.locator('.shot-heading h3').textContent(),labels[i]);
    assert.equal(await page.getByLabel('本镜原文',{exact:true}).textContent(),source,'引用原文不能删除任何时段');
  }
  assert.deepEqual(await index.locator('button>span').allTextContents(),labels.map((label,i)=>label+' · '+(i+1)));
  await page.screenshot({path:'work/acceptance/scene-heading-shots-1380.png'});
  assert.deepEqual(await page.evaluate(()=>JSON.parse((window as any).__sceneLabelSnapshot())),snapshot,'结构化时段、候选正文和原稿保持不变');
  assert.equal(snapshot.shots[0].timeOfDay,'日');
  assert.deepEqual(errors,[]);
});
