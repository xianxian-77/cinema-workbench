import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

test('提示词翻页按实际高度计数，缩放保留阅读位置，引用与原文逐页完整',{timeout:30000},async t=>{
  const bundle=await build({stdin:{resolveDir:path.resolve('studio-3d/src'),contents:`
    import {pagedReader} from './asset-reader.js';
    import {mediaReferences} from './media-viewer.js';
    const card=document.querySelector('.asset-reading');
    const marks=mediaReferences([{alias:'@图片1',name:'车窗',url:()=>document.querySelector('#sample').src}]);
    let reader;
    window.show=value=>{
      reader?.dispose();card.replaceChildren();
      reader=pagedReader(card,'视频提示词',value,()=>{},'',marks,{expand:false});
    };
  `},bundle:true,write:false});
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||
    await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.setContent('<dialog class="script-window" open><section class="asset-reading"></section></dialog><img id="sample" hidden src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=">');
  for(const sheet of ['studio.css','workstation-ui.css','control-feedback.css'])await page.addStyleTag({path:path.resolve('studio-3d',sheet)});
  await page.addStyleTag({content:'dialog.script-window[open]{display:block} .script-window .asset-reading{width:460px;height:285px;box-sizing:border-box}'});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const copy=Array.from({length:38},(_,i)=>`[镜头${i+1}] 🌧️ 雨幕中一束车灯掠过玻璃，参考@图片1。陈乐：「${'路灯沿桥面渐次熄灭，'.repeat(6)}@图片1。」\n`).join('');
  await page.evaluate(value=>(window as any).show(value),copy);
  const nav=page.getByRole('group',{name:'阅读翻页'}),body=page.locator('.asset-reading-page>p');
  const prev=nav.getByRole('button',{name:'上一页'}),next=nav.getByRole('button',{name:'下一页'});
  const ready=async()=>{await page.waitForFunction(()=>/^\d+ \/ \d+$/.test(document.querySelector('.asset-reading-nav small')?.textContent||''));return Number((await nav.locator('small').innerText()).split('/')[1])};
  const read=()=>body.evaluate(node=>{
    const clone=node.cloneNode(true) as HTMLElement;
    for(const image of clone.querySelectorAll<HTMLElement>('[data-reference]'))image.replaceWith(image.dataset.reference!);
    return clone.textContent!;
  });
  const total=await ready();assert.ok(total>2);assert.ok(await prev.isDisabled());assert.ok((await nav.boundingBox())!.width<160);
  await body.getByRole('button',{name:'预览车窗'}).first().click();
  await page.getByRole('button',{name:'关闭预览'}).click();
  let all='',chips=0;
  for(let i=0;i<total;i++){
    assert.equal(await nav.locator('small').innerText(),(i+1)+' / '+total);
    all+=await read();chips+=await body.locator('[data-reference]').count();
    assert.ok(await body.evaluate(node=>node.getBoundingClientRect().height<=node.parentElement!.clientHeight+.5));
    if(i+1<total)await next.click();
  }
  assert.equal(all,copy);assert.equal(chips,38);assert.ok(await next.isDisabled());
  await prev.focus();await page.keyboard.press('ArrowLeft');
  const anchor=copy.indexOf(await read());
  assert.ok(anchor>0);
  await page.addStyleTag({content:'.script-window .asset-reading{width:315px}.script-window .asset-reading-page>p{font-size:20px}'});
  await page.waitForFunction(old=>Number(document.querySelector('.asset-reading-nav small')?.textContent?.split('/')[1])>old,total);
  const narrow=await ready(),content=await read(),newStart=copy.indexOf(content);
  assert.ok(narrow>total);assert.ok(newStart<=anchor&&anchor<newStart+content.length);
  await page.evaluate(()=>(window as any).show('雨夜。'));
  assert.ok(await nav.isHidden());assert.equal(await read(),'雨夜。');
});
