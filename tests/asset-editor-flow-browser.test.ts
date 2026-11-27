import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {chromium,type Page,type Locator} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/asset-editor-flow-browser';

let bundle:Promise<Awaited<ReturnType<typeof build>>>;
async function fixture(t:test.TestContext,viewport={width:1380,height:920},empty=false,characterReferences=false,ownedReference=false,newProjectReference=false){
  bundle??=build({entryPoints:['tests/fixtures/asset-editor-flow-browser.tsx'],bundle:true,write:false,outdir:'work/asset-editor-flow-test',format:'iife',platform:'browser',jsx:'automatic',logLevel:'silent'});
  const browser=await chromium.launch({headless:true,executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport});page.setDefaultTimeout(6000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  t.after(()=>assert.deepEqual(errors,[]));
  await page.route('**/*',route=>route.abort());
  await page.setContent('<div id="root" class="app-shell"></div>');
  await page.evaluate(({empty,characterReferences,ownedReference,newProjectReference})=>{window.__assetEditorEmpty=empty;window.__assetEditorCharacterReferences=characterReferences;window.__assetEditorOwnedReference=ownedReference;window.__assetEditorNewProjectReference=newProjectReference;},{empty,characterReferences,ownedReference,newProjectReference});
  const built=await bundle;
  for(const css of built.outputFiles!.filter(file=>file.path.endsWith('.css')))await page.addStyleTag({content:css.text});
  await page.addScriptTag({content:built.outputFiles!.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByRole('button',{name:'编辑红色蠕虫',exact:true}).click();
  return {page,editor:page.getByRole('dialog',{name:'红色蠕虫',exact:true})};
}
async function mutationCalls(page:Page){return page.evaluate(()=>window.__assetEditorFlow.calls.filter(item=>item.action!=='production.asset'));}
async function waitForPlan(page:Page,count:number){await page.waitForFunction(count=>window.__assetEditorFlow.calls.filter(item=>item.action==='frame.asset.plan').length===count,count);}
async function insideViewport(page:Page,control:Locator){
  assert.ok(await control.isVisible());
  const bounds=await control.boundingBox(),size=page.viewportSize()!;
  assert.ok(bounds&&bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=size.width+1&&bounds.y+bounds.height<=size.height+1,`control must stay inside ${size.width}×${size.height}: ${JSON.stringify(bounds)}`);
}

test('资产工作流以显式旧图为基线；编写失败保留要求，重试成功才进入生图',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t);
  assert.equal(await editor.getByRole('button',{name:'修改要求',exact:true}).isEnabled(),false);
  assert.equal(await editor.getByRole('button',{name:'确认生图',exact:true}).isEnabled(),false);
  assert.equal(await editor.getByRole('button',{name:'生成图片',exact:true}).count(),0);
  await editor.getByRole('button',{name:'预览版本 1',exact:true}).click();
  assert.equal(await editor.getByRole('button',{name:'修改要求',exact:true}).isEnabled(),false,'预览旧图不等于选中生成基图');
  assert.deepEqual(await mutationCalls(page),[]);
  await editor.getByRole('button',{name:'基于版本 1',exact:true}).click();
  await editor.getByRole('textbox',{name:/^修改与保留要求/}).fill('改成黄昏，保留角色外形');
  await editor.getByRole('button',{name:'预览版本 2',exact:true}).click();
  assert.deepEqual(await mutationCalls(page),[],'选图、预览和编辑都不自动发送请求');
  await editor.getByRole('button',{name:'编写提示词',exact:true}).click();await waitForPlan(page,1);
  await page.evaluate(()=>window.__assetEditorFlow.finishPlan('提示词服务暂时不可用'));
  await editor.getByRole('alert').filter({hasText:'提示词服务暂时不可用'}).waitFor();
  assert.equal(await editor.getByRole('textbox',{name:/^修改与保留要求/}).inputValue(),'改成黄昏，保留角色外形');
  assert.equal(await editor.getByRole('button',{name:'直接编辑提示词',exact:true}).isVisible(),true,'失败后不能前进至生图');
  await editor.getByRole('button',{name:'编写提示词',exact:true}).click();await waitForPlan(page,2);
  await page.evaluate(()=>window.__assetEditorFlow.finishPlan());
  await editor.getByLabel('提示词',{exact:true}).waitFor();
  assert.match(await editor.getByLabel('提示词',{exact:true}).inputValue(),/依据所选基图/);
  await editor.getByRole('button',{name:'生成图片',exact:true}).click();
  const calls=await mutationCalls(page),plans=calls.filter(item=>item.action==='frame.asset.plan'),generated=calls.find(item=>item.action==='assets.generate');
  for(const plan of plans){assert.equal(plan.payload.revisionId,'hero-v1');assert.equal(plan.payload.useRevisionAsBase,true);assert.equal(plan.payload.notes,'改成黄昏，保留角色外形');}
  assert.equal(generated?.payload.revisionId,'hero-v1','预览版本 2 不应覆盖显式选择的版本 1 基图');
  assert.equal(generated?.payload.changeRequest,'改成黄昏，保留角色外形');
  assert.equal(await page.evaluate(()=>window.__assetEditorFlow.project().assets[0].adoptedRevisionId),'hero-v2');
});

test('资产编辑器挂在视口层，工作台滚动和布局隔离不会裁掉顶部',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t);
  await page.locator('#root').evaluate(element=>{
    const root=element as HTMLElement;
    root.style.contain='layout style';
    root.style.height='180px';
    root.style.overflow='auto';
    root.scrollTop=160;
  });
  const geometry=await editor.evaluate(element=>{
    const backdrop=element.closest<HTMLElement>('.frame-editor-backdrop')!;
    const bounds=backdrop.getBoundingClientRect();
    return {parent:backdrop.parentElement===document.body,top:bounds.top,bottom:bounds.bottom,height:innerHeight};
  });
  assert.deepEqual({parent:geometry.parent,top:geometry.top,bottom:geometry.bottom},{parent:true,top:0,bottom:geometry.height});
});

test('运行任务提示不会遮挡资产编辑操作',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t,{width:960,height:680});
  await editor.getByRole('button',{name:'基于版本 2',exact:true}).click();
  const editPrompt=editor.getByRole('button',{name:'直接编辑提示词',exact:true});
  await page.evaluate(()=>{
    const button=document.querySelector<HTMLElement>('.asset-flow-skip')!;
    button.scrollIntoView({block:'center'});
    const bounds=button.getBoundingClientRect();
    const dock=document.createElement('div');
    dock.className='post-status-stack';
    dock.style.cssText=`top:${bounds.top}px;left:${bounds.left}px;right:auto;bottom:auto;width:${bounds.width}px;height:${bounds.height}px`;
    dock.innerHTML='<button type="button" class="post-status">运行任务</button>';
    document.body.append(dock);
  });
  assert.equal(await page.locator('.post-status-stack').isVisible(),false);
  await editPrompt.click();
  await editor.getByLabel('提示词',{exact:true}).waitFor();
  await editor.getByRole('button',{name:'关闭资产编辑',exact:true}).click();
  assert.equal(await page.locator('.post-status-stack').isVisible(),true);
});

test('红虫编辑器不会把灰壳米虫的项目参考图继续带入生成基图列表',{timeout:30000},async t=>{
  const {editor}=await fixture(t,{width:1380,height:920},false,true);
  assert.equal(await editor.getByRole('button',{name:'基于参考图 灰壳米虫新版.png',exact:true}).count(),0);
  assert.equal(await editor.getByRole('button',{name:'基于参考图 黄昏参考',exact:true}).count(),1);
});

test('手工编辑提示词可以跳过编写，保存后全新生图不携带历史版本',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t);
  await editor.getByRole('button',{name:'全新生成',exact:true}).click();
  await editor.getByRole('button',{name:'直接编辑提示词',exact:true}).click();
  await editor.getByLabel('提示词',{exact:true}).fill('手工输入的完整角色画面。');
  await editor.getByRole('button',{name:'生成图片',exact:true}).click();
  const calls=await mutationCalls(page),generated=calls.find(item=>item.action==='assets.generate');
  assert.equal(calls.filter(item=>item.action==='frame.asset.plan').length,0);
  assert.equal(calls.find(item=>item.action==='assets.update')?.payload.patch.prompt,'手工输入的完整角色画面。');
  assert.equal(generated?.payload.useRevisionAsBase,false);assert.equal(generated?.payload.revisionId,undefined);assert.equal(generated?.payload.baseCreativeReferenceId,undefined);
});

test('已有参考图可直接作为生成基图，左侧浏览不会隐式采用或替换基图',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t);
  await editor.getByRole('button',{name:'基于参考图 黄昏参考',exact:true}).click();
  await editor.getByRole('textbox',{name:/^修改与保留要求/}).fill('保留参考光线');
  await editor.getByRole('button',{name:'预览版本 1',exact:true}).click();
  await editor.getByRole('button',{name:'直接编辑提示词',exact:true}).click();
  await editor.getByRole('button',{name:'生成图片',exact:true}).click();
  const calls=await mutationCalls(page),generated=calls.find(item=>item.action==='assets.generate');
  assert.equal(generated?.payload.baseCreativeReferenceId,'uploaded-reference');assert.equal(generated?.payload.revisionId,undefined);assert.equal(generated?.payload.changeRequest,'保留参考光线');
  assert.equal(calls.filter(item=>item.action==='assets.adopt').length,0);
});

test('资产可以移除关联的上传参考图且不会替换已采用成图',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t);
  await editor.getByRole('button',{name:'全新生成',exact:true}).click();
  await editor.getByRole('button',{name:'修改要求',exact:true}).click();
  await editor.locator('summary').filter({hasText:'已关联参考素材'}).waitFor();
  const removeReference=editor.getByRole('button',{name:'移除参考图 黄昏参考',exact:true});
  assert.equal(await removeReference.isVisible(),true);
  await removeReference.click();
  await editor.getByRole('button',{name:'保存修改',exact:true}).click();
  const calls=await mutationCalls(page);
  const saved=calls.find(item=>item.action==='frame.asset.updateReferences');
  assert.deepEqual(saved?.payload.creativeReferenceIds,[]);
  assert.equal(await page.evaluate(()=>window.__assetEditorFlow.project().assets[0].adoptedRevisionId),'hero-v2');
  assert.equal((await mutationCalls(page)).some(item=>item.action==='assets.adopt'),false);
});

test('资产移除的项目参考图可以重新加入',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t);
  await editor.getByRole('button',{name:'全新生成',exact:true}).click();
  await editor.getByRole('button',{name:'修改要求',exact:true}).click();
  await editor.locator('summary').filter({hasText:'已关联参考素材'}).waitFor();
  await editor.getByRole('button',{name:'移除参考图 黄昏参考',exact:true}).click();
  await editor.getByRole('button',{name:'添加参考图 黄昏参考',exact:true}).click();
  assert.equal(await editor.getByRole('button',{name:'移除参考图 黄昏参考',exact:true}).count(),1);
  assert.equal((await mutationCalls(page)).some(item=>item.action==='frame.asset.updateReferences'),false);
});

test('资产参考图显示缩略图，纯文生成清空图片引用并重写提示词',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t,{width:1380,height:920},false,true);
  await editor.getByRole('button',{name:'全新生成',exact:true}).click();
  await editor.locator('summary').filter({hasText:'已关联参考素材'}).waitFor();
  const selectedImage=editor.getByRole('button',{name:'移除参考图 黄昏参考',exact:true}).locator('..').locator('img');
  await selectedImage.waitFor();
  await selectedImage.evaluate(image=>(image as HTMLImageElement).decode());
  assert.ok(await selectedImage.evaluate(image=>(image as HTMLImageElement).naturalWidth>0));
  await editor.getByRole('button',{name:'选择基图',exact:true}).click();
  await editor.getByRole('button',{name:'纯文生成',exact:true}).click();
  assert.equal(await editor.getByRole('button',{name:'移除参考图 黄昏参考',exact:true}).count(),0);
  assert.equal(await editor.getByLabel('提示词',{exact:true}).count(),0);
  await editor.locator('summary').filter({hasText:'已关联参考素材'}).waitFor();
  await editor.getByRole('button',{name:'添加参考图 黄昏参考',exact:true}).locator('..').locator('img').waitFor();
  await editor.getByRole('button',{name:'编写提示词',exact:true}).click();
  await waitForPlan(page,1);
  const references=(await mutationCalls(page)).find(item=>item.action==='frame.asset.updateReferences');
  assert.deepEqual(references?.payload.referenceAssetIds,[]);
  assert.deepEqual(references?.payload.creativeReferenceIds,[]);
  assert.equal((await mutationCalls(page)).some(item=>item.action==='assets.generate'),false);
  await page.evaluate(()=>window.__assetEditorFlow.finishPlan());
  await editor.getByLabel('提示词',{exact:true}).waitFor();
  await editor.getByRole('button',{name:'生成图片',exact:true}).click();
  const generated=(await mutationCalls(page)).find(item=>item.action==='assets.generate');
  assert.equal(generated?.payload.useRevisionAsBase,false);
  assert.equal(generated?.payload.baseCreativeReferenceId,undefined);
});

test('新增匹配参考图在资产编辑器中与本次提交保持一致',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t,{width:1380,height:920},false,false,false,true);
  await editor.getByRole('button',{name:'全新生成',exact:true}).click();
  assert.equal(await editor.getByRole('button',{name:'移除参考图 红色蠕虫新版参考',exact:true}).count(),1);
  assert.equal(await editor.getByRole('button',{name:'添加参考图 黄昏参考',exact:true}).count(),1);
  assert.equal((await mutationCalls(page)).some(item=>item.action==='frame.asset.updateReferences'),false,'仅显示当前选择不写入');
  await editor.getByRole('button',{name:'编写提示词',exact:true}).click();
  await waitForPlan(page,1);
  const references=(await mutationCalls(page)).find(item=>item.action==='frame.asset.updateReferences');
  assert.equal(references?.payload.creativeReferenceIds.length,1);
  await page.evaluate(()=>window.__assetEditorFlow.finishPlan());
});

test('纯文生成未保存时切换方式会恢复原参考和要求',{timeout:30000},async t=>{
  const {editor}=await fixture(t);
  await editor.getByRole('button',{name:'全新生成',exact:true}).click();
  await editor.getByRole('textbox',{name:/^修改与保留要求/}).fill('保留原来的背景光线');
  await editor.getByRole('button',{name:'选择基图',exact:true}).click();
  await editor.getByRole('button',{name:'纯文生成',exact:true}).click();
  assert.match(await editor.getByRole('status').filter({hasText:'本次生图将传入'}).innerText(),/0 张图片/);
  await editor.getByRole('button',{name:'选择基图',exact:true}).click();
  await editor.getByRole('button',{name:'全新生成',exact:true}).click();
  assert.equal(await editor.getByRole('button',{name:'移除参考图 黄昏参考',exact:true}).count(),1);
  assert.equal(await editor.getByRole('textbox',{name:/^修改与保留要求/}).inputValue(),'保留原来的背景光线');
});

test('本资产专用参考保存移除后仍能在本资产重新加入',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t,{width:1380,height:920},false,false,true);
  await editor.getByRole('button',{name:'全新生成',exact:true}).click();
  await editor.getByRole('button',{name:'添加参考图 红虫专用参考',exact:true}).click();
  await editor.getByRole('button',{name:'保存修改',exact:true}).click();
  await editor.getByRole('button',{name:'移除参考图 红虫专用参考',exact:true}).click();
  await editor.getByRole('button',{name:'保存修改',exact:true}).click();
  await editor.getByRole('button',{name:'关闭资产编辑',exact:true}).click();
  await page.getByRole('button',{name:'编辑红色蠕虫',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:'全新生成',exact:true}).click();
  assert.equal(await page.getByRole('dialog').getByRole('button',{name:'添加参考图 红虫专用参考',exact:true}).count(),1);
});

test('上传本资产参考图不会替换已有成图',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t);
  await editor.getByRole('button',{name:'全新生成',exact:true}).click();
  await editor.getByRole('button',{name:'上传本资产参考图',exact:true}).click();
  assert.equal(await editor.getByRole('button',{name:'移除参考图 红色蠕虫参考图',exact:true}).count(),1);
  assert.equal(await page.evaluate(()=>window.__assetEditorFlow.project().assets[0].adoptedRevisionId),'hero-v2');
  assert.equal((await mutationCalls(page)).some(item=>item.action==='assets.upload'),false);
});

test('项目参考归属待核对时须明确选择后才能保存',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t,{width:1380,height:920},false,true);
  assert.equal(await editor.getByRole('button',{name:'保存修改',exact:true}).isEnabled(),false);
  await editor.getByRole('button',{name:'全新生成',exact:true}).click();
  await editor.getByRole('button',{name:'添加参考图 灰壳米虫新版.png',exact:true}).click();
  assert.equal(await editor.getByRole('button',{name:'保存修改',exact:true}).isEnabled(),true);
  await editor.getByRole('button',{name:'保存修改',exact:true}).click();
  const saved=(await mutationCalls(page)).find(item=>item.action==='frame.asset.updateReferences');
  assert.deepEqual(saved?.payload.creativeReferenceIds,['uploaded-reference','gray-character-reference']);
});

test('保存失败不提交生图且保留手工提示词',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t);
  await editor.getByRole('button',{name:'全新生成',exact:true}).click();await editor.getByRole('button',{name:'直接编辑提示词',exact:true}).click();
  await editor.getByLabel('提示词',{exact:true}).fill('尚未保存的画面修改');
  await page.evaluate(()=>window.__assetEditorFlow.failNextSave());
  await editor.getByRole('button',{name:'生成图片',exact:true}).click();
  assert.equal((await mutationCalls(page)).filter(item=>item.action==='assets.generate').length,0);
  assert.equal(await editor.getByLabel('提示词',{exact:true}).inputValue(),'尚未保存的画面修改');
  assert.equal(await editor.getByRole('button',{name:'保存修改',exact:true}).isEnabled(),true);
});
test('资产图片可以通过系统保存流程下载当前版本',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t);
  await editor.getByRole('button',{name:'下载图片',exact:true}).click();
  const download=(await mutationCalls(page)).find(item=>item.action==='production.download');
  assert.deepEqual(download?.payload,{projectId:'asset-flow',path:'/hero-v2.png',name:'红色蠕虫-v2'});
  await editor.getByRole('status').filter({hasText:'图片已保存到 /Users/test/Downloads/红色蠕虫-v2.png'}).waitFor();
});
test('资产支持改名描述和移除，移除后列表立即可继续新增',{timeout:30000},async t=>{
  const {page}=await fixture(t);
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('资产名称').fill('红虫主角');
  await dialog.getByLabel('资产描述').fill('红虫主角的新描述');
  await dialog.getByRole('button',{name:'保存修改',exact:true}).click();
  const update=(await mutationCalls(page)).find(item=>item.action==='assets.update');
  assert.equal(update?.payload.patch.name,'红虫主角');assert.equal(update?.payload.patch.description,'红虫主角的新描述');
  await dialog.getByRole('button',{name:'全新生成',exact:true}).click();
  await dialog.getByRole('button',{name:'直接编辑提示词',exact:true}).click();
  await dialog.getByRole('button',{name:'生成图片',exact:true}).click();
  await dialog.getByRole('status').filter({hasText:'图片仍在生成'}).waitFor();
  const footerRemove=dialog.getByRole('button',{name:'从当前作品移除资产',exact:true});await footerRemove.waitFor({state:'attached'});
  const footerState=await footerRemove.evaluate(element=>({display:getComputedStyle(element).display,rect:element.getBoundingClientRect().toJSON(),footer:element.closest('footer')?.getBoundingClientRect().toJSON()}));
  assert.equal(await footerRemove.isVisible(),true,JSON.stringify(footerState));
  page.once('dialog',dialog=>dialog.accept());
  await footerRemove.click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  assert.equal(await page.getByRole('button',{name:'编辑红虫主角',exact:true}).count(),0);
  assert.equal((await mutationCalls(page)).some(item=>item.action==='frame.asset.remove'&&item.payload.assetId==='hero'),true);
  await page.getByRole('button',{name:'添加角色',exact:true}).waitFor();
});

for(const viewport of [{width:960,height:680},{width:1380,height:920}])test(`资产编辑在 ${viewport.width}×${viewport.height} 保留图像与步骤操作，无横向溢出`,{timeout:30000},async t=>{
  const {page,editor}=await fixture(t,viewport);
  await insideViewport(page,editor);await insideViewport(page,editor.getByRole('button',{name:'关闭资产编辑',exact:true}));
  for(const name of ['选择基图','修改要求','确认生图'])await insideViewport(page,editor.getByRole('button',{name,exact:true}));
  await insideViewport(page,editor.getByRole('button',{name:'从当前作品移除资产',exact:true}));
  await mkdir('work/acceptance',{recursive:true});await page.screenshot({path:`work/acceptance/asset-editor-start-${viewport.width}x${viewport.height}.png`});
  const options=editor.getByRole('group',{name:'选择生成基图'}),heading=editor.getByRole('heading',{name:'选择生成方式'});
  const current=options.getByRole('button',{name:'基于版本 2'}),reference=options.getByRole('button',{name:'基于参考图 黄昏参考'});
  const fresh=options.getByRole('button',{name:'全新生成'}),textOnly=options.getByRole('button',{name:'纯文生成'});
  await options.scrollIntoViewIfNeeded();
  for(const image of [current,reference])await image.locator('img').waitFor();
  assert.equal(await current.innerText(),'用这张图修改');
  assert.equal(await reference.innerText(),'黄昏参考');
  assert.equal(await fresh.locator('img,svg').count()+await textOnly.locator('img,svg').count(),0);
  const positions=await Promise.all([heading,current,reference,fresh,textOnly].map(async item=>(await item.boundingBox())!));
  const [label,first,second,left,right]=positions;
  assert.ok(label.y+label.height<=first.y&&first.y+first.height<=second.y&&second.y+second.height<=left.y);
  assert.ok(Math.abs(left.y-right.y)<1&&left.x+left.width<right.x&&Math.abs(left.width-right.width)<1);
  assert.ok(await options.evaluate(element=>element.scrollWidth<=element.clientWidth+1));
  await page.screenshot({path:`work/acceptance/asset-generation-modes-${viewport.width}x${viewport.height}.png`,clip:{x:label.x-5,y:label.y-5,width:label.width+10,height:left.y+left.height-label.y+10}});
  await current.focus();
  for(const next of [reference,fresh,textOnly]){
    await page.keyboard.press('Tab');
    assert.ok(await next.evaluate(element=>document.activeElement===element));
  }
  await editor.getByRole('button',{name:'基于版本 2',exact:true}).click();
  await insideViewport(page,editor.getByRole('button',{name:'编写提示词',exact:true}));
  await editor.getByRole('textbox',{name:/^修改与保留要求/}).fill('需要保留全部文字。'.repeat(300));
  await editor.getByRole('button',{name:'直接编辑提示词',exact:true}).click();
  const prompt=editor.getByLabel('提示词',{exact:true});
  await prompt.fill('这里是较长的完整提示词，角色、动作、构图和光线都应该完整保留。'.repeat(100));
  assert.ok(await prompt.evaluate(element=>element.scrollHeight>element.clientHeight),'长文本在输入区滚动');
  await insideViewport(page,editor.getByRole('button',{name:'生成图片',exact:true}));
  await insideViewport(page,editor.getByRole('button',{name:'保存修改',exact:true}));
  assert.ok(await editor.evaluate(element=>element.scrollWidth<=element.clientWidth+1),'编辑器不能横向溢出');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'桌面视窗不能横向溢出');
  await mkdir('work/acceptance',{recursive:true});await page.screenshot({path:`work/acceptance/asset-editor-flow-${viewport.width}x${viewport.height}.png`});
});


test('编写提示词期间修改要求，旧请求返回不能跳步或覆盖新要求',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t);
  await editor.getByRole('button',{name:'基于版本 2',exact:true}).click();
  const notes=editor.getByRole('textbox',{name:/^修改与保留要求/});
  await notes.fill('第一轮：改成黄昏');
  await editor.getByRole('button',{name:'编写提示词',exact:true}).click();await waitForPlan(page,1);
  await notes.fill('新的要求：改成明亮白天，保留角色外形');
  await page.evaluate(()=>window.__assetEditorFlow.finishPlan());
  await editor.getByRole('status').filter({hasText:'要求已更新'}).waitFor();
  assert.equal(await notes.inputValue(),'新的要求：改成明亮白天，保留角色外形');
  assert.equal(await editor.getByRole('button',{name:'修改要求',exact:true}).getAttribute('aria-current'),'step');
  assert.equal(await editor.getByRole('button',{name:'生成图片',exact:true}).count(),0);
  assert.equal((await mutationCalls(page)).filter(item=>item.action==='assets.generate').length,0);
  await editor.getByRole('button',{name:'编写提示词',exact:true}).click();await waitForPlan(page,2);
  const plans=(await mutationCalls(page)).filter(item=>item.action==='frame.asset.plan');
  assert.equal(plans[0].payload.notes,'第一轮：改成黄昏');assert.equal(plans[1].payload.notes,'新的要求：改成明亮白天，保留角色外形');
  await page.evaluate(()=>window.__assetEditorFlow.finishPlan());await editor.getByRole('button',{name:'生成图片',exact:true}).waitFor();
});

test('图片任务完成后预览准确结果版本，保留历史和原采用版本',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t);
  await editor.getByRole('button',{name:'基于版本 2',exact:true}).click();await editor.getByRole('button',{name:'直接编辑提示词',exact:true}).click();
  await editor.getByRole('button',{name:'生成图片',exact:true}).click();await editor.getByRole('button',{name:'图片生成中…',exact:true}).waitFor();
  await page.evaluate(()=>window.__assetEditorFlow.finishImage());
  await page.waitForFunction(()=>document.querySelector('[aria-label="预览版本 3"]')?.getAttribute('aria-pressed')==='true');
  assert.equal(await editor.getByRole('button',{name:'预览版本 4',exact:true}).getAttribute('aria-pressed'),'false','不能把最新但不属于这次任务的 v4 当成结果');
  for(const number of [1,2,3,4])assert.equal(await editor.getByRole('button',{name:'预览版本 '+number,exact:true}).isVisible(),true);
  assert.equal(await page.evaluate(()=>window.__assetEditorFlow.project().assets[0].adoptedRevisionId),'hero-v2');
  assert.equal(await editor.getByRole('button',{name:'采用此版本',exact:true}).isEnabled(),true);
  assert.equal((await mutationCalls(page)).filter(item=>item.action==='assets.adopt').length,0);
});

test('图片仍在生成时允许修改并保存提示词，同时继续阻止重复提交',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t);
  await editor.getByRole('button',{name:'基于版本 2',exact:true}).click();
  await editor.getByRole('button',{name:'直接编辑提示词',exact:true}).click();
  await editor.getByLabel('提示词',{exact:true}).fill('第一版完整角色提示词。');
  await editor.getByRole('button',{name:'生成图片',exact:true}).click();
  const running=editor.getByRole('button',{name:'图片生成中…',exact:true});
  await running.waitFor();
  assert.equal(await running.isDisabled(),true);
  assert.equal(await editor.getByRole('button',{name:'查询生成状态',exact:true}).isVisible(),true);
  const prompt=editor.getByLabel('提示词',{exact:true});
  assert.equal(await prompt.isEnabled(),true);
  await prompt.fill('生成过程中修正后的完整角色提示词。');
  const save=editor.getByRole('button',{name:'保存修改',exact:true});
  assert.equal(await save.isEnabled(),true);
  await save.click();
  const update=(await mutationCalls(page)).filter(item=>item.action==='assets.update').at(-1);
  assert.equal(update?.payload.patch.prompt,'生成过程中修正后的完整角色提示词。');
  assert.equal((await mutationCalls(page)).filter(item=>item.action==='assets.generate').length,1);
});

test('无图资产生成时用动态画布替代文字空态，完成后恢复准确画面',{timeout:30000},async t=>{
  const {page,editor}=await fixture(t,{width:960,height:680},true);
  const textOnly=editor.getByRole('button',{name:'纯文生成',exact:true});
  await textOnly.focus();await page.keyboard.press('Space');
  await editor.getByRole('button',{name:'选择基图',exact:true}).click();
  const options=editor.getByRole('group',{name:'选择生成基图'});
  assert.deepEqual(await options.getByRole('button').allInnerTexts(),['全新生成','纯文生成']);
  assert.equal(await textOnly.getAttribute('aria-pressed'),'true');
  assert.equal(await options.locator('img').count(),0);
  await editor.getByRole('button',{name:'全新生成',exact:true}).click();await editor.getByRole('button',{name:'直接编辑提示词',exact:true}).click();
  await editor.getByRole('button',{name:'生成图片',exact:true}).click();
  const canvas=editor.locator('.frame-editor-preview .asset-generation-canvas');await canvas.waitFor();
  assert.equal(await canvas.getAttribute('data-kind'),'image');assert.equal(await canvas.innerText(),'');
  assert.equal(await editor.locator('.frame-editor-preview .asset-flow-empty').count(),0);
  const galleryPreview=page.getByRole('button',{name:'编辑红色蠕虫',exact:true});
  await galleryPreview.locator('.asset-generation-canvas[data-kind="image"]').waitFor({state:'attached'});
  assert.equal(await galleryPreview.innerText(),'');
  await page.waitForFunction(()=>document.querySelector('.frame-editor-preview .asset-generation-canvas')?.getAttribute('data-playing')==='true');
  assert.ok(await canvas.evaluate(element=>element.getAnimations({subtree:true}).length>0));
  await page.evaluate(()=>window.__assetEditorFlow.finishImage());await canvas.waitFor({state:'detached'});
  await editor.getByRole('button',{name:'预览版本 3',exact:true,pressed:true}).waitFor();
});
