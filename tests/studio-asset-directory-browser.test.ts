import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium,type Locator} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

const studio=fileURLToPath(new URL('../studio-3d/',import.meta.url));

async function checkAddIcon(button:Locator){
  const measurements=await button.evaluate(node=>{
    const box=node.getBoundingClientRect(),glyph=node.querySelector('path')!.getBoundingClientRect();
    return {
      width:box.width,height:box.height,glyphWidth:glyph.width,glyphHeight:glyph.height,
      dx:glyph.x+glyph.width/2-(box.x+box.width/2),dy:glyph.y+glyph.height/2-(box.y+box.height/2),
      before:getComputedStyle(node,'::before').content,after:getComputedStyle(node,'::after').content,
    };
  });
  assert.deepEqual(measurements,{width:32,height:32,glyphWidth:12,glyphHeight:12,dx:0,dy:0,before:'none',after:'none'});
}

test('资产目录把新增入口排在当前分类末尾，长列表和窄屏均可用键盘打开并返回',async t=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(studio,'../resources/openfilm/browsers'))||chromium.executablePath();
  const browser=await chromium.launch({executablePath});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1140,height:740},reducedMotion:'reduce'});
  page.setDefaultTimeout(5000);
  const {outputFiles}=await build({stdin:{resolveDir:path.join(studio,'src'),contents:`
    import {assetWindow} from './asset-window.js';
    import {openStore,stored} from './studio-data.js';
    async function open(){
      const count=Number(new URLSearchParams(location.search).get('count'));
      const assets=Array.from({length:count},(_,i)=>['角色 / 角色'+(i+1),'']);
      if(count)assets.push(['氛围图 / 雾晨','']);
      await stored(await openStore(),true,{body:'目录测试',result:{assets}});
      await assetWindow(()=>{}).open(()=>true,40,40);
    }
    open();
  `},bundle:true,write:false});
  const head=(await readFile(path.join(studio,'index.html'),'utf8')).split('</head>')[0];
  await page.route('http://cabinet.test/**',route=>{
    const pathname=new URL(route.request().url()).pathname;
    if(pathname==='/assets.js')return route.fulfill({contentType:'text/javascript',body:outputFiles[0].text});
    if(pathname.endsWith('.css')){
      const source=pathname==='/generation-motion.css'?'../src/renderer/production/generation-motion.css':path.basename(pathname);
      return route.fulfill({contentType:'text/css',path:path.join(studio,source)});
    }
    if(pathname==='/')return route.fulfill({contentType:'text/html',body:head+'</head><body><script defer src="/assets.js"></script></body></html>'});
    return route.fulfill({status:404});
  });

  const dialog=page.getByRole('dialog',{name:'资产',exact:true});
  const list=dialog.locator('.asset-items');
  const add=list.getByRole('button',{name:'新建资产',exact:true});
  const moodAdd=list.getByRole('button',{name:'氛围取景',exact:true});
  const moodTab=dialog.getByRole('button',{name:'氛围图',exact:true});
  await page.goto('http://cabinet.test/?count=0');
  await add.waitFor();
  assert.equal(await list.locator(':scope > *').count(),1);
  await add.press('Enter');
  await page.waitForFunction(()=>document.activeElement?.matches('form[aria-label="新建角色"] input'));
  await dialog.getByRole('button',{name:'取消'}).click();
  assert.ok(await add.evaluate(button=>button===document.activeElement));
  await moodTab.click();
  await dialog.getByRole('form',{name:'氛围取景'}).waitFor();
  assert.equal(await moodAdd.count(),0);

  await page.goto('http://cabinet.test/?count=2');
  await add.waitFor();
  const last=list.locator('.asset-item-row').last();
  const listBox=await list.boundingBox(),lastBox=await last.boundingBox(),addBox=await add.boundingBox();
  assert.ok(listBox&&lastBox&&addBox);
  const gap=addBox.y-lastBox.y-lastBox.height;
  assert.ok(gap>=0&&gap<12);
  assert.ok(Math.abs(addBox.x+addBox.width/2-listBox.x-listBox.width/2)<2);
  await checkAddIcon(add);
  await moodTab.click();
  assert.ok(await moodAdd.evaluate(button=>button.previousElementSibling?.textContent?.includes('雾晨')&&button===button.parentElement?.lastElementChild));
  await checkAddIcon(moodAdd);
  await moodAdd.press('Space');
  await page.waitForFunction(()=>document.activeElement?.matches('form[aria-label="氛围取景"] textarea'));
  await dialog.getByRole('button',{name:'返回',exact:true}).click();
  assert.ok(await moodAdd.evaluate(button=>button===document.activeElement));

  await page.goto('http://cabinet.test/?count=34');
  await add.waitFor();
  for(const width of [1140,390]){
    await page.setViewportSize({width,height:740});
    assert.ok(await list.evaluate((node,narrow)=>narrow?node.scrollWidth>node.clientWidth:node.scrollHeight>node.clientHeight,width===390));
    await last.getByRole('button').focus();
    await page.keyboard.press('Tab');
    assert.ok(await add.evaluate(button=>{
      const box=button.getBoundingClientRect();
      return button===document.activeElement&&button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    }));
    await checkAddIcon(add);
    await page.keyboard.press('Enter');
    await dialog.getByRole('button',{name:'取消'}).click();
    assert.ok(await add.evaluate(button=>button===document.activeElement));
  }
});
