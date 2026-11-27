import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium,type Page} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/story-input-drop-browser';

let bundle:ReturnType<typeof build>;
async function fixture(t:test.TestContext,query=''){
  bundle??=build({entryPoints:['tests/fixtures/story-input-drop-browser.tsx'],bundle:true,write:false,format:'iife',outfile:'/tmp/story-drop.js',jsx:'automatic',logLevel:'silent'});
  const files=(await bundle).outputFiles!;
  const browser=await chromium.launch({headless:true,executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:960,height:720}});page.setDefaultTimeout(5000);
  await page.route('**/*',route=>{const file=files.find(file=>new URL(route.request().url()).pathname.endsWith(path.basename(file.path)));return route.fulfill(file?{body:file.text,contentType:file.path.endsWith('.css')?'text/css':'application/javascript'}:{contentType:'text/html',body:'<!doctype html><html><head><link rel="stylesheet" href="/story-drop.css"></head><body><div id="root"></div><script src="/story-drop.js"></script></body></html>'});});
  await page.goto('http://story-drop.test/?'+query);return page;
}
async function drop(page:Page,names=['故事.txt'],size=40){
  const data=await page.evaluateHandle(({names,size})=>{const data=new DataTransfer();for(const name of names)data.items.add(new File([new Uint8Array(size)],name));return data;},{names,size});
  const target=page.getByLabel('剧本正文',{exact:true});
  await target.dispatchEvent('dragover',{dataTransfer:data});
  await target.dispatchEvent('drop',{dataTransfer:data});
  await data.dispose();
}

test('剧本拖入支持所有既有导入格式，全文可编辑、可撤销，文件选择仍可用',{timeout:30000},async t=>{
  const page=await fixture(t),editor=page.getByLabel('剧本正文',{exact:true});
  for(const name of ['故事.TXT','故事.md','故事.markdown','故事.docx','故事.pdf']){
    await drop(page,[name]);await page.getByRole('button',{name:'撤销导入',exact:true}).waitFor();
    assert.equal(await editor.inputValue(),'导入正文：'+name+'。红虫与米虫跨过辽阔的砧板沙漠，最后一行完整保留。');
    assert.equal(await editor.isEnabled(),true);await page.getByRole('button',{name:'撤销导入',exact:true}).click();assert.equal(await editor.inputValue(),'');
  }
  await page.getByRole('button',{name:'导入剧本文件',exact:true}).click();await page.getByRole('button',{name:'撤销导入',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.__scriptDrop.reads.at(-1)),'/chosen/picked.docx');
  await editor.fill('导入后继续编辑，不能撤销覆盖这段修改。');assert.equal(await page.getByRole('button',{name:'撤销导入',exact:true}).count(),0);
  assert.deepEqual(await page.evaluate(()=>window.__scriptDrop.imports),['故事.TXT','故事.md','故事.markdown','故事.docx','故事.pdf','picked.docx']);
  assert.equal(await page.evaluate(()=>window.__scriptDrop.undos),5);
});

test('已有文字的拖入必须确认，可取消替换并撤销恢复原文',{timeout:30000},async t=>{
  const page=await fixture(t,'initial='+encodeURIComponent('原有正文不能在拖入时丢失。')),editor=page.getByLabel('剧本正文',{exact:true});
  await drop(page);await page.getByRole('dialog',{name:'导入剧本',exact:true}).waitFor();assert.equal(await editor.inputValue(),'原有正文不能在拖入时丢失。');
  assert.deepEqual(await page.evaluate(()=>window.__scriptDrop.imports),[]);await page.getByRole('dialog').getByRole('button',{name:'取消',exact:true}).click();
  assert.equal(await editor.inputValue(),'原有正文不能在拖入时丢失。');await drop(page);await page.getByRole('button',{name:'替换内容',exact:true}).click();
  assert.match(await editor.inputValue(),/导入正文/);await page.getByRole('button',{name:'撤销导入',exact:true}).click();assert.equal(await editor.inputValue(),'原有正文不能在拖入时丢失。');
});

test('不支持、多文件、过大或无本机路径的拖入不会读取或改变正文',{timeout:30000},async t=>{
  const page=await fixture(t,'quiet&initial='+encodeURIComponent('当前文字保持完整。')),editor=page.getByLabel('剧本正文',{exact:true});
  for(const [names,size,message] of [[['参考.png'],40,'请拖入 TXT'],[['一.txt','二.md'],40,'请一次拖入一个'],[['过大.txt'],1024*1024+1,'不能超过 1 MiB'],[['missing.txt'],40,'无法读取剧本']] as const){
    await drop(page,[...names],size);await page.getByRole('alert').filter({hasText:message}).waitFor();assert.equal(await editor.inputValue(),'当前文字保持完整。');
  }
  assert.deepEqual(await page.evaluate(()=>window.__scriptDrop.reads),[]);
  await page.getByRole('button',{name:'切换禁用',exact:true}).click();await drop(page);assert.equal(await page.locator('[data-drop-active="true"]').count(),0);assert.deepEqual(await page.evaluate(()=>window.__scriptDrop.reads),[]);
});

test('读取失败与读取期间外部改稿均保留正文，重复拖入不重复读取',{timeout:30000},async t=>{
  const page=await fixture(t),editor=page.getByLabel('剧本正文',{exact:true});
  await page.evaluate(()=>window.__scriptDrop.fail=true);await drop(page);await page.getByRole('alert').filter({hasText:'无法读取文件正文'}).waitFor();assert.equal(await editor.inputValue(),'');assert.equal(await editor.isEnabled(),true);
  await page.evaluate(()=>{window.__scriptDrop.fail=false;window.__scriptDrop.delay=true;});await drop(page,['等待.txt']);await page.getByText('正在读取文件…',{exact:true}).waitFor();await drop(page,['重复.txt']);
  assert.deepEqual(await page.evaluate(()=>window.__scriptDrop.reads),['/drops/故事.txt','/drops/等待.txt']);await page.getByRole('button',{name:'外部更新正文',exact:true}).click();await page.evaluate(()=>window.__scriptDrop.release?.());
  await page.getByRole('alert').filter({hasText:'读取期间内容已变化'}).waitFor();assert.equal(await editor.inputValue(),'外部更新，保留这段新正文。');assert.deepEqual(await page.evaluate(()=>window.__scriptDrop.imports),[]);
  assert.deepEqual(await page.evaluate(()=>window.__scriptDrop.reading),[true,false,true,false]);
});

test('文件拖入显示提示并阻止默认导航，普通文字拖拽保留原生行为',{timeout:30000},async t=>{
  const page=await fixture(t),target=page.getByLabel('剧本正文',{exact:true});
  const data=await page.evaluateHandle(()=>{const data=new DataTransfer();data.items.add(new File(['剧本'],'故事.txt'));return data;});
  await target.dispatchEvent('dragover',{dataTransfer:data});assert.equal(await page.locator('[data-script-drop]').getAttribute('data-drop-active'),'true');await page.getByText('松开以导入剧本',{exact:true}).waitFor();
  await target.dispatchEvent('dragleave',{dataTransfer:data});assert.equal(await page.locator('[data-script-drop]').getAttribute('data-drop-active'),null);await data.dispose();
  const defaults=await target.evaluate(element=>{
    const files=new DataTransfer();files.items.add(new File(['x'],'bad.png'));const fileEvent=new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:files});element.dispatchEvent(fileEvent);
    const text=new DataTransfer();text.setData('text/plain','/fake/story.txt');const textEvent=new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:text});element.dispatchEvent(textEvent);
    return {filePrevented:fileEvent.defaultPrevented,textPrevented:textEvent.defaultPrevented};
  });
  assert.deepEqual(defaults,{filePrevented:true,textPrevented:false});assert.deepEqual(await page.evaluate(()=>window.__scriptDrop.reads),[]);
});
