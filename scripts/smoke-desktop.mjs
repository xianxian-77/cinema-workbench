import {mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {_electron} from 'playwright-core';
import electron from 'electron';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.resolve(root, process.argv[2] || 'dist/main/main.cjs');
const scriptFiles = process.argv.slice(3).map(filename=>path.resolve(filename));
await readFile(entry);
const dataDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'studio-desktop-smoke-')));
const errors = [];
const {ELECTRON_RUN_AS_NODE, ...desktopEnv} = process.env;
const launch = () => _electron.launch({
  executablePath: electron,
  args: [entry, '--hidden-window'],
  cwd: root,
  env: {...desktopEnv, STUDIO_TEST_MODE: '1', STUDIO_DATA_DIR: dataDir, STUDIO_DEV_URL: ''},
  timeout: 60000,
});
let desktop;
const watchDesktop = () => {
  desktop.process().stderr.on('data', bytes => {const text = String(bytes); if (/Uncaught|UnhandledPromiseRejection|Error invoking remote method/.test(text)) errors.push(text);});
  desktop.on('window', page => page.on('pageerror', error => errors.push(error.message)));
};
async function archiveHome(page) {
  await page.waitForURL(/\/studio-3d\/index\.html(?:[?#].*)?$/);
  const archive = page.locator('body.at-archive #archive');
  await archive.getByRole('region', {name: '档案柜', exact: true}).waitFor({state: 'visible', timeout: 30000});
  return archive;
}
async function realScriptChecks(page,files){
  const call=(action,payload)=>page.evaluate(request=>window.studio.call('production.call',request),{action,payload});
  const normalize=text=>text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean).join('\n');
  const manuscript=page.getByRole('dialog',{name:'剧本',exact:true});
  const body=manuscript.getByRole('textbox',{name:'剧本正文',exact:true});
  const picker=manuscript.locator('.manuscript-tools input[type=file]');
  const openScript=async()=>{
    await page.locator('#lift [data-station=script]').click();
    await page.getByRole('button',{name:'打开打字机',exact:true}).click();
    await body.waitFor();
  };
  const closeScript=async()=>{
    await manuscript.getByRole('button',{name:'关闭剧本浮窗',exact:true}).click();
    await manuscript.waitFor({state:'hidden'});
  };
  const switchProject=async id=>{
    await page.evaluate(hash=>{location.hash=hash},'#studio/'+encodeURIComponent(id));
    await page.waitForFunction(projectId=>sessionStorage.getItem('ink-production-project')===projectId, id);
  };
  const results=[];
  for(const [index,filename] of files.entries()){
    const {text}=await call('scripts.read',{path:filename});
    const {id}=await call('projects.create',{title:`DOCX import test ${index+1}`,workflow:'frame-v1'});
    await switchProject(id);
    await openScript();
    if(await body.inputValue())throw new Error(`DOCX ${index+1}: 空项目显示了其他剧本`);
    await picker.setInputFiles(filename);
    await page.waitForFunction(()=>!!document.querySelector('.script-window[open] textarea[aria-label="剧本正文"]')?.value.trim());
    const imported=await body.inputValue();
    if(normalize(imported)!==normalize(text))throw new Error(`DOCX ${index+1}: 导入正文与后台读取不一致（界面 ${imported.length} 字符，后台 ${text.length} 字符）`);
    await closeScript();
    const saved=await call('workbench.project',{projectId:id});
    if(saved.selectedProject?.script!==imported.trim()||saved.tasks.length)throw new Error(`DOCX ${index+1}: 保存后正文变化或意外生成任务`);
    results.push({id,filename,script:saved.selectedProject.script,characters:[...saved.selectedProject.script].length});
  }
  for(const [index,result] of results.entries()){
    await switchProject(result.id);
    await openScript();
    if(await body.inputValue()!==result.script)throw new Error(`DOCX ${index+1}: 切换后正文串项目`);
    if(results.length>1){
      await picker.setInputFiles(results[(index+1)%results.length].filename);
      await manuscript.getByRole('button',{name:'替换内容',exact:true}).waitFor();
      await manuscript.getByRole('button',{name:'取消',exact:true}).click();
      if(await body.inputValue()!==result.script)throw new Error(`DOCX ${index+1}: 取消替换后原稿变化`);
    }
    await closeScript();
  }
  return results;
}
try {
  desktop = await launch();
  watchDesktop();
  const page = await desktop.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  if (await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(window=>window.isVisible()))) throw new Error('Smoke 窗口应在后台保持隐藏');
  await page.waitForFunction(() => typeof window.studio?.call === 'function' && typeof window.studio?.onEvent === 'function');
  const bootstrap = await page.evaluate(() => window.studio.call('bootstrap'));
  if (!bootstrap.testMode || bootstrap.jobs.length || bootstrap.skills.length) throw new Error('Smoke 启动未获得隔离的空测试状态');
  const startupServices = await page.evaluate(async () => ({
    library: await window.studio.call('library.connection'),
    retry: await window.studio.call('library.reconnect'),
    tools: await window.studio.call('system.repairDependencies'),
  }));
  if (startupServices.library.state !== 'idle' || startupServices.retry.state !== 'idle' || !startupServices.tools.length || startupServices.tools.some(tool => tool.state === 'installing')) throw new Error('Smoke 隔离模式的启动服务状态不正确');
  const archive = await archiveHome(page);
  await archive.getByText('暂无项目', {exact: true}).waitFor();
  if (await archive.locator('.archive-rows [data-id]').count()) throw new Error('Smoke 空项目库意外显示项目入口');
  const projects = await page.evaluate(() => window.studio.call('production.call', {action: 'projects.options', payload: {}}));
  if (!Array.isArray(projects) || projects.length) throw new Error('Smoke 项目状态不是空测试库');
  const sidebar = page.getByRole('navigation', {name: '工作区导航', exact: true});
  const trigger = page.locator('#nav-handle');
  for (const name of ['返回主页', '任务中心', '设置']) {
    await trigger.press('Enter');
    await sidebar.waitFor({state: 'visible'});
    await sidebar.getByRole('button', {name, exact: true}).press('Enter');
    if (name === '返回主页') {
      await archiveHome(page);
      await archive.getByText('暂无项目', {exact: true}).waitFor();
      continue;
    }
    const dialog = page.getByRole('dialog', {name, exact: true});
    const panel = dialog.frameLocator('iframe[title="工作区内容"]');
    if (name === '任务中心') {
      await panel.locator('.task-center').waitFor({state: 'visible'});
      await panel.locator('.task-center[aria-busy="true"]').waitFor({state: 'hidden'});
    } else {
      await panel.getByRole('tab', {name: '运行环境', exact: true}).press('Enter');
      await panel.getByRole('tabpanel', {name: '运行环境', exact: true}).getByRole('heading', {name: '工具状态', exact: true}).waitFor();
    }
    await dialog.getByRole('button', {name: '关闭工作窗', exact: true}).press('Enter');
    await dialog.waitFor({state: 'detached'});
  }
  const actual = await desktop.evaluate(({app}) => app.getPath('userData'));
  if (await realpath(actual) !== dataDir) throw new Error('Smoke userData 未隔离');
  const created = await page.evaluate(() => window.studio.call('production.call', {action: 'projects.create', payload: {title: '隔离持久化检查', brief: '只检查本地项目存取', workflow: 'legacy'}}));
  if (!created?.id || created.creation?.scriptPrepared !== false) throw new Error('Smoke 未创建无生成任务的隔离项目');
  await page.evaluate(id => window.studio.call('production.call', {action: 'projects.update', payload: {id, patch: {brief: '重启后仍应保留的本地内容'}}}), created.id);
  const saved = await page.evaluate(projectId => window.studio.call('production.call', {action: 'workbench.project', payload: {projectId}}), created.id);
  if (saved.selectedProject?.id !== created.id || saved.selectedProject?.brief !== '重启后仍应保留的本地内容' || saved.tasks.length) throw new Error('Smoke 项目保存或读取失败');
  const roleImages = ['#204864', '#806040'].map((color, index) => ({color, filename:path.join(dataDir, `role-${index+1}.png`)}));
  await Promise.all(roleImages.map(({color, filename})=>sharp({create:{width:32,height:32,channels:3,background:color}}).png().toFile(filename)));
  const frame = await page.evaluate(async files => {
    const call = (action, payload) => window.studio.call('production.call', {action, payload});
    const {id:projectId}=await call('projects.create',{title:'FRAME production smoke',workflow:'frame-v1'});
    const text='她把信放在窗边，然后转身。';
    const script=await call('frame.script.draft',{projectId,text});
    if(script.script!==text)throw new Error('Smoke FRAME 剧本没有保存');
    const role=await call('frame.asset.create',{projectId,kind:'character',name:'读信人'});
    const assetId=role.assets[0].id;
    let uploaded;
    for(const path of files)uploaded=await call('assets.upload',{projectId,assetId,path});
    const asset=uploaded.assets.find(asset=>asset.id===assetId);
    const {tasks}=await call('workbench.project',{projectId});
    if(asset.revisions.length!==2||asset.adoptedRevisionId!==asset.revisions[1].id||tasks.length)throw new Error('Smoke FRAME 手动上传没有保存并采用第二个版本');
    return {projectId,assetId,text,revisionIds:asset.revisions.map(revision=>revision.id)};
  },roleImages.map(image=>image.filename));
  const movieSearchUrl = 'http://127.0.0.1:18787/';
  const settings = await page.evaluate(url => window.studio.call('production.call', {action: 'settings.save', payload: {movieSearchUrl: url}}), movieSearchUrl);
  if (settings.movieSearchUrl !== movieSearchUrl) throw new Error('Smoke 设置保存失败');
  const brain = await page.evaluate(projectId => window.studio.call('production.call', {action: 'production.brain.save', payload: {projectId, expectedRevision: 0, goal: '核对隔离项目', activeIntent: '只保存本地决策', relevantArtifactIds: [projectId]}}), created.id);
  if (brain.revision !== 1 || brain.activeIntent !== '只保存本地决策') throw new Error('Smoke 决策记录保存失败');
  await desktop.close();
  desktop = await launch();
  watchDesktop();
  const reopened = await desktop.firstWindow();
  reopened.on('pageerror', error => errors.push(error.message));
  await reopened.waitForFunction(() => typeof window.studio?.call === 'function');
  const restoredArchive = await archiveHome(reopened);
  await restoredArchive.getByRole('button', {name: '隔离持久化检查', exact: true}).waitFor();
  const restored = await reopened.evaluate(projectId => window.studio.call('production.call', {action: 'workbench.project', payload: {projectId}}), created.id);
  if (restored.selectedProject?.id !== created.id || restored.selectedProject?.brief !== '重启后仍应保留的本地内容' || restored.tasks.length) throw new Error('Smoke 重启后项目持久化失败');
  const restoredFrame=await reopened.evaluate(projectId=>window.studio.call('production.call',{action:'workbench.project',payload:{projectId}}),frame.projectId);
  const restoredRole=restoredFrame.selectedProject?.assets.find(asset=>asset.id===frame.assetId);
  if(restoredFrame.selectedProject?.script!==frame.text||restoredRole?.adoptedRevisionId!==frame.revisionIds[1]||
    JSON.stringify(restoredRole?.revisions.map(revision=>revision.id))!==JSON.stringify(frame.revisionIds)||restoredFrame.tasks.length)throw new Error('Smoke FRAME 重启后剧本或角色图片版本没有保留');
  await reopened.emulateMedia({reducedMotion:'reduce'});
  await restoredArchive.getByRole('button',{name:'＋ 创建项目',exact:true}).click();
  const blindTitle='首次使用 · 空项目';
  await restoredArchive.getByLabel('项目名称',{exact:true}).fill(blindTitle);
  await restoredArchive.getByRole('button',{name:'创建并进入',exact:true}).click();
  await reopened.waitForURL(/#studio\//);
  const blindProjectId=decodeURIComponent(new URL(reopened.url()).hash.slice(8));
  const lift=reopened.getByRole('navigation',{name:'制片工位导航'});
  for(const station of ['prompts','video'])if(!await lift.locator(`[data-station=${station}]`).isDisabled())throw new Error(`Smoke 空项目意外开放 ${station}`);
  if(await lift.locator('[data-station=video]').getAttribute('title')!=='请先在方案选择工位生成制作方案。')throw new Error('Smoke 锁住的视频工位没有指出下一步');
  await reopened.keyboard.press('5');
  await reopened.getByText('请先在方案选择工位生成制作方案。',{exact:true}).waitFor();
  await lift.locator('[data-station=script]').click();
  await reopened.getByRole('button',{name:'打开打字机',exact:true}).click();
  const manuscript=reopened.getByRole('dialog',{name:'剧本',exact:true}),body=manuscript.getByRole('textbox',{name:'剧本正文',exact:true});
  await body.waitFor();
  if(!await manuscript.getByRole('button',{name:'生成分场',exact:true}).isDisabled())throw new Error('Smoke 空正文可以触发生成');
  const blindScript='门开了。她把信放在窗边，转身离开。';
  await body.fill(blindScript);
  await manuscript.locator('.manuscript-tools input[type=file]').setInputFiles({name:'bad.docx',mimeType:'application/octet-stream',buffer:Buffer.from('invalid document')});
  await manuscript.getByText('无法读取 DOCX 文件目录',{exact:true}).waitFor();
  if(await body.inputValue()!==blindScript)throw new Error('Smoke 坏文件覆盖了未保存的正文');
  await manuscript.getByRole('button',{name:'关闭剧本浮窗',exact:true}).click();
  await manuscript.waitFor({state:'hidden'});
  const assetStation=lift.locator('[data-station=assets]');
  await reopened.waitForFunction(()=>!document.querySelector('#lift [data-station=assets]')?.disabled);
  await assetStation.click();
  await reopened.getByRole('button',{name:'打开资产柜',exact:true}).click();
  const cabinet=reopened.locator('.asset-window[open]');
  await cabinet.getByRole('button',{name:'从剧本提取角色',exact:true}).waitFor();
  const blindState=await reopened.evaluate(projectId=>window.studio.call('production.call',{action:'workbench.project',payload:{projectId}}),blindProjectId);
  if(blindState.selectedProject?.title!==blindTitle||blindState.selectedProject?.script!==blindScript||blindState.tasks.length)throw new Error('Smoke 乱序操作未正确保留剧本，或意外创建了任务');
  await cabinet.getByRole('button',{name:'关闭资产浮窗',exact:true}).click();
  await cabinet.waitFor({state:'hidden'});
  for(let round=0;round<3;round++){
    await reopened.reload();
    await reopened.waitForURL(/#studio\//);
    await reopened.waitForFunction(()=>!document.body.classList.contains('at-archive')&&document.querySelector('#window-project')?.textContent==='首次使用 · 空项目');
    if(await assetStation.isDisabled()||!await lift.locator('[data-station=video]').isDisabled())throw new Error('Smoke 刷新后工位状态不正确');
  }
  const afterReload=await reopened.evaluate(projectId=>window.studio.call('production.call',{action:'workbench.project',payload:{projectId}}),blindProjectId);
  if(afterReload.selectedProject?.script!==blindScript||afterReload.tasks.length)throw new Error('Smoke 连续刷新后草稿或任务状态变化');
  const imported=await realScriptChecks(reopened,scriptFiles);
  const restoredSettings = await reopened.evaluate(() => window.studio.call('production.call', {action: 'settings.get', payload: {}}));
  if (restoredSettings.movieSearchUrl !== movieSearchUrl) throw new Error('Smoke 重启后设置持久化失败');
  const restoredBrain = await reopened.evaluate(projectId => window.studio.call('production.call', {action: 'production.brain.read', payload: {projectId}}), created.id);
  if (JSON.stringify(restoredBrain) !== JSON.stringify(brain)) throw new Error('Smoke 重启后决策记录持久化失败');
  const reopenedDataDir = await desktop.evaluate(({app}) => app.getPath('userData'));
  if (await realpath(reopenedDataDir) !== dataDir) throw new Error('Smoke 重启后 userData 未隔离');
  const reopenedBootstrap = await reopened.evaluate(() => window.studio.call('bootstrap'));
  if (!reopenedBootstrap.testMode || reopenedBootstrap.jobs.length || reopenedBootstrap.skills.length) throw new Error('Smoke 重启后出现意外任务或 Skill');
  if(imported.length){
    await desktop.close();
    desktop=await launch();
    watchDesktop();
    const lastPage=await desktop.firstWindow();
    lastPage.on('pageerror',error=>errors.push(error.message));
    await lastPage.waitForFunction(()=>typeof window.studio?.call==='function');
    for(const [index,record] of imported.entries()){
      const saved=await lastPage.evaluate(projectId=>window.studio.call('production.call',{action:'workbench.project',payload:{projectId}}),record.id);
      if(saved.selectedProject?.script!==record.script||saved.tasks.length)throw new Error(`DOCX ${index+1}: 应用重启后正文变化或出现意外任务`);
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
  const importedScripts=imported.map(({filename,characters})=>({file:path.basename(filename),characters,restarted:true}));
  console.log(JSON.stringify({ready: true, studio3d: true, preload: true, testMode: true, startupServicesIsolated: true, projectPersistence: true, settingsPersistence: true, brainPersistence: true, frameScriptAndTwoRoleVersions: true, blankProjectWrongOrderAndBadImport: true, assetsBeforeBreakdown: true, consecutiveReloads: 3, importedScripts, entry, rendererErrors: errors.length}));
} finally {
  try {
    await desktop?.close();
  } finally {
    await rm(dataDir, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
  }
}
