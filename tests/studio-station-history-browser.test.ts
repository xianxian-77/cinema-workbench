import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {classroomStageSheet} from './helpers/frame-stage-sheet-fixture';
import {findHeadlessShell} from './helpers/environment';

const root=fileURLToPath(new URL('../',import.meta.url));

test('已完成项目切换空白模路线、采用旧分场后，制片楼仍可进入原有工位并查看已有角色', {timeout:60000},async t=>{
  const output=await mkdtemp(path.join(tmpdir(),'studio-station-history-'));
  t.after(()=>rm(output,{recursive:true,force:true}));
  const {buildStudio3D}=await import(pathToFileURL(path.join(root,'scripts/build-studio-3d.mjs')).href);
  await buildStudio3D(root,path.relative(root,output));
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  const browser=await chromium.launch({executablePath,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1120,height:760},reducedMotion:'reduce'});
  page.setDefaultTimeout(5000);
  const script='女孩走进教室，打开窗户。';
  const candidates=['旧剧本分场',script].map((sourceText,i)=>({id:'board-'+i,createdAt:'2026-11-01',sourceText,stageSheet:classroomStageSheet(),
    sourceUnits:[],settings:{count:1,targetDurationSec:5},output:{shots:[],scenes:[{id:'s1'}]}}));
  const segments=[1,2].map(i=>({id:'seg-'+i,title:'已完成片段 '+i,order:i,duration:5,prompt:'清晨窗边 '+i,sourceShotIds:[],referenceAssetIds:[],adoptedTaskId:'take-'+i}));
  const program={id:'finished-direct',revision:1,versionNumber:1,route:'direct',scriptText:script,createdAt:'',segments};
  const actor={id:'actor',kind:'character',name:'窗边的女孩',description:'蓝色外套',prompt:'蓝色外套',adoptedRevisionId:'image-1',revisions:[{id:'image-1',number:1,imagePath:'girl.png',prompt:'蓝色外套',createdAt:''}]};
  const project={id:'film',title:'两条路线',script,scriptRevisions:[],references:[],assets:[actor],shots:[{id:'shot',title:'教室',assetIds:['actor']}],
    frame:{version:1,productionRoute:'direct',selectedProgramId:'finished-direct' as string|undefined,programs:[program],selectedBreakdownId:'board-1',breakdownCandidates:candidates,assetReferences:{}}};
  const empty={...project,id:'empty',title:'新项目',script:'',assets:[],shots:[],frame:{...project.frame,selectedProgramId:undefined,programs:[],selectedBreakdownId:undefined,breakdownCandidates:[]}};
  const tasks=segments.map((segment,i)=>({id:segment.adoptedTaskId,projectId:project.id,kind:'video',targetType:'segment',targetId:segment.id,status:'completed',filePath:'saved-'+i+'.mp4',createdAt:'2026-11-01',frame:{programId:program.id}}));
  const writes:string[]=[];
  await page.exposeFunction('fixtureCall',async(method:string,data:any={})=>{
    if(method==='production.asset')return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBU0AAAAASUVORK5CYII=';
    if(method!=='production.call')return {};
    const {action,payload}=data,record=payload?.projectId==='empty'?empty:project;
    const films=record===empty?[]:tasks;
    const state=()=>({frame:{...record.frame,programs:[]},program:record.frame.programs.find(item=>item.id===record.frame.selectedProgramId),
      breakdownAvailable:record.frame.selectedBreakdownId==='board-1',readySegmentIds:record.frame.selectedProgramId?segments.map(s=>s.id):[],
      ready:{script:!!record.script,shots:record.frame.selectedBreakdownId==='board-1',assets:!!record.assets.length,prompts:!!record.frame.selectedProgramId}});
    if(action==='workbench.project')return {selectedProject:record,tasks:films};
    if(action==='frame.state')return state();
    if(action==='workbench.projectActivity')return {tasks:films,batches:[]};
    if(action==='workbench.shell')return {projects:[project,empty]};
    if(action==='frame.route.set'){
      writes.push(action);project.frame.productionRoute=payload.route;
      project.frame.selectedProgramId=project.frame.programs.find(item=>item.route===payload.route)?.id;
      return state();
    }
    if(action==='frame.script.breakdown.select'){
      writes.push(action);project.frame.selectedBreakdownId=payload.candidateId;project.shots=[];
      return project;
    }
    if(action==='frame.library.read')return {expectedRevision:'1',total:0,requirementTotal:0,entries:[],requirements:[],matches:[],operations:[]};
    if(action==='storage.assetUploadState')return 'available';
    if(action==='tasks.list')return {tasks:films,total:films.length};
    if(action==='settings.get')return {image:{},video:{}};
    if(action?.includes('generate'))throw Error('测试不应提交生成任务：'+action);
    return {};
  });
  await page.addInitScript(()=>{(window as any).studio={call:(window as any).fixtureCall}});
  const index=pathToFileURL(path.join(output,'studio-3d/index.html')).href;
  const lift=(station:string)=>page.locator('#lift [data-station="'+station+'"]');
  const openFloor=page.locator('#scene canvas');
  async function atFinishedFloor(){
    await page.waitForFunction(()=>document.querySelector('#scene canvas')?.getAttribute('data-open-floor')==='5');
    for(const station of ['assets','prompts','video','edit'])assert.equal(await lift(station).isEnabled(),true,station);
  }
  async function visit(station:string,machine:string){
    await lift(station).click();await page.getByRole('button',{name:machine,exact:true}).click();
  }
  await page.goto(index+'#studio/film');await atFinishedFloor();
  await visit('prompts','选择制作方案');
  const scheme=page.locator('.prompt-window[open]');
  await scheme.locator('[data-scheme=previs]').click();
  await scheme.locator('[data-scheme=previs][aria-pressed=true]').waitFor();
  assert.equal(project.frame.selectedProgramId,undefined);
  await scheme.locator('.exit').click();
  await visit('edit','打开剪辑屏幕');
  await page.getByRole('button',{name:'关闭剪辑浮窗'}).click();
  // A new local profile must reconstruct access from the retained episode history.
  await page.evaluate(()=>localStorage.clear());await page.reload();await atFinishedFloor();
  await visit('shots','打开场次板');
  const board=page.locator('.board-window[open]');
  await board.getByRole('button',{name:'打开分场历史版本'}).click();
  const history=page.getByRole('dialog',{name:'分场历史版本'});
  await history.locator('[data-version-id="board-0"]').click();
  await history.locator('[data-version-id="board-0"][data-adopted]').waitFor();
  await history.getByRole('button',{name:'关闭历史版本'}).click();
  await board.getByRole('button',{name:'关闭分场浮窗'}).click();
  assert.equal(project.frame.selectedBreakdownId,'board-0');assert.equal(project.shots.length,0);
  await visit('video','打开摄影机');
  await page.locator('.video-window[open] .script-head .exit').click();
  await page.reload();await atFinishedFloor();
  await visit('assets','打开资产柜');
  const cabinet=page.locator('.asset-window[open]');
  await cabinet.getByRole('button',{name:'预览原图 · 窗边的女孩',exact:true}).waitFor();
  await cabinet.getByRole('button',{name:'关闭资产浮窗'}).click();
  await page.goto(index+'#studio/empty');
  await page.waitForFunction(()=>document.querySelector('#scene canvas')?.getAttribute('data-open-floor')==='1');
  assert.equal(await lift('edit').isDisabled(),true);
  assert.equal(await openFloor.getAttribute('data-open-floor'),'1');
  assert.deepEqual(writes,['frame.route.set','frame.script.breakdown.select']);
});
