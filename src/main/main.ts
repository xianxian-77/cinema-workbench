import { app, BrowserWindow, dialog, ipcMain, nativeImage, powerMonitor, protocol, safeStorage, session, shell, webContents, WebContentsView } from 'electron';
import { copyFile, readFile, realpath, stat, writeFile, mkdir, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {mkdirSync} from 'node:fs';
import {resolveStartupProfile,TEST_WINDOW_TITLE,TEST_PACKAGE_DATA_DIRECTORY} from './startup-profile';
import { fileURLToPath } from 'node:url';
import { createCore } from './core/index';
import { nasBrowsePath } from './core/nas-locations';
import { normalizeHttpUrl } from './core/model';
import { createSourcePreparer } from './media';
import { createRuntimeProvisioner } from './runtime-provisioner';
import { createProductionService } from './production/service';
import { createOpenFilmHost } from './openfilm-host';
import { createMovieService } from './movies';
import { installBundledProject } from './project-seed';
import { episodeMediaUrl, movieSelection } from '../shared/movies';
import defaultMovieSources from '../../resources/movie-sources.json';
import {CodedError, DESKTOP_BLOCKER_CODES} from '../shared/desktop-blocker-codes';
import type { Action, Bootstrap, SkillDetail, StudioEvent } from '../shared/types';
import {BoundedCache} from './core/bounded-cache';
import {createProcessDiagnostics} from './process-diagnostics';
import {localMediaResponse} from './media-protocol';

protocol.registerSchemesAsPrivileged([{scheme:'studio',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}},{scheme:'gallery',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
declare const __STUDIO_TEST_PACKAGE__: boolean;
const testPackage = typeof __STUDIO_TEST_PACKAGE__ !== 'undefined' && __STUDIO_TEST_PACKAGE__;
const hiddenTestWindow = (testPackage || process.env.STUDIO_TEST_MODE === '1') && process.argv.includes('--hidden-window');
function reportStartupError(title: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (hiddenTestWindow) console.error(`${title}：${message}`);
  else dialog.showErrorBox(title, message);
}
if(app.isPackaged)app.setPath('userData',path.join(app.getPath('appData'),'Skill Studio'));
else if(!process.env.STUDIO_DATA_DIR&&!process.env.STUDIO_TEST_MODE)app.setPath('userData',path.join(app.getPath('appData'),'skill-studio'));
const startupProfile=(()=>{
  try {
    const profile=resolveStartupProfile(process.env,app.getPath('userData'),[path.join(app.getPath('appData'),'Skill Studio'),path.join(app.getPath('appData'),'skill-studio')],
      testPackage ? path.join(app.getPath('appData'),TEST_PACKAGE_DATA_DIRECTORY) : undefined);
    if(profile.testMode){mkdirSync(profile.userDataDir,{recursive:true});app.setPath('userData',profile.userDataDir);app.setPath('sessionData',profile.userDataDir);}
    return profile;
  } catch(error) {
    reportStartupError('测试版启动失败', error);
    if (hiddenTestWindow) process.exit(1);
    app.exit(1);
    throw error;
  }
})();
const processDiagnostics=createProcessDiagnostics(startupProfile.userDataDir);
processDiagnostics.record('started');
process.on('uncaughtExceptionMonitor',()=>processDiagnostics.record('main-fatal'));
app.on('render-process-gone',(_event,_contents,details)=>processDiagnostics.record('renderer-gone',details.reason));
app.on('child-process-gone',(_event,details)=>processDiagnostics.record('child-gone',details.reason));
const primaryInstance=app.requestSingleInstanceLock();
if(!primaryInstance)app.quit();
const studio3dMode=!process.argv.includes('--legacy-ui');
const actions=new Set<Action>(['bootstrap','settings.save','settings.saveTextModel','provider.test','dialog.files','dialog.referenceImages','dialog.directory','jobs.create','jobs.get','jobs.stop','jobs.resume','jobs.update','jobs.delete','jobs.asset','skills.get','skills.read','skills.preview','skills.write','skills.import','skills.export','skills.review','skills.validate','skills.delete','skills.supplement','skills.tryPrompt','skills.try','skills.asset','library.test','library.refresh','library.publish','library.download','system.open','system.dependencies','system.repairDependencies','movies.open']);
let window:BrowserWindow|null=null;
let quitting=false;
app.on('before-quit',()=>{quitting=true;});
let movieWindow:BrowserWindow|null=null;
let core:Awaited<ReturnType<typeof createCore>>;
let production:Awaited<ReturnType<typeof createProductionService>>;
let openfilm:ReturnType<typeof createOpenFilmHost>;
let movies:ReturnType<typeof createMovieService>;
let stopStartupServices=()=>{};
app.on('second-instance',()=>{
  if(window&&!hiddenTestWindow){if(window.isMinimized())window.restore();window.show();window.focus();}
});
actions.add('movies.prepare');
actions.add('movies.reference');
actions.add('production.call');
actions.add('production.asset');
actions.add('production.mediaBytes');
actions.add('production.download');
actions.add('library.overview');
actions.add('library.connection');
actions.add('library.reconnect');
actions.add('library.initialize');
actions.add('library.locations');
actions.add('library.assetImportFiles');
actions.add('library.assetPreview');
actions.add('library.assetDownload');
const assets=new BoundedCache<string,{filename:string;root:string}>(8192,24*60*60*1000);
const galleries=new BoundedCache<string,{root:string}>(256,24*60*60*1000);
const openFilmOrigins=new Set<string>();
type EmbeddedWebviewPolicy={kind:'openfilm';origin:string}|{kind:'gallery';id:string}|{kind:'movie'};
const allowedExtensions=new Set(['.png','.jpg','.jpeg','.webp','.gif','.svg','.mp4','.mov','.webm']);
const downloadableImageExtensions=new Set(['.png','.jpg','.jpeg','.webp','.gif','.svg']);

function downloadFilename(requested:unknown,source:string):string {
  const extension=path.extname(source).toLowerCase();
  const fallback=path.basename(source,extension)||'资产图片';
  const raw=typeof requested==='string'&&requested.trim()?requested.trim():fallback;
  const requestedExtension=path.extname(raw);
  const stem=(requestedExtension?raw.slice(0,-requestedExtension.length):raw)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-')
    .replace(/[.\s]+$/g,'')
    .slice(0,120)
    .trim();
  return `${stem||'资产图片'}${extension}`;
}

async function confined(root:string,requested:string):Promise<string> {
  const base=await realpath(root);
  const absolute=await realpath(path.isAbsolute(requested)?requested:path.join(base,requested));
  if(absolute!==base&&!absolute.startsWith(base+path.sep)) throw new Error('文件不在所选资料范围内');
  return absolute;
}
async function saveAssetImage(owner:BrowserWindow,filename:string,name:unknown,root:string) {
  const extension=path.extname(filename).toLowerCase();
  if(!downloadableImageExtensions.has(extension))throw new Error('只有图片素材可以下载');
  const result=await dialog.showSaveDialog(owner,{
    title:'下载资产图片',
    defaultPath:path.join(app.getPath('downloads'),downloadFilename(name,filename)),
    buttonLabel:'保存',
    filters:[{name:'图片',extensions:[...downloadableImageExtensions].map(value=>value.slice(1))}],
  });
  if(result.canceled||!result.filePath)return null;
  const selectedExtension=path.extname(result.filePath).toLowerCase();
  const destination=selectedExtension===extension
    ? result.filePath
    : selectedExtension&&downloadableImageExtensions.has(selectedExtension)
      ? `${result.filePath.slice(0,-selectedExtension.length)}${extension}`
      : `${result.filePath}${extension}`;
  await copyFile(await confined(root,filename),destination);
  return destination;
}
function createSecrets(dataDir:string, secretName='provider-key') {
  let sessionKey:string|undefined;
  let mode:'encrypted'|'session'|'none'='none';
  const filename=path.join(dataDir,`${secretName}.enc`);
  return {
    status:()=>mode,
    async get() {
      if(sessionKey)return sessionKey;
      try {
        const stored=await readFile(filename);
        if(!safeStorage.isEncryptionAvailable())return undefined;
        const secret=safeStorage.decryptString(stored);
        mode='encrypted';return secret;
      } catch {return undefined;}
    },
    async set(value:string):Promise<'encrypted'|'session'> {
      sessionKey=value;
      if(safeStorage.isEncryptionAvailable()) {
        try {await writeFile(filename,safeStorage.encryptString(value),{mode:0o600}); mode='encrypted';return mode;} catch {}
      }
      try {await unlink(filename);} catch {}
      mode='session';return mode;
    }
  };
}
function registerOpenFilmUrl(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || typeof (value as {url?: unknown}).url !== 'string') return undefined;
  try {
    const url = new URL((value as {url: string}).url);
    if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return undefined;
    openFilmOrigins.clear();
    openFilmOrigins.add(url.origin);
    return url.origin;
  } catch { return undefined; }
}
function embeddedWebviewPolicy(value:string):EmbeddedWebviewPolicy|undefined {
  try {
    const url=new URL(value);
    if(url.protocol==='gallery:'&&galleries.has(url.hostname))return {kind:'gallery',id:url.hostname};
    if(openFilmOrigins.has(url.origin))return {kind:'openfilm',origin:url.origin};
    normalizeHttpUrl(value,'影片检索地址');
    return {kind:'movie'};
  } catch {return undefined;}
}
async function assetUrl(kind:'skills'|'jobs',id:string,requested:string):Promise<string> {
  const root=kind==='skills'?(await core.call('skills.get',{id}) as SkillDetail).skill.root:core.jobRoot(id);
  const filename=await confined(root,requested);
  if(!allowedExtensions.has(path.extname(filename).toLowerCase())) throw new Error('此文件类型不能作为媒体预览');
  const token=randomUUID();assets.set(token,{filename,root});
  return `studio://asset/${token}`;
}
async function galleryUrl(id:string,requested:string):Promise<string> {
  const root=(await core.call('skills.get',{id}) as SkillDetail).skill.root;
  const filename=await confined(root,requested);
  if(path.extname(filename).toLowerCase()!=='.html')throw new Error('只有 HTML 图库可以可视化预览');
  const token=randomUUID();galleries.set(token,{root});
  return `gallery://${token}/${requested.split('/').map(encodeURIComponent).join('/')}`;
}
async function openLocal(requested:string) {
  if(!path.isAbsolute(requested))throw new Error('请选择本地文件或文件夹');
  const bootstrap=await core.call('bootstrap') as Bootstrap;
  const roots=[app.getPath('userData'),core.settings().workspacePath,...bootstrap.skills.map(skill=>skill.root),core.settings().nasPath].filter(Boolean).sort((first,second)=>second.length-first.length);
  let filename:string|undefined;
  for(const root of roots) {try {filename=await confined(root,requested);break;} catch {}}
  if(!filename)throw new Error('只能打开当前工作区或团队库中的文件');
  if((await stat(filename)).isDirectory()) {const error=await shell.openPath(filename);if(error)throw new Error(error);return;}
  if(path.extname(filename).toLowerCase()==='.html') {
    const root=roots.find(item=>filename===item||filename!.startsWith(item+path.sep))!;
    const preview=new BrowserWindow({width:1240,height:860,title:'源筑映画 · 风格图库',webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,partition:`preview-${randomUUID()}`}});
    preview.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    preview.webContents.session.setPermissionRequestHandler((_web,_permission,callback)=>callback(false));
    preview.webContents.session.webRequest.onBeforeRequest(async(details,callback)=>{
      try {if(!details.url.startsWith('file:')){callback({cancel:true});return;}await confined(root,decodeURIComponent(new URL(details.url).pathname));callback({cancel:false});}catch{callback({cancel:true});}
    });
    preview.webContents.on('will-navigate',(event,url)=>{if(!url.startsWith('file:'))event.preventDefault();});
    await preview.loadFile(filename);return;
  }
  shell.showItemInFolder(filename);
}
async function injectMoviePicker() {
  if(!movieWindow)return;
  await movieWindow.webContents.executeJavaScript(`(() => {
    if (document.getElementById('skill-studio-movie-pick')) return;
    const button = document.createElement('button');
    button.id = 'skill-studio-movie-pick';
    button.type = 'button';
    button.textContent = '＋ 加入源筑映画参考链接';
    Object.assign(button.style, {
      position: 'fixed', right: '22px', bottom: '22px', zIndex: '2147483647',
      padding: '11px 16px', border: '1px solid rgba(255,255,255,.24)',
      borderRadius: '10px', background: '#365d40', color: '#fff',
      font: '600 13px -apple-system,BlinkMacSystemFont,sans-serif',
      boxShadow: '0 8px 28px rgba(0,0,0,.28)', cursor: 'pointer'
    });
    button.addEventListener('click', async () => {
      try {
        await window.skillStudioMovie.addReference(location.href);
        button.textContent = '已加入参考链接';
      } catch {
        button.textContent = '请先选择影片和集数进入播放页';
      }
      setTimeout(() => { button.textContent = '＋ 加入源筑映画参考链接'; }, 2400);
    });
    document.body.appendChild(button);
  })();`, true).catch(() => undefined);
}
async function openMovieSearch(): Promise<void> {
  const {url:target}=await movies.prepare(normalizeHttpUrl(core.settings().movieSearchUrl,'影片检索地址'));
  if(movieWindow&&!movieWindow.isDestroyed()) {
    movieWindow.show();
    movieWindow.focus();
    if(movieWindow.webContents.getURL()!==target)await movieWindow.loadURL(target);
    return;
  }
  movieWindow=new BrowserWindow({width:1280,height:860,minWidth:900,minHeight:620,title:'影片检索 · LibreTV',backgroundColor:'#111111',webPreferences:{preload:path.join(__dirname,'movie-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,partition:'persist:libretv'}});
  movieWindow.webContents.setWindowOpenHandler(({url})=>{
    try {void movieWindow?.loadURL(normalizeHttpUrl(url,'影片链接'));} catch {}
    return {action:'deny'};
  });
  movieWindow.webContents.session.setPermissionRequestHandler((_web,_permission,callback)=>callback(false));
  movieWindow.webContents.on('will-navigate',(event,url)=>{try{normalizeHttpUrl(url,'影片链接');}catch{event.preventDefault();}});
  movieWindow.webContents.on('did-finish-load',()=>void injectMoviePicker());
  movieWindow.on('closed',()=>{movieWindow=null;});
  await movieWindow.loadURL(target);
}
async function resolveMovieReference(currentUrl:string):Promise<{url:string}> {
  const selection=movieSelection(currentUrl,core.settings().movieSearchUrl);
  if('url' in selection)return selection;
  const location=await movies.prepare(core.settings().movieSearchUrl);
  const endpoint=new URL('api/detail',location.url.endsWith('/')?location.url:location.url+'/');
  endpoint.searchParams.set('id',selection.id);
  endpoint.searchParams.set('source',JSON.stringify(selection.source));
  const response=await session.fromPartition('persist:libretv').fetch(endpoint.href,{signal:AbortSignal.timeout(25000),redirect:'error'});
  const detail=await response.json() as {episodes?:string[];error?:string};
  if(!response.ok||!Array.isArray(detail.episodes))throw new Error(detail.error||'暂时无法取得影片播放地址，请重试。');
  return {url:episodeMediaUrl(detail.episodes[selection.index])};
}
async function movieConfiguration(target: string): Promise<unknown> {
  const movieSession = session.fromPartition('persist:libretv');
  const origin = new URL(target).origin;
  const readSources = `(() => {
    const stored = localStorage.getItem('libretv-settings');
    if (!stored) return {};
    const state = JSON.parse(stored).state || {};
    return {customAPIs: state.customAPIs, selectedKeys: state.selectedKeys,
      envKeysSeen: state.envKeysSeen, yellowFilter: state.yellowFilter,
      sourceHealth: state.sourceHealth, subscriptions: state.subscriptions};
  })()`;
  const existing = webContents.getAllWebContents().find(contents => {
    if (contents.isDestroyed() || contents.session !== movieSession) return false;
    try {return new URL(contents.getURL()).origin === origin;} catch {return false;}
  });
  if (existing) return existing.executeJavaScript(readSources);
  const reader = new WebContentsView({webPreferences: {partition: 'persist:libretv', contextIsolation: true, nodeIntegration: false, sandbox: true}});
  reader.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  const preventExternal = (event: Electron.Event, destination: string) => {
    try {if (new URL(destination).origin !== origin) event.preventDefault();} catch {event.preventDefault();}
  };
  reader.webContents.on('will-navigate', preventExternal);
  reader.webContents.on('will-redirect', preventExternal);
  const timeout = setTimeout(() => {if (!reader.webContents.isDestroyed()) reader.webContents.close();}, 10000);
  try {
    await reader.webContents.loadURL(new URL('api/status', target.endsWith('/') ? target : target + '/').href);
    return await reader.webContents.executeJavaScript(readSources);
  } catch {throw new Error('无法读取影片源配置，请打开影片检索检查已选择的来源。');}
  finally {clearTimeout(timeout); if (!reader.webContents.isDestroyed()) reader.webContents.close();}
}
async function createWindow() {
  window=new BrowserWindow({width:1380,height:920,minWidth:960,minHeight:680,show:!hiddenTestWindow,title:startupProfile.testMode?TEST_WINDOW_TITLE:'源筑映画',titleBarStyle:'hiddenInset',trafficLightPosition:{x:20,y:19},backgroundColor:studio3dMode?'#000':'#fcf2e6',webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webviewTag:true,backgroundThrottling:!hiddenTestWindow}});
  if(startupProfile.testMode)window.on('page-title-updated',event=>event.preventDefault());
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',event=>event.preventDefault());
  const embeddedPolicies=new WeakMap<Electron.Session,EmbeddedWebviewPolicy>();
  window.webContents.on('will-attach-webview',(event,webPreferences,params)=>{
    const policy=embeddedWebviewPolicy(params.src);
    if(!policy){event.preventDefault();return;}
    delete webPreferences.preload;
    webPreferences.contextIsolation=true;
    webPreferences.nodeIntegration=false;
    webPreferences.sandbox=true;
    const partition=policy.kind==='movie'?'persist:libretv':`studio-embedded-${policy.kind}-${policy.kind==='openfilm'?policy.origin:policy.id}`;
    const embeddedSession=session.fromPartition(partition);
    embeddedSession.setPermissionRequestHandler((_web,_permission,callback)=>callback(false));
    embeddedPolicies.set(embeddedSession,policy);
    delete webPreferences.session;
    webPreferences.partition=partition;
  });
  window.webContents.on('did-attach-webview',(_event,guest)=>{
    const policy=embeddedPolicies.get(guest.session);
    const allowNavigation=(event:Electron.Event,url:string)=>{
      try {
        if(!policy){event.preventDefault();return;}
        const next=new URL(url);
        if(policy.kind==='openfilm'&&next.origin!==policy.origin)event.preventDefault();
        else if(policy.kind==='gallery'&&(next.protocol!=='gallery:'||next.hostname!==policy.id||!galleries.has(next.hostname)))event.preventDefault();
        else if(policy.kind==='movie')normalizeHttpUrl(url,'影片链接');
      } catch {event.preventDefault();}
    };
    guest.setWindowOpenHandler(()=>({action:'deny'}));
    guest.on('will-navigate',allowNavigation);
    guest.on('will-redirect',allowNavigation);
  });
  window.webContents.session.setPermissionRequestHandler((_web,_permission,callback)=>callback(false));
  const studioUrl=process.env.STUDIO_DEV_URL;
  if(studioUrl&&(!studio3dMode||studioUrl.startsWith('file:')))await window.loadURL(studioUrl);
  else if(studio3dMode)await window.loadFile(path.join(__dirname,'../studio-3d/index.html'));
  else await window.loadFile(path.join(__dirname,'../renderer/index.html'));
  let closeApproved=false,checkingClose=false;
  window.on('close',event=>{
    if(closeApproved||!production)return;
    event.preventDefault();
    if(checkingClose)return;
    checkingClose=true;
    const current=window!;
    void (async()=>{
      const productionWindow=studio3dMode&&!current.webContents.isCrashed()
        ?await current.webContents.executeJavaScript('window.saveProductionWindow?.()'):undefined;
      if(productionWindow==='wait'){quitting=false;return;}
      const tasks=await production.dispatch({action:'workbench.activity',payload:{}}).catch(()=>[]) as Array<{kind?:string;status?:string}>;
      if(productionWindow==='saved'||productionWindow==='working'){
        const background=productionWindow==='working'||tasks.some(task=>['queued','running','pending','submitting'].includes(String(task.status)));
        if(background&&!quitting){current.hide();return;}
        closeApproved=true;current.close();return;
      }
      const active=tasks.filter(task=>['image','video'].includes(String(task.kind))&&['queued','running','pending','unknown','cancelled'].includes(String(task.status)));
      if(!active.length){closeApproved=true;current?.close();return;}
      const choice=dialog.showMessageBoxSync(current!,{
        type:'warning',
        title:'生成任务仍在运行',
        message:`还有 ${active.length} 个图片或视频任务未结束`,
        detail:'关闭应用会中断本地准备或等待连接。已提交到服务端的任务会保留记录，下次启动时可继续查询；结果不明的任务不要直接重新生成。',
        buttons:['继续生成','仍然关闭'],
        defaultId:0,
        cancelId:0,
        noLink:true,
      });
      if(choice===1){closeApproved=true;current?.close();}
    })().catch(error=>{quitting=false;console.error('保存窗口时出错',error);}).finally(()=>{checkingClose=false;});
  });
  window.on('closed',()=>window=null);
}
app.whenReady().then(async()=>{
  if(!primaryInstance)return;
  const studioUrl=process.env.STUDIO_DEV_URL;
  if(app.dock&&studio3dMode){
    const iconPath=studioUrl?.startsWith('file:')
      ? fileURLToPath(new URL('images/studio-icon.png',studioUrl))
      : path.join(__dirname,'../studio-3d/images/studio-icon.png');
    const icon=nativeImage.createFromPath(iconPath);
    if(!icon.isEmpty())app.dock.setIcon(icon);
  }
  const dataDir=startupProfile.dataDir;await mkdir(dataDir,{recursive:true});
  if(!app.isPackaged)console.log(`[studio] dataDir=${dataDir}`);
  const resourcesDir=app.isPackaged?path.join(process.resourcesPath,'studio'):path.resolve(__dirname,'../../resources');
  await installBundledProject(dataDir,resourcesDir);
  const provisioner=await createRuntimeProvisioner(resourcesDir,dataDir,{
    automatic:!startupProfile.testMode,
    onChange:()=>{if(window&&!window.isDestroyed())window.webContents.send('studio:event',{type:'runtime'} satisfies StudioEvent);},
  });
  stopStartupServices=()=>provisioner.stop();
  const runtime=provisioner.paths;
  const trainingReferences = {resolveTrainingReferences: async (projectId:string,assetIds:string[]) => {if(!production)throw new Error('影视工作台尚未准备好');return production.resolveTrainingReferences(projectId,assetIds);}};
  core=await createCore({...trainingReferences,dataDir,resourcesDir,runtime,secrets:createSecrets(dataDir),prepareSources:createSourcePreparer(runtime),dependencies:provisioner.statuses,nasAutoConnect:!startupProfile.testMode,trash:target=>shell.trashItem(target),videoCodexConnection:async()=>{if(!production)throw new Error('影视工作台尚未准备好');return production.getVideoCodexConnection();},generateTrainingImage:async input=>{if(!production)throw new CodedError(DESKTOP_BLOCKER_CODES.imageService,'影视工作台图片服务尚未准备好');return production.generateTrainingImage(input);},emit:(event:StudioEvent)=>{window?.webContents.send('studio:event',event);}});
  openfilm=createOpenFilmHost({dataDir,resourcesDir,ffmpeg:runtime.ffmpeg,ffprobe:runtime.ffprobe});
  movies=createMovieService({resourcesDir,dataDir,defaultSources:app.isPackaged?defaultMovieSources:[],searchUrl:()=>core.settings().movieSearchUrl,request:(url,init)=>session.fromPartition('persist:libretv').fetch(url,init),configuration:movieConfiguration,authenticate:async(url,password)=>{
    const movieSession=session.fromPartition('persist:libretv');
    movieSession.setPermissionRequestHandler((_web,_permission,callback)=>callback(false));
    const response=await movieSession.fetch(new URL('api/auth',url).href,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password}),
      redirect:'error',signal:AbortSignal.timeout(5000),
    });
    const result=await response.json() as {success?:boolean};
    if(!response.ok||!result.success)throw new Error('本地影片服务连接失败，请重试。');
  }});
  production=await createProductionService({dataDir,resourcesDir,core,movieSearchSettings:core.movieSearchSettings,ffmpeg:runtime.ffmpeg,ffprobe:runtime.ffprobe,dreamina:runtime.dreamina,dreaminaCanvas:runtime.dreaminaCanvas,openfilm,imageSecrets:createSecrets(dataDir,'image-api-key'),videoCodexSecrets:createSecrets(dataDir,'video-codex-api-key'),wechatSecrets:createSecrets(dataDir,'wechat-channel'),movies:{search:query=>movies.search(query),detail:(sourceId,id)=>movies.detail(sourceId,id)},emit:()=>{window?.webContents.send('studio:event',{type:'production'});}});
  protocol.handle('studio',async request=>{
    try {
      const url=new URL(request.url);const asset=assets.get(url.pathname.slice(1));
      if(url.hostname!=='asset'||!asset)return new Response('Not found',{status:404});
      const filename=await confined(asset.root,asset.filename);
      return localMediaResponse(filename,request.headers.get('range'));
    }catch{return new Response('Not available',{status:404});}
  });
  protocol.handle('gallery',async request=>{
    try {
      const url=new URL(request.url);const gallery=galleries.get(url.hostname);
      if(!gallery)return new Response('Not found',{status:404});
      const requested=decodeURIComponent(url.pathname.slice(1));
      const filename=await confined(gallery.root,requested);
      return localMediaResponse(filename,request.headers.get('range'));
    }catch{return new Response('Not available',{status:404});}
  });
  ipcMain.handle('studio:movie-pick',async(event,value)=>{
    if(!movieWindow||event.sender.id!==movieWindow.webContents.id||event.senderFrame!==movieWindow.webContents.mainFrame)throw new Error('无效的影片请求');
    const {url}=await resolveMovieReference(String(value||''));
    window?.webContents.send('studio:event',{type:'movie',url});
    window?.show();
    window?.focus();
  });
  ipcMain.handle('studio:call',async(event,action:Action,input:any)=>{
    if(!window||event.sender.id!==window.webContents.id||event.senderFrame!==window.webContents.mainFrame)throw new Error('无效的应用请求');
    if(!actions.has(action))throw new Error('不支持的操作');
    if(action==='dialog.files'||action==='dialog.referenceImages'||action==='library.assetImportFiles') {
      const kind=action==='dialog.referenceImages'||action==='library.assetImportFiles'?'images':input?.kind;
      const result=await dialog.showOpenDialog(window,{
        title:action==='library.assetImportFiles'?'上传图片到资料库':kind==='frame'?'导入 FRAME 项目':kind==='zip'?'导入技能包':kind==='scripts'?'导入剧本':kind==='images'?'选择参考图片':kind==='videos'?'选择已生成视频':'选择训练资料',
        properties:['openFile','multiSelections'],
        filters:kind==='frame'?[{name:'FRAME 项目迁移包',extensions:['zip','json']}]:kind==='zip'
          ?[{name:'技能包',extensions:['zip']}]
          :kind==='scripts'
            ?[{name:'剧本文档',extensions:['txt','md','markdown','pdf','docx']}]
            :kind==='images'
              ?[{name:'参考图片',extensions:['png','jpg','jpeg','webp']}]
              :kind==='videos'
                ?[{name:'视频文件',extensions:['mp4','mov','webm','m4v']}]
            :[{name:'训练资料',extensions:['txt','md','markdown','pdf','docx','json','png','jpg','jpeg','webp','gif','heic','mp4','mov','mkv','webm','avi','m4v']}]
      });
      if(result.canceled)return [];
      if(action==='dialog.referenceImages'){
        const files:{path:string;thumbnail:string}[]=[];
        for(const file of result.filePaths.slice(0,12)){
          const preview=await nativeImage.createThumbnailFromPath(file,{width:160,height:112}).catch(()=>undefined);
          files.push({path:file,thumbnail:preview&&!preview.isEmpty()?preview.toDataURL():''});
        }
        return files;
      }
      return result.filePaths;
    }
    if(action==='dialog.directory') {
      const result=await dialog.showOpenDialog(window,input?.purpose==='nas'
        ?{title:'选择 NAS 共享目录',buttonLabel:'选择此共享目录',defaultPath:await nasBrowsePath(core.settings().nasPath),properties:['openDirectory']}
        :{properties:['openDirectory','createDirectory']});
      return result.canceled?null:result.filePaths[0];
    }
    if(action==='skills.asset'||action==='jobs.asset')return assetUrl(action==='skills.asset'?'skills':'jobs',String(input?.id),String(input?.path));
    if(action==='skills.preview')return galleryUrl(String(input?.id),String(input?.path));
    if(action==='system.dependencies')return provisioner.statuses();
    if(action==='system.repairDependencies')return provisioner.refresh();
    if(action==='system.open')return openLocal(String(input?.path));
    if(action==='movies.open')return openMovieSearch();
    if(action==='movies.prepare')return movies.prepare(normalizeHttpUrl(core.settings().movieSearchUrl,'影片检索地址'));
    if(action==='movies.reference')return resolveMovieReference(String(input?.url||''));
    if(action==='settings.save') {
      return core.call(action,input);
    }
    if(action==='production.call') {
      if(input?.action==='movies.probe') {
        try {
          await movies.prepare(normalizeHttpUrl(input.payload?.url||core.settings().movieSearchUrl,'影片检索地址'));
        } catch(error) {return {ready:false,detail:error instanceof Error?error.message:String(error)};}
      }
      const result=await production.dispatch(input);
      if(input?.action==='training.images.asset') {
        const media=result as {filename:string;root:string};
        if(!allowedExtensions.has(path.extname(media.filename).toLowerCase()))throw new Error('训练图片类型不受支持');
        const token=randomUUID();assets.set(token,media);return `studio://asset/${token}`;
      }
      if(input?.action==='edits.open') registerOpenFilmUrl(result);
      return result;
    }
    if(action==='production.asset'||action==='production.mediaBytes') {
      const media=await production.resolveAsset(String(input?.projectId),String(input?.path));
      if(!allowedExtensions.has(path.extname(media.filename).toLowerCase()))throw new Error('不支持的媒体预览类型');
      if(action==='production.mediaBytes')return readFile(await confined(media.root,media.filename));
      const token=randomUUID();assets.set(token,media);return `studio://asset/${token}`;
    }
    if(action==='production.download') {
      const media=await production.resolveAsset(String(input?.projectId),String(input?.path));
      return saveAssetImage(window,media.filename,input?.name,media.root);
    }
    if(action==='library.assetPreview'||action==='library.assetDownload') {
      const filename=await production.dispatch({action:'storage.assetSource',payload:input?.locator}) as string;
      const root=path.dirname(filename);
      if(action==='library.assetDownload')return saveAssetImage(window,filename,input?.name,root);
      const token=randomUUID();assets.set(token,{filename,root});return `studio://asset/${token}`;
    }
    if(action==='skills.try') {
      const result=await core.call(action,input) as {root:string; images?:string[]; [key:string]:unknown};
      const imageUrls=await Promise.all((result.images || []).map(async relative => {
        const filename=await confined(result.root,relative);
        if(!allowedExtensions.has(path.extname(filename).toLowerCase()))throw new Error('试用图片类型不受支持');
        const token=randomUUID();assets.set(token,{filename,root:result.root});return `studio://asset/${token}`;
      }));
      return {...result,imageUrls};
    }
    if(action==='bootstrap')return {...await core.call(action,input) as Bootstrap,testMode:startupProfile.testMode};
    return core.call(action,input);
  });
  await createWindow();
  if(!startupProfile.testMode){
    void provisioner.start();
    const reconnectNas=()=>{void core.reconnectNas().catch(()=>{});};
    reconnectNas();
    const reconnectTimer=setInterval(reconnectNas,60_000);
    reconnectTimer.unref();
    powerMonitor.on('resume',reconnectNas);
    stopStartupServices=()=>{
      clearInterval(reconnectTimer);
      powerMonitor.off('resume',reconnectNas);
      provisioner.stop();
    };
  }
  app.on('activate',()=>{if(!window)void createWindow();else if(!hiddenTestWindow&&!window.isVisible()){window.show();window.focus();}});
}).catch(error=>{reportStartupError('源筑映画启动失败',error);app.quit();});
app.on('window-all-closed',()=>app.quit());
// A renderer can cancel window closing to keep unsaved edits. Shut services down
// only after that decision, otherwise a cancelled quit leaves an unusable window.
app.on('will-quit',()=>{processDiagnostics.record('clean-exit');stopStartupServices();movies?.close();production?.close();openfilm?.close();openFilmOrigins.clear();core?.close();});
