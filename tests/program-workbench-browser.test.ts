import {FRAME_PRODUCT_CAPACITY} from '../src/shared/frame-production';
import {promptValue} from './helpers/prompt-editor';
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { findHeadlessShell } from './helpers/environment';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

interface FixtureOptions { assetCount?:number; notes?:string; firstPlanning?:boolean; invalidReferences?:boolean; reverseReferences?:boolean; sameSourceReferences?:boolean; retiredReferences?:boolean; emptyReferences?:boolean; staleTask?:boolean; staleProgram?:boolean; unboundShots?:boolean; selectedOldProgram?:boolean; laggingProgramSelection?:boolean; }
async function fixture(t: { after: (fn: () => Promise<void>) => void }, options:FixtureOptions={}) {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React,{useState}from'react';import{createRoot}from'react-dom/client';
    import{Context}from'./src/renderer/production/shared';import{FrameProgram}from'./src/renderer/production/frame/FrameProgram';
    import './src/renderer/styles.css';import './src/renderer/production/frame/prompt-references.css';import './src/renderer/production.css';import './src/renderer/production/frame/frame.css';import './src/renderer/production/frame/screenplay-workspace.css';
    const options=${JSON.stringify(options)};
    const at='2026-11-09T04:00:00Z',svg='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="#51cdbc"/><circle cx="140" cy="75" r="40" fill="#ffdb68"/></svg>');
    window.studio={call:async()=>svg};window.__calls=[];window.__failNextSave=false;window.__copied='';Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.__copied=text;}}});
    const assets=Array.from({length:options.assetCount||16},(_,i)=>({id:'a'+i,name:'参考素材 '+(i+1),kind:'character',description:'',prompt:'',adoptedRevisionId:'r'+i,revisions:[{id:'r'+i,number:1,imagePath:'/test-'+i+'.svg',prompt:'',changeRequest:'',createdAt:at}]}));
    if(options.invalidReferences){
      assets.push(...['expression','action'].map(purpose=>({...assets[0],id:'legacy-'+purpose,name:purpose==='expression'?'旧表情':'旧动作',purpose,parentAssetId:'a0'})));
      delete assets[5].adoptedRevisionId;
      assets[0].revisions.push({...assets[0].revisions[0],id:'old-r0',number:0});
      assets[6].revisions[0].sourceRevisionIds=['old-r0'];
      assets[8].revisions[0].sourceRevisionIds=['old-r0'];
    }
    if(options.sameSourceReferences){assets[0].sourceKey='same-character';assets[5].sourceKey='same-character';}
    if(options.retiredReferences)for(let i=0;i<3;i++)assets.push(...['expression','action'].map(purpose=>({...assets[i],id:'retired-'+i+'-'+purpose,name:'旧分图 '+i+' '+purpose,purpose,parentAssetId:'a'+i})));
    if(options.retiredReferences)assets.push({...assets[0],id:'retired-scene',name:'旧场景',kind:'scene'},{...assets[0],id:'retired-prop',name:'旧道具',kind:'prop'},{...assets[0],id:'retired-variant',name:'旧派生图',purpose:'look',parentAssetId:'a0'});
    const plannedIds=options.emptyReferences?[]:assets.map(a=>a.id);if(options.reverseReferences)plannedIds.reverse();if(options.invalidReferences)plannedIds.push('removed-asset');
    const segments=Array.from({length:7},(_,i)=>({id:'s'+i,order:i,title:['踏上旅途','经过站台','驶入山谷','河岸灯火','转身告别','穿越夜色','到达远方'][i],duration:10,prompt:'@图片1 保持角色。@图片2 为场景。\\n'+('完整动作与摄影描述。'.repeat(8)+'\\n').repeat(8),sourceShotIds:[],referenceAssetIds:['a1','a0']}));
    if(options.staleProgram)segments[0].referenceAssetIds=['removed-asset'];
    const p={id:'p1',revision:1,inputSignature:options.staleProgram?'old-assets':'assets',scriptText:'完整原稿',notes:options.notes||'',planningReferenceAssetIds:plannedIds,createdAt:at,segments};
    if(options.staleProgram){
      p.qualityWarnings=['来源审计无效：原子句 S01 缺少 text_review 证据'];
      p.constraintReview={constraints:[{id:'sound',source:{text:'最后一秒要听到站台广播。'}}]};
    }
    const oldProgram={...p,id:'old',revision:0};
    const initial={frame:{version:1,programs:options.firstPlanning?[]:[oldProgram,p],selectedProgramId:options.firstPlanning?undefined:options.selectedOldProgram?'old':'p1',productionRoute:'direct',...(options.firstPlanning?{routePlanning:{direct:{notes:p.notes,referenceAssetIds:plannedIds}}}:{}),...(options.invalidReferences?{assetReferences:{a6:{assetIds:['a0']},a8:{assetIds:['a0'],assetRevisionIds:{a0:'old-r0'}}}}:{})},program:options.firstPlanning?undefined:options.selectedOldProgram||options.laggingProgramSelection?oldProgram:p,readySegmentIds:[],signatures:{assets:'assets',script:'script'},previsTasks:[],...(options.staleTask?{promptTask:{id:'stale-task',projectId:'p',status:'cancelled',phase:'segment',segmentIndex:2,completedSegments:2,totalSegments:10,partialSegments:segments.slice(0,2),notes:'旧剧本要求',inputSignature:'old-assets',createdAt:at,updatedAt:at,resumeBlockedReason:'当前剧本已变化，旧任务与已保存片段保留；请按当前剧本重新生成制作方案。'}}:{})};
    function App(){const[state,setState]=useState(initial);const[focus,setFocus]=useState(undefined);window.__focus=setFocus;const[busy,setBusy]=useState('');window.__setBusy=setBusy;window.__mode=mode=>setState(s=>({...s,program:mode==='ready'||mode==='background'?p:undefined,promptTask:mode==='ready'?undefined:{id:'task1',projectId:'p',status:'running',phase:mode==='planning'?'planning':'segment',segmentIndex:mode==='planning'?-1:5,completedSegments:mode==='planning'?0:5,totalSegments:mode==='planning'?undefined:7,partialSegments:mode==='planning'?[]:segments.slice(0,5),notes:'',inputSignature:'assets',createdAt:at,updatedAt:at}}));
      window.__complete=()=>setState(s=>({...s,program:p,promptTask:{...s.promptTask,status:'completed',phase:'completed',completedSegments:7,segmentIndex:6,partialSegments:segments}}));
      window.__advance=()=>setState(s=>({...s,promptTask:{...s.promptTask,completedSegments:6,segmentIndex:6,partialSegments:segments.slice(0,6)}}));
      const project={id:'p',title:'旅途',script:'完整原稿',assets,shots:segments.map((segment,index)=>({id:'shot-'+index,order:index+1,title:segment.title,scriptSegment:'完整原稿',prompt:segment.prompt,duration:segment.duration,assetIds:options.unboundShots?[]:segment.referenceAssetIds,stale:false})),frame:state.frame};const run=async(action,payload={})=>{window.__calls.push({action,payload});if(action==='frame.program.save'&&window.__failNextSave){window.__failNextSave=false;return undefined;}if(action==='frame.program.cancel')setState(s=>({...s,promptTask:{...s.promptTask,status:'cancelled'}}));if(action==='frame.program.resume')setState(s=>({...s,promptTask:{...s.promptTask,status:'running'}}));return true;};
      return <Context.Provider value={{project,busy,focus,tasks:[],dirty(){},hasUnsavedScope:()=>false}}><div className="test-page"><FrameProgram state={state} run={run}/></div></Context.Provider>;}
    createRoot(document.getElementById('root')).render(<App/>);
  ` }, bundle: true, write: false, outdir: 'work/program-workbench-bundle', format: 'iife', jsx: 'automatic', logLevel: 'silent' });
  await mkdir('work/acceptance',{recursive:true});
  const browser = await chromium.launch({ headless: true, executablePath: process.env.FRAME_TEST_CHROMIUM_EXECUTABLE || await findHeadlessShell(path.join(process.cwd(), 'resources/openfilm/browsers')) || chromium.executablePath() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1097, height: 865 } });
  page.setDefaultTimeout(5000); await page.route('**/*', route => route.abort());
  await page.setContent('<div id="root"></div>');
  for (const output of bundle.outputFiles.filter(file => file.path.endsWith('.css'))) await page.addStyleTag({ content: output.text });
  await page.addStyleTag({ content: 'body{margin:0;overflow:auto;background:#fcf2e6}.test-page{padding:28px;min-height:900px;box-sizing:border-box}' });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js'))!.text });
  await page.locator('.program-desk').waitFor(); return page;
}

test('running prompts render ordered real progress and saved output in the main area without stealing scroll', { timeout: 30000 }, async t => {
  const page = await fixture(t); await page.evaluate(() => (window as any).__mode('running'));
  const progress = page.getByRole('region', { name: '制作方案进程' }); await progress.waitFor();
  assert.equal(await progress.locator('li[data-state=saved]').count(), 5);
  assert.equal(await progress.locator('li[data-state=writing]').count(), 1);
  assert.equal(await progress.locator('li[data-state=waiting]').count(), 1);
  assert.equal(await page.locator('.program-tools .program-saved-segment').count(), 0);
  assert.equal(await page.locator('.program-saved-segment').count(), 5);
  const first = page.locator('.program-saved-text').first();
  await first.evaluate(element => { element.scrollTop = 95; });
  await page.evaluate(() => window.scrollTo(0, 120));
  const beforeScroll = await page.evaluate(() => window.scrollY);
  await page.evaluate(() => (window as any).__advance());
  await page.waitForFunction(() => document.querySelectorAll('.program-saved-segment').length === 6);
  assert.equal(await first.evaluate(element => element.scrollTop), 95);
  assert.equal(await page.evaluate(() => window.scrollY), beforeScroll, 'new segments must not auto-scroll the reader');
  await page.getByRole('button', { name: '复制片段 1', exact: true }).click();
  assert.match(await page.evaluate(() => (window as any).__copied), /@图片1 保持角色/);
  await page.getByRole('button', { name: '停止编写', exact: true }).click();
  await page.getByRole('button', { name: '继续未完成部分', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => (window as any).__calls), [{ action: 'frame.program.cancel', payload: { id: 'task1' } }, { action: 'frame.program.resume', payload: { id: 'task1' } }]);
  await page.evaluate(() => (window as any).__mode('planning'));
  await page.waitForFunction(()=>document.querySelector('.program-processing-monitor')?.textContent==='···');
  assert.equal(await page.locator('.program-processing-monitor').innerText(),'···','未知总数只展示处理状态');
  assert.equal(await page.locator('.program-progress-track').count(), 0, 'unknown total must not show invented slots or percentages');
  await page.evaluate(() => (window as any).__mode('running')); await page.evaluate(() => window.scrollTo(0, 0));
  await mkdir('work/program-workbench', { recursive: true }); await page.screenshot({ path: 'work/program-workbench/running.png' });
});

test('planning settings show 16 references in a usable gallery and can close while generation runs', { timeout: 30000 }, async t => {
  const page = await fixture(t); await page.setViewportSize({ width: 960, height: 680 });
  await page.getByRole('button', { name: '规划设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '规划设置', exact: true });
  assert.equal(await dialog.getByRole('checkbox').count(), 16);
  assert.equal(await dialog.locator('.program-settings-gallery').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length), 3);
  const box = (await dialog.boundingBox())!; assert.ok(box.y >= 0 && box.y + box.height <= 680, 'settings and footer fit the minimum desktop viewport');
  await page.screenshot({path:'work/acceptance/planning-settings-16-960.png',animations:'disabled'});
  await page.setViewportSize({width:1380,height:920});await page.screenshot({path:'work/acceptance/planning-settings-16.png',animations:'disabled'});await page.setViewportSize({width:960,height:680});
  await dialog.getByLabel('补充要求').fill('保留旅途中的环境声');
  await dialog.getByRole('checkbox').last().uncheck();
  await dialog.getByRole('button', { name: '保存设置', exact: true }).click();
  const saved = (await page.evaluate(() => (window as any).__calls))[0];
  assert.equal(saved.action, 'frame.program.save'); assert.equal(saved.payload.notes, '保留旅途中的环境声'); assert.equal(saved.payload.planningReferenceAssetIds.length, 15);
  await page.evaluate(() => (window as any).__mode('running')); await page.getByRole('button', { name: '规划设置', exact: true }).click();
  assert.equal(await dialog.getByRole('checkbox').first().isDisabled(), true);
  await page.screenshot({ path: 'work/program-workbench/settings.png', animations: 'disabled' });
  await dialog.getByRole('button', { name: '关闭规划设置', exact: true }).click(); assert.equal(await dialog.count(), 0);
});

test('explicitly selected older program remains selected until the user loads the newer one', {timeout:30000}, async t=>{
  const page=await fixture(t,{selectedOldProgram:true});
  await page.waitForTimeout(100);
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[],'opening an older selected version must not auto-switch it');
  await page.getByText('方案历史 · 2',{exact:true}).click();await page.getByRole('button',{name:/^方案 v1/}).click();
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[]);await page.getByRole('button',{name:'采用此方案',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[{action:'frame.program.select',payload:{programId:'p1',expectedProgramId:'old'}}]);
});

test('a newer backend selection remains previewable without automatically adopting the candidate', {timeout:30000}, async t=>{
  const page=await fixture(t,{laggingProgramSelection:true});
  await page.getByText('方案历史 · 2',{exact:true}).click();await page.getByRole('button',{name:/^方案 v1/}).click();
  await page.getByRole('dialog',{name:'方案 v1 · 预览'}).waitFor();assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[]);
});

test('latest program, route choices and current/all revision actions preserve payloads and editable drafts', { timeout: 30000 }, async t => {
  const page = await fixture(t);
  assert.equal(await page.locator('.program-version-picker').count(),0);
  assert.equal(await page.getByRole('group',{name:'方案历史'}).count(),0);
  await page.getByRole('group', { name: '片段承接', exact: true }).getByRole('button', { name: '独立片段', exact: true }).click();
  await page.locator('.program-segment-controls details > summary').click();
  await page.getByRole('group', { name: '本段路线', exact: true }).getByRole('button', { name: '白模', exact: true }).click();
  const calls = await page.evaluate(() => (window as any).__calls); assert.deepEqual(calls, [{ action: 'frame.segment.save', payload: { programId:'p1',expectedRevision:1,segmentId: 's0', patch:{continuityMode:'independent'} } }, { action: 'frame.route.set', payload: { route: 'previs', segmentId: 's0' } }]);
  await page.getByRole('button', { name: '修改当前片段', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: '修改当前片段', exact: true }); await dialog.getByLabel('修改要求').fill('保留起步，调整光线'); await dialog.getByRole('button', { name: '生成修改稿', exact: true }).click();
  await page.getByRole('button', { name: '重新生成整段', exact: true }).click();
  dialog = page.getByRole('dialog', { name: '重新生成整段', exact: true }); await dialog.getByLabel('修改要求').fill('全部改成清晨'); await dialog.getByRole('button', { name: '生成整段', exact: true }).click();
  assert.deepEqual((await page.evaluate(() => (window as any).__calls)).slice(2), [{ action: 'frame.segment.generate', payload: { programId: 'p1', segmentId: 's0', instructions: '保留起步，调整光线' } }, { action: 'frame.program.rewritePrompts', payload: { programId: 'p1', instructions: '全部改成清晨' } }]);
  await page.getByRole('textbox', { name: '完整视频提示词', exact: true }).fill('仍然可编辑，不被历史面板替代');
  assert.equal(await promptValue(page.getByRole('textbox', { name: '完整视频提示词', exact: true })), '仍然可编辑，不被历史面板替代');
  assert.equal(await page.getByRole('button', { name: '保存修改', exact: true }).isEnabled(), true);
  await page.evaluate(() => (window as any).__mode('background'));
  await page.evaluate(() => (window as any).__advance());
  const editor=page.getByRole('textbox', { name: '完整视频提示词', exact: true });
  assert.equal(await promptValue(editor), '仍然可编辑，不被历史面板替代');
  assert.equal(await editor.evaluate(element=>element===document.activeElement), true, 'background progress retains the existing editor focus');
  await editor.fill('后台编写时仍可继续编辑旧方案');
  assert.equal(await promptValue(editor), '后台编写时仍可继续编辑旧方案');
  await page.evaluate(() => (window as any).__mode('ready'));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'work/program-workbench/ready.png', animations: 'disabled' });
});

for (const [width,height,columns] of [[960,680,3],[1380,920,4]]) test(`规划设置 ${width}×${height}：48 张素材与长要求独立滚动，提交始终可见`, {timeout:30000}, async t=>{
  const notes=Array.from({length:80},(_,i)=>`第${i+1}段保留环境声、人物动作与空间关系。`).join('\n');
  const page=await fixture(t,{assetCount:48,notes});await page.setViewportSize({width,height});
  await page.getByRole('button',{name:'规划设置',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'规划设置',exact:true});const editor=dialog.getByLabel('补充要求');
  assert.equal(await editor.inputValue(),notes,'长要求完整保留');
  assert.equal(await dialog.getByRole('checkbox').count(),48);
  assert.equal(await dialog.getByRole('searchbox').count(),0,'素材数量可用分类浏览，不增加搜索入口');
  const gallery=dialog.locator('.program-settings-gallery');
  assert.equal(await gallery.evaluate(element=>getComputedStyle(element).gridTemplateColumns.split(' ').length),columns);
  const layout=await dialog.evaluate(element=>{
    const body=element.querySelector<HTMLElement>('.script-dialog-body')!,textarea=element.querySelector<HTMLTextAreaElement>('textarea')!,gallery=element.querySelector<HTMLElement>('.program-settings-gallery')!,footer=element.querySelector<HTMLElement>('footer')!;
    const l=textarea.getBoundingClientRect(),r=gallery.getBoundingClientRect(),f=footer.getBoundingClientRect();
    return {galleryHeight:gallery.clientHeight,galleryContent:gallery.scrollHeight,bodyHeight:body.clientHeight,bodyContent:body.scrollHeight,editorHeight:l.height,sideBySide:l.right<=r.left,editorScroll:textarea.scrollHeight>textarea.clientHeight,galleryScroll:gallery.scrollHeight>gallery.clientHeight,bodyScroll:body.scrollHeight>body.clientHeight+2,footerTop:f.top,footerBottom:f.bottom,pageOverflow:document.documentElement.scrollWidth>innerWidth};
  });
  assert.ok(layout.sideBySide,'要求在左、素材在右，最小桌面不堆叠');assert.ok(layout.editorHeight>=220,'长要求具有可阅读的编辑高度');
  await page.screenshot({path:`work/acceptance/planning-settings-${width}-48.png`,animations:'disabled'});
  assert.ok(layout.editorScroll,JSON.stringify(layout));assert.ok(layout.galleryScroll,JSON.stringify(layout));assert.equal(layout.bodyScroll,false,'避免第三层正文滚动');
  assert.ok(layout.footerTop>=0&&layout.footerBottom<=height);assert.equal(layout.pageOverflow,false);
  await editor.evaluate(element=>{element.scrollTop=140;});await gallery.evaluate(element=>{element.scrollTop=250;});
  assert.equal(await editor.evaluate(element=>element.scrollTop),140,'图库滚动不改变要求位置');
  assert.ok(await gallery.evaluate(element=>element.scrollTop)>0);
  await page.screenshot({path:`work/acceptance/planning-settings-${width}-48-scrolled.png`,animations:'disabled'});
  await dialog.getByRole('button',{name:'取消',exact:true}).click();assert.equal(await dialog.count(),0);assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[]);
});

test('规划设置只显示角色图，保存时保留已有角色引用顺序', {timeout:30000}, async t=>{
  const page=await fixture(t,{reverseReferences:true,retiredReferences:true});await page.getByRole('button',{name:'规划设置',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'规划设置',exact:true});
  assert.equal(await dialog.getByRole('group',{name:'素材分类'}).count(),0);
  assert.equal(await dialog.getByText(/旧场景|旧道具|旧分图|旧派生图/).count(),0);
  assert.equal(await dialog.getByRole('checkbox').count(),16);
  for(const name of ['参考素材 1','参考素材 2'])await dialog.getByRole('checkbox',{name,exact:true}).uncheck();
  await dialog.getByLabel('补充要求').fill('仅调整画面节奏');await dialog.getByRole('button',{name:'保存设置',exact:true}).click();
  const expected=Array.from({length:16},(_,i)=>'a'+i).reverse().filter(id=>!['a0','a1'].includes(id));
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[{action:'frame.program.save',payload:{programId:'p1',expectedRevision:1,notes:'仅调整画面节奏',planningReferenceAssetIds:expected,manualRequirements:[]}}]);
});

test('取消、关闭和 Escape 丢弃本次规划设置；保存失败可保留草稿重试', {timeout:30000}, async t=>{
  const page=await fixture(t,{notes:'原有要求'});const dialog=page.getByRole('dialog',{name:'规划设置',exact:true});
  for(const close of ['cancel','close','escape']){
    await page.getByRole('button',{name:'规划设置',exact:true}).click();await dialog.getByLabel('补充要求').fill('尚未提交的修改');await dialog.getByRole('checkbox').first().uncheck();
    if(close==='cancel')await dialog.getByRole('button',{name:'取消',exact:true}).click();else if(close==='close')await dialog.getByRole('button',{name:'关闭规划设置',exact:true}).click();else await page.keyboard.press('Escape');
    assert.equal(await dialog.count(),0);
    await page.getByRole('button',{name:'规划设置',exact:true}).click();assert.equal(await dialog.getByLabel('补充要求').inputValue(),'原有要求');
    assert.equal(await dialog.getByRole('checkbox').evaluateAll(elements=>elements.every(element=>(element as HTMLInputElement).checked)),true);
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
  }
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[],'取消不调用保存接口');
  await page.getByRole('button',{name:'规划设置',exact:true}).click();await dialog.getByLabel('补充要求').fill('重试也应保留的修改');await dialog.getByRole('checkbox').last().uncheck();
  await page.evaluate(()=>(window as any).__failNextSave=true);await dialog.getByRole('button',{name:'保存设置',exact:true}).click();
  await dialog.getByText('未保存，重试',{exact:true}).waitFor();assert.equal(await dialog.getByLabel('补充要求').inputValue(),'重试也应保留的修改');assert.equal(await dialog.getByRole('checkbox').last().isChecked(),false);
  await page.screenshot({path:'work/acceptance/planning-settings-save-retry.png',animations:'disabled'});
  await dialog.getByRole('button',{name:/保存设置|重试保存/,exact:true}).click();await dialog.waitFor({state:'hidden'});
  const calls=await page.evaluate(()=>(window as any).__calls);assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);
  assert.equal(calls[1].payload.notes,'重试也应保留的修改');assert.equal(calls[1].payload.planningReferenceAssetIds.length,15);
});

test('首次规划的完成只回填父草稿，生成时才提交设置', {timeout:30000}, async t=>{
  const page=await fixture(t,{firstPlanning:true});await page.getByRole('button',{name:'规划设置',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'规划设置',exact:true});await dialog.getByLabel('补充要求').fill('先保留全部角色');await dialog.getByRole('checkbox').last().uncheck();
  await dialog.getByRole('button',{name:'完成',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[]);
  await page.getByRole('button',{name:/^规划设置/}).click();assert.equal(await dialog.getByLabel('补充要求').inputValue(),'先保留全部角色');assert.equal(await dialog.getByRole('checkbox').last().isChecked(),false);await dialog.getByRole('button',{name:'取消',exact:true}).click();
  await page.getByRole('button',{name:'生成制作方案',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[{action:'frame.program.generate',payload:{notes:'先保留全部角色',referenceAssetIds:Array.from({length:15},(_,i)=>'a'+i)}}]);
});

test('旧分图、场景和道具不拦截新方案，提交只包含原顺序的角色图', {timeout:30000}, async t=>{
  const page=await fixture(t,{firstPlanning:true,retiredReferences:true,assetCount:10,reverseReferences:true,staleTask:true,notes:'按新剧本安排镜头。'});
  const action=page.getByRole('button',{name:'生成制作方案',exact:true}),dialog=page.getByRole('dialog',{name:'规划设置',exact:true});
  assert.equal(await action.isEnabled(),true);assert.equal(await page.getByRole('button',{name:'检查参考素材',exact:true}).count(),0);
  for(const [width,height] of [[960,680],[1380,920]]){
    await page.setViewportSize({width,height});await action.scrollIntoViewIfNeeded();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    const bounds=await action.boundingBox();assert.ok(bounds&&bounds.y>=0&&bounds.y+bounds.height<=height);
    await page.screenshot({path:`work/acceptance/planning-repair-entry-${width}.png`,animations:'disabled'});
  }
  await page.getByRole('button',{name:'规划设置',exact:true}).click();await dialog.waitFor();
  assert.equal(await dialog.getByRole('checkbox').count(),10);
  assert.equal(await dialog.getByText(/保存时略过|旧场景|旧道具|旧分图|旧派生图/).count(),0);
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[]);assert.equal(await action.isEnabled(),true);
  await action.click();
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[{action:'frame.program.generate',payload:{notes:'按新剧本安排镜头。',referenceAssetIds:Array.from({length:10},(_,i)=>'a'+i).reverse()}}]);
});

test('空规划池引导选择参考素材，不再生成无图文字方案', {timeout:30000}, async t=>{
  const page=await fixture(t,{firstPlanning:true,emptyReferences:true});
  assert.equal(await page.getByRole('button',{name:'选择参考素材',exact:true}).isEnabled(),true);
  assert.equal(await page.getByRole('button',{name:'生成制作方案',exact:true}).count(),0);
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[]);
});

test('保留旧方案，一段缺图不阻断其他片段修改', {timeout:30000}, async t=>{
  const page=await fixture(t,{staleProgram:true,unboundShots:true,assetCount:4});
  const panel=page.locator('.program-segment-paper');
  assert.doesNotMatch(await panel.textContent()||'',/生成时待核对|原子句|来源审计无效|text_review/);
  await panel.getByText(/原稿要求 · 1 项/).click();
  await panel.getByText('最后一秒要听到站台广播。',{exact:true}).waitFor();
  assert.match(await promptValue(page.getByRole('textbox',{name:/完整视频提示词/})),/@图片1 保持角色/);
  assert.equal(await page.getByRole('button',{name:'修改当前片段',exact:true}).count(),0);
  await page.getByRole('navigation',{name:'提示词片段'}).getByRole('button',{name:/经过站台/}).click();
  await page.getByRole('button',{name:'修改当前片段',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'修改当前片段',exact:true});
  await dialog.getByLabel('修改要求').fill('保留现有素材，只调整停顿');
  await dialog.getByRole('button',{name:'生成修改稿',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[{action:'frame.segment.generate',payload:{programId:'p1',segmentId:'s1',instructions:'保留现有素材，只调整停顿'}}]);
});

test('超长要求通过主入口回到设置修正，保存不隐式生成', {timeout:30000}, async t=>{
  const tooLong='长'.repeat(FRAME_PRODUCT_CAPACITY.instructionChars+1),page=await fixture(t,{firstPlanning:true,notes:tooLong}),action=page.getByRole('button',{name:'调整补充要求',exact:true});
  assert.equal(await action.isEnabled(),true);await action.click();const dialog=page.getByRole('dialog',{name:'规划设置',exact:true});
  assert.equal(await dialog.getByLabel('补充要求').inputValue(),tooLong);assert.equal(await dialog.getByRole('button',{name:'完成',exact:true}).isDisabled(),true);
  await dialog.getByLabel('补充要求').fill('缩短后的完整要求');await dialog.getByRole('button',{name:'完成',exact:true}).click();await dialog.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[]);assert.equal(await page.getByRole('button',{name:'生成制作方案',exact:true}).isEnabled(),true);
});

test('已有方案的历史超长规划要求不阻断独立修改要求和实际片段引用', {timeout:30000}, async t=>{
  const page=await fixture(t,{notes:'旧'.repeat(FRAME_PRODUCT_CAPACITY.instructionChars+1)});
  assert.equal(await page.getByRole('button',{name:'调整补充要求',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'重新生成整段',exact:true}).isEnabled(),true);
  await page.getByRole('button',{name:'修改当前片段',exact:true}).click();const dialog=page.getByRole('dialog',{name:'修改当前片段',exact:true});
  await dialog.getByLabel('修改要求').fill('只调整动作，保留当前素材');await dialog.getByRole('button',{name:'生成修改稿',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[{action:'frame.segment.generate',payload:{programId:'p1',segmentId:'s0',instructions:'只调整动作，保留当前素材'}}]);
});

test('已有片段可直接修改，旧规划参考仍可独立保存', {timeout:30000}, async t=>{
  const page=await fixture(t,{retiredReferences:true,assetCount:10});
  assert.equal(await page.getByRole('button',{name:'检查参考素材',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'修改当前片段',exact:true}).isEnabled(),true);
  await page.getByRole('button',{name:'规划设置',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'规划设置',exact:true});
  const save=dialog.getByRole('button',{name:'保存设置',exact:true});
  await dialog.getByLabel('补充要求').fill('只调整后续规划节奏');
  await page.evaluate(()=>(window as any).__setBusy('saving'));assert.equal(await save.isDisabled(),true);
  await page.evaluate(()=>(window as any).__setBusy(''));
  await save.click();await dialog.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[{action:'frame.program.save',payload:{programId:'p1',expectedRevision:1,notes:'只调整后续规划节奏',planningReferenceAssetIds:Array.from({length:10},(_,i)=>'a'+i),manualRequirements:[]}}]);
  assert.equal(await page.getByRole('button',{name:'重新生成整段',exact:true}).isEnabled(),true);assert.equal(await page.getByRole('button',{name:'修改当前片段',exact:true}).isEnabled(),true);
});

test('未保存提示词不会被重新生成覆盖，运行中仍可查看规划设置', {timeout:30000}, async t=>{
  const page=await fixture(t,{retiredReferences:true,assetCount:10});
  await page.getByRole('textbox',{name:'完整视频提示词',exact:true}).fill('尚未保存的当前片段');
  assert.equal(await page.getByRole('button',{name:'重新生成整段',exact:true}).isDisabled(),true);
  await page.evaluate(()=>(window as any).__mode('background'));
  await page.getByRole('button',{name:'规划设置',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'规划设置',exact:true});
  await dialog.getByText('正在规划 · 只读',{exact:true}).waitFor();
  assert.equal(await dialog.getByLabel('补充要求').getAttribute('readonly'),'');
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[]);
});

test('缺图角色收起显示，保留可用成图、固定旧版本和原始顺序', {timeout:30000}, async t=>{
  const page=await fixture(t,{invalidReferences:true,reverseReferences:true,notes:'保留人物外形，调整光线与节奏。\n'.repeat(30)});
  await page.getByRole('button',{name:'规划设置',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'规划设置',exact:true}),save=dialog.getByRole('button',{name:'使用 15 张并保存',exact:true});
  assert.equal(await save.isEnabled(),true,'不再让用户逐张取消无效引用');
  assert.equal(await dialog.getByRole('checkbox').count(),15);
  assert.equal(await dialog.getByRole('checkbox',{name:'参考素材 7',exact:true}).isChecked(),true,'旧母图不使仍可用的成图失效');
  assert.equal(await dialog.getByRole('checkbox',{name:'参考素材 9',exact:true}).isChecked(),true,'固定旧依赖版本仍然有效');
  assert.equal(await dialog.getByText(/需处理|需更新/).count(),0);
  const omitted=dialog.locator('.program-settings-omitted');assert.equal(await omitted.getAttribute('open'),null);
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[],'打开弹窗不会写入或修改旧选择');
  for(const [width,height] of [[960,680],[1380,920]]){
    await page.setViewportSize({width,height});await page.screenshot({path:`work/acceptance/planning-settings-available-${width}.png`,animations:'disabled'});
    await omitted.locator('summary').click();
    assert.equal(await omitted.getByRole('listitem').count(),2);
    assert.equal(await omitted.getByText('未采用图片',{exact:true}).count(),1);
    assert.equal(await omitted.getByText('已移除',{exact:true}).count(),1);
    const bounds=await save.boundingBox();assert.ok(bounds&&bounds.y>=0&&bounds.y+bounds.height<=height);
    assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth),false);
    await page.screenshot({path:`work/acceptance/planning-settings-omitted-${width}.png`,animations:'disabled'});
    await omitted.locator('summary').click();
  }
  await save.click();await dialog.waitFor({state:'hidden'});
  const calls=await page.evaluate(()=>(window as any).__calls);
  assert.equal(calls.length,1);
  assert.equal(calls[0].action,'frame.program.save');
  assert.deepEqual(calls[0].payload.planningReferenceAssetIds,Array.from({length:16},(_,i)=>'a'+i).filter(id=>id!=='a5').reverse(),'保存不重新排序');
  assert.equal('segmentId' in calls[0].payload,false,'只提交规划池，不改现有片段引用');
  assert.equal(await page.getByRole('button',{name:'修改当前片段',exact:true}).isEnabled(),true,'保存后继续入口恢复');
});

test('略过旧引用仍需明确保存；取消不生效，失败保留草稿，运行中只读可关闭', {timeout:30000}, async t=>{
  const page=await fixture(t,{invalidReferences:true,notes:'原要求'}),dialog=page.getByRole('dialog',{name:'规划设置',exact:true});
  await page.getByRole('button',{name:'规划设置',exact:true}).click();await dialog.getByLabel('补充要求').fill('本次修改');
  await dialog.getByRole('button',{name:'取消',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[]);
  await page.getByRole('button',{name:'规划设置',exact:true}).click();assert.equal(await dialog.getByLabel('补充要求').inputValue(),'原要求');
  await dialog.getByText('保存时略过 2 张',{exact:true}).waitFor();
  await dialog.getByLabel('补充要求').fill('失败也保留');await dialog.getByRole('checkbox',{name:'参考素材 1',exact:true}).uncheck();
  const save=dialog.getByRole('button',{name:'使用 14 张并保存',exact:true});
  await page.evaluate(()=>(window as any).__failNextSave=true);await save.click();
  await dialog.getByText('未保存，重试',{exact:true}).waitFor();assert.equal(await dialog.getByLabel('补充要求').inputValue(),'失败也保留');
  assert.equal(await dialog.getByRole('checkbox',{name:'参考素材 1',exact:true}).isChecked(),false);
  await save.click();await dialog.waitFor({state:'hidden'});
  const calls=await page.evaluate(()=>(window as any).__calls);assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);
  await page.evaluate(()=>(window as any).__mode('background'));await page.getByRole('button',{name:'规划设置',exact:true}).click();
  assert.equal(await dialog.getByRole('checkbox').evaluateAll(elements=>elements.every(el=>(el as HTMLInputElement).disabled)),true);
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();await dialog.waitFor({state:'hidden'});
  assert.equal((await page.evaluate(()=>(window as any).__calls)).length,2,'只读关闭不清理引用或生成任务');
});

test('仅剩无效引用时明确清空选择；不自动替选素材或发起生成', {timeout:30000}, async t=>{
  const page=await fixture(t,{invalidReferences:true});await page.getByRole('button',{name:'规划设置',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'规划设置',exact:true});
  for(const checkbox of await dialog.getByRole('checkbox').all())await checkbox.uncheck();
  await dialog.getByRole('button',{name:'清空选择并保存',exact:true}).click();
  const calls=await page.evaluate(()=>(window as any).__calls);assert.equal(calls.length,1);assert.equal(calls[0].action,'frame.program.save');assert.deepEqual(calls[0].payload.planningReferenceAssetIds,[]);
});

for(const reverseReferences of [false,true])test(`同源无效引用不会被隐藏后重新送回后端，顺序${reverseReferences?'反向':'正向'}`, {timeout:30000},async t=>{
  const page=await fixture(t,{invalidReferences:true,sameSourceReferences:true,reverseReferences});await page.getByRole('button',{name:'规划设置',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'规划设置',exact:true});await dialog.getByText('保存时略过 2 张',{exact:true}).waitFor();
  assert.equal(await dialog.getByRole('checkbox',{name:'参考素材 1',exact:true}).isChecked(),true,'失效同源项不能遮掉有效图');
  if(!reverseReferences)await dialog.getByLabel('补充要求').fill('只改备注也不能回填旧引用');
  await dialog.getByRole('button',{name:'使用 15 张并保存',exact:true}).click();
  const calls=await page.evaluate(()=>(window as any).__calls),expected=Array.from({length:16},(_,i)=>'a'+i).filter(id=>id!=='a5');
  assert.equal(calls.length,1);assert.deepEqual(calls[0].payload.planningReferenceAssetIds,reverseReferences?expected.reverse():expected);
});

test('规划设置把素材选择限制在可用的48张容量内', {timeout:30000}, async t=>{
  const page=await fixture(t,{assetCount:49});await page.getByRole('button',{name:'规划设置',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'规划设置',exact:true});
  assert.equal(await dialog.getByRole('button',{name:'保存设置',exact:true}).isEnabled(),false);
  assert.equal(await dialog.getByRole('checkbox').count(),49);
  assert.equal(await dialog.getByRole('checkbox').evaluateAll(items=>items.filter(item=>(item as HTMLInputElement).checked).length),49);
});


test('最后一次轮询同时完成方案并切换编辑器，剩余真实片段仍落入新方案，不重播旧结果', {timeout:30000}, async t=>{
  const page=await fixture(t);await page.evaluate(()=>(window as any).__mode('running'));
  await page.locator('.program-processing-scene[data-motion="running"]').waitFor();
  await page.evaluate(()=>{
    (window as any).__landed=[];
    new MutationObserver(records=>records.forEach(record=>record.addedNodes.forEach(node=>{if(node instanceof HTMLElement&&node.matches('.program-output-flight'))(window as any).__landed.push(node.dataset.segmentId);}))).observe(document.body,{childList:true});
    (window as any).__complete();
  });
  await page.locator('.program-progress-window').waitFor({state:'detached'});
  await page.waitForFunction(()=>(window as any).__landed.length===2);
  assert.deepEqual(await page.evaluate(()=>(window as any).__landed),['s5','s6']);
  assert.equal(await page.locator('.program-segment-index>button').count(),7);
  assert.equal(await page.locator('.program-output-flight').first().evaluate(element=>getComputedStyle(element).pointerEvents),'none');
  await page.waitForFunction(()=>document.querySelectorAll('.program-output-flight').length===0);
  await page.evaluate(()=>(window as any).__complete());
  assert.deepEqual(await page.evaluate(()=>(window as any).__landed),['s5','s6']);
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[],'纯反馈不调用任何生成或保存接口');
});


test('完成落卡中切到精确历史预览立即清理，返回当前不补播', {timeout:30000}, async t=>{
  const page=await fixture(t);await page.evaluate(()=>(window as any).__mode('running'));
  await page.locator('.program-processing-scene[data-motion="running"]').waitFor();
  await page.evaluate(()=>(window as any).__complete());
  await page.locator('.program-output-flight').first().waitFor();
  await page.evaluate(()=>(window as any).__focus({kind:'frame-prompt',programId:'old',id:'s0'}));
  await page.getByRole('region',{name:'历史制作方案预览'}).waitFor();
  assert.equal(await page.locator('.program-output-flight').count(),0);
  await page.evaluate(()=>(window as any).__focus(undefined));
  await page.locator('.program-output').waitFor();
  assert.equal(await page.locator('.program-output-flight').count(),0);
  assert.deepEqual(await page.evaluate(()=>(window as any).__calls),[]);
});
