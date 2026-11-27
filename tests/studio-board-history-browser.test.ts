import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

const root=fileURLToPath(new URL('../',import.meta.url));

test('三维分场在原窗口上浏览版本历史并直接采用',async t=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  const output=await mkdtemp(path.join(tmpdir(),'studio-board-history-'));t.after(()=>rm(output,{recursive:true,force:true}));
  await build({stdin:{contents:"import {boardWindow} from './board-window.js';import {bindProject} from './production-link.js';bindProject('demo').then(()=>{const board=boardWindow(()=>{});window.openBoard=()=>board.open(()=>true,40,40);document.getElementById('open').onclick=window.openBoard;window.openBoard()});",resolveDir:path.join(root,'studio-3d/src')},bundle:true,outfile:path.join(output,'board.js')});
  const styles=['studio.css','workstation-ui.css','control-feedback.css'];
  await Promise.all(styles.map(name=>copyFile(path.join(root,'studio-3d',name),path.join(output,name))));
  await writeFile(path.join(output,'index.html'),'<html lang="zh"><head><meta charset="utf-8">'+styles.map(name=>'<link rel="stylesheet" href="'+name+'">').join('')+'</head><body><button id="open">打开分场</button><script src="board.js"></script></body></html>');
  const browser=await chromium.launch({executablePath});t.after(()=>browser.close());
  const page=await browser.newPage();page.setDefaultTimeout(5000);
  const errors:string[]=[],dialogs:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',async dialog=>{dialogs.push(dialog.message());await dialog.dismiss()});
  t.after(()=>assert.deepEqual(errors,[]));
  await page.addInitScript({content:`
    window.project={id:'demo',title:'测试项目',script:'新的剧本正文',scriptRevisions:[],assets:[],shots:[{id:'current-shot',order:1,title:'当前镜头',scriptSegment:'新的剧本正文',duration:5,prompt:'当前',action:'当前',assetIds:[],stale:false}],timeline:[],references:[],musicVolume:0,createdAt:'',updatedAt:'',frame:{version:1,selectedBreakdownId:'old2',programs:[]}};
    window.project.frame.breakdownCandidates=[1,2,3].map(n=>({id:'old'+n,title:'旧稿分场 '+n,createdAt:'2026-11-18T00:00:0'+n+'Z',scriptSignature:'old-signature-'+n,sourceText:'旧的剧本正文 '+n,sourceUnits:[{id:'S00'+n,text:'旧的剧本正文 '+n}],settings:{count:1,targetDurationSec:5,density:'balanced',pacing:{stage_weights:[100]}},output:{schema_version:'1.0',title:'旧稿 '+n,logline:'',estimated_duration_sec:5,characters:[],locations:[],props:[],scenes:[{id:'SC00'+n,heading:'旧场 '+n,location_id:null,character_ids:[],prop_ids:[],source_ids:['S00'+n],action:'旧动作 '+n,dialogue:[],sound:[]}],shots:[{id:'SH00'+n,scene_id:'SC00'+n,source_ids:['S00'+n],stage:1,duration_sec:5,shot_size:'中景',camera_angle:'平视',camera_movement:'固定',location_id:null,character_ids:[],prop_ids:[],visual:'旧动作 '+n,dialogue:[],sound:[],continuity:'保持'}],notes:[]}}));
    window.project.frame.breakdownCandidates[1].settings.targetDurationSec=6;
    window.__historyCalls=[];
    window.studio={call:async(key,data)=>{if(key==='production.call'){const {action,payload}=data;window.__historyCalls.push({action,payload});if(action==='workbench.project')return {selectedProject:structuredClone(window.project)};if(action==='frame.state'){const selected=window.project.frame.selectedBreakdownId;return {ready:{script:true,shots:selected==='old1'},breakdownAvailable:selected==='old1'}}if(action==='frame.script.breakdown.select'){const candidate=window.project.frame.breakdownCandidates.find(item=>item.id===payload.candidateId);if(!candidate)throw Error('missing candidate');window.project.frame.selectedBreakdownId=candidate.id;window.project.shots=candidate.output.shots.map((shot,index)=>({id:shot.id,order:index+1,title:shot.visual,scene:candidate.output.scenes.find(scene=>scene.id===shot.scene_id)?.heading||'',scriptSegment:candidate.sourceUnits.find(unit=>unit.id===shot.source_ids[0])?.text||'',prompt:shot.visual,action:shot.visual,duration:shot.duration_sec,assetIds:[],stale:false}));return structuredClone(window.project)}throw Error(action)}if(key==='bootstrap')return {settings:{},skills:[],jobs:[],releases:[],dependencies:[],version:'test'};throw Error(key)}};
  `});
  await page.goto(pathToFileURL(path.join(output,'index.html')).href);
  const board=page.locator('.board-window[open]').first();
  const launch=board.getByRole('button',{name:'打开分场历史版本',exact:true});
  const history=page.getByRole('dialog',{name:'分场历史版本',exact:true});
  await t.test('分场及历史窗口本身不显示焦点外框，键盘操作焦点仍可辨认',async()=>{
    const exit=board.getByRole('button',{name:'关闭分场浮窗'});
    await launch.waitFor();
    assert.equal(await exit.evaluate(button=>button===document.activeElement),true);
    await exit.press('Tab');
    for(const dialog of [board,history]){
      if(dialog===history){await launch.focus();await launch.press('Enter');await history.waitFor();}
      const focus=await dialog.evaluate(node=>{
        (node as HTMLDialogElement).focus();
        return {focused:node===document.activeElement,outline:getComputedStyle(node).outlineStyle};
      });
      assert.deepEqual(focus,{focused:true,outline:'none'});
    }
    await page.keyboard.press('Escape');
    await history.waitFor({state:'hidden'});
    const active=await launch.evaluate(button=>({focused:button===document.activeElement,visible:button.matches(':focus-visible'),
      color:getComputedStyle(button).outlineColor,style:getComputedStyle(button).outlineStyle}));
    assert.deepEqual(active,{focused:true,visible:true,color:'rgb(0, 0, 0)',style:'dashed'});
  });
  await t.test('剧本已修改时保留上次所选的正文，历史图标打开版本浮窗',async()=>{
    await launch.waitFor();
    assert.equal(await launch.textContent(),'');
    assert.equal(await launch.locator('svg').count(),1);
    await board.locator('.board-action').getByText('旧动作 2',{exact:true}).waitFor();
    assert.equal(await board.getByText(/历史分场 · V|当前采用的分场基于旧稿/).count(),0);
    assert.equal(await board.getByRole('heading',{name:'本版调整记录'}).count(),0);
    assert.equal(await board.locator('.board-history-list, [data-version-id]').count(),0);
    await page.evaluate(()=>{(window as any).stationLinks=[];window.addEventListener('studio:station-link',e=>(window as any).stationLinks.push((e as CustomEvent).detail.id))});
    await launch.click();
    assert.equal(await board.evaluate(node=>node.matches('dialog:modal')),true);
    assert.equal(await history.evaluate(node=>node.matches('dialog:modal')),true);
    assert.deepEqual(await history.locator('[data-version-id]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-version-id'))),['old3','old2','old1']);
    await history.locator('.board-sheet').getByText('旧动作 2',{exact:true}).waitFor();
    assert.match(await history.locator('[data-version-id="old2"]').innerText(),/基于旧稿/);
    await history.getByText(/设定 6 秒，本版 5 秒/).waitFor();
    assert.equal(await history.locator('[data-adopted]').count(),0);
    assert.equal(await page.evaluate(()=>(window as any).__historyCalls.some((call:any)=>call.action==='frame.script.breakdown.select')),false);
    await page.keyboard.press('Escape');
    await history.waitFor({state:'hidden'});
    assert.equal(await launch.evaluate(node=>node===document.activeElement),true);
    await board.locator('.board-action').getByText('旧动作 2',{exact:true}).waitFor();
    assert.equal(await board.locator('.board-history-list, [data-version-id]').count(),0);

    await launch.click();
    await history.locator('[data-version-id="old1"]').click();
    await history.locator('[data-version-id="old1"][data-adopted]').waitFor();
    await history.locator('.board-sheet').getByText('旧动作 1',{exact:true}).waitFor();
    await history.getByRole('button',{name:'关闭历史版本',exact:true}).click();
    await board.locator('.board-sheet').getByText('旧动作 1',{exact:true}).waitFor();
    assert.equal(await board.getByText(/历史分场 · V|当前采用的分场基于旧稿/).count(),0);
    assert.equal(await launch.evaluate(node=>node===document.activeElement),true);
    const calls=await page.evaluate(()=>(window as any).__historyCalls.filter((call:any)=>call.action==='frame.script.breakdown.select'));
    assert.deepEqual(calls,[{action:'frame.script.breakdown.select',payload:{projectId:'demo',candidateId:'old1'}}]);
    assert.equal(await page.evaluate(()=>(window as any).project.frame.selectedBreakdownId),'old1');
    assert.deepEqual(await page.evaluate(()=>(window as any).stationLinks),[]);
    assert.deepEqual(dialogs,[]);
  });

  await t.test('采用历史分场时版本行和预览区域保持原有位置和大小',async()=>{
    await board.getByRole('button',{name:'打开分场历史版本',exact:true}).click();
    const history=page.getByRole('dialog',{name:'分场历史版本',exact:true});
    const selected=history.locator('[data-version-id="old2"]');
    const geometry=()=>history.evaluate(panel=>[panel,...panel.querySelectorAll('.version-history-list, .version-history-preview, .version-history-row, [data-version-id] > :is(strong, span:not(.version-check), time)')].map(node=>{
      const {x,y,width,height}=node.getBoundingClientRect();
      return {x,y,width,height};
    }));
    const bounds=await geometry();
    await page.evaluate(()=>{
      const host=window as any,call=host.studio.call;
      host.studio.call=async (key:any,data:any)=>{
        if(data?.action==='frame.script.breakdown.select'&&data.payload.candidateId==='old2'){
          await new Promise(resolve=>{host.finishHistorySelection=resolve});
        }
        return call(key,data);
      };
    });
    await selected.click();
    await page.waitForFunction(()=>typeof (window as any).finishHistorySelection==='function');
    try{
      try{
        assert.equal(await selected.getAttribute('aria-busy'),'true');
        assert.deepEqual(await geometry(),bounds);
        await history.locator('.version-history-preview .board-action').getByText('旧动作 2',{exact:true}).waitFor();
      }finally{
        await page.evaluate(()=>(window as any).finishHistorySelection());
      }
      await selected.locator('.version-check').waitFor();
      assert.deepEqual(await geometry(),bounds);
      assert.equal(await page.evaluate(()=>(window as any).project.frame.selectedBreakdownId),'old2');
    }finally{
      await history.locator('[data-version-id="old2"]:not([aria-busy])').waitFor();
      const original=history.locator('[data-version-id="old1"]');
      await original.press('Enter');
      await original.locator('.version-check').waitFor();
      await history.getByRole('button',{name:'关闭历史版本',exact:true}).click();
    }
  });

  await t.test('五个同名场次仍分别显示，时间轴切换时展开对应场次',async()=>{
    await board.getByRole('button',{name:'关闭分场浮窗'}).click();
    await page.setViewportSize({width:855,height:600});
    await page.evaluate(()=>{
      const host=window as any,project=host.project;
      const candidate=project.frame.breakdownCandidates.find((item:any)=>item.id==='old1');
      candidate.sourceText=project.script;
      candidate.output.scenes=[5,7,12,19,7].map((_seconds,index)=>({id:'scene-'+index,heading:'水池 · 日间'}));
      candidate.output.shots=candidate.output.scenes.map((scene:any,index:number)=>({id:'shot-'+index,scene_id:scene.id,stage:index+1,duration_sec:[5,7,12,19,7][index],source_ids:[],dialogue:[],sound:[],visual:'镜头动作 '+index}));
      const action='水面反光逐渐铺开，角色在水池边停顿，然后跟随声音转向左侧。'.repeat(3);
      project.shots=candidate.output.shots.map((shot:any,index:number)=>({id:'adopted-'+index,sourceBreakdownShotId:shot.id,scene:'水池 · 日间',scriptSegment:project.script,action,duration:shot.duration_sec,narrativeStage:shot.stage,assetIds:[]}));
    });
    await page.getByRole('button',{name:'打开分场',exact:true}).click();
    const nav=board.getByRole('navigation',{name:'分场镜序'}),scenes=nav.locator('.board-scene');
    await scenes.nth(4).waitFor();
    assert.deepEqual(await scenes.locator('summary strong').allTextContents(),['第 1 场 · 建立','第 2 场 · 推进','第 3 场 · 变化','第 4 场 · 高潮','第 5 场 · 余韵']);
    assert.deepEqual(await scenes.locator('summary .board-shot-time').allTextContents(),['5 秒','7 秒','12 秒','19 秒','7 秒']);
    assert.equal(await nav.locator('details[open]').count(),1);
    const slider=board.getByRole('slider',{name:'按时长浏览分场镜头'});
    await slider.press('End');
    assert.equal(await scenes.nth(4).evaluate((scene:HTMLDetailsElement)=>scene.open),true);
    assert.equal(await scenes.nth(0).evaluate((scene:HTMLDetailsElement)=>scene.open),false);
    const shot=nav.locator('button[aria-pressed=true]');
    assert.equal(await shot.locator('.board-shot-number').textContent(),'05');
    await scenes.nth(2).locator('summary').click();
    await scenes.nth(2).getByRole('button').click();
    assert.equal(await slider.getAttribute('aria-valuenow'),'3');
    for(const width of [855,640]){
      await page.setViewportSize({width,height:600});
      const preview=shot.locator('.board-shot-action');
      assert.ok(await preview.evaluate(element=>element.clientWidth>0&&element.scrollWidth>element.clientWidth&&getComputedStyle(element).whiteSpace==='nowrap'));
    }
    for(const width of [1160,390]){
      await page.setViewportSize({width,height:680});
      const pane=board.locator(':scope > .script-content');
      const scrollBefore=await pane.evaluate(node=>{node.scrollTop=80;return node.scrollTop});
      await launch.click();
      await history.waitFor();
      const outer=await board.boundingBox(),inner=await history.boundingBox();
      assert.ok(outer&&inner&&inner.x>outer.x&&inner.y>outer.y&&inner.width<outer.width&&inner.height<outer.height);
      assert.equal(await history.evaluate(node=>node.scrollWidth<=node.clientWidth),true);
      await history.getByRole('button',{name:'关闭历史版本',exact:true}).click();
      assert.equal(await pane.evaluate(node=>node.scrollTop),scrollBefore);
      assert.equal(await launch.evaluate(node=>node===document.activeElement),true);
      assert.equal(await slider.getAttribute('aria-valuenow'),'3');
    }
    assert.deepEqual(await page.evaluate(()=>(window as any).stationLinks),[]);
    if(process.env.STUDIO_BOARD_SCREENSHOT){
      await page.setViewportSize({width:855,height:680});
      await board.screenshot({path:process.env.STUDIO_BOARD_SCREENSHOT});
    }
  });

  await t.test('分场正文和历史预览仅展示文字，保留参考图快照且不请求图片',async()=>{
    await board.getByRole('button',{name:'关闭分场浮窗'}).click();
    await page.setViewportSize({width:1160,height:820});
    await page.evaluate(()=>{
      const host=window as any,frame=host.project.frame;
      const ref={id:'ref',type:'prop',note:''};
      frame.creativeReferences=[{...ref,imagePath:'current.png',name:'当前道具'}];
      const sheet={worldStyle:'雨夜',synopsis:{time:'深夜',location:'巷口',events:'停车',lighting:'路灯',environment:'暴雨'},
        locations:[],props:[],stages:[{name:'停车',event:'停车',visual:'灯光熄灭',performance:'人物下车',sourceIds:[]}]};
      for(const item of frame.breakdownCandidates)item.stageSheet=sheet;
      for(const item of frame.breakdownCandidates)item.creativeReferenceBasis=[{...ref,imagePath:'frozen.png',name:'当时的道具'}];
      host.assetRequests=[];
      const call=host.studio.call;
      host.studio.call=async(key:string,input:any)=>{
        if(key==='production.asset'){
          host.assetRequests.push(input);
          throw Error('分场不应读取图片');
        }
        if(input?.action==='frame.state')return {breakdownAvailable:true};
        return call(key,input);
      };
    });
    await page.getByRole('button',{name:'打开分场',exact:true}).click();
    const sheet=board.locator('.board-stage-sheet');
    await sheet.getByRole('heading',{name:'分场设定'}).waitFor();
    assert.equal(await sheet.locator('img, [data-stage-references]').count(),0);
    await board.getByRole('button',{name:'打开分场历史版本',exact:true}).click();
    const history=page.getByRole('dialog',{name:'分场历史版本',exact:true});
    await history.locator('[data-version-id="old3"]').click();
    await history.locator('[data-version-id="old3"] .version-check').waitFor();
    await history.locator('.board-stage-sheet').getByRole('heading',{name:'分场设定'}).waitFor();
    assert.equal(await history.locator('.board-stage-sheet img, [data-stage-references]').count(),0);
    await history.getByRole('button',{name:'关闭历史版本',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>(window as any).assetRequests),[]);
    assert.equal(await page.evaluate(()=>(window as any).project.frame.breakdownCandidates.find((row:any)=>row.id==='old3').creativeReferenceBasis[0].imagePath),'frozen.png');
  });

  await t.test('仅一个版本可查看、未选版本显示最新旧稿、空项目可进入剧本',async()=>{
    await board.getByRole('button',{name:'关闭分场浮窗'}).click();
    await page.evaluate(()=>{
      const project=(window as any).project;
      project.frame.breakdownCandidates=project.frame.breakdownCandidates.filter((v:any)=>v.id===project.frame.selectedBreakdownId);
    });
    await page.getByRole('button',{name:'打开分场',exact:true}).click();
    await launch.click();
    assert.equal(await history.locator('[data-version-id]').count(),1);
    assert.equal(await history.locator('[data-adopted]').count(),1);
    await history.locator('.board-stage-sheet').waitFor();
    await page.keyboard.press('Escape');
    await board.getByRole('button',{name:'关闭分场浮窗'}).click();
    await page.evaluate(()=>{
      const project=(window as any).project;
      project.frame.breakdownCandidates.push({...structuredClone(project.frame.breakdownCandidates[0]),id:'latest'});
      project.frame.breakdownCandidates[1].stageSheet.stages[0].event='最新旧稿的核心事件';
      project.shots=[];delete project.frame.selectedBreakdownId;
    });
    await page.getByRole('button',{name:'打开分场',exact:true}).click();
    await board.getByText('最新旧稿的核心事件',{exact:true}).waitFor();
    await launch.click();
    await history.getByText('最新旧稿的核心事件',{exact:true}).waitFor();
    assert.equal(await history.locator('[data-adopted]').count(),0);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(()=>(window as any).project.frame.selectedBreakdownId),undefined);
    await board.getByRole('button',{name:'关闭分场浮窗'}).click();
    await page.evaluate(()=>{(window as any).project.frame.breakdownCandidates=[]});
    await page.getByRole('button',{name:'打开分场',exact:true}).click();
    await board.getByRole('button',{name:'前往剧本生成分场'}).waitFor();
    assert.equal(await launch.count(),0);
  });
});
