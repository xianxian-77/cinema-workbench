import test from 'node:test';
import assert from 'node:assert/strict';
import {access,mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {build} from 'esbuild';
import {chromium,type Page} from 'playwright-core';
import {Store} from '../src/main/core/store';
import {createProductionService,type ProductionOptions} from '../src/main/production/service';
import type {ProductionProject} from '../src/shared/production-types';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/asset-reference-versions-browser';

test('asset references show their exact saved revision across adoption, saving, removal and missing versions',{timeout:60000},async context=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath();
  if(!await access(executablePath).then(()=>true,()=>false)){context.skip('Local Chromium is not installed');return;}
  const directory=await mkdtemp(path.join(os.tmpdir(),'asset-reference-browser-'));
  const unavailable=async()=>{throw Error('No external service may run in this test');};
  const service=await createProductionService({dataDir:directory,resourcesDir:path.resolve('resources'),ffmpeg:'/unused',ffprobe:'/unused',emit(){},
    imageSecrets:{get:async()=>undefined,set:async()=>{}},wechatSecrets:{get:async()=>undefined,set:async()=>{}},
    core:{call:unavailable,runProduction:unavailable},
    adapters:{imageGenerate:unavailable,videoSubmit:unavailable,videoQuery:unavailable,videoProbe:unavailable,videoLogin:unavailable,videoLoginCheck:unavailable},
    createWechat:()=>({login:unavailable,checkLogin:unavailable,start(){},stop(){},status:()=>({connected:false,detail:''})}),
  } as ProductionOptions);
  const store=new Store(path.join(directory,'production'));
  const browser=await chromium.launch({headless:true,executablePath});
  try{
    const project=await service.dispatch({action:'projects.create',payload:{title:'参考版本',workflow:'frame-v1'}}) as ProductionProject;
    const images:string[]=[];
    for(const [index,background] of ['red','blue','green'].entries()){
      const filename=path.join(service.projectRoot(project.id),`source-v${index+1}.png`);
      await sharp({create:{width:16,height:16,channels:3,background}}).png().toFile(filename);images.push(filename);
    }
    project.assets=[
      {id:'target',kind:'character',name:'目标角色',description:'',prompt:'角色画面',revisions:[]},
      {id:'source',kind:'character',name:'参考角色',description:'',prompt:'角色画面',adoptedRevisionId:'source-v1',revisions:images.map((imagePath,index)=>({id:`source-v${index+1}`,number:index+1,imagePath,prompt:'',changeRequest:'',createdAt:project.createdAt}))},
    ];
    store.put('project',project.id,project);
    const saveReferences=()=>service.dispatch({action:'frame.asset.updateReferences',payload:{projectId:project.id,assetId:'target',referenceAssetIds:['source'],notes:''}}) as Promise<ProductionProject>;
    const initial=await saveReferences();
    assert.equal(initial.frame!.assetReferences!.target.assetRevisionIds!.source,'source-v1');
    const page=await browser.newPage();page.setDefaultTimeout(5000);
    const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
    await page.exposeFunction('__assetReferenceDispatch',(action:string,payload:Record<string,unknown>)=>{
      assert.ok(['assets.adopt','assets.update','frame.asset.updateReferences','frame.library.read','frame.library.detail'].includes(action),'test must not submit generation');
      return service.dispatch({action,payload});
    });
    await page.exposeFunction('__assetReferenceImage',async(filename:string)=>{
      assert.ok(images.includes(filename));
      return 'data:image/png;base64,'+(await readFile(filename)).toString('base64');
    });
    await page.route('**/*',route=>route.abort());
    await page.setContent('<div id="root"></div>');
    await page.evaluate(project=>{window.__assetReferenceInitial=project;},initial);
    const bundled=await build({entryPoints:['tests/fixtures/asset-reference-versions-browser.tsx'],bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},logLevel:'silent'});
    await page.addScriptTag({content:bundled.outputFiles[0].text});

    await page.getByRole('button',{name:'编辑参考角色',exact:true}).click();
    const sourceEditor=page.getByRole('dialog',{name:'参考角色',exact:true});
    await sourceEditor.getByRole('button',{name:'预览版本 2',exact:true}).click();
    await sourceEditor.getByRole('button',{name:'采用此版本',exact:true}).click();
    await sourceEditor.getByRole('button',{name:'已采用',exact:true}).waitFor();
    await sourceEditor.getByRole('button',{name:'关闭资产编辑',exact:true}).click();
    await page.getByRole('button',{name:'角色',exact:true}).click();
    let editor=await openTarget(page);
    let reference=editor.getByRole('button',{name:/^移除参考 参考角色 · /});
    assert.match(await reference.locator('..').innerText(),/固定 v1/);
    assert.equal(await reference.getAttribute('aria-label'),'移除参考 参考角色 · 固定 v1');
    const firstImage='data:image/png;base64,'+(await readFile(images[0])).toString('base64');
    await page.waitForFunction(expected=>document.querySelector('.asset-reference-copy')?.parentElement?.querySelector('img')?.src===expected,firstImage);
    assert.equal(await reference.locator('..').locator('img').getAttribute('src'),firstImage);
    await editor.getByRole('textbox',{name:/^修改与保留要求/}).fill('保留原参考版本');
    await editor.getByRole('button',{name:'保存修改',exact:true}).click();
    await editor.getByText('已保存修改',{exact:true}).waitFor();
    assert.equal(store.get<ProductionProject>('project',project.id)!.frame!.assetReferences!.target.assetRevisionIds!.source,'source-v1');
    assert.match(await reference.locator('..').innerText(),/固定 v1/);

    await reference.locator('..').locator('img').click();
    assert.equal(await reference.count(),1,'the thumbnail must not remove a reference');
    await reference.click();
    await editor.getByRole('button',{name:'保存修改',exact:true}).click();
    await page.waitForFunction(()=>window.__assetReferenceVersions.project().frame!.assetReferences!.target.assetIds.length===0);
    assert.deepEqual(store.get<ProductionProject>('project',project.id)!.frame!.assetReferences!.target.assetIds,[]);
    await editor.getByRole('button',{name:'关闭资产编辑',exact:true}).click();
    const reselected=await saveReferences();
    assert.equal(reselected.frame!.assetReferences!.target.assetRevisionIds!.source,'source-v2');
    await page.evaluate(project=>window.__assetReferenceVersions.refresh(project),reselected);
    editor=await openTarget(page);
    reference=editor.getByRole('button',{name:/^移除参考 参考角色 · /});
    assert.match(await reference.locator('..').innerText(),/固定 v2/);
    const secondImage='data:image/png;base64,'+(await readFile(images[1])).toString('base64');
    await page.waitForFunction(expected=>document.querySelector('.asset-reference-copy')?.parentElement?.querySelector('img')?.src===expected,secondImage);
    await editor.getByRole('button',{name:'关闭资产编辑',exact:true}).click();

    const legacy=store.get<ProductionProject>('project',project.id)!;
    delete legacy.frame!.assetReferences!.target.assetRevisionIds;
    store.put('project',project.id,legacy);
    await page.evaluate(project=>window.__assetReferenceVersions.refresh(project),legacy);
    editor=await openTarget(page);
    reference=editor.getByRole('button',{name:/^移除参考 参考角色 · /});
    assert.match(await reference.locator('..').innerText(),/采用 v2/);
    await page.waitForFunction(expected=>document.querySelector('.asset-reference-copy')?.parentElement?.querySelector('img')?.src===expected,secondImage);
    await editor.getByRole('textbox',{name:/^修改与保留要求/}).fill('保存当前采用版本');
    await editor.getByRole('button',{name:'保存修改',exact:true}).click();
    await editor.getByText('已保存修改',{exact:true}).waitFor();
    assert.match(await reference.locator('..').innerText(),/固定 v2/);
    await editor.getByRole('button',{name:'关闭资产编辑',exact:true}).click();

    const missing=store.get<ProductionProject>('project',project.id)!;
    missing.assets.find(asset=>asset.id==='source')!.revisions=missing.assets.find(asset=>asset.id==='source')!.revisions.filter(revision=>revision.id!=='source-v2');
    missing.assets.find(asset=>asset.id==='source')!.adoptedRevisionId='source-v1';
    store.put('project',project.id,missing);
    await page.evaluate(project=>window.__assetReferenceVersions.refresh(project),missing);
    editor=await openTarget(page);
    reference=editor.getByRole('button',{name:/^移除参考 参考角色 · /});
    assert.match(await reference.locator('..').innerText(),/固定版本缺失/);
    assert.equal(await reference.getAttribute('aria-label'),'移除参考 参考角色 · 固定版本缺失');
    assert.equal(await reference.locator('..').locator('img').count(),0,'missing pin must not display adopted v1 or last v3');
    await editor.getByRole('textbox',{name:/^修改与保留要求/}).fill('不要替换缺失版本');
    await editor.getByRole('button',{name:'保存修改',exact:true}).click();
    await page.getByRole('alert').filter({hasText:'缺少可用版本'}).waitFor();
    assert.equal(store.get<ProductionProject>('project',project.id)!.frame!.assetReferences!.target.assetRevisionIds!.source,'source-v2');
    assert.equal(await editor.getByRole('textbox',{name:/^修改与保留要求/}).inputValue(),'不要替换缺失版本');
    assert.equal(await editor.getByRole('button',{name:'保存修改',exact:true}).isEnabled(),true);
    await editor.getByRole('button',{name:'关闭资产编辑',exact:true}).click();

    delete missing.frame!.assetReferences!.target.assetRevisionIds;
    delete missing.assets.find(asset=>asset.id==='source')!.adoptedRevisionId;
    store.put('project',project.id,missing);
    await page.evaluate(project=>window.__assetReferenceVersions.refresh(project),missing);
    editor=await openTarget(page);
    reference=editor.getByRole('button',{name:/^移除参考 参考角色 · /});
    assert.match(await reference.locator('..').innerText(),/尚未采用图片/);
    assert.equal(await reference.locator('..').locator('img').count(),0,'an unadopted history revision must not masquerade as a selected reference');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();service.close();store.close();await rm(directory,{recursive:true,force:true});}
});

async function openTarget(page:Page){
  await page.getByRole('button',{name:'编辑目标角色',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'目标角色',exact:true});
  await editor.getByRole('button',{name:'全新生成',exact:true}).click();
  await editor.locator('summary').filter({hasText:'已关联参考素材'}).waitFor();
  return editor;
}
