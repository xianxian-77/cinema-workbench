import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

test('创作参数在窄屏可操作，拖动节奏与多选 Skill 一同保存并恢复',{timeout:30000},async t=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'));
  const browser=await chromium.launch({executablePath});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1140,height:820},reducedMotion:'reduce'});page.setDefaultTimeout(5000);
  await page.route('http://script-parameters.test/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body></body></html>'}));
  await page.goto('http://script-parameters.test/');
  const entry=await readFile('studio-3d/index.html','utf8');
  for(const [,sheet] of entry.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)){
    if(sheet!=='generation-motion.css')await page.addStyleTag({path:path.resolve('studio-3d',sheet)});
  }
  const bundle=await build({stdin:{resolveDir:path.resolve('studio-3d/src'),contents:`
    import {bindProject} from './production-link.js';import {scriptWindow} from './script-window.js';
    const project={id:'rain',title:'雨夜追凶',script:'第一场 暴雨中的高架。',shots:[],assets:[],frame:{programs:[]}};
    const catalog=['雨夜写实','人物造型','城市夜景'].map((title,i)=>({id:'skill-'+i,version:'1.0',title,quality:{human:'approved'}}));
    window.studio.call=async(method,{action,payload}={})=>{
      if(method==='bootstrap')return {skills:catalog};
      if(action==='workbench.project')return {selectedProject:structuredClone(project)};
      if(action==='skills.bindMany')project.skillBindings=payload.skills.map(row=>({...row,name:catalog.find(c=>c.id===row.id).title}));
      else if(action==='frame.script.draft'){project.script=payload.text;project.frame.scriptSettings=payload.timing;}
      else throw Error(action);return structuredClone(project);
    };
    const editor=scriptWindow(()=>{},()=>{});window.openParamsProject=()=>editor.open(()=>true,0,0);
    bindProject(project.id).then(window.openParamsProject);
  `},bundle:true,write:false});
  await page.evaluate(()=>{Object.assign(window,{studio:{call(){}}})});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const dialog=page.locator('dialog.script-window');
  const open=()=>dialog.getByRole('button',{name:'创作参数',exact:true}).click();
  await open();
  const duration=dialog.getByRole('spinbutton',{name:'目标时长（秒）'}),rhythm=dialog.getByRole('radio',{name:'紧凑'});
  await duration.fill('149');await rhythm.check();
  const track=dialog.getByRole('slider').first(),bounds=await track.boundingBox();
  await page.mouse.move(bounds!.x+bounds!.width/2,bounds!.y+bounds!.height/2);await page.mouse.down();
  await page.mouse.move(bounds!.x+bounds!.width/2+65,bounds!.y+bounds!.height/2,{steps:5});await page.mouse.up();
  const moved=Number(await track.getAttribute('aria-valuenow'));assert.ok(moved>15);
  const skillToggle=dialog.locator('.script-skill-toggle'),choices=dialog.getByRole('group',{name:'可选 Skill'});
  await skillToggle.click();await choices.getByRole('checkbox',{name:'雨夜写实 v1.0'}).check();
  await choices.getByRole('checkbox',{name:'城市夜景 v1.0'}).check();
  await page.setViewportSize({width:390,height:700});
  assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth));
  assert.ok(await dialog.locator('.script-parameter-layout').evaluate(node=>node.scrollWidth<=node.clientWidth));
  await choices.getByRole('checkbox',{name:'城市夜景 v1.0'}).uncheck();await choices.getByRole('checkbox',{name:'人物造型 v1.0'}).check();
  await dialog.getByRole('button',{name:'关闭剧本浮窗'}).click();await dialog.waitFor({state:'hidden'});
  await page.evaluate(()=>(window as any).openParamsProject());await open();
  assert.equal(await duration.inputValue(),'149');assert.ok(await rhythm.isChecked());assert.equal(await track.getAttribute('aria-valuenow'),String(moved));
  await skillToggle.click();
  for(const name of ['雨夜写实','人物造型'])assert.ok(await choices.getByRole('checkbox',{name:name+' v1.0'}).isChecked());
  assert.ok(!(await choices.getByRole('checkbox',{name:'城市夜景 v1.0'}).isChecked()));
  await dialog.getByRole('button',{name:'重置节奏分配'}).click();
  assert.equal(await track.getAttribute('aria-valuenow'),'15');assert.ok(await choices.isVisible());
});
