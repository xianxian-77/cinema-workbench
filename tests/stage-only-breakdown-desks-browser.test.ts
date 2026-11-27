import test from 'node:test';
import assert from 'node:assert/strict';
import {access,readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

const root=fileURLToPath(new URL('../',import.meta.url));
const fixture=`
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Context} from './src/renderer/production/shared';
import {FrameShots} from './src/renderer/production/frame/FrameScript';
import {FrameProgram} from './src/renderer/production/frame/FrameProgram';
import {boardWindow} from './studio-3d/src/board-window';
import {bindProject} from './studio-3d/src/production-link';
import {saveProductionScript,syncManuscript} from './studio-3d/src/production-script';
import {startProductionPlan} from './studio-3d/src/native-shots';
import {unlockedLevel} from './studio-3d/src/floor-progress';
import {schemeFailureDetails,schemeRecovery} from './studio-3d/src/scheme-generation';
import {mountSessionTasks,trackJob} from './studio-3d/src/task-indicator';

const settings={count:1,targetDurationSec:40,density:'balanced',pacing:{stage_weights:[50,50]}};
const script='雨停后，门打开了。';
const stageSheet={worldStyle:'湿润的木质微缩布景',synopsis:{time:'清晨',location:'旧屋',events:'门打开。'+'来人站在旧屋门外，望向长廊尽头的灯光。'.repeat(85),lighting:'侧光照在地板上',environment:'潮湿的门槛'},
  locations:[{name:'入口',space:'低矮走廊',details:'黄铜门框'},{name:'楼梯间',space:'旋转楼梯',details:'木扶手'}],
  props:[{name:'门',form:'窄木板',functionDetails:'把手向下压'}],
  stages:Array.from({length:11},(_,index)=>({name:index===0?'雨停':index===10?'门开':'过渡 '+index,
    event:index===10?'等候的人推门而入':'门内传来脚步',
    visual:index===10?'门内亮起一盏灯':'雨水沿门框下滑',
    performance:index===10?'她停在门口，说：“我回来了。”'+'她等着门内的人回应。'.repeat(30):'一手撑门',sourceIds:['S001']}))};
const preparedShot={id:'prepared',order:1,visual:'制作兼容镜头',action:'制作兼容镜头',scene_id:'scene',source_ids:['S001'],dialogue:[],sound:[]};
const candidate={id:'candidate',title:'分场稿',sourceText:script,scriptSignature:'source-only',settings,stageSheet,
  output:{characters:[{name:'兼容角色'}],scenes:stageSheet.stages.map((stage,index)=>({id:'scene-'+index,heading:stage.name})),shots:[]}};
let project={id:'stage-desk',title:'测试项目',script,shots:[],assets:[{id:'role',kind:'character',name:'角色母图',adoptedRevisionId:'a1',revisions:[{id:'a1',imagePath:'role.png'}]}],
  frame:{programs:[],scriptSettings:settings,breakdownCandidates:[candidate],routePlanning:{direct:{notes:'',referenceAssetIds:['role']}}}};
const calls=[];
const state=()=>({frame:project.frame,breakdownAvailable:project.frame.selectedBreakdownId===candidate.id});
function adopt(){project={...project,frame:{...project.frame,selectedBreakdownId:candidate.id}};return project;}
function prepare(){project={...project,shots:[preparedShot],frame:{...project.frame,breakdownCandidates:[{...candidate,output:{...candidate.output,shots:[preparedShot]}}]}};return project;}
window.studio.call=async (_, {action,payload})=>{
  calls.push({action,payload});
  if(action==='workbench.project')return {selectedProject:structuredClone(project)};
  if(action==='frame.state')return structuredClone(state());
  if(action==='frame.script.draft'){
    project={...project,frame:{...project.frame,scriptSettings:{count:1,...payload.timing}}};return structuredClone(project);
  }
  if(action==='frame.program.generate')return {id:'job'};
  throw Error(action);
};

function Fixture(){
  const [selected,setSelected]=useState(project),[page,setPage]=useState('shots');
  window.testDesk.setPage=setPage;
  window.testDesk.prepare=()=>setSelected(prepare());
  const run=async(action,payload)=>{
    calls.push({action,payload});
    if(action==='frame.script.breakdown.select'){const next=adopt();setSelected(next);return next;}
    if(action==='frame.program.generate')return {id:'job'};
    throw Error(action);
  };
  const context={project:selected,act:run,busy:'',tasks:[],batches:[],settings:{},dirty(){},hasUnsaved:()=>false,goToStage(){}};
  return <Context.Provider value={context}>{page==='shots'?<FrameShots breakdownAvailable={state().breakdownAvailable} onNext={async()=>setPage('prompts')}/>:<FrameProgram state={state()} run={run}/>}</Context.Provider>;
}
const board=boardWindow(()=>{});
window.testDesk={calls,openBoard:async()=>{await bindProject(project.id);await board.open(()=>true,40,40);},
  reportFailure:async()=>{
    await bindProject(project.id);
    const host=document.createElement('aside');document.body.append(host);mountSessionTasks(host,()=>{},{expand:true});
    const settings={route:'direct',continuity:'previous'},job={id:'failed-job',status:'failed',phase:'repairing',segmentIndex:1,completedSegments:1,totalSegments:3,planningStorySignature:'old'};
    const chain={id:job.id,settings},state={promptTask:job,planningStorySignature:'old'};
    const recovery=schemeRecovery(state,chain,settings);
    const error=Object.assign(Error('当前阶段校验未通过：'+JSON.stringify([{path:'/timeline/0',message:'图片编号不在本段内。'}])),{schemeRecovery:recovery});
    await trackJob({station:'prompts',title:'图文方案 · 生成提示词',projectId:project.id,scheme:true},async()=>{throw error;}).catch(()=>{});
    const changed=schemeRecovery({...state,planningStorySignature:'new'},chain,settings);
    return schemeFailureDetails(error,changed);
  },
  start:async()=>{await bindProject(project.id);return {level:await unlockedLevel(project),job:await startProductionPlan({projectId:project.id},null,['role'],{route:'direct'})};},
  saveTiming:async()=>{
    const before=await syncManuscript(null,project);
    const next=await saveProductionScript(project,{...before.source,density:'紧凑',duration:70,weights:[100,0]},false,()=>{});
    const after=await syncManuscript(null,next);
    return {same:JSON.stringify(before.current)===JSON.stringify(after.current),adopted:after.book.adopted,stages:after.current.stageSheet.stages.length,duration:after.source.duration,density:after.source.density};
  }};
createRoot(document.getElementById('root')).render(<Fixture/>);
`;

test('stage sheet stays adopted across timing edits and planning preparation in React and 3D',async t=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  if(!await access(executablePath).then(()=>true,()=>false)){t.skip('Local Chromium is not installed');return;}
  const bundle=await build({stdin:{contents:fixture,resolveDir:root,loader:'tsx'},bundle:true,write:false,format:'iife',jsx:'automatic',loader:{'.css':'empty'}});
  const css=(await Promise.all(['studio-3d/studio.css','studio-3d/workstation-ui.css','src/renderer/production/frame/shots-desk.css'].map(file=>readFile(path.join(root,file),'utf8')))).join('\n');
  const browser=await chromium.launch({executablePath});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1200,height:850},reducedMotion:'reduce'});
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(5000);
  await page.route('**/*',route=>route.request().isNavigationRequest()?route.fulfill({contentType:'text/html',body:`<style>${css}</style><div id="root"></div><script>window.studio={call(){}}</script>`}):route.abort());
  await page.goto('http://localhost/');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const react=page.locator('.stage-breakdown-body'),native=page.locator('.board-window[open] .board-stage-sheet');
  const headings=['世界观＋风格概念','故事梗概','场景','道具','分场段落'];
  await page.getByText('预览 · 未采用',{exact:true}).waitFor();
  assert.deepEqual(await react.locator('h3').allTextContents(),headings);
  assert.deepEqual(await react.locator('section').nth(1).locator('dt').allTextContents(),['时间：','地点：','事件：','光影画面参数：','环境具象状态：']);
  assert.deepEqual(await react.locator('section').nth(2).locator('dt').allTextContents(),Array(2).fill(['名称：','空间：','绘图可视细节：']).flat());
  assert.deepEqual(await react.locator('section').nth(3).locator('dt').allTextContents(),['名称：','形态：','功能可视化细节：']);
  assert.deepEqual((await react.locator('section').nth(4).locator('dt').allTextContents()).slice(0,3),['核心事件：','画面可视描述：','角色表演姿态：']);
  assert.equal(await react.locator('h4').first().innerText(),'阶段一｜雨停');
  assert.equal(await react.locator('h4').last().innerText(),'阶段十一｜门开');
  const displayedText=await react.textContent();

  await page.getByRole('button',{name:'采用此拆解方案',exact:true}).click();
  await page.getByText('当前采用',{exact:true}).waitFor();
  await page.evaluate(()=>(window as any).testDesk.openBoard());
  await native.waitFor();
  await page.locator('.board-window[open]').getByRole('button',{name:'前往制作方案',exact:true}).waitFor();
  const nav=native.getByRole('navigation',{name:'分场段落'});
  const current=native.getByRole('article',{name:'当前分场'});
  const first=nav.getByRole('button',{name:/雨停/}),last=nav.getByRole('button',{name:/门开/});
  assert.equal(await nav.getByRole('button').count(),11);
  assert.equal(await first.getAttribute('aria-pressed'),'true');
  assert.match(await current.locator('h3').innerText(),/雨停/);
  assert.deepEqual(await current.locator('h4').allTextContents(),['核心事件','画面可视描述','角色表演姿态']);
  assert.match(await current.innerText(),/门内传来脚步/);
  await last.focus();
  await page.keyboard.press('Enter');
  assert.equal(await first.getAttribute('aria-pressed'),'false');
  assert.equal(await last.getAttribute('aria-pressed'),'true');
  assert.match(await current.locator('h3').innerText(),/门开/);
  const lastStageText=await current.innerText();
  for(const text of ['等候的人推门而入','门内亮起一盏灯','我回来了'])assert.ok(lastStageText.includes(text));
  assert.doesNotMatch(lastStageText,/门内传来脚步/);
  const notes=native.getByRole('complementary',{name:'分场设定'});
  const reader=page.getByRole('dialog',{name:'阅读分场设定',exact:true});
  const body=reader.getByRole('article',{name:'设定正文'});
  const world=notes.getByRole('button',{name:/世界观＋风格概念/});
  const story=notes.getByRole('button',{name:/故事梗概/});
  assert.equal(await notes.getByRole('button').count(),4);
  assert.doesNotMatch(await notes.innerText(),/湿润的木质微缩布景|门打开|侧光照在地板上/);
  const summaryHeight=await notes.evaluate(el=>el.clientHeight);
  await world.click();
  assert.match(await body.innerText(),/湿润的木质微缩布景/);
  await reader.getByRole('button',{name:/故事梗概/}).click();
  let storyText=await body.innerText();
  assert.match(storyText,/门打开。/);
  assert.match(await reader.innerText(),/清晨/);
  assert.match(await reader.innerText(),/旧屋/);
  assert.doesNotMatch(storyText,/侧光照在地板上|潮湿的门槛/);
  await reader.getByRole('button',{name:/光影画面参数/}).click();
  assert.match(await body.innerText(),/侧光照在地板上/);
  assert.doesNotMatch(await body.innerText(),/门打开。|潮湿的门槛/);
  await reader.getByRole('button',{name:/环境具象状态/}).click();
  assert.match(await body.innerText(),/潮湿的门槛/);
  await reader.getByRole('button',{name:/场景/}).click();
  assert.match(await body.innerText(),/低矮走廊/);
  assert.match(await body.innerText(),/黄铜门框/);
  await reader.getByRole('button',{name:/楼梯间/}).click();
  assert.match(await body.innerText(),/木扶手/);
  assert.doesNotMatch(await body.innerText(),/黄铜门框/);
  await reader.getByRole('button',{name:/道具/}).click();
  assert.match(await body.innerText(),/窄木板/);
  assert.match(await body.innerText(),/把手向下压/);
  await page.keyboard.press('Escape');
  await reader.waitFor({state:'hidden'});
  assert.equal(await world.evaluate(el=>el===document.activeElement),true);
  assert.equal(await notes.evaluate(el=>el.clientHeight),summaryHeight);
  assert.equal(await last.getAttribute('aria-pressed'),'true');
  await page.setViewportSize({width:390,height:640});
  await story.evaluate(el=>el.scrollIntoView({block:'center'}));
  const scrollPane=page.locator('.board-window[open]>.script-content');
  const leftAt=await scrollPane.evaluate(el=>el.scrollTop);
  assert.ok(leftAt>0,'测试应从已有滚动位置打开阅读器');
  await story.click();
  assert.match(await body.innerText(),/潮湿的门槛/);
  await reader.getByRole('combobox',{name:'选择设定条目'}).selectOption({label:'事件'});
  storyText=await body.innerText();
  assert.equal(storyText.split('旧屋门外').length-1,85);
  assert.ok(await reader.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'窄屏阅读器不应横向溢出');
  const narrowBox=await reader.boundingBox();
  assert.ok(narrowBox&&narrowBox.x>=0&&narrowBox.x+narrowBox.width<=391);
  await body.hover();
  await page.mouse.wheel(0,460);
  await page.waitForFunction(()=>document.querySelector('article[aria-label="设定正文"]')!.scrollTop>0);
  const readAt=await body.evaluate(el=>el.scrollTop);
  const itemPicker=reader.getByRole('combobox',{name:'选择设定条目'});
  await itemPicker.selectOption({label:'光影画面参数'});
  assert.equal(await body.evaluate(el=>el.scrollTop),0);
  await itemPicker.selectOption({label:'事件'});
  assert.equal(await body.evaluate(el=>el.scrollTop),readAt);
  await reader.getByRole('button',{name:'关闭设定阅读器'}).click();
  await reader.waitFor({state:'hidden'});
  assert.equal(await story.evaluate(el=>el===document.activeElement),true);
  assert.equal(await scrollPane.evaluate(el=>el.scrollTop),leftAt);
  assert.equal(await last.getAttribute('aria-pressed'),'true');
  await story.click();
  assert.equal(await body.evaluate(el=>el.scrollTop),readAt);
  await page.keyboard.press('Escape');
  await reader.waitFor({state:'hidden'});
  await first.click();
  assert.match(await current.locator('h3').innerText(),/雨停/);
  assert.ok(await native.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'窄窗口的分场内容不应横向溢出');
  await page.setViewportSize({width:1200,height:850});
  await page.getByRole('button',{name:'关闭分场浮窗'}).click();
  await page.getByRole('button',{name:'进入资产',exact:true}).click();
  await page.getByRole('button',{name:'生成制作方案',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>(window as any).testDesk.start()),{level:2,job:{id:'job'}});
  assert.deepEqual(await page.evaluate(()=>(window as any).testDesk.saveTiming()),{same:true,adopted:'candidate',stages:11,duration:70,density:'紧凑'});
  const calls=await page.evaluate(()=>(window as any).testDesk.calls);
  assert.deepEqual(calls.filter(({action}:{action:string})=>action==='frame.program.generate').map(({payload}:{payload:object})=>payload),[
    {notes:'',referenceAssetIds:['role']},{projectId:'stage-desk',referenceAssetIds:['role'],schemeSettings:{route:'direct'}},
  ]);
  assert.equal(calls.filter(({action}:{action:string})=>action==='frame.script.breakdown').length,0);
  assert.equal(calls.filter(({action}:{action:string})=>action==='frame.script.draft').length,1);

  await page.evaluate(()=>{const desk=(window as any).testDesk;desk.prepare();desk.setPage('shots');});
  await react.waitFor();
  assert.equal(await react.textContent(),displayedText);
  await page.evaluate(()=>(window as any).testDesk.openBoard());
  await native.waitFor();
  assert.equal(await nav.getByRole('button').count(),11);
  await last.click();
  assert.equal(await current.innerText(),lastStageText);
  assert.equal(await page.getByRole('navigation',{name:'分场镜序'}).count(),0);
  assert.equal(await page.getByText(/制作兼容镜头|兼容角色/).count(),0);
  const changed=await page.evaluate(()=>(window as any).testDesk.reportFailure());
  const recent=page.getByRole('list').filter({hasText:'图文方案 · 生成提示词'});
  assert.match(await recent.innerText(),/第 2 段校验.*镜头 1：图片编号不在本段内。.*已保存 1 \/ 3 段.*从第 2 段继续/s);
  assert.match(changed.summary,/重新生成/);
  assert.match(changed.reasons.join('\n'),/剧本、分场或制作参数已变化/);
  assert.deepEqual(errors,[]);
});
