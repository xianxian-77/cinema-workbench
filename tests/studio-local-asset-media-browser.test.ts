import test from 'node:test';
import assert from 'node:assert/strict';
import {access,readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

const root=fileURLToPath(new URL('../',import.meta.url));
const image='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBU0AAAAASUVORK5CYII=';

test('离线资产柜预览本地图片，可拖入多张新版本，重开后保留且不重复高亮', {timeout:30000}, async t=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  if(!await access(executablePath).then(()=>true,()=>false)){t.skip('Local Chromium is not installed');return}
  const bundle=await build({stdin:{resolveDir:path.join(root,'studio-3d/src'),contents:`
    import {assetWindow,libraryKey} from './asset-window.js';
    import {openStore,stored} from './studio-data.js';
    const image=${JSON.stringify(image)};
    window.fixtureImage=name=>new File([Uint8Array.from(atob(image),ch=>ch.charCodeAt(0))],name,{type:'image/png'});
    (async()=>{
      const db=await openStore();
      const id=JSON.stringify(['角色','本地房间']);
      await stored(db,true,{body:'本地角色',result:{assets:[['角色 / 本地房间','本地预览']]}});
      await stored(db,true,{[id]:{active:'first',revisions:[{id:'first',name:'原图',file:window.fixtureImage('original.png')}]}},libraryKey);
      window.fixtureCabinetClosed=0;
      const cabinet=assetWindow(()=>{window.fixtureCabinetClosed++});
      window.openFixtureCabinet=()=>cabinet.open(()=>true,40,40);
      await window.openFixtureCabinet();
    })();
  `},bundle:true,write:false});
  const css=await readFile(path.join(root,'studio-3d/studio.css'));
  const browser=await chromium.launch({executablePath});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1150,height:760},reducedMotion:'reduce'});
  page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('http://localhost/**',route=>{
    const name=new URL(route.request().url()).pathname;
    if(name==='/cabinet.js')return route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text});
    if(name==='/studio.css')return route.fulfill({contentType:'text/css',body:css});
    return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8><link rel=stylesheet href=/studio.css><script defer src=/cabinet.js></script>'});
  });
  await page.goto('http://localhost/');
  const cabinet=page.getByRole('dialog',{name:'资产',exact:true});
  await cabinet.getByRole('button',{name:'预览原图 · 本地房间'}).click();
  const preview=page.locator('.ink-media-viewer[open]');
  assert.equal(await preview.getByRole('link',{name:'下载原图'}).getAttribute('download'),'original.png');
  await preview.getByRole('button',{name:'关闭预览'}).click();
  await page.evaluate(()=>{
    const host=window as unknown as {fixtureImage(name:string):File};
    const transfer=new DataTransfer();
    transfer.items.add(host.fixtureImage('second.png'));
    transfer.items.add(host.fixtureImage('third.png'));
    document.querySelector('.asset-photo-surface')!.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
  });
  await cabinet.getByRole('button',{name:'V3 · third.png'}).waitFor();
  assert.equal(await cabinet.locator('.version-thumb.feedback-arrival').count(),2);
  await cabinet.getByRole('button',{name:'关闭资产浮窗'}).click();
  await page.waitForFunction(()=>(window as unknown as {fixtureCabinetClosed:number}).fixtureCabinetClosed===1);
  await page.evaluate(()=>(window as unknown as {openFixtureCabinet():Promise<void>}).openFixtureCabinet());
  await cabinet.getByRole('button',{name:'V3 · third.png'}).waitFor();
  assert.equal(await cabinet.locator('.version-thumb.feedback-arrival').count(),0);
  assert.deepEqual(errors,[]);
});
