import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/shot-five-scenes-browser';
const root=process.cwd();
test('five narrative colors navigate real stages, keep long reading accessible, and preserve legacy rows',{timeout:60000},async()=>{
 const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
 const bundle=await build({entryPoints:['tests/fixtures/shot-five-scenes-browser.tsx'],bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'});
 const css=(await Promise.all(['styles/tokens.css','styles/base.css','styles/controls.css','styles/action-buttons.css','production/frame/frame.css','production/frame/screenplay-workspace.css','production/frame/shots-desk.css'].map(name=>readFile(path.join(root,'src/renderer',name),'utf8')))).join('\n');
 const browser=await chromium.launch({headless:true,executablePath});
 try{
  const page=await browser.newPage({viewport:{width:1380,height:920}}),errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>route.abort());
  await page.setContent(`<style>${css}\nbody{background:#fcf2e4;padding:32px;font-family:system-ui}.parameters-test{max-width:600px;margin:40px auto}</style><div id="root"></div>`);
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const nav=page.getByRole('navigation',{name:'叙事阶段分场'}),index=page.getByRole('navigation',{name:'分场镜序'});
  assert.equal(await nav.locator('.shot-phase-cell').count(),5);
  for(const name of ['建立','推进','变化','高潮','余韵']){
   await nav.getByRole('button',{name:`跳转${name}`}).click();
   assert.equal(await page.locator('.shot-heading .shot-phase-label').textContent(),name);
   assert.equal(await nav.locator('[aria-pressed=true]').count(),1);
   assert.equal(await index.locator('button[aria-pressed=true]').count(),1);
  }
  assert.equal(await page.locator('.shot-bar').innerText(),'镜头 09');
  await index.getByRole('button').nth(5).click();
  assert.equal(await nav.getByRole('button',{name:'跳转变化'}).getAttribute('aria-pressed'),'true');
  assert.equal(await nav.getByRole('button',{name:'跳转变化'}).locator('i[data-active=true]').count(),1);
  assert.doesNotMatch(await index.innerText(),/DAY/);
  assert.doesNotMatch(await page.locator('.shot-heading').innerText(),/DAY/);
  await nav.getByRole('button',{name:'跳转推进'}).focus();await page.keyboard.press('Space');
  assert.equal(await page.locator('.shot-bar').innerText(),'镜头 03');
  const colors=await nav.locator('.shot-phase-cell').evaluateAll(els=>els.map(el=>getComputedStyle(el).backgroundColor));assert.equal(new Set(colors).size,5);
  await mkdir('work/ui-remediation',{recursive:true});
  for(const viewport of [{width:1380,height:920},{width:960,height:680}]){
   await page.setViewportSize(viewport);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   const rects=await nav.locator('.shot-phase-cell').evaluateAll(els=>els.map(el=>({width:el.clientWidth,height:el.clientHeight})));assert.ok(rects.every(r=>r.width>=44&&r.height>=44));
   await page.locator('.parameters-test').evaluate(el=>(el as HTMLElement).style.display='none');
   await page.screenshot({path:`work/ui-remediation/five-scenes-${viewport.width}.png`,fullPage:true});
  }
  await page.locator('.parameters-test').evaluate(el=>(el as HTMLElement).style.display='block');
  const scrubber=page.getByRole('slider',{name:'镜头位置'});await scrubber.focus();await scrubber.press('End');assert.equal(await page.locator('.shot-bar').innerText(),'镜头 10');await scrubber.press('ArrowLeft');assert.equal(await page.locator('.shot-bar').innerText(),'镜头 09');
  const handle=await scrubber.boundingBox(),firstCell=await nav.locator('.shot-phase-cell').first().boundingBox();assert.ok(handle&&firstCell);await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);await page.mouse.down();await page.mouse.move(firstCell.x+firstCell.width*.2,firstCell.y+20,{steps:12});await page.mouse.up();assert.equal(await page.locator('.shot-bar').innerText(),'镜头 01');
  const slider=page.getByRole('slider',{name:'建立与推进分界'});await slider.focus();await slider.press('End');
  await page.waitForFunction(()=>window.__fiveSceneTest.weights().join(',')==='100,0,0,0,0');
  assert.deepEqual(await page.evaluate(()=>window.__fiveSceneTest.weights()),[100,0,0,0,0]);
  assert.equal((await page.evaluate(()=>window.__fiveSceneTest.weights())).reduce((sum,weight)=>sum+weight,0),100);
  await slider.press('Home');
  await page.waitForFunction(()=>window.__fiveSceneTest.weights().join(',')==='0,100,0,0,0');
  assert.deepEqual(await page.evaluate(()=>window.__fiveSceneTest.weights()),[0,100,0,0,0]);
  const legend=page.getByRole('region',{name:'叙事阶段节奏'}).locator('.frame-pacing-legend');
  assert.deepEqual(await legend.locator('strong').allTextContents(),['建立','推进','变化','高潮','余韵']);
  assert.match(await legend.locator('div').nth(1).innerText(),/推进.*100%.*90 秒/s);
  assert.match(await legend.locator('div').nth(4).innerText(),/余韵.*0%.*0 秒/s);
  assert.equal((await page.evaluate(()=>window.__fiveSceneTest.weights())).reduce((sum,weight)=>sum+weight,0),100);
  await page.emulateMedia({reducedMotion:'reduce'});assert.ok(await nav.locator('.shot-phase-cell').first().evaluate(el=>parseFloat(getComputedStyle(el).transitionDuration)<.001));
  await page.evaluate(()=>window.__fiveSceneTest.legacy(true));await nav.waitFor({state:'detached'});
  assert.equal(await index.getByRole('button').count(),10);assert.equal(await page.locator('.shot-phase-label').count(),0);
  await index.getByRole('button').first().click();assert.equal(await page.locator('.shot-bar').innerText(),'镜头 01');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
