import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

test('氛围参考收起时只读取已用版本，图库加入视频帧后保留多选、来源和顺序', {timeout:20000}, async t => {
  const script=await build({stdin:{resolveDir:path.resolve('studio-3d/src'),contents:`
    import {videoAtmospherePanel,adoptedAtmosphereDraft} from './video-atmosphere.js';
    const projectId='film', boards=['雨巷','窗边'].map((name,i)=>({
      id:'board'+i,name,purpose:'atmosphere',sourceEpisodeId:projectId,adoptedRevisionId:'v2',
      revisions:[{id:'v2',number:2,imagePath:'/board'+i+'.png'}],
    }));
    const crops=Array.from({length:36},(_,i)=>({
      id:'crop'+i,name:'灯影'+i,purpose:'atmosphere',sourceEpisodeId:projectId,adoptedRevisionId:'v2',
      revisions:[1,2].map(number=>({id:'v'+number,number,imagePath:'/crop'+i+'-v'+number+'.png'})),
      atmospherePanel:{assetId:'board'+(i%2),revisionId:'v2',rect:{left:i,top:0,width:3,height:2}},
    }));
    const project={id:projectId,assets:[...boards,...crops]}, segment={referenceAssetIds:[],referenceBindings:[]};
    function bind(assets){segment.referenceAssetIds=assets.map(a=>a.id);segment.referenceBindings=assets.map(a=>({assetId:a.id,revisionId:'v1'}));}
    bind(crops.slice(0,5));
    window.reads=[];
    window.studio={call:async(method,{path})=>{
      if(method!=='production.asset')throw Error(method);
      window.reads.push(path);
      return 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    }};
    const host=document.querySelector('main');
    function render(draft){
      window.refreshGallery=()=>render(draft);
      window.addVideoFrames=()=>{
        for(const sourceEpisodeId of ['film','another-film']){
          const id='capture-'+sourceEpisodeId;
          project.assets.push({id,sourceEpisodeId,name:'雨巷 · 1.2 秒',purpose:'atmosphere',sourceKey:'video-frame:'+'b'.repeat(64),
            adoptedRevisionId:'v1',revisions:[{id:'v1',number:1,imagePath:'/frame.png'}],
            atmospherePanel:{assetId:id,revisionId:'v1',rect:{left:0,top:0,width:800,height:450}}});
        }
        render(draft);
      };
      const panel=videoAtmospherePanel(project,segment,{draft,onApply:selected=>{
        bind(selected.map(entry=>project.assets.find(asset=>JSON.stringify(asset.atmospherePanel)===JSON.stringify(entry))));
        window.applied=segment.referenceAssetIds;
        render(adoptedAtmosphereDraft(draft,selected));
      }});
      host.replaceChildren(panel);
    }
    render({});
  `},bundle:true,write:false});
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1050,height:700}});
  page.setDefaultTimeout(4000);
  const url='http://localhost:39728/';
  await page.route(url,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh"><meta charset="utf-8"><dialog open class="script-window video-window"><main class="video-review-column"></main></dialog></html>'}));
  await page.goto(url);
  const index=await readFile('studio-3d/index.html','utf8');
  for(const [,name] of index.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)){
    const source=name==='generation-motion.css'?'src/renderer/production':'studio-3d';
    await page.addStyleTag({path:path.resolve(source,name)});
  }
  await page.addScriptTag({content:script.outputFiles[0].text});

  const region=page.getByRole('region',{name:'氛围参考'}),toggle=region.locator('button.video-atmosphere-toggle');
  const count=region.locator('.video-atmosphere-count'),first=region.getByRole('button',{name:'引用裁图 1',exact:true});
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  assert.equal(await region.getByRole('list').count(),0);
  assert.equal(await count.textContent(),'已用 5 张');
  for(const width of [1050,375]){
    await page.setViewportSize({width,height:700});
    const height=await region.evaluate(el=>el.getBoundingClientRect().height);
    assert.ok(height>0&&height<70,`${width}px 视口：折叠的氛围参考高 ${height}px`);
  }
  assert.deepEqual(await region.getByRole('img').evaluateAll(imgs=>imgs.map(img=>img.getAttribute('alt'))),['灯影0 · V1','灯影1 · V1','灯影2 · V1']);
  assert.deepEqual(await page.evaluate(()=>(window as any).reads),['/crop0-v1.png','/crop1-v1.png','/crop2-v1.png']);
  await toggle.focus();
  await toggle.press('Space');
  assert.equal(await toggle.getAttribute('aria-expanded'),'true');
  assert.equal(await region.getByRole('listitem').count(),36);
  const body=region.locator('.video-atmosphere-body');
  assert.ok(await body.evaluate(el=>el.getBoundingClientRect().height<innerHeight/2));
  assert.equal(await toggle.getAttribute('aria-controls'),await body.getAttribute('id'));
  const select=region.getByRole('combobox',{name:'选择氛围图'});
  await select.selectOption({label:'窗边 · V2'});
  const selectedBoard=await select.inputValue();
  await first.press('Space');
  const sixth=region.getByRole('button',{name:'引用裁图 6',exact:true});
  await sixth.press('Space');
  await sixth.press('Alt+ArrowLeft');
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='引用裁图 5');
  const staged=region.getByRole('button',{name:'引用裁图 5',exact:true});
  assert.equal(await staged.getAttribute('aria-pressed'),'true');
  await region.getByRole('button',{name:'移除裁图 36'}).click();
  await region.getByText('已移除裁图（1）').waitFor();
  await toggle.press('Enter');
  assert.equal(await body.isVisible(),false);
  assert.equal(await count.textContent(),'已用 5 张 · 待应用');
  assert.deepEqual(await region.getByRole('img').evaluateAll(imgs=>imgs.map(img=>img.getAttribute('alt'))),['灯影0 · V1','灯影1 · V1','灯影2 · V1']);
  await toggle.press('Enter');
  assert.equal(await first.getAttribute('aria-pressed'),'false');
  assert.equal(await staged.getAttribute('aria-pressed'),'true');
  assert.equal(await select.inputValue(),selectedBoard);
  assert.equal(await region.getByRole('listitem').count(),35);
  await region.getByRole('button',{name:'应用氛围裁图到本段'}).click();
  assert.equal(await count.textContent(),'已用 5 张');
  await toggle.click();
  assert.deepEqual(await region.getByRole('img').evaluateAll(imgs=>imgs.map(img=>img.getAttribute('alt'))),['灯影1 · V1','灯影2 · V1','灯影3 · V1']);
  await toggle.click();
  await first.press('Space');
  await toggle.click();
  await page.evaluate(()=>(window as any).addVideoFrames());
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  assert.equal(await count.textContent(),'已用 5 张 · 待应用');
  await toggle.click();
  assert.equal(await first.getAttribute('aria-pressed'),'true');
  const filter=region.getByRole('combobox',{name:'筛选氛围参考来源'});
  await filter.selectOption({label:'视频帧'});
  assert.equal(await region.getByRole('listitem').count(),1);
  const frame=region.getByRole('button',{name:'引用视频帧 雨巷 · 1.2 秒'});
  assert.equal(await frame.getAttribute('aria-pressed'),'false');
  await frame.click();
  await filter.selectOption({label:'氛围裁图'});
  assert.equal(await frame.count(),0);
  await region.getByRole('button',{name:'应用氛围裁图到本段'}).click();
  assert.deepEqual(await page.evaluate(()=>(window as any).applied),['crop0','crop1','crop2','crop3','crop5','crop4','capture-film']);
  await filter.selectOption({label:'视频帧'});
  await frame.click();
  await region.getByRole('button',{name:'应用氛围裁图到本段'}).click();
  await region.getByRole('button',{name:'移除视频帧 雨巷 · 1.2 秒'}).click();
  await region.getByText('已移除裁图（2）').waitFor();
  await page.evaluate(()=>(window as any).refreshGallery());
  assert.equal(await frame.count(),0);
  await region.getByText('已移除裁图（2）').click();
  await region.getByRole('button',{name:'恢复 雨巷 · 1.2 秒'}).click();
  assert.equal(await frame.getAttribute('aria-pressed'),'false');
});
