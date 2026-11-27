import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {access} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

const root=fileURLToPath(new URL('../',import.meta.url));

test('本地模式用两条路线的真实分场、提示词和视频恢复工位，片段不能跨路线拼凑',async t=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  if(!await access(executablePath).then(()=>true,()=>false)){t.skip('Local Chromium is not installed');return}
  const {outputFiles}=await build({stdin:{resolveDir:path.join(root,'studio-3d/src'),contents:`
    import {bindProject} from './production-link.js';
    import {openStore,stored} from './studio-data.js';
    import {unlockedLevel} from './floor-progress.js';
    window.fixture={bindProject,level:unlockedLevel,save:async(key,value)=>stored(await openStore(),true,value,key)};
  `},bundle:true,write:false});
  const browser=await chromium.launch({executablePath});t.after(()=>browser.close());
  const page=await browser.newPage();
  const url='http://studio.test/';
  await page.route(url,route=>route.fulfill({contentType:'text/html',body:'<!doctype html>'}));
  await page.goto(url);await page.addScriptTag({content:outputFiles[0].text});
  const levels=await page.evaluate(async()=>{
    const {bindProject,level,save}=(window as any).fixture,levels=[];
    localStorage.setItem('ink-local-projects',JSON.stringify([{id:'rain'},{id:'snow'}]));
    await bindProject('rain');
    await save('breakdown-versions',{adopted:'new',versions:[{id:'new',rows:[]},{id:'old',rows:[{},{}]}]});
    await save('workstation-route','previs');
    levels.push(await level());
    const previs=JSON.stringify(['old','previs']);
    await save(['shot-prompt','old',0],{text:'旧场第一镜'});
    await save(['shot-prompt',previs,1],{text:'白模第二镜'});
    levels.push(await level());
    await save(['shot-prompt','old',1],{text:'旧场第二镜'});
    levels.push(await level());
    await save(['video-segment','old',0],{versions:[{}]});
    await save(['video-segment',previs,1],{versions:[{}]});
    levels.push(await level());
    await save(['video-segment','old',1],{versions:[{}]});
    levels.push(await level());
    await bindProject('snow');levels.push(await level());
    return levels;
  });
  assert.deepEqual(levels,[2,2,3,3,4,0]);
});
