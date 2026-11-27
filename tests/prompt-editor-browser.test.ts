import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {mkdir} from 'node:fs/promises';
import {chromium,type Locator,type Page} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/prompt-editor-browser';

let bundle:Promise<Awaited<ReturnType<typeof build>>>;
async function fixture(t:test.TestContext){
  bundle??=build({entryPoints:['tests/fixtures/prompt-editor-browser.tsx'],bundle:true,write:false,outdir:'work/prompt-editor-test',format:'iife',platform:'browser',jsx:'automatic',logLevel:'silent'});
  const browser=await chromium.launch({headless:true,executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:960,height:680}});page.setDefaultTimeout(6000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));t.after(()=>assert.deepEqual(errors,[]));
  await page.route('**/*',route=>route.abort());await page.setContent('<div id="root"></div>');
  const output=await bundle;for(const css of output.outputFiles!.filter(file=>file.path.endsWith('.css')))await page.addStyleTag({content:css.text});
  await page.addStyleTag({content:'body{margin:0;background:#fcf2e6}.prompt-editor-test-shell{margin:24px auto;padding:22px;width:calc(100% - 48px);max-width:900px;box-sizing:border-box;background:#fff7eb;border:1px solid #44343c;border-radius:8px;box-shadow:4px 5px 0 #9e948f;min-width:0}.prompt-editor-test-shell>header{display:flex;justify-content:space-between;align-items:center;gap:12px}.prompt-editor-test-shell h1{font-size:22px}.prompt-editor-test-shell nav{display:flex;gap:8px}.prompt-editor-test-shell [role=textbox]{min-height:260px;max-height:450px;overflow-y:auto;}'});
  await page.addScriptTag({content:output.outputFiles!.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByRole('textbox',{name:'完整视频提示词',exact:true}).waitFor();return page;
}
const editor=(page:Page)=>page.getByRole('textbox',{name:'完整视频提示词',exact:true});
const raw=(page:Page)=>page.getByTestId('raw-prompt').textContent();
async function selectAll(field:Locator){await field.evaluate(element=>{element.focus();const range=document.createRange();range.selectNodeContents(element);const selection=getSelection()!;selection.removeAllRanges();selection.addRange(range);});}
async function caret(field:Locator,end:boolean){await field.evaluate((element,atEnd)=>{element.focus();const range=document.createRange();range.selectNodeContents(element);range.collapse(!atEnd);const selection=getSelection()!;selection.removeAllRanges();selection.addRange(range);},end);}
async function paste(field:Locator,text:string){await field.evaluate((element,value)=>{const clipboard=new DataTransfer();clipboard.setData('text/plain',value);clipboard.setData('text/html','<b>不得插入这段 HTML</b>');element.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clipboard,bubbles:true,cancelable:true}));},text);}
async function waitRaw(page:Page,value:string){try{await page.waitForFunction(expected=>document.querySelector('[data-testid="raw-prompt"]')?.textContent===expected,value);}catch(error){assert.equal(await raw(page),value,'编辑器保存的原始文本不同于期望');throw error;}}
const token=(field:Locator,alias:string)=>field.locator('[data-prompt-token]').filter({hasText:new RegExp(`^${alias}$`)});

test('可编辑正文中的十二个引用保持静态，编辑或聚焦时不会弹出素材浮层',{timeout:30000},async t=>{
  const page=await fixture(t),field=editor(page),tokens=field.locator('[data-prompt-token]');
  assert.ok(parseFloat(await field.evaluate(element=>getComputedStyle(element).fontSize))>=15);
  assert.equal(await tokens.count(),12);
  assert.equal(await field.getByRole('button',{name:/^@图片\d+ · /}).count(),0);
  await page.waitForFunction(()=>document.querySelector('[role="textbox"]')?.querySelectorAll('img').length===12);
  const second=token(field,'@图片2');
  assert.ok(decodeURIComponent((await second.locator('img').getAttribute('src'))||'').includes('/asset2-v1.png'));
  await second.hover();
  await page.waitForTimeout(200);
  assert.equal(await page.getByRole('figure',{name:'@图片2 素材预览',exact:true}).count(),0);
  await second.click();
  await page.waitForTimeout(200);
  assert.equal(await page.getByRole('figure',{name:'@图片2 素材预览',exact:true}).count(),0);
  assert.equal(await raw(page),await page.evaluate(()=>window.__promptEditorTest.initial));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'长名称和正文不能横向撑开960桌面');
  assert.ok(await field.evaluate(element=>element.scrollWidth<=element.clientWidth+1),'正文应换行而非横向滚动');
  assert.ok((await page.evaluate(()=>window.__promptEditorTest.calls)).every(call=>String(call.payload.path).endsWith('-v1.png')),'只能取已采用图');
  await mkdir('work/acceptance',{recursive:true});await page.screenshot({path:'work/acceptance/prompt-editor-inline-960x680.png'});
  await page.mouse.move(5,5);await caret(field,false);
  assert.equal(await field.evaluate(element=>element===document.activeElement),true);
  assert.equal(await page.locator('.prompt-reference-preview').count(),0);
  await page.screenshot({path:'work/acceptance/prompt-editor-focus-960x680.png'});
});

test('光标输入、换行、原始文本复制与粘贴不会混入引用卡名称',{timeout:30000},async t=>{
  const page=await fixture(t),field=editor(page),initial=(await raw(page))!;
  await caret(field,false);await page.keyboard.insertText('新增开头：');await waitRaw(page,'新增开头：'+initial);
  await caret(field,true);await page.keyboard.press('Enter');await page.keyboard.insertText('末行');await waitRaw(page,'新增开头：'+initial+'\n末行');
  await selectAll(field);
  const copied=await field.evaluate(element=>{const clipboard=new DataTransfer();element.dispatchEvent(new ClipboardEvent('copy',{clipboardData:clipboard,bubbles:true,cancelable:true}));return clipboard.getData('text/plain');});
  assert.equal(copied,await raw(page),'复制必须是可保存提示词，不包含素材名字、版本号或缩略图标签');
  await paste(field,'改为 @图片1\n第二行 @图片2\n\n最后一行');
  await waitRaw(page,'改为 @图片1\n第二行 @图片2\n\n最后一行');
  assert.equal(await field.locator('[data-prompt-token]').count(),2);
  assert.equal(await field.locator('b').filter({hasText:'不得插入这段 HTML'}).count(),0);
});

test('删除整张引用可撤销和重做，普通编辑也有一致的撤销历史',{timeout:30000},async t=>{
  const page=await fixture(t),field=editor(page);await selectAll(field);await paste(field,'甲 @图片2 乙\n丙 @图片1 丁');
  const original=(await raw(page))!,second=token(field,'@图片2');
  await second.evaluate(element=>{const atomic=element.closest('[contenteditable="false"]')||element;const range=document.createRange();range.selectNode(atomic);const selection=getSelection()!;selection.removeAllRanges();selection.addRange(range);});
  await page.keyboard.press('Backspace');await waitRaw(page,'甲  乙\n丙 @图片1 丁');
  assert.equal(await token(field,'@图片2').count(),0);
  await page.keyboard.press('ControlOrMeta+z');await waitRaw(page,original);
  assert.equal(await token(field,'@图片2').count(),1);
  await page.keyboard.press('ControlOrMeta+Shift+z');await waitRaw(page,'甲  乙\n丙 @图片1 丁');
  await caret(field,true);await page.keyboard.insertText(' 新增');await waitRaw(page,'甲  乙\n丙 @图片1 丁 新增');
  await page.keyboard.press('ControlOrMeta+z');await waitRaw(page,'甲  乙\n丙 @图片1 丁');
  await page.keyboard.press('ControlOrMeta+Shift+z');await waitRaw(page,'甲  乙\n丙 @图片1 丁 新增');
});

test('中文输入法组合输入保留完整汉字和旁边引用，不在组合中重建内容',{timeout:30000},async t=>{
  const page=await fixture(t),field=editor(page);await selectAll(field);await paste(field,'场景 @图片1\n');await waitRaw(page,'场景 @图片1\n');await caret(field,true);
  const session=await page.context().newCDPSession(page);
  await session.send('Input.imeSetComposition',{text:'zhong',selectionStart:5,selectionEnd:5});
  await session.send('Input.imeSetComposition',{text:'中文',selectionStart:2,selectionEnd:2});
  await session.send('Input.insertText',{text:'中文'});
  await waitRaw(page,'场景 @图片1\n中文');
  assert.equal(await token(field,'@图片1').count(),1);
  assert.equal((await raw(page))?.includes('zhong'),false);
  await page.keyboard.insertText('输入完成');await waitRaw(page,'场景 @图片1\n中文输入完成');
  await session.send('Input.imeSetComposition',{text:'quxiao',selectionStart:6,selectionEnd:6});
  await session.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});
  await waitRaw(page,'场景 @图片1\n中文输入完成');
  await selectAll(field);await paste(field,'甲乙 @图片2 丙丁');await waitRaw(page,'甲乙 @图片2 丙丁');
  await field.evaluate(element=>{element.focus();const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);let node=walker.nextNode();while(node&&!node.textContent?.startsWith('甲乙'))node=walker.nextNode();if(!node)throw Error('未找到待输入文本');const range=document.createRange();range.setStart(node,1);range.collapse(true);const selected=getSelection()!;selected.removeAllRanges();selected.addRange(range);});
  await session.send('Input.imeSetComposition',{text:'zhong',selectionStart:5,selectionEnd:5});
  await session.send('Input.insertText',{text:'中文'});await waitRaw(page,'甲中文乙 @图片2 丙丁');
  await token(field,'@图片2').locator('.prompt-reference-chip').evaluate(element=>{const atomic=element.closest('[contenteditable="false"]')!;const range=document.createRange();range.setStartAfter(atomic);range.collapse(true);const selected=getSelection()!;selected.removeAllRanges();selected.addRange(range);});
  await session.send('Input.imeSetComposition',{text:'pang',selectionStart:4,selectionEnd:4});
  await session.send('Input.insertText',{text:'旁边'});await waitRaw(page,'甲中文乙 @图片2旁边 丙丁');
  assert.equal(await token(field,'@图片2').count(),1,'在引用旁组合输入不能移除引用');
});

test('外部切换版本同步文本及素材绑定，不能串入上一版本的编辑历史',{timeout:30000},async t=>{
  const page=await fixture(t),field=editor(page);await caret(field,true);await page.keyboard.insertText('第一版临时修改');
  await page.getByRole('button',{name:'切换版本 2',exact:true}).click();
  const expected='第二版仅保留 @图片1 的角色。\n场景改为 @图片2。';await waitRaw(page,expected);
  const first=token(field,'@图片1');await first.locator('img').waitFor();
  assert.ok(decodeURIComponent((await first.locator('img').getAttribute('src'))||'').includes('/asset2-v1.png'));
  assert.equal(await field.locator('[data-prompt-token]').count(),2);
  await caret(field,true);await page.keyboard.press('ControlOrMeta+z');assert.equal(await raw(page),expected,'切换版本后撤销不可把上一版本草稿注入当前版本');
  await page.getByRole('button',{name:'切换版本 1',exact:true}).click();await waitRaw(page,await page.evaluate(()=>window.__promptEditorTest.initial));
  await token(field,'@图片1').locator('img').waitFor();
  assert.ok(decodeURIComponent((await token(field,'@图片1').locator('img').getAttribute('src'))||'').includes('/asset7-v1.png'));
});
