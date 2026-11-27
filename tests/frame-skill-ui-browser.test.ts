import {FRAME_PRODUCT_CAPACITY} from '../src/shared/frame-production';
import {promptValue} from './helpers/prompt-editor';
import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import path from 'node:path';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/frame-skill-ui-browser';

async function browserFixture(t:{after:(fn:()=>Promise<void>)=>void},styled=false){
  const root=process.cwd(),executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  const bundled=await build({entryPoints:[path.join(root,'tests/fixtures/frame-skill-ui-browser.tsx')],bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',...(styled?{outdir:'work/planning-ui-bundle'}:{loader:{'.css':'empty' as const}}),define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'});
  const browser=await chromium.launch({headless:true,executablePath});t.after(()=>browser.close());
  const page=await browser.newPage();page.setDefaultTimeout(5000);await page.route('**/*',route=>route.abort());
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));t.after(async()=>assert.deepEqual(errors,[]));
  await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');for(const css of bundled.outputFiles.filter(f=>f.path.endsWith('.css')))await page.addStyleTag({content:css.text});await page.addScriptTag({content:(bundled.outputFiles.find(f=>f.path.endsWith('.js'))||bundled.outputFiles[0]).text});
  return page;
}
async function openProgram(page:Awaited<ReturnType<typeof browserFixture>>){
 const editor=page.getByRole('textbox',{name:'完整视频提示词',exact:true});await editor.waitFor();return editor;
}
async function settings(page:Awaited<ReturnType<typeof browserFixture>>){await page.getByRole('button',{name:/^规划设置/}).click();return page.getByRole('dialog',{name:'规划设置',exact:true});}
async function closeSettings(page:Awaited<ReturnType<typeof browserFixture>>){await page.getByRole('button',{name:'关闭规划设置',exact:true}).click();}

async function previewLatest(page:Awaited<ReturnType<typeof browserFixture>>){
 const history=page.locator('.program-version-history');if(await history.getAttribute('open')===null)await history.locator('summary').click();
 await history.getByRole('button',{name:/^方案 v3/}).click();return page.getByRole('dialog',{name:'方案 v3 · 预览'});
}

test('新候选先预览再采用；不会覆盖草稿，确认后继续追加保存',{timeout:30000},async t=>{
 const page=await browserFixture(t),editor=await openProgram(page);
 assert.equal(await page.locator('.program-version-picker').count(),0);assert.equal(await page.getByRole('group',{name:'方案历史'}).count(),0);
 await editor.fill('未保存 A');let dialog=await settings(page);await dialog.getByRole('textbox',{name:'补充要求',exact:true}).fill('未保存要求 A');await dialog.getByRole('checkbox',{name:'资产 a',exact:true}).uncheck();await closeSettings(page);
 await page.evaluate(()=>window.__skillUi.publish());await page.locator('.program-version-history').waitFor();
 assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,0);
 await previewLatest(page);page.once('dialog',d=>d.dismiss());await page.getByRole('button',{name:'采用此方案',exact:true}).click();await page.getByRole('dialog',{name:'方案 v3 · 预览'}).getByRole('button',{name:'取消',exact:true}).click();assert.equal((await page.evaluate(()=>window.__skillUi.program())).id,'program-A');assert.equal(await promptValue(editor),'未保存 A');
 dialog=await settings(page);assert.equal(await dialog.getByRole('textbox',{name:'补充要求',exact:true}).inputValue(),'要求 A','关闭设置应撤回本次编辑');assert.equal(await dialog.getByRole('checkbox',{name:'资产 a',exact:true}).isChecked(),true);await closeSettings(page);
 await previewLatest(page);page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'采用此方案',exact:true}).click();await page.waitForFunction(()=>window.__skillUi.program().id==='program-B');assert.equal(await promptValue(editor),'方案提示词 B');dialog=await settings(page);assert.equal(await dialog.getByRole('textbox',{name:'补充要求',exact:true}).inputValue(),'要求 B');await closeSettings(page);assert.equal(await page.evaluate(()=>window.__skillUi.dirty()),false);
 await page.getByRole('button',{name:/片段二/}).click();await editor.fill('保存的新提示词');await page.getByRole('button',{name:'保存修改'}).click();assert.equal((await page.evaluate(()=>window.__skillUi.program())).revision,4);assert.equal((await page.evaluate(()=>window.__skillUi.program())).id,'saved');assert.equal(await promptValue(editor),'保存的新提示词');assert.equal(await page.evaluate(()=>window.__skillUi.dirty()),false);
});

test('新候选显式采用失败不循环重试，精确历史引用保持原版',{timeout:30000},async t=>{
 const page=await browserFixture(t);await openProgram(page);await page.evaluate(()=>{window.__skillUi.failNext();window.__skillUi.publish();});
 assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,0);await previewLatest(page);await page.getByRole('button',{name:'采用此方案',exact:true}).click();assert.deepEqual((await page.evaluate(()=>window.__skillUi.calls))[0],{action:'frame.program.select',payload:{programId:'program-B',expectedProgramId:'program-A'}});await page.getByRole('dialog').getByRole('button',{name:'取消',exact:true}).click();
 await page.evaluate(()=>window.__skillUi.focus('program-B'));await page.locator('[aria-label="历史制作方案预览"]').waitFor();assert.match(await page.locator('[aria-label="历史制作方案预览"]').innerText(),/方案提示词 B/);assert.equal((await page.evaluate(()=>window.__skillUi.program())).id,'program-A');assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,1);
 await page.getByRole('button',{name:'返回当前制作方案',exact:true}).click();await previewLatest(page);await page.getByRole('button',{name:'采用此方案',exact:true}).click();await page.waitForFunction(()=>window.__skillUi.program().id==='program-B');assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,2);
 await page.evaluate(()=>window.__skillUi.focus('program-A'));await page.locator('[aria-label="历史制作方案预览"]').waitFor();assert.match(await page.locator('[aria-label="历史制作方案预览"]').innerText(),/方案提示词 A/);assert.equal((await page.evaluate(()=>window.__skillUi.program())).id,'program-B');
});

test('干净方案的新产出也须先预览再显式采用',{timeout:30000},async t=>{
 const page=await browserFixture(t);await openProgram(page);await page.evaluate(()=>window.__skillUi.publish());assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,0);await previewLatest(page);await page.getByRole('button',{name:'采用此方案',exact:true}).click();await page.waitForFunction(()=>window.__skillUi.program().id==='program-B');assert.equal(await promptValue(await openProgram(page)),'方案提示词 B');assert.equal(await page.locator('.program-version-picker').count(),0);assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,1);
});

test('任何更高修订候选均不自动替换当前方案，采用须经预览',{timeout:30000},async t=>{
 const page=await browserFixture(t),editor=await openProgram(page);
 await page.evaluate(()=>window.__skillUi.publish({inputSignature:'obsolete-assets',scriptText:'旧剧本',dependencySignature:'current-assets'}));
 await page.waitForFunction(()=>window.__skillUi.programs().find(program=>program.id==='program-B')?.revision===3);
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 assert.equal((await page.evaluate(()=>window.__skillUi.program())).id,'program-A');assert.equal(await promptValue(editor),'方案提示词 A');assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,0);assert.equal(await page.getByRole('button',{name:'载入最新方案',exact:true}).count(),0);
 // Even a matching legacy input hash cannot authorize a different story's candidate.
 await page.evaluate(()=>window.__skillUi.publish({inputSignature:'same-input',scriptText:'另一份旧剧本'}));
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,0);
 await page.evaluate(()=>window.__skillUi.publish({inputSignature:'current-assets',scriptText:'剧本',dependencySignature:'separate-dependency-hash'}));
 assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,0);await previewLatest(page);await page.getByRole('button',{name:'采用此方案',exact:true}).click();await page.waitForFunction(()=>window.__skillUi.program().id==='program-B');assert.equal(await promptValue(editor),'方案提示词 B');assert.deepEqual(await page.evaluate(()=>window.__skillUi.calls),[{action:'frame.program.select',payload:{programId:'program-B',expectedProgramId:'program-A'}}]);
});

test('运行中不切换方案，任务结束后也须显式采用产出',{timeout:30000},async t=>{
 const page=await browserFixture(t);await openProgram(page);await page.evaluate(()=>{window.__skillUi.planning(true);window.__skillUi.publish();});await page.locator('.program-version-history').waitFor();assert.equal(await page.locator('.program-version-history button.plan-choice').first().isDisabled(),true);assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,0);
 await page.evaluate(()=>window.__skillUi.planning(false));assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,0);await previewLatest(page);await page.getByRole('button',{name:'采用此方案',exact:true}).click();await page.waitForFunction(()=>window.__skillUi.program().id==='program-B');assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,1);
});

test('仅改当前剧本保留方案备注与参考图',{timeout:30000},async t=>{
 const page=await browserFixture(t);await page.evaluate(()=>window.__skillUi.replaceScript());const dialog=await settings(page),notes=dialog.getByRole('textbox',{name:'补充要求',exact:true});assert.equal(await notes.inputValue(),'要求 A');assert.equal(await dialog.getByRole('checkbox',{name:'资产 a',exact:true}).isChecked(),true);
 await notes.fill('新版停在炉门关闭之前');await dialog.getByRole('button',{name:'保存设置',exact:true}).click();assert.equal(await page.evaluate(()=>window.__skillUi.dirty()),false);assert.equal((await page.evaluate(()=>window.__skillUi.program())).notes,'要求 A');
 assert.equal((await page.evaluate(()=>window.__skillUi.program())).planningSettings?.notes,'新版停在炉门关闭之前');
});

test('规划设置独立保存不改正文实际引用、不触发生成且保留未保存正文',{timeout:30000},async t=>{
 const page=await browserFixture(t),editor=await openProgram(page),before=await page.evaluate(()=>window.__skillUi.program());await editor.fill('尚未保存的正文');const dialog=await settings(page);await dialog.getByRole('textbox',{name:'补充要求',exact:true}).fill('新规划要求');await dialog.getByRole('checkbox',{name:'资产 a',exact:true}).uncheck();await dialog.getByRole('button',{name:'保存设置',exact:true}).click();
 assert.equal(await promptValue(editor),'尚未保存的正文');assert.equal(await page.evaluate(()=>window.__skillUi.dirty()),true);const after=await page.evaluate(()=>window.__skillUi.program());assert.deepEqual(after.segments,before.segments);assert.equal(after.id,before.id);assert.deepEqual(after.planningSettings,{notes:'新规划要求',referenceAssetIds:['b']});
 await page.getByRole('button',{name:'保存修改',exact:true}).click();assert.equal(await page.evaluate(()=>window.__skillUi.dirty()),false);assert.deepEqual(await page.getByRole('group',{name:'本段素材绑定',exact:true}).locator('.prompt-reference-chip small').allTextContents(),['资产 a']);assert.deepEqual((await page.evaluate(()=>window.__skillUi.calls)).map(c=>c.action),['frame.program.save','frame.segment.save']);
});

test('空规划设置可以保存；已有片段仍按实际引用修改，重新打开保留空设置',{timeout:30000},async t=>{
 const page=await browserFixture(t),dialog=await settings(page);await dialog.getByRole('textbox',{name:'补充要求',exact:true}).fill('');for(const name of ['资产 a','资产 b'])await dialog.getByRole('checkbox',{name,exact:true}).uncheck();await dialog.getByRole('button',{name:'保存设置',exact:true}).click();assert.equal(await page.getByRole('button',{name:'重新生成整段',exact:true}).isEnabled(),true);assert.equal(await page.evaluate(()=>window.__skillUi.dirty()),false);
 assert.equal(await page.getByRole('button',{name:'选择参考素材',exact:true}).count(),0,'空规划池不能替换已有片段修改入口');
 assert.equal(await page.getByRole('button',{name:'修改当前片段',exact:true}).isEnabled(),true);
 const before=await page.evaluate(()=>window.__skillUi.program());
 await page.getByRole('button',{name:'修改当前片段',exact:true}).click();let revision=page.getByRole('dialog',{name:'修改当前片段',exact:true});await revision.getByLabel('修改要求').fill('只调整当前片段的光线');await revision.getByRole('button',{name:'生成修改稿',exact:true}).click();
 await page.getByRole('button',{name:'重新生成整段',exact:true}).click();revision=page.getByRole('dialog',{name:'重新生成整段',exact:true});await revision.getByLabel('修改要求').fill('所有片段改成傍晚');await revision.getByRole('button',{name:'生成整段',exact:true}).click();
 assert.deepEqual((await page.evaluate(()=>window.__skillUi.calls)).slice(1),[
   {action:'frame.segment.generate',payload:{programId:'program-A',segmentId:'same-segment',instructions:'只调整当前片段的光线'}},
   {action:'frame.program.rewritePrompts',payload:{programId:'program-A',instructions:'所有片段改成傍晚'}}
 ],'修改绑定到已有方案与片段，不重新规划或把空池覆盖进实际引用');
 assert.deepEqual((await page.evaluate(()=>window.__skillUi.program())).segments,before.segments);
 assert.deepEqual(await page.getByRole('group',{name:'本段素材绑定',exact:true}).locator('.prompt-reference-chip small').allTextContents(),['资产 a']);
 await page.evaluate(()=>window.__skillUi.view('video'));await page.evaluate(()=>window.__skillUi.view('program'));const again=await settings(page);assert.equal(await again.getByRole('textbox',{name:'补充要求',exact:true}).inputValue(),'');assert.equal(await again.getByRole('checkbox',{name:'资产 a',exact:true}).isChecked(),false);
});

test('超长提示词与规划要求保留全文并阻止无效提交',{timeout:30000},async t=>{
 const page=await browserFixture(t),editor=await openProgram(page),long='字'.repeat(FRAME_PRODUCT_CAPACITY.promptChars+1);
 await editor.fill(long);assert.equal(await promptValue(editor),long);assert.equal(await page.getByRole('button',{name:'保存修改',exact:true}).isEnabled(),false);
 const accepted='文'.repeat(FRAME_PRODUCT_CAPACITY.promptChars);await editor.fill(accepted);await page.getByRole('button',{name:'保存修改',exact:true}).click();
 assert.equal((await page.evaluate(()=>window.__skillUi.program())).segments[0].prompt,accepted);
 const dialog=await settings(page),notes=dialog.getByRole('textbox',{name:'补充要求',exact:true}),tooLong='字'.repeat(FRAME_PRODUCT_CAPACITY.instructionChars+1);
 await notes.fill(tooLong);assert.equal(await notes.inputValue(),tooLong);assert.equal(await dialog.getByRole('button',{name:'保存设置',exact:true}).isEnabled(),false);assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,1);
 const allowed='要'.repeat(FRAME_PRODUCT_CAPACITY.instructionChars);await notes.fill(allowed);await dialog.getByRole('button',{name:'保存设置',exact:true}).click();
 assert.equal((await page.evaluate(()=>window.__skillUi.program())).planningSettings?.notes,allowed);assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,2);
});

test('失效素材集中说明并经显式保存略过，取消不改历史选择或实际片段引用',{timeout:30000},async t=>{
 const page=await browserFixture(t);await page.evaluate(()=>window.__skillUi.unavailableReferences());
 const before=await page.evaluate(()=>window.__skillUi.program());let dialog=await settings(page);
 assert.equal(await dialog.getByRole('checkbox').count(),0,'不可用素材不再占据可选图库');
 await dialog.getByText('保存时略过 2 张',{exact:true}).click();
 const omitted=dialog.getByRole('list',{name:'不参与新规划的素材'});assert.equal(await omitted.getByRole('listitem').count(),2);
 assert.doesNotMatch(await omitted.innerText(),/derived-selected|derived-unselected/);
 assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,0);
 await closeSettings(page);assert.deepEqual(await page.evaluate(()=>window.__skillUi.program()),before);
 dialog=await settings(page);await dialog.getByRole('button',{name:'清空选择并保存',exact:true}).click();
 const after=await page.evaluate(()=>window.__skillUi.program());assert.deepEqual(after.planningSettings?.referenceAssetIds,[]);assert.deepEqual(after.segments,before.segments);
 assert.deepEqual(await page.getByRole('group',{name:'本段素材绑定',exact:true}).locator('.prompt-reference-chip small').allTextContents(),['资产 a']);
});

test('视频历史保留版本切换，产出卡不再展示生成来源诊断',{timeout:30000},async t=>{
  const page=await browserFixture(t);await page.evaluate(()=>window.__skillUi.view('video'));
  const history=page.getByRole('button',{name:/版本 .*已完成/});
  await history.nth(1).click();assert.equal(await history.nth(1).getAttribute('aria-pressed'),'true');
  await history.nth(0).click();assert.equal(await history.nth(0).getAttribute('aria-pressed'),'true');
  assert.equal(await page.getByRole('region',{name:'当前预览视频的生成来源'}).count(),0);
  assert.doesNotMatch(await page.locator('body').innerText(),/历史任务未记录 Skill 应用结果|CURRENT-MUST-NOT-LEAK/);
});

test('播放器仅发布当前版本，浮窗回复重出后就地播放，原版仍可采用',{timeout:30000},async t=>{
  const page=await browserFixture(t);
  await page.evaluate(()=>window.__videoRevisionFixture.start());
  await page.waitForFunction(()=>window.__videoRevisionFixture.current==='video-new');
  const history=page.getByLabel('视频历史').getByRole('button');
  await history.first().click(); // The source program of video-old was archived.
  await page.waitForFunction(()=>window.__videoRevisionFixture.current==='video-old');
  assert.deepEqual(await page.getByLabel('当前参考素材').locator('span').allTextContents(),['资产 a · v2']);
  assert.deepEqual(await page.getByLabel('该视频的参考素材').locator('span').allTextContents(),['资产 b · v1','参考图 2']);
  await page.evaluate(()=>window.__skillUi.adoptableVideos([]));
  assert.equal(await page.getByRole('button',{name:'当前不可采用'}).isDisabled(),true);
  assert.match(await page.getByRole('button',{name:'当前不可采用'}).getAttribute('aria-description')||'',/原方案记录缺失/);
  assert.doesNotMatch(await page.locator('.video-result-desk').innerText(),/来源为历史方案|原方案记录缺失|保存后会生成|当前预览来自/);
  await page.evaluate(()=>window.__skillUi.adoptableVideos(['video-old','video-new','video-revision']));
  assert.equal(await page.getByRole('button',{name:'采用此视频',exact:true}).isEnabled(),true);
  await page.evaluate(()=>window.__videoRevisionFixture.visible(false));
  await page.waitForFunction(()=>window.__videoRevisionFixture.current==='');
  await page.evaluate(()=>window.__videoRevisionFixture.visible(true));
  await page.waitForFunction(()=>window.__videoRevisionFixture.current==='video-old');
  assert.equal(await page.getByRole('button',{name:'说说哪里要改'}).count(),0);
  assert.equal(await page.getByRole('textbox',{name:'这版视频哪里需要调整？'}).count(),0);
  assert.deepEqual(await page.evaluate(()=>window.__skillUi.calls),[]);
  await history.nth(1).click();
  await page.evaluate(()=>window.__videoRevisionFixture.showReply());
  await page.getByText('查看修改后的提示词',{exact:true}).click();
  assert.equal(await page.getByText('触须晚半拍。',{exact:true}).isVisible(),true);
  const currentPrompt=page.getByRole('textbox',{name:'本段完整提示词'});
  assert.equal(await currentPrompt.inputValue(),'方案提示词 A');
  await page.getByText('该视频的原提示词',{exact:true}).click();
  assert.equal(await page.getByText('实际视频请求 NEW',{exact:true}).isVisible(),true);
  await page.getByRole('button',{name:'用这版重出'}).click();
  await page.getByRole('status').filter({hasText:'新视频'}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.__skillUi.calls),[{action:'frame.video.regenerateRevision',
    payload:{projectId:'project',segmentId:'same-segment',taskId:'video-new',prompt:'触须晚半拍。',requestId:'saved-reply-1'}}]);
  await page.evaluate(()=>window.__videoRevisionFixture.complete());
  await page.waitForFunction(()=>window.__videoRevisionFixture.current==='video-revision');
  assert.equal(await history.count(),3);
  assert.equal(await page.getByRole('button',{name:'采用此视频',exact:true}).isEnabled(),true);
  assert.ok(!(await page.evaluate(()=>window.__skillUi.calls)).some(c=>c.action==='frame.video.adopt'));
});

test('重出已入队但响应中断，以实际任务为准，重开回复不重复提交',{timeout:30000},async t=>{
  const page=await browserFixture(t);
  await page.evaluate(()=>{window.__videoRevisionFixture.start();window.__videoRevisionFixture.showReply();window.__skillUi.failNext();});
  const card=page.getByLabel('视频修改稿');
  await card.getByRole('button',{name:'用这版重出'}).click();
  await card.getByRole('status').waitFor();
  assert.equal(await card.getByRole('alert').count(),0);
  await page.evaluate(()=>window.__videoRevisionFixture.showReply(false));
  await card.waitFor({state:'detached'});
  await page.evaluate(()=>{window.__videoRevisionFixture.complete();window.__videoRevisionFixture.showReply();});
  await card.getByText('新视频 · 已完成',{exact:true}).waitFor();
  assert.equal(await card.getByRole('button',{name:'用这版重出'}).count(),0);
  assert.equal(await page.evaluate(()=>window.__skillUi.calls.length),1);
});

test('聊天回复的文字无需修改时，只使用用户选中的参考图重出同一片段',{timeout:30000},async t=>{
  const page=await browserFixture(t);
  await page.evaluate(()=>{window.__videoRevisionFixture.start(true);window.__videoRevisionFixture.showReply();});
  await page.getByText('原参考图里已有触须。').waitFor();
  assert.equal(await page.getByRole('button',{name:'沿用原输入再出一版'}).isEnabled(),true);
  await page.getByText('换一张参考图',{exact:true}).click();
  await page.getByRole('combobox',{name:'本次重出使用的图片'}).selectOption({label:'资产 a · v1'});
  await page.getByRole('button',{name:'用这版重出'}).click();
  await page.getByRole('status').filter({hasText:'新视频'}).waitFor();
  const calls=await page.evaluate(()=>window.__skillUi.calls);
  assert.deepEqual(calls,[{action:'frame.video.regenerateRevision',payload:{projectId:'project',segmentId:'same-segment',
    taskId:'video-new',requestId:'saved-reply-1',prompt:'实际视频请求 NEW',referenceReplacement:{index:0,revisionId:'revision-a-old'}}}]);
});

test('图片历史仍可预览与采用，来源诊断从编辑器和任务详情中移除',{timeout:30000},async t=>{
  const page=await browserFixture(t);await page.evaluate(()=>window.__skillUi.view('asset'));await page.getByRole('button',{name:'编辑资产 a',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'资产 a'});
  assert.equal(await editor.getByText('生成来源',{exact:true}).count(),0);
  const versions=editor.getByRole('group',{name:'图片历史版本'});
  const older=versions.getByRole('button',{name:'预览版本 1',exact:true}),adopted=versions.getByRole('button',{name:'预览版本 2',exact:true});
  assert.deepEqual(await page.evaluate(()=>window.__assetPreviewFixture.read('project')),{});
  assert.doesNotMatch(await versions.innerText(),/v\d|已采用/);
  assert.equal(await adopted.getAttribute('aria-pressed'),'true');
  assert.equal(await versions.locator('.choice-mark svg').count(),1);
  await older.click();
  assert.equal(await older.getAttribute('aria-pressed'),'true');
  assert.equal(await adopted.getAttribute('aria-pressed'),'false');
  assert.equal(await older.locator('.choice-mark svg').count(),1);
  assert.equal(await versions.locator('.choice-mark svg').count(),1);
  assert.equal(await adopted.getAttribute('aria-description'),'已采用');
  assert.equal(await older.getAttribute('aria-description'),null);
  assert.equal(await editor.getByRole('button',{name:'采用此版本',exact:true}).isEnabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.__assetPreviewFixture.read('project')),{a:'revision-a-old'});
  assert.deepEqual(await page.evaluate(()=>window.__assetPreviewFixture.read('another-episode')),{});
  await editor.getByRole('button',{name:'关闭资产编辑'}).click();
  await page.getByRole('button',{name:'编辑资产 a',exact:true}).click();
  assert.equal(await adopted.getAttribute('aria-pressed'),'true');
  await editor.getByRole('button',{name:'关闭资产编辑'}).click();
  await page.evaluate(()=>window.__assetPreviewFixture.clearAdoption());
  await page.getByRole('button',{name:'下载资产 a图片'}).click();
  assert.equal(await page.evaluate(()=>window.__assetPreviewFixture.download),'/a-old.png');
  await page.getByRole('button',{name:'编辑资产 a',exact:true}).click();
  assert.equal(await older.getAttribute('aria-pressed'),'true');
  await page.evaluate(()=>window.__skillUi.view('task'));await page.getByText('任务详情',{exact:true}).click();
  const prompt=page.getByRole('region',{name:'生成提示词'});await prompt.getByText('实际提交提示词',{exact:true}).click();assert.match(await prompt.innerText(),/实际视频请求 NEW/);
  assert.doesNotMatch(await prompt.innerText(),/Skill|历史电影风格/);
});

test('缺少生成参考时仍能采用可用的历史视频',{timeout:30000},async t=>{
  const page=await browserFixture(t);await page.evaluate(()=>{window.__skillUi.workspaceBlock='缺少本次生成素材';window.__skillUi.adoptableVideos([]);window.__skillUi.view('video');});
  await page.getByRole('button',{name:/版本 .*已完成/}).first().click();
  const historical=page.getByRole('button',{name:'采用历史结果',exact:true});assert.equal(await historical.isEnabled(),true);
  assert.equal(await page.getByRole('button',{name:'再次生成本段',exact:true}).isDisabled(),true);
  await page.evaluate(()=>window.__skillUi.adoptableVideos(['video-old']));
  const adopt=page.getByRole('button',{name:'采用此视频',exact:true});assert.equal(await adopt.isEnabled(),true);await adopt.click();
  assert.deepEqual(await page.evaluate(()=>window.__skillUi.calls),[{action:'frame.video.adopt',payload:{programId:'program-A',expectedRevision:2,segmentId:'same-segment',taskId:'video-old'}}]);
  await page.evaluate(()=>window.__skillUi.adoptableVideos([]));
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'采用历史结果',exact:true}).click();
  assert.deepEqual((await page.evaluate(()=>window.__skillUi.calls)).at(-1),{action:'frame.video.adopt',payload:{programId:'program-A',expectedRevision:2,segmentId:'same-segment',taskId:'video-old',acceptHistorical:true}});
});

test('视频准备期明确尚未提交且不展示查询，收到远端任务ID后才可查询原任务',{timeout:30000},async t=>{
 const page=await browserFixture(t);
 await page.evaluate(()=>window.__skillUi.videoTask({}));
 await page.getByText('准备素材 · 尚未提交即梦',{exact:true}).first().waitFor();
 assert.equal(await page.getByRole('button',{name:'查询原任务',exact:true}).count(),0);
 assert.equal(await page.getByRole('button',{name:'生成本段视频',exact:true}).isEnabled(),false);
 await page.evaluate(()=>window.__skillUi.videoTask({events:[{id:'skill',createdAt:'2026-11-02T09:41:47Z',status:'running',type:'skill',message:'正在读取完整规则'}]}));
 await page.getByText('正在应用项目 Skill · 尚未提交即梦',{exact:true}).first().waitFor();
 assert.doesNotMatch(await page.locator('body').innerText(),/先查询或核实本段已有任务/);
 assert.equal(await page.getByRole('button',{name:'查询原任务',exact:true}).count(),0);
 await page.evaluate(()=>window.__skillUi.videoTask({submissionState:'submitting'}));
 await page.getByText('正在提交即梦',{exact:true}).first().waitFor();
 assert.equal(await page.getByRole('button',{name:'查询原任务',exact:true}).count(),0);
 await page.evaluate(()=>window.__skillUi.videoTask({status:'pending',submissionState:'submitted',remoteId:'new-remote-job'}));
 await page.getByText('即梦排队或生成中',{exact:true}).first().waitFor();
 const query=page.getByRole('button',{name:'查询原任务',exact:true});assert.equal(await query.isEnabled(),true);await query.click();
 assert.deepEqual(await page.evaluate(()=>window.__skillUi.calls),[{action:'tasks.query',payload:{id:'video-pending'}}]);
 await page.evaluate(()=>window.__skillUi.videoTask({status:'unknown',submissionState:'unknown'}));
 await page.getByText('已有任务结果待核对，请查询或核实原任务',{exact:true}).first().waitFor();
 assert.equal(await page.getByRole('button',{name:'查询原任务',exact:true}).count(),0);
 await page.evaluate(()=>window.__skillUi.videoTask({status:'cancelled',submissionState:'submitted',remoteId:'new-remote-job'}));
 await page.getByText('已有任务结果待核对，请查询或核实原任务',{exact:true}).first().waitFor();
 assert.equal(await query.isEnabled(),true);
 assert.equal(await page.getByRole('button',{name:'生成本段视频',exact:true}).isEnabled(),false);
});


test('视频失败后显示未提交和失败原因，并可从当前保存提示词直接重试',{timeout:30000},async t=>{
 const page=await browserFixture(t);
 await page.evaluate(()=>window.__skillUi.videoTask({status:'failed',submissionState:'not-submitted',error:'本次模型执行超过 20 分钟，已中断；未提交视频'}));
 await page.getByText('生成准备失败 · 尚未提交即梦',{exact:true}).first().waitFor();
 assert.match(await page.getByRole('alert').innerText(),/超过 20 分钟/);
 assert.equal(await page.getByRole('button',{name:'查询原任务',exact:true}).count(),0);
 const generate=page.getByRole('button',{name:'生成本段视频',exact:true});await page.waitForFunction(()=>!document.querySelector<HTMLButtonElement>('.video-output-actions button')?.disabled);assert.equal(await generate.isEnabled(),true);await generate.click();
 assert.deepEqual((await page.evaluate(()=>window.__skillUi.calls)).map(call=>call.action),['frame.video.generate']);
});


test('规划中设置始终可关闭，关闭不取消任务、不保存素材；桌面窗口不溢出',{timeout:30000},async t=>{
 const page=await browserFixture(t,true);await page.evaluate(()=>window.__skillUi.planning(true));
 for(const viewport of [{width:960,height:680},{width:1380,height:920}]){
  await page.setViewportSize(viewport);
  for(const method of ['close','escape','footer','outside']){
   const dialog=await settings(page);assert.equal(await dialog.getByRole('button',{name:'关闭规划设置'}).isEnabled(),true);
   assert.equal(await dialog.getByRole('textbox',{name:'补充要求',exact:true}).getAttribute('readonly'),'');
   assert.equal(await dialog.getByRole('checkbox',{name:'资产 a',exact:true}).isEnabled(),false);
   const bounds=await dialog.boundingBox();assert.ok(bounds&&bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=viewport.width&&bounds.y+bounds.height<=viewport.height);
   if(method==='close')await dialog.getByRole('button',{name:'关闭规划设置'}).click();
   if(method==='escape')await page.keyboard.press('Escape');
   if(method==='footer')await dialog.getByRole('button',{name:'关闭',exact:true}).click();
   if(method==='outside')await page.locator('.script-dialog-backdrop').click({position:{x:5,y:5}});
   await dialog.waitFor({state:'detached'});
  }
 }
 assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,0);
 await settings(page);await page.screenshot({path:'work/acceptance/planning-settings-running.png'});
});

test('整段与单片段重做先收集要求，精确传递范围，失败保留输入',{timeout:30000},async t=>{
 const page=await browserFixture(t,true);await openProgram(page);
 assert.equal(await page.getByRole('button',{name:'补齐音效与配乐',exact:true}).count(),0);
 await page.getByRole('button',{name:'重新生成整段',exact:true}).click();let dialog=page.getByRole('dialog',{name:'重新生成整段',exact:true});
 assert.equal(await dialog.getByRole('button',{name:'生成整段',exact:true}).isEnabled(),false);
 await dialog.getByRole('textbox',{name:'修改要求'}).fill('保留剧情，整体节奏更舒缓。');await dialog.getByRole('button',{name:'生成整段',exact:true}).click();await dialog.waitFor({state:'detached'});
 assert.deepEqual((await page.evaluate(()=>window.__skillUi.calls))[0],{action:'frame.program.rewritePrompts',payload:{programId:'program-A',instructions:'保留剧情，整体节奏更舒缓。'}});
 await page.getByRole('button',{name:/片段二/}).click();await page.getByRole('button',{name:'修改当前片段',exact:true}).click();dialog=page.getByRole('dialog',{name:'修改当前片段',exact:true});
 await dialog.getByRole('textbox',{name:'修改要求'}).fill('只调整本段结尾的停顿。');await page.evaluate(()=>window.__skillUi.failNext());await dialog.getByRole('button',{name:'生成修改稿'}).click();
 assert.equal(await dialog.getByRole('textbox',{name:'修改要求'}).inputValue(),'只调整本段结尾的停顿。');await dialog.getByRole('button',{name:'生成修改稿'}).click();await dialog.waitFor({state:'detached'});
 assert.deepEqual((await page.evaluate(()=>window.__skillUi.calls)).at(-1),{action:'frame.segment.generate',payload:{programId:'program-A',segmentId:'second-segment',instructions:'只调整本段结尾的停顿。'}});
 await page.setViewportSize({width:960,height:680});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.setViewportSize({width:1380,height:920});await page.screenshot({path:'work/acceptance/program-redesign.png'});
});


test('后台新方案不会覆盖正在编辑的规划设置，取消只撤回弹窗草稿',{timeout:30000},async t=>{
 const page=await browserFixture(t);const dialog=await settings(page),notes=dialog.getByRole('textbox',{name:'补充要求',exact:true});
 await notes.fill('正在编辑的要求');await dialog.getByRole('checkbox',{name:'资产 a',exact:true}).uncheck();
 await page.evaluate(()=>window.__skillUi.publish());await page.locator('.program-version-history').waitFor();
 assert.equal((await page.evaluate(()=>window.__skillUi.program())).id,'program-A');assert.equal(await notes.inputValue(),'正在编辑的要求');assert.equal(await dialog.getByRole('checkbox',{name:'资产 a',exact:true}).isChecked(),false);assert.equal((await page.evaluate(()=>window.__skillUi.calls)).length,0);
 await dialog.getByRole('button',{name:'取消',exact:true}).click();assert.equal(await page.evaluate(()=>window.__skillUi.dirty()),false);
});
