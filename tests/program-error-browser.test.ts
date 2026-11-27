import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

declare global {interface Window {__programError:{patch:(value:Record<string,unknown>)=>void;busy:(value:boolean)=>void;calls:Array<{action:string;payload:Record<string,unknown>}>};}}
const source='普通多镜生成任务每段5–12秒，一镜到底须另行明确。\n'+'保留动作与结束状态；不要省略反应。'.repeat(150)+'原文最后一句不能丢失。';
const reason='明确每段一镜到底，但片段内安排了多个镜头';
const raw='当前阶段校验未通过：'+JSON.stringify([{code:'source_constraint.one_take',path:'/segments',source:{unit_id:'current-notes',text:source},constraint_id:'C0001',message:`${reason}；原文 current-notes「${source}」`}]);

async function fixture(t:test.TestContext,width=960,height=680){
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React,{useState} from 'react';import{createRoot}from'react-dom/client';
    import{ProgramProgress}from'./src/renderer/production/frame/ProgramProgress';
    import{Context}from'./src/renderer/production/shared';
    import'./src/renderer/styles.css';import'./src/renderer/production.css';import'./src/renderer/production/frame/frame.css';
    const project={id:'error-project',title:'进程错误示例',script:'仅为离线测试的合成原稿。',assets:[],shots:[],frame:{version:1,programs:[]}};
    window.studio={call:async()=>{throw Error('本测试不得调用服务')}};
    function App(){const[task,setTask]=useState({id:'error-task',projectId:project.id,status:'failed',phase:'planning',segmentIndex:-1,completedSegments:0,notes:'',inputSignature:'mock',createdAt:'now',updatedAt:'now',error:${JSON.stringify(raw)}});const[busy,setBusy]=useState(false);const calls=[];
      window.__programError={patch:value=>setTask(old=>({...old,...value})),busy:setBusy,calls};
      const run=async(action,payload={})=>{calls.push({action,payload});return true};
      return <Context.Provider value={{project,busy:'',tasks:[],dirty(){}}}><main className="test-page"><ProgramProgress project={project} task={task} busy={busy} run={run}/></main></Context.Provider>;
    }createRoot(document.getElementById('root')).render(<App/>);
  `},bundle:true,write:false,outdir:'work/program-error-bundle',format:'iife',jsx:'automatic',logLevel:'silent'});
  const browser=await chromium.launch({headless:true,executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width,height},reducedMotion:'reduce'});page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));t.after(()=>assert.deepEqual(errors,[]));
  await page.route('**/*',route=>route.abort());await page.setContent('<div id="root"></div>');
  for(const output of bundle.outputFiles.filter(file=>file.path.endsWith('.css')))await page.addStyleTag({content:output.text});
  await page.addStyleTag({content:'body{margin:0;overflow:auto;background:#fcf2e6}.test-page{box-sizing:border-box;max-width:1080px;padding:28px;margin:auto}'});
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByRole('region',{name:'制作方案进程'}).waitFor();return page;
}

test('960桌面：结构化原因直接可读，完整原始报告折叠且滚动，不遮住恢复操作',{timeout:30000},async t=>{
  const page=await fixture(t);const summary=page.getByRole('list',{name:'未完成原因'}),details=page.locator('.program-progress-error details'),original=page.getByLabel('原始错误详情');
  assert.equal(await summary.innerText(),reason);assert.equal(await details.getAttribute('open'),null);assert.equal(await original.isVisible(),false);
  assert.equal(await page.getByText('编写未完成',{exact:true}).isVisible(),true);
  const resume=page.getByRole('button',{name:'继续未完成部分',exact:true}),buttonBox=(await resume.boundingBox())!;
  assert.ok(buttonBox.y>=0&&buttonBox.y+buttonBox.height<=680,'未展开时恢复按钮应在首屏内');
  await mkdir('work/program-error',{recursive:true});await page.screenshot({path:'work/program-error/collapsed-960.png'});
  await details.locator('summary').focus();await page.keyboard.press('Enter');assert.equal(await original.textContent(),raw);
  const dimensions=await original.evaluate(el=>({height:el.getBoundingClientRect().height,scroll:el.scrollHeight,client:el.clientHeight}));
  assert.ok(dimensions.height<=180&&dimensions.scroll>dimensions.client,'原始详情限高并独立滚动');
  await original.focus();await page.keyboard.press('End');await original.evaluate(el=>{el.scrollTop=el.scrollHeight;});
  assert.equal(await original.evaluate(el=>el.scrollTop>0),true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.ok((await resume.boundingBox())!.y+buttonBox.height<=680,'展开原文不把恢复按钮推到屏幕底部');
  await page.screenshot({path:'work/program-error/expanded-960.png'});
  await page.evaluate(()=>window.__programError.busy(true));assert.equal(await resume.isDisabled(),true);
  await page.evaluate(()=>window.__programError.busy(false));await resume.click();
  assert.deepEqual(await page.evaluate(()=>window.__programError.calls),[{action:'frame.program.resume',payload:{id:'error-task'}}]);
});

test('多个错误与未知长错误保留关键结尾，原因限高无横溢出；状态动作不受展示影响',{timeout:30000},async t=>{
  const page=await fixture(t,1380,920);
  const errors=Array.from({length:14},(_,i)=>({code:'video_program.coverage',path:'/segments/'+i,message:`第${i+1}项原文动作还需要核对，不能省略末尾反应。`}));
  await page.evaluate(error=>window.__programError.patch({error}),JSON.stringify(errors));
  const summary=page.getByRole('list',{name:'未完成原因'});assert.equal(await summary.locator('li').count(),14);assert.match(await summary.innerText(),/片段 14：第14项原文动作/);
  assert.equal(await summary.evaluate(el=>el.scrollHeight>el.clientHeight&&el.getBoundingClientRect().height<=144),true);
  const unknown='连接中断\n'+'服务说明不能据此断言已经修复。'.repeat(160)+'关键结尾：不要重复提交原任务。';
  await page.evaluate(error=>window.__programError.patch({status:'interrupted',error}),unknown);assert.equal(await summary.innerText(),unknown);
  await page.getByText('原始详情',{exact:true}).click();assert.equal(await page.getByLabel('原始错误详情').textContent(),unknown);
  assert.equal(await page.getByText('编写已中断',{exact:true}).isVisible(),true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.screenshot({path:'work/program-error/unknown-1380.png'});
  await page.evaluate(()=>window.__programError.patch({status:'running',phase:'segment',error:undefined}));assert.equal(await page.locator('.program-progress-error').count(),0);
  await page.getByRole('button',{name:'停止编写',exact:true}).click();assert.deepEqual(await page.evaluate(()=>window.__programError.calls),[{action:'frame.program.cancel',payload:{id:'error-task'}}]);
});

test('上游变化的旧任务保留两段原文，并提供明确采用兼容片段的新入口',{timeout:30000},async t=>{
  const page=await fixture(t);
  const segments=Array.from({length:2},(_,i)=>({id:'saved-'+i,order:i,title:'旧片段 '+(i+1),duration:9,prompt:'旧原稿的完整片段 '+(i+1),referenceAssetIds:[],sourceShotIds:[]}));
  const blocked='采用的剧本已变化；已保存片段保留，请生成当前剧本的制作方案。';
  await page.evaluate(({segments,blocked})=>window.__programError.patch({status:'cancelled',phase:'segment',segmentIndex:2,completedSegments:2,totalSegments:10,error:'This operation was aborted',resumeBlockedReason:blocked,partialSegments:segments}),{segments,blocked});
  assert.equal(await page.getByRole('heading',{name:'旧任务记录'}).count(),1);
  assert.equal(await page.getByRole('button',{name:'继续未完成部分'}).count(),0);
  const adopt=page.getByRole('button',{name:'采用已保存片段并继续',exact:true});assert.equal(await adopt.isEnabled(),true);
  assert.equal(await page.locator('.program-processing-scene,.program-progress-track,.program-input-flight').count(),0,'不把旧任务伪装成当前待写进程');
  assert.equal(await page.getByRole('list',{name:'未完成原因'}).innerText(),blocked);
  assert.equal(await page.getByText('This operation was aborted',{exact:true}).count(),0);
  assert.deepEqual(await page.locator('.program-saved-text').allTextContents(),segments.map(s=>s.prompt));
  assert.equal(await page.getByRole('button',{name:'复制片段 1',exact:true}).isEnabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.__programError.calls),[],'展示不能偷偷重试或覆盖任务');
  await page.screenshot({path:'work/program-error/stale-task-960.png'});
  page.once('dialog',dialog=>dialog.accept());
  await adopt.click();
  assert.deepEqual(await page.evaluate(()=>window.__programError.calls),[{action:'frame.program.resume',payload:{id:'error-task',acceptHistorical:true}}]);
  await page.evaluate(()=>window.__programError.patch({resumeBlockedReason:undefined,status:'interrupted'}));
  assert.equal(await page.getByRole('button',{name:'继续未完成部分',exact:true}).isEnabled(),true,'同一输入的中断任务仍可继续');
});
