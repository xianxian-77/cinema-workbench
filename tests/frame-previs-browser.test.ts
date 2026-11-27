import {FRAME_PRODUCT_CAPACITY} from '../src/shared/frame-production';
import {promptValue} from './helpers/prompt-editor';
import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import path from 'node:path';
import sharp from 'sharp';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/frame-previs-browser';

async function fixture(t:{after:(fn:()=>Promise<void>)=>void}){
 const root=process.cwd(),executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
 const bundle=await build({entryPoints:[path.join(root,'tests/fixtures/frame-previs-browser.tsx')],bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'});
 const browser=await chromium.launch({headless:true,executablePath});t.after(()=>browser.close());
 const page=await browser.newPage();page.setDefaultTimeout(5000);await page.route('**/*',route=>route.abort());
 await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');await page.addScriptTag({content:bundle.outputFiles[0].text});return page;
}
const white=(page:Awaited<ReturnType<typeof fixture>>)=>page.getByRole('group',{name:'制作路线',exact:true}).getByRole('button',{name:/白模方案/});
async function programEditor(page:Awaited<ReturnType<typeof fixture>>){
 const editor=page.getByRole('textbox',{name:'完整视频提示词',exact:true});
 await page.locator('.program-output').waitFor();
 return editor;
}
const waitEnabled=async(page:Awaited<ReturnType<typeof fixture>>,name:string)=>page.waitForFunction(label=>[...document.querySelectorAll('button')].some(button=>button.textContent?.trim()===label&&!button.disabled),name);

test('图片路线兼容原流程，白模路线先规划且不会自动提交视频',{timeout:30000},async t=>{
 const page=await fixture(t);
 assert.equal(await promptValue(await programEditor(page)),'0–6秒，虫子推蛋糕，蛋糕留在盒内。');
 assert.equal(await page.getByRole('button',{name:'前往分场',exact:true}).count(),0);
 await white(page).click();
 assert.equal(await page.getByRole('textbox',{name:'完整视频提示词',exact:true}).count(),0);
 await waitEnabled(page,'重新规划白模片段');
 assert.equal(await page.getByRole('button',{name:'重新规划白模片段',exact:true}).isEnabled(),true);
 const generate=page.getByRole('button',{name:'生成本段白模',exact:true});await generate.waitFor();assert.equal(await generate.isEnabled(),true);
 await generate.click();assert.equal(await generate.count(),0);
 assert.equal(await page.getByRole('button',{name:'制作新版白模',exact:true}).isEnabled(),false);
 const direct=page.getByRole('group',{name:'制作路线',exact:true}).getByRole('button',{name:/图＋提示词方案/});
 assert.equal(await direct.isEnabled(),true);
 assert.equal(await page.getByRole('button',{name:'采用白模与提示词',exact:true}).count(),0);
 await direct.click();
 assert.equal(await promptValue(await programEditor(page)),'0–6秒，虫子推蛋糕，蛋糕留在盒内。');
 assert.deepEqual((await page.evaluate(()=>window.__previsUi.calls)).map(call=>call.action),['frame.route.set','frame.previs.generate','frame.route.set']);
});

test('路线切换检查未保存正文，取消后保留原路线和草稿',{timeout:30000},async t=>{
 const page=await fixture(t),editor=await programEditor(page);
 await editor.fill('未保存的新动作');await page.waitForFunction(()=>window.__previsUi.dirty());page.once('dialog',dialog=>dialog.dismiss());await white(page).click();
 assert.equal(await promptValue(editor),'未保存的新动作');assert.equal(await page.evaluate(()=>window.__previsUi.calls.length),0);
 page.once('dialog',dialog=>dialog.accept());await white(page).click();
 assert.equal(await editor.count(),0);await page.waitForFunction(()=>!window.__previsUi.dirty());
});

test('制作方案页保留旧提示词草稿，不覆盖其他窗口的新稿',{timeout:30000},async t=>{
 const page=await fixture(t),editor=await programEditor(page);
 await editor.fill('本窗口草稿');
 await page.evaluate(()=>{const program=window.__previsUi.state().program!;program.revision++;program.segments[0].prompt='其他窗口的新稿';window.__previsUi.frame({program});});
 await page.getByText('本段已有新稿，未保存草稿仍保留。').waitFor();
 assert.equal(await promptValue(editor),'本窗口草稿');
 assert.equal(await page.getByRole('button',{name:'保存修改',exact:true}).isDisabled(),true);
 assert.deepEqual(await page.evaluate(()=>window.__previsUi.calls),[]);
 await page.getByRole('button',{name:'保留草稿继续编辑'}).click();
 await page.getByRole('button',{name:'保存修改',exact:true}).click();
 await page.waitForFunction(()=>window.__previsUi.state().program?.revision===3);
 assert.equal((await page.evaluate(()=>window.__previsUi.calls)).at(-1)?.payload.expectedPrompt,'其他窗口的新稿');
});

test('保存本段固定图片后清除未保存状态，氛围图不会出现在规划素材选择中',{timeout:30000},async t=>{
 const page=await fixture(t);await programEditor(page);
 await page.evaluate(()=>{
  const asset={id:'cake',name:'推蛋糕的虫子',kind:'character' as const,prompt:'',description:'',adoptedRevisionId:'cake1',revisions:[{id:'cake1',number:1,imagePath:'/cake.png',prompt:'',changeRequest:'',createdAt:''},{id:'cake2',number:2,imagePath:'/cake2.png',prompt:'',changeRequest:'',createdAt:''}]};
  window.__previsUi.setAssets([asset,{...asset,id:'atmosphere',name:'氛围原图',kind:'scene',purpose:'atmosphere',sourceEpisodeId:'episode'},{...asset,id:'old-prop',name:'盒中的蛋糕',kind:'prop'}]);
 });
 await page.getByRole('button',{name:'规划设置',exact:true}).click();
 const planning=page.getByRole('dialog',{name:'规划设置'});
 assert.equal(await planning.getByRole('checkbox',{name:'推蛋糕的虫子'}).count(),1);
 assert.equal(await planning.getByRole('checkbox',{name:'盒中的蛋糕'}).count(),0);
 assert.equal(await planning.getByRole('checkbox',{name:'氛围原图'}).count(),0);
 await planning.getByRole('button',{name:'关闭规划设置'}).click();
 await page.getByText('本段来源与固定图片',{exact:true}).click();
 const picker=page.getByLabel('推蛋糕的虫子固定图片版本');
 assert.equal(await picker.inputValue(),'cake1');
 await picker.selectOption('cake2');
 const save=page.getByRole('button',{name:'保存本段来源与图片',exact:true});
 await save.click();
 await page.waitForFunction(()=>window.__previsUi.state().program?.revision===2&&!window.__previsUi.dirty());
 assert.equal(await picker.inputValue(),'cake2');
 assert.equal(await save.isDisabled(),true);
 await page.locator('.program-main > .frame-overview > summary').click();
 assert.equal(await page.getByRole('button',{name:'新增片段',exact:true}).isEnabled(),true);
});

test('白模真实预览与提示词成对采用，检查范围保留展示',{timeout:30000},async t=>{
 const page=await fixture(t);await programEditor(page);await white(page).click();
 await page.evaluate(()=>window.__previsUi.patch({status:'review',videoPath:'/white.mp4',blendPath:'/white.blend',prompt:'0–6秒，参考@视频1的运动，角色外观遵循@图片1。',warnings:['仅核验数值与抽样画面，需检查完整动作。']}));
 await page.getByText('白模已渲染 · 待核对',{exact:true}).waitFor();
 assert.equal(await page.locator('.frame-previs-preview').count(),1);
 assert.match(await page.getByRole('region',{name:'白模预演'}).innerText(),/仅核验数值与抽样画面/);
 await page.getByRole('button',{name:'采用白模与提示词',exact:true}).click();
 assert.equal(await page.getByRole('button',{name:'已采用白模与提示词',exact:true}).isEnabled(),false);
 await page.waitForFunction(()=>document.querySelector('[role="textbox"][aria-label="完整视频提示词"]')?.textContent?.includes('@视频1'));
 assert.match(await promptValue(page.getByRole('textbox',{name:'完整视频提示词',exact:true})),/@视频1/);
 assert.deepEqual((await page.evaluate(()=>window.__previsUi.calls)).map(call=>call.action),['frame.route.set','frame.previs.adopt']);
});

test('失败恢复不伪装成已生成，修改要求保留并用于新版白模',{timeout:30000},async t=>{
 const page=await fixture(t);await programEditor(page);await white(page).click();
 await page.evaluate(()=>window.__previsUi.patch({status:'failed',error:'Blender 渲染中断，工程已保存'}));
 await page.getByRole('alert').waitFor();assert.equal(await page.getByRole('button',{name:'继续本次白模任务',exact:true}).isEnabled(),true);
 const notes=page.getByRole('textbox',{name:'白模制作与修改要求',exact:true});await notes.fill('3–5秒推盒边，蛋糕不离开盒子。');
 assert.equal(await page.getByRole('button',{name:'继续本次白模任务',exact:true}).isEnabled(),false);
 await page.getByRole('button',{name:'制作新版白模',exact:true}).click();
 assert.equal(await notes.inputValue(),'');
 const calls=await page.evaluate(()=>window.__previsUi.calls);assert.deepEqual(calls.at(-1),{action:'frame.previs.generate',payload:{segmentId:'s1',notes:'3–5秒推盒边，蛋糕不离开盒子。'}});
 await page.getByRole('button',{name:'停止白模制作',exact:true}).click();
 await page.getByRole('button',{name:'继续本次白模任务',exact:true}).click();
 assert.deepEqual((await page.evaluate(()=>window.__previsUi.calls)).slice(-2).map(call=>call.action),['frame.previs.cancel','frame.previs.resume']);
});

test('未采用白模的片段阻止视频提交，已采用显示明确参考用途',{timeout:30000},async t=>{
 const page=await fixture(t);await programEditor(page);await white(page).click();await page.evaluate(()=>window.__previsUi.view('video'));
 const generate=page.getByRole('button',{name:'生成本段视频',exact:true});
 assert.equal(await generate.isEnabled(),false);
 await page.waitForFunction(()=>document.querySelector('.video-output-actions button')?.getAttribute('title')?.includes('采用本段白模'));
 assert.match(await generate.getAttribute('title')||'',/采用本段白模/);
 assert.doesNotMatch(await page.locator('.video-result-desk').innerText(),/请先采用本段白模|白模尚未采用/);
 await page.evaluate(()=>window.__previsUi.view('program'));await programEditor(page);await page.evaluate(()=>window.__previsUi.patch({status:'review',videoPath:'/white.mp4',blendPath:'/white.blend',prompt:'对应白模的正式提示词'}));
 await page.getByRole('button',{name:'采用白模与提示词',exact:true}).click();await page.evaluate(()=>window.__previsUi.view('video'));
 await page.getByText('白模运动参考 · 版本 1',{exact:true}).waitFor();
 assert.match(await page.locator('body').innerText(),/白模运动参考 · 版本 1/);
 assert.equal(await page.getByRole('button',{name:'生成本段视频',exact:true}).isEnabled(),true);
 assert(! (await page.evaluate(()=>window.__previsUi.calls)).some(call=>call.action==='frame.video.generate'));
});

test('视频页不需要再次确认制作方案，保存的当前片段可直接生成',{timeout:30000},async t=>{
 const page=await fixture(t);
 await page.evaluate(()=>window.__previsUi.view('video'));
 assert.equal(await page.getByRole('button',{name:'去确认制作方案',exact:true}).count(),0);
 await page.getByRole('button',{name:'生成本段视频',exact:true}).click();
 assert.deepEqual((await page.evaluate(()=>window.__previsUi.calls)).at(-1),{action:'frame.video.generate',payload:{programId:'direct',expectedRevision:1,segmentId:'s1',regenerate:false}});
});

test('视频页右侧提示词编辑自动保存，不依赖视频阶段确认',{timeout:30000},async t=>{
 const page=await fixture(t);
 await page.evaluate(()=>window.__previsUi.view('video'));
 const editor=page.getByRole('textbox',{name:'本段完整提示词',exact:true});
 assert.equal(await editor.isEditable(),true);
 await editor.fill('0–6秒，虫子先停稳，再把蛋糕推到盒边。');
 await editor.press('Tab');
 await page.waitForFunction(()=>window.__previsUi.calls.some(call=>call.action==='frame.segment.save'));
 const saved=(await page.evaluate(()=>window.__previsUi.calls)).find(call=>call.action==='frame.segment.save');
 assert.deepEqual(saved,{action:'frame.segment.save',payload:{programId:'direct',expectedRevision:1,segmentId:'s1',expectedPrompt:'0–6秒，虫子推蛋糕，蛋糕留在盒内。',patch:{prompt:'0–6秒，虫子先停稳，再把蛋糕推到盒边。'}}});
});

test('已有采用视频时，视频页编辑当前稿并按保存后的修订提交',{timeout:30000},async t=>{
 const page=await fixture(t);
 await page.evaluate(()=>{
  const program=window.__previsUi.state().program!;
  Object.assign(program.segments[0],{adoptedTaskId:'old-video',prompt:'方案里已保存的新提示词'});
  window.__previsUi.frame({program,readySegmentIds:['s1']});
  window.__previsUi.tasks([{id:'old-video',projectId:'episode',kind:'video',targetId:'s1',targetType:'segment',status:'completed',prompt:'旧视频实际使用的提示词',inputRevisionIds:[],filePath:'old.mp4',createdAt:'2026-11-04T00:00:00Z',updatedAt:'2026-11-04T00:00:00Z'}]);
  window.__previsUi.view('video');
 });
 const editor=page.getByRole('textbox',{name:'本段完整提示词',exact:true});
 assert.equal(await editor.inputValue(),'方案里已保存的新提示词');
 const regenerate=page.getByRole('button',{name:'再次生成本段',exact:true});
 await waitEnabled(page,'再次生成本段');
 await editor.fill('从当前稿继续修改');
 await regenerate.click();
 await page.waitForFunction(()=>window.__previsUi.calls.some(call=>call.action==='frame.video.generate'));
 assert.deepEqual(await page.evaluate(()=>window.__previsUi.calls),[
  {action:'frame.segment.save',payload:{programId:'direct',expectedRevision:1,segmentId:'s1',expectedPrompt:'方案里已保存的新提示词',patch:{prompt:'从当前稿继续修改'}}},
  {action:'frame.video.generate',payload:{programId:'direct',expectedRevision:2,segmentId:'s1',regenerate:true}},
 ]);
});

test('另一窗口保存同段新稿后，旧草稿不会通过自动保存覆盖原文',{timeout:30000},async t=>{
 const page=await fixture(t);
 await page.evaluate(()=>window.__previsUi.view('video'));
 const editor=page.getByRole('textbox',{name:'本段完整提示词'});
 await editor.fill('旧版本上的未保存草稿');
 await page.evaluate(()=>{
  const program=window.__previsUi.state().program!;
  program.revision++;program.segments[0].prompt='另一窗口刚保存的新稿';
  window.__previsUi.frame({program});
 });
 await page.getByText('本段已有新稿，未保存草稿仍保留。').waitFor();
 await editor.fill('继续编辑旧草稿');await editor.press('Tab');
 const save=page.getByRole('button',{name:'保存提示词',exact:true});
 assert.equal(await save.isDisabled(),true);
 assert.deepEqual(await page.evaluate(()=>window.__previsUi.calls),[]);
 await page.getByText('查看已保存稿',{exact:true}).click();
 assert.equal(await page.getByText('另一窗口刚保存的新稿',{exact:true}).isVisible(),true);
 await page.getByRole('button',{name:'保留草稿继续编辑'}).click();
 assert.equal(await editor.inputValue(),'继续编辑旧草稿');
 assert.deepEqual(await page.evaluate(()=>window.__previsUi.calls),[]);
 await save.click();await page.waitForFunction(()=>window.__previsUi.state().program?.revision===3);
 assert.deepEqual((await page.evaluate(()=>window.__previsUi.calls)).at(-1)?.payload,{programId:'direct',expectedRevision:2,segmentId:'s1',expectedPrompt:'另一窗口刚保存的新稿',patch:{prompt:'继续编辑旧草稿'}});
});

test('视频工作区跨段保留超长草稿，改短后保存，不被上次视频覆盖',{timeout:30000},async t=>{
 const page=await fixture(t);
 await page.evaluate(()=>{
  const program=window.__previsUi.state().program!;
  const [first]=program.segments;
  program.segments.push({...first,id:'second',title:'第二段',order:1,continuityMode:'independent'});
  window.__previsUi.frame({program});
  window.__previsUi.tasks([{id:'old',projectId:'episode',kind:'video',targetId:'s1',status:'completed',prompt:'历史提示词',inputRevisionIds:[],filePath:'old.mp4',createdAt:'2026-11-04T00:00:00Z',updatedAt:'2026-11-04T00:00:00Z'}]);
  window.__previsUi.view('video');
 });
 const editor=page.getByRole('textbox',{name:'本段完整提示词',exact:true}),segments=page.getByRole('group',{name:'视频片段',exact:true});
 assert.match(await editor.inputValue(),/虫子推蛋糕/);
 const draft='文'.repeat(FRAME_PRODUCT_CAPACITY.promptChars+1);
 await editor.fill(draft);
 await segments.getByRole('button',{name:/第二段/}).click();
 await segments.getByRole('button',{name:/推蛋糕/}).click();
 assert.equal(await editor.inputValue(),draft);
 assert.deepEqual(await page.evaluate(()=>window.__previsUi.calls),[]);
 await editor.fill('改短后的当前稿');
 await page.getByRole('button',{name:'保存提示词',exact:true}).click();
 await page.waitForFunction(()=>window.__previsUi.state().program?.segments[0].prompt==='改短后的当前稿');
 assert.equal(await editor.inputValue(),'改短后的当前稿');
});

test('氛围裁图按原图像素一次裁九格，点单图应用后可跨片段复用',{timeout:30000},async t=>{
 const page=await fixture(t);
 await page.addStyleTag({path:path.resolve('src/renderer/production/frame/screenplay-workspace.css')});
 await page.addStyleTag({path:path.resolve('src/renderer/production/frame/program-workbench.css')});
 await page.setViewportSize({width:660,height:780});
 const image='data:image/png;base64,'+(await sharp({create:{width:192,height:108,channels:3,background:'#678f80'}}).png().toBuffer()).toString('base64');
 await page.evaluate(image=>{
  const original=window.studio.call;
  window.studio.call=((method:string,payload:unknown)=>method==='production.asset'?Promise.resolve(image):original(method as never,payload as never)) as typeof original;
  const program=window.__previsUi.state().program!;
  program.segments.push({...program.segments[0],id:'second',title:'第二段',order:1,continuityMode:'independent'});
  window.__previsUi.frame({program});
  window.__previsUi.setAssets([{id:'sheet',kind:'scene',purpose:'atmosphere',name:'联系表',sourceEpisodeId:'episode',description:'',prompt:'',adoptedRevisionId:'sheet-v1',revisions:[{id:'sheet-v1',number:1,imagePath:'/sheet.png',prompt:'',changeRequest:'',createdAt:'now'}]}]);
  window.__previsUi.view('video');
 },image);
 const open=page.getByRole('button',{name:'氛围裁图',exact:true});
 await open.click();
 const dialog=page.getByRole('dialog',{name:'氛围裁图'});
 const guides=dialog.getByRole('slider');
 await guides.last().waitFor();
 assert.equal(await guides.count(),4);
 assert.equal(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1),true);
 await dialog.getByRole('slider',{name:'第 1 条纵线'}).press('ArrowRight');
 await dialog.getByRole('button',{name:'裁全部九格'}).click();
 const tiles=dialog.getByRole('button',{name:/^裁图 \d+$/});
 await tiles.nth(8).waitFor();
 assert.equal(await dialog.getByRole('button',{name:/^裁图 \d+$/,pressed:true}).count(),0);
 const calls=await page.evaluate(()=>window.__previsUi.calls);
 const panels=calls[0].payload.panels as Array<{rect:{left:number;top:number;width:number;height:number}}>;
 assert.equal(calls[0].action,'frame.atmosphere.crop');
 assert.deepEqual(panels[0].rect,{left:0,top:0,width:66,height:36});
 assert.equal(panels.reduce((total,panel)=>total+panel.rect.width*panel.rect.height,0),192*108);
 await tiles.nth(7).click();await tiles.nth(1).click();
 await dialog.getByRole('button',{name:'应用到本段'}).click();
 await dialog.waitFor({state:'hidden'});
 const applied=(await page.evaluate(()=>window.__previsUi.calls)).at(-1)!;
 assert.equal(applied.action,'frame.segment.save');
 assert.deepEqual(applied.payload.atmospherePanels,[panels[1],panels[7]]);
 await page.getByRole('group',{name:'视频片段'}).getByRole('button',{name:/第二段/}).click();
 await open.click();await tiles.nth(8).waitFor();
 assert.equal(await tiles.count(),9);
 assert.equal(await dialog.getByRole('button',{name:/^裁图 \d+$/,pressed:true}).count(),0);
});

test('视频生成进度刷新不会重置右侧提示词、光标或滚动位置',{timeout:30000},async t=>{
 const page=await fixture(t);
 await page.evaluate(()=>window.__previsUi.view('video'));
 const editor=page.getByRole('textbox',{name:'本段完整提示词',exact:true});
 const prompt=Array.from({length:80},(_,index)=>`第${index+1}行：保持虫子推蛋糕的方向、接触点和动作节奏。`).join('\n');
 await editor.fill(prompt);
 await editor.evaluate((element:HTMLTextAreaElement)=>{element.focus();element.selectionStart=1200;element.selectionEnd=1200;element.scrollTop=640;});
 await page.evaluate(async()=>{
  for(let index=0;index<36;index++){
   window.__previsUi.tasks([{id:'video-active',projectId:'episode',kind:'video',targetId:'s1',targetType:'segment',status:'pending',prompt:'生成中的视频',inputRevisionIds:[],createdAt:'2026-11-04T00:00:00Z',updatedAt:new Date(Date.now()+index).toISOString()}]);
   await new Promise(requestAnimationFrame);
  }
 });
 assert.equal(await editor.inputValue(),prompt);
 const retained=await editor.evaluate((element:HTMLTextAreaElement)=>({focused:document.activeElement===element,selection:element.selectionStart,scroll:element.scrollTop}));
 assert.equal(retained.focused,true);
 assert.equal(retained.selection,1200);
 assert.ok(retained.scroll>=638,`scrollTop=${retained.scroll}`);
});

test('白模空规划切为图片路线后，独立编写本段提示词而不重做整集',{timeout:30000},async t=>{
 const page=await fixture(t);await programEditor(page);await white(page).click();await page.waitForFunction(()=>!window.__previsUi.dirty());await page.locator('.program-segment-controls details > summary').click();await page.getByRole('group',{name:'本段路线',exact:true}).getByRole('button',{name:'图片',exact:true}).click();
 const generate=page.getByRole('button',{name:'编写本段提示词',exact:true});await generate.waitFor();assert.equal(await generate.isEnabled(),true);
 await generate.click();assert.deepEqual((await page.evaluate(()=>window.__previsUi.calls)).at(-1),{action:'frame.segment.generate',payload:{segmentId:'s1'}});
 assert.equal(await page.getByRole('region',{name:'白模预演'}).count(),0);
});


test('白模有效性使用后台内容签名结果，历史版本需明确选择才能采用',{timeout:30000},async t=>{
 const page=await fixture(t);await programEditor(page);await white(page).click();
 await page.evaluate(()=>window.__previsUi.patch({status:'review',programId:'old-program',current:true,videoPath:'/white.mp4',blendPath:'/white.blend',prompt:'当前内容匹配的提示词'}));
 const adopt=page.getByRole('button',{name:'采用白模与提示词',exact:true});await adopt.waitFor();assert.equal(await adopt.isEnabled(),true);
 await page.evaluate(()=>window.__previsUi.patch({current:false}));await page.getByText(/人工核对画面仍适用时，可明确采用历史白模/).waitFor();
 const historical=page.getByRole('button',{name:'采用历史白模',exact:true});assert.equal(await historical.isEnabled(),true);assert.equal(await page.locator('.frame-previs-preview').count(),1);
 page.once('dialog',dialog=>dialog.accept());await historical.click();
 assert.deepEqual((await page.evaluate(()=>window.__previsUi.calls)).at(-1),{action:'frame.previs.adopt',payload:{id:'white1',acceptHistorical:true}});
 await page.evaluate(()=>window.__previsUi.patch({current:false,bindingCurrent:true}));
 assert.equal(await page.getByRole('button',{name:'已采用白模与提示词',exact:true}).isDisabled(),true);
 assert.equal(await page.getByRole('button',{name:'采用历史白模',exact:true}).count(),0);
});


test('任务中心定位白模所在片段和版本，继续与停止只调用原白模任务',{timeout:30000},async t=>{
 const page=await fixture(t);await programEditor(page);await white(page).click();
 await page.evaluate(()=>{window.__previsUi.patch({segmentId:'s2',status:'review',videoPath:'/white.mp4',blendPath:'/white.blend',prompt:'第二段白模提示词'});window.__previsUi.view('center');});
 await page.getByRole('button',{name:'查看白模',exact:true}).click();
 await programEditor(page);
 await page.getByRole('textbox',{name:'与此白模匹配的提示词',exact:true}).waitFor();
 assert.equal(await page.getByRole('textbox',{name:'与此白模匹配的提示词',exact:true}).inputValue(),'第二段白模提示词');
 assert.equal(await page.getByRole('button',{name:/02.*蛋糕停止/}).getAttribute('aria-pressed'),'true');
 const call=(await page.evaluate(()=>window.__previsUi.calls)).at(-1);assert.deepEqual(call,{action:'navigate',payload:{id:'episode',stage:3,focus:{kind:'frame-prompt',id:'s2',taskId:'white1'}}});
 await page.evaluate(()=>{window.__previsUi.patch({status:'interrupted'});window.__previsUi.view('center');});
 await page.getByText('更多操作',{exact:true}).click();await page.getByRole('button',{name:'继续白模任务',exact:true}).click();
 assert.deepEqual((await page.evaluate(()=>window.__previsUi.calls)).at(-1),{action:'frame.previs.resume',payload:{projectId:'episode',id:'white1'}});
 await page.getByText('更多操作',{exact:true}).click();await page.getByRole('button',{name:'停止白模制作',exact:true}).click();
 assert.deepEqual((await page.evaluate(()=>window.__previsUi.calls)).at(-1),{action:'frame.previs.cancel',payload:{projectId:'episode',id:'white1'}});
});

test('从任务中心查看历史白模不会切换当前图片路线或采用旧提示词',{timeout:30000},async t=>{
 const page=await fixture(t);
 await page.evaluate(()=>{window.__previsUi.patch({segmentId:'s2',status:'review',current:false,videoPath:'/historical.mp4',blendPath:'/historical.blend',prompt:'历史白模专属提示词'});window.__previsUi.view('center');});
 await page.getByRole('button',{name:'查看白模',exact:true}).click();
 const history=page.getByRole('region',{name:'历史白模预览',exact:true});await history.waitFor();
 assert.equal(await history.getByRole('textbox',{name:'与此白模匹配的提示词',exact:true}).inputValue(),'历史白模专属提示词');
 assert.equal(await history.getByRole('button',{name:/生成本段白模|制作新版白模|采用白模与提示词|继续本次白模任务|停止白模制作/}).count(),0);
 assert.equal((await page.evaluate(()=>window.__previsUi.state())).frame.productionRoute,'direct');assert.equal((await page.evaluate(()=>window.__previsUi.state())).program?.id,'direct');
 assert.deepEqual((await page.evaluate(()=>window.__previsUi.calls)).map(call=>call.action),['navigate']);
 await page.getByRole('button',{name:'返回当前制作方案',exact:true}).click();
 const editor=await programEditor(page);await editor.waitFor();
 assert.equal(await promptValue(editor),'0–6秒，虫子推蛋糕，蛋糕留在盒内。');
});

test('修改当前白模沿用新版生成入口，不传递服务未支持的基线参数',{timeout:30000},async t=>{
 const page=await fixture(t);await white(page).click();
 await page.evaluate(()=>window.__previsUi.patch({status:'review',videoPath:'/v1.mp4',blendPath:'/v1.blend',prompt:'第一版白模提示词',current:true}));
 await page.getByRole('textbox',{name:'白模制作与修改要求',exact:true}).fill('只调整3秒动作');
 await page.getByRole('button',{name:'制作新版白模',exact:true}).click();
 assert.deepEqual((await page.evaluate(()=>window.__previsUi.calls)).at(-1),{action:'frame.previs.generate',payload:{segmentId:'s1',notes:'只调整3秒动作'}});
});


test('结果链接只读打开历史提示词方案，不采用它或回退到最新正文',{timeout:30000},async t=>{
 const page=await fixture(t);await white(page).click();const before=await page.evaluate(()=>window.__previsUi.calls.length);
 await page.evaluate(()=>window.__previsUi.focus({kind:'frame-prompt',id:'s1',programId:'direct'}));
 const preview=page.getByRole('region',{name:'历史制作方案预览'});await preview.waitFor();assert.match(await preview.innerText(),/蛋糕留在盒内/);
 assert.equal(await page.evaluate(()=>window.__previsUi.state().program?.id),'previs');assert.equal(await page.evaluate(()=>window.__previsUi.calls.length),before);
 await preview.getByRole('button',{name:'返回当前制作方案'}).click();await page.getByRole('button',{name:'生成本段白模',exact:true}).waitFor();
 await page.evaluate(()=>window.__previsUi.focus({kind:'frame-prompt',id:'s1',programId:'missing'}));await page.getByText('此方案版本已不存在',{exact:true}).waitFor();
 assert.equal(await page.getByRole('textbox',{name:'完整视频提示词',exact:true}).count(),0);
});


test('白模超长要求完整保留并阻止提交，按字符而非 UTF16 单元计数',{timeout:30000},async t=>{
 const page=await fixture(t);await programEditor(page);await white(page).click();
 const notes=page.getByRole('textbox',{name:'白模制作与修改要求',exact:true}),generate=page.getByRole('button',{name:'生成本段白模',exact:true});
 const long='镜'.repeat(FRAME_PRODUCT_CAPACITY.instructionChars+1);await notes.fill(long);assert.equal(await notes.inputValue(),long);assert.equal(await generate.isEnabled(),false);
 assert.equal(await page.evaluate(()=>window.__previsUi.calls.some(c=>c.action==='frame.previs.generate')),false);
 const accepted='🌧'.repeat(FRAME_PRODUCT_CAPACITY.instructionChars);await notes.fill(accepted);assert.equal(await generate.isEnabled(),true);
 await generate.click();const last=await page.evaluate(()=>window.__previsUi.calls.at(-1));assert.equal(last?.action,'frame.previs.generate');assert.equal(last?.payload.notes,accepted);
});

test('已采用的白模过期后显示失效原因，继续制作入口使用当前片段',{timeout:30000},async t=>{
 const page=await fixture(t);await programEditor(page);await white(page).click();
 await page.evaluate(()=>window.__previsUi.patch({status:'review',current:true,videoPath:'/white.mp4',blendPath:'/white.blend',prompt:'@视频1 定动作，@图片1 定外观。'}));
 await page.getByRole('button',{name:'采用白模与提示词',exact:true}).click();
 await page.evaluate(()=>window.__previsUi.patch({current:true,prompt:'@视频1 与当前正文不同的原候选提示词'}));
 await waitEnabled(page,'采用白模与提示词');
 await page.evaluate(()=>window.__previsUi.patch({status:'completed',current:false}));
 await page.getByText('已失效的白模版本 1',{exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'已采用白模与提示词',exact:true}).count(),0);
 assert.doesNotMatch(await page.getByRole('group',{name:'白模版本'}).innerText(),/已采用/);
 await page.evaluate(()=>window.__previsUi.view('video'));

 await page.getByText('白模运动参考 · 版本 1',{exact:true}).waitFor();
 const generate=page.getByRole('button',{name:'生成本段视频',exact:true});
 assert.equal(await generate.isEnabled(),false);
 assert.match(await generate.getAttribute('aria-description')||'',/白模已失效/);
 assert.doesNotMatch(await page.locator('.video-result-desk').innerText(),/白模已失效/);
 await page.evaluate(()=>window.__previsUi.view('program'));
 await programEditor(page);await page.getByRole('textbox',{name:'白模制作与修改要求'}).fill('按新时间点修改。');
 await page.getByRole('button',{name:'制作新版白模',exact:true}).click();
 assert.deepEqual((await page.evaluate(()=>window.__previsUi.calls)).at(-1),{action:'frame.previs.generate',payload:{segmentId:'s1',notes:'按新时间点修改。'}});
});


test('选择白模镜头和摄影机范围，经现有制作入口提交精确版本与镜号',{timeout:30000},async t=>{
 const page=await fixture(t);await programEditor(page);await white(page).click();
 await page.evaluate(()=>window.__previsUi.patch({status:'review',current:true,videoPath:'/v1.mp4',blendPath:'/v1.blend',prompt:'白模提示词',
   cameraShots:[{id:'shot1',startFrame:1,endFrame:72},{id:'shot2',startFrame:73,endFrame:144}]}));
 const scope=page.getByRole('combobox',{name:'白模修改范围'});await scope.selectOption('camera');
 const shots=page.getByRole('combobox',{name:'要修改的镜头'});
 await shots.selectOption({label:'镜 2 · 第 73–144 帧 · shot2'});
 const generate=page.getByRole('button',{name:'修改所选镜头摄影机'});
 assert.equal(await generate.isEnabled(),false);
 await page.getByRole('textbox',{name:'白模制作与修改要求'}).fill('换为50毫米，保持原位置');
 await generate.click();
 assert.deepEqual((await page.evaluate(()=>window.__previsUi.calls)).at(-1),{action:'frame.previs.generate',payload:{
   segmentId:'s1',notes:'换为50毫米，保持原位置',cameraRevision:{baseTaskId:'white1',shotId:'shot2'}}});
});

test('白模直接使用本段当前已采用图片并保留修改要求',{timeout:30000},async t=>{
 const page=await fixture(t);await programEditor(page);await white(page).click();
 await page.evaluate(()=>window.__previsUi.setAssets([{
  id:'cake',name:'盒中的蛋糕',kind:'prop',description:'蛋糕高15厘米',prompt:'蛋糕参考',adoptedRevisionId:'cake1',
  revisions:[{id:'cake1',number:1,imagePath:'/cake.png',prompt:'',changeRequest:'',createdAt:''},
    {id:'newer-unselected',number:2,imagePath:'/newer-cake.png',prompt:'',changeRequest:'',createdAt:''}],
 }],true));
 const panel=page.getByRole('region',{name:'白模预演'}),reuse=panel.getByRole('button',{name:'生成本段白模',exact:true});
 await reuse.waitFor();
 const notes=panel.getByRole('textbox',{name:'白模制作与修改要求'});await notes.fill('第3秒蛋糕盒盖抬起');
 await reuse.click();
 assert.deepEqual(await page.evaluate(()=>window.__previsUi.calls.at(-1)),{action:'frame.previs.generate',payload:{segmentId:'s1',notes:'第3秒蛋糕盒盖抬起'}});
});

test('缺少可用采用图片时，白模列出素材名和处理方法并阻止制作',{timeout:30000},async t=>{
 const page=await fixture(t);await programEditor(page);await white(page).click();
 await page.evaluate(()=>window.__previsUi.setAssets([{id:'cake',name:'盒中的蛋糕',kind:'prop',description:'蛋糕高15厘米',prompt:'蛋糕参考',revisions:[]}]));
 const panel=page.getByRole('region',{name:'白模预演'}),alert=panel.getByRole('alert');
 await alert.waitFor();assert.match(await alert.innerText(),/盒中的蛋糕/);assert.match(await alert.innerText(),/缺少已采用的图片/);assert.match(await alert.innerText(),/请到资产阶段/);
 assert.equal(await panel.getByRole('button',{name:'生成本段白模',exact:true}).isEnabled(),false);
 assert.equal(await panel.getByRole('button',{name:'沿用本段图片并制作白模',exact:true}).count(),0);
 assert.equal(await page.evaluate(()=>window.__previsUi.calls.some(call=>call.action==='frame.previs.generate')),false);
});
