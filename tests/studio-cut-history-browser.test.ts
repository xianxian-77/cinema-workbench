import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

const root=fileURLToPath(new URL('../',import.meta.url));

test('空路线剪辑可显式采用已有方案，分别恢复时间线和成片，保存失败时保留原草稿',async t=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  const browser=await chromium.launch({executablePath});t.after(()=>browser.close());
  const program=(id:string,version:number,adopted:boolean)=>({id,route:'direct',revision:version,versionNumber:version,segments:[{
    id:'seg-'+id,title:'旧片段 '+id,duration:5,prompt:'晨光',sourceShotIds:[],referenceAssetIds:[],...(adopted?{adoptedTaskId:'take-'+id}:{})}]});
  const a=program('a',1,true),b=program('b',2,false),unused=program('unused',3,false);
  const tasks=[{id:'take-a',kind:'video',targetType:'segment',projectId:'p',targetId:'seg-a',status:'completed',filePath:'take-a.webm',frame:{programId:'a'}}];
  const {outputFiles}=await build({stdin:{resolveDir:path.join(root,'studio-3d/src'),contents:`
    import {editWindow} from './edit-window.js';
    import {openStore,stored} from './studio-data.js';
    import {bindProject} from './production-link.js';
    (async()=>{
      await bindProject('p');
      const db=await openStore();
      const key=id=>['edit-cut',JSON.stringify(['p',id])];
      window.readDraft=id=>stored(db,false,null,key(id));
      await stored(db,true,{clips:[{shot:0,segmentId:'seg-a',take:'take-a',title:'旧片段 a',duration:5,in:1,out:4,volume:.5}],format:'landscape',brief:'旧时间线要求',musicVolume:.35},key('a'));
      if(location.search)await stored(db,true,{file:new Blob(['先前导出'],{type:'video/webm'}),signature:'earlier'},['edit-export',JSON.stringify(['p','b'])]);
      const cut=editWindow(()=>{});
      await cut.open(()=>true,40,40);
    })();
  `},bundle:true,write:false});
  for(const multiple of [false,true]){
    const context=await browser.newContext({reducedMotion:'reduce'}),page=await context.newPage();
    page.setDefaultTimeout(4000);
    let selected:undefined|string;
    const selections:string[]=[];
    const programs=multiple?[a,b,unused]:[a,unused];
    await page.exposeFunction('fixtureCall',async(method:string,{action,payload}:any)=>{
      if(method==='production.asset')return 'data:video/webm,fixture';
      const project={id:'p',title:'剪辑历史',assets:[],aspectRatio:'16:9',frame:{productionRoute:selected?'direct':'previs',selectedProgramId:selected,programs}};
      const state={frame:{...project.frame,programs:[]},program:programs.find(program=>program.id===selected),readySegmentIds:selected==='a'?['seg-a']:[]};
      if(action==='workbench.project')return {selectedProject:project,tasks};
      if(action==='frame.state')return state;
      if(action==='frame.program.select'){
        assert.equal(payload.expectedProgramId,null);assert.equal(payload.expectedRoute,'previs');
        selections.push(payload.programId);selected=payload.programId;return {};
      }
      throw Error(action);
    });
    await page.addInitScript(()=>{(window as any).studio={call:(window as any).fixtureCall}});
    await page.route('http://cut.test/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh"><body></body></html>'}));
    await page.goto('http://cut.test/'+(multiple?'?multiple':''));
    await page.addScriptTag({content:outputFiles[0].text});
    const cut=page.getByRole('dialog',{name:'剪辑',exact:true}),brief=cut.getByLabel('剪辑要求');
    await brief.fill('空路线尚未保存的剪辑要求');
    assert.deepEqual(selections,[]);
    if(multiple){
      await cut.getByRole('button',{name:'选择已有剪辑方案',exact:true}).click();
      const history=page.getByRole('dialog',{name:'选择已有剪辑方案',exact:true});
      assert.deepEqual(await history.locator('[data-version-id]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-version-id'))),['b','a']);
      assert.deepEqual(selections,[]);
      await history.locator('[data-version-id="b"]').click();
      await history.waitFor({state:'hidden'});
      const download=cut.getByRole('link',{name:'下载上次导出',exact:true});await download.waitFor();
      assert.equal(await download.evaluate(async node=>(await fetch((node as HTMLAnchorElement).href)).text()),'先前导出');
      assert.equal(await brief.inputValue(),'');
    }else{
      const restore=cut.getByRole('button',{name:'采用图文方案 V1 并打开剪辑',exact:true});
      await page.evaluate(()=>{
        const transaction=IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction=function(...args){
          if(args[1]==='readwrite'){IDBDatabase.prototype.transaction=transaction;throw Error('无法写入测试草稿')}
          return transaction.apply(this,args);
        };
      });
      await restore.click();await cut.getByText('无法写入测试草稿',{exact:true}).waitFor();assert.deepEqual(selections,[]);
      await restore.click();await cut.locator('.cut-strip strong').getByText('旧片段 a',{exact:true}).waitFor();
      assert.equal(await brief.inputValue(),'旧时间线要求');
      assert.equal(await cut.getByLabel('入点（秒）').inputValue(),'1');
      assert.equal(await cut.getByLabel('出点（秒）').inputValue(),'4');
      assert.equal(await restore.count(),0);
    }
    assert.deepEqual(selections,[multiple?'b':'a']);
    assert.equal(await page.evaluate(async()=>(await (window as any).readDraft(null)).brief),'空路线尚未保存的剪辑要求');
    assert.equal(await page.evaluate(async()=>(await (window as any).readDraft('a')).brief),'旧时间线要求');
    await context.close();
  }
});
