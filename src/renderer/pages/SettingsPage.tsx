import {usePageSave} from '../app/page-save';
import {call, createProductionAction} from '../app/production-client';
import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { Check, CheckCircle2, CircleAlert, FolderOpen, HardDrive, LoaderCircle, RefreshCw, ShieldCheck, Settings2, Cpu, Image, Film, FolderCog, Activity, Eye, EyeOff, Info, PlugZap } from "lucide-react";
import type { DependencyStatus, NasConnectionStatus, ProviderTestResult } from "../../shared/types";
import type { ProductionSettings } from "../../shared/production-types";
import {imageServiceConfigured} from '../../shared/image-settings';
import type {BackgroundDiagnostic} from '../../shared/background-diagnostics';
import { ProductionConfig } from "../production/EditingPanel";
import { Field, Spinner, configured, useUnsavedChanges, type Notification, type SharedProps } from "../app/shared";
import {captureCompletion} from "../app/completion-feedback";
import { NasDirectoryPicker } from "../app/NasDirectoryPicker";
import {frameRequestLimits,FRAME_REQUEST_LIMIT_BOUNDS} from '../../shared/frame-request-limits';

const settingSections = [
  {id:"model",label:"文字模型",icon:Cpu}, {id:"services",label:"生成服务",icon:Image},
  {id:"storage",label:"存储与署名",icon:FolderCog}, {id:"movies",label:"影片检索",icon:Film},
  {id:"runtime",label:"运行环境",icon:Activity},
] as const;
type SettingsSection = typeof settingSections[number]["id"];
const diagnosticLabels:Record<string,string>={'assistant.tick':'制作助手后台推进','tasks.query':'生成任务状态查询','tasks.poll':'生成任务后台轮询','task-notification.delivery':'微信任务通知发送','task-notification.poll':'微信任务通知检查'};
const nasStatusLabels:Record<NasConnectionStatus['state'],string>={
  idle:'待搜寻 NAS', searching:'正在搜寻 NAS', connected:'NAS 已连接', multiple:'请选择团队库', offline:'NAS 未连接',
};

export function SettingsView({ data, run, busy, notify, target }: SharedProps & { notify: (notification: Notification) => void; target?:{section:SettingsSection;at:number} }) {
  const [section,setSection] = useState<SettingsSection>("model");
  useEffect(()=>{if(target)setSection(target.section);},[target]);
  const [showKey,setShowKey] = useState(false);
  const viewId=useId();
  const [author, setAuthor] = useState(data.settings.author);
  const [workspacePath, setWorkspacePath] = useState(data.settings.workspacePath);
  const [nasDraft, setNasDraft] = useState<string>();
  const nasPath = nasDraft ?? data.settings.nasPath;
  const nasDirty = nasPath !== data.settings.nasPath;
  useEffect(()=>{if(nasDraft===data.settings.nasPath)setNasDraft(undefined);},[nasDraft,data.settings.nasPath]);
  const [movieSearchUrl, setMovieSearchUrl] = useState(data.settings.movieSearchUrl);
  const [baseUrl, setBaseUrl] = useState(data.settings.provider.baseUrl);
  const [model, setModel] = useState(data.settings.provider.model);
  const previousProvider = useRef(data.settings.provider);
  useEffect(() => {
    const previous = previousProvider.current;
    const saved = data.settings.provider;
    setBaseUrl(draft => draft === previous.baseUrl ? saved.baseUrl : draft);
    setModel(draft => draft === previous.model ? saved.model : draft);
    previousProvider.current = saved;
  }, [data.settings.provider.baseUrl, data.settings.provider.model]);
  const savedRequestLimits=frameRequestLimits(data.settings.provider.frameRequestLimits);
  const [timeoutMinutes,setTimeoutMinutes]=useState(String(savedRequestLimits.timeoutMinutes));
  const [maxImages,setMaxImages]=useState(String(savedRequestLimits.maxImages));
  const [maxImageMiB,setMaxImageMiB]=useState(String(savedRequestLimits.maxImageMiB));
  const requestLimitsDirty=timeoutMinutes!==String(savedRequestLimits.timeoutMinutes)||maxImages!==String(savedRequestLimits.maxImages)||maxImageMiB!==String(savedRequestLimits.maxImageMiB);
  const [apiKey, setApiKey] = useState("");
  const [results, setResults] = useState<ProviderTestResult[]>([]);
  const [productionSettings, setProductionSettings] = useState<ProductionSettings | null>(null);
  const [productionError,setProductionError] = useState("");
  const [productionBusy, setProductionBusy] = useState("");
  const [productionDirty, setProductionDirty] = useState(false);
  const [nasResult, setNasResult] = useState<{ passed: boolean; detail: string } | null>(null);
  const [nasConnection,setNasConnection]=useState<NasConnectionStatus>();
  const [nasSearchPending,setNasSearchPending]=useState(false);
  const [deps, setDeps] = useState<DependencyStatus[]>(data.dependencies);
  const [runtimeChecking,setRuntimeChecking]=useState(false);
  const [runtimeError,setRuntimeError]=useState('');
  const [diagnostics,setDiagnostics]=useState<BackgroundDiagnostic[]|null>(null);
  const [diagnosticError,setDiagnosticError]=useState('');
  const [diagnosticLoading,setDiagnosticLoading]=useState(false);
  const [diagnosticRefresh,setDiagnosticRefresh]=useState(0);
  const baseDirty = author !== data.settings.author || workspacePath !== data.settings.workspacePath || nasDirty || movieSearchUrl !== data.settings.movieSearchUrl || baseUrl !== data.settings.provider.baseUrl || model !== data.settings.provider.model || !!apiKey || requestLimitsDirty;
  const dirty = baseDirty || productionDirty;
  useUnsavedChanges("设置", dirty);

  useEffect(() => {
    let live = true;
    void call('settings.get').then((settings) => {
      if (live) setProductionSettings(settings);
    }).catch((error) => { if (live) setProductionError(String(error)); });
    return () => { live = false; };
  }, []);
  useEffect(()=>{
    if(section!=='runtime')return;
    let live=true;
    setDiagnosticLoading(true);setDiagnosticError('');
    void call('diagnostics.recent').then(rows=>{
      if(live)setDiagnostics(rows);
    }).catch(error=>{if(live)setDiagnosticError(String(error));}).finally(()=>{if(live)setDiagnosticLoading(false);});
    return()=>{live=false;};
  },[section,diagnosticRefresh]);
  useEffect(() => { setResults([]); }, [baseUrl, model, apiKey,timeoutMinutes,maxImages,maxImageMiB]);
  useEffect(()=>{
    const method=section==='storage'?'library.connection':section==='runtime'?'system.dependencies':undefined;
    if(!method)return;
    let current=0;
    const read=async()=>{
      const request=++current;
      try{
        if(method==='library.connection'){
          const status=await window.studio.call(method);
          if(request===current&&status)setNasConnection(status);
        }else{
          const statuses=await window.studio.call(method);
          if(request===current&&statuses){setDeps(statuses);setRuntimeError('');}
        }
      }catch{
        if(request===current&&method==='system.dependencies')setRuntimeError('暂时无法读取工具状态。');
      }
    };
    void read();
    const unsubscribe=window.studio.onEvent(event=>{
      if(event.type===(method==='library.connection'?'library':'runtime'))void read();
    });
    return()=>{current++;unsubscribe();};
  },[section]);

  const selectDir = async (setter: (value: string) => void) => {
    const directory = await run("选择目录", () => window.studio.call("dialog.directory"));
    if (directory) setter(directory);
  };
  const form=useRef<HTMLFormElement>(null);
  const save = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if(!form.current)return false;
    const invalid=Array.from(form.current.querySelectorAll<HTMLInputElement>(".settings-base-panel input")).find(input=>!input.validity.valid);
    if(invalid){setSection(invalid.closest<HTMLElement>('[data-settings-panel]')!.dataset.settingsPanel as SettingsSection);invalid.closest('details')?.setAttribute('open','');requestAnimationFrame(()=>invalid.focus());notify({kind:"error",message:invalid.validationMessage});return false;}
    const result = await run("保存设置", () => window.studio.call("settings.save", {
      author, workspacePath, ...(nasDirty ? {nasPath} : {}), movieSearchUrl, provider: { baseUrl, model, frameRequestLimits:{timeoutMinutes:Number(timeoutMinutes),maxImages:Number(maxImages),maxImageMiB:Number(maxImageMiB)}, ...(apiKey ? { apiKey } : {}) },
    }));
    if (!result) return false;
    setApiKey(""); setAuthor(result.author); setWorkspacePath(result.workspacePath); setNasDraft(undefined);
    setMovieSearchUrl(result.movieSearchUrl); setBaseUrl(result.provider.baseUrl); setModel(result.provider.model); setResults([]);
    const savedLimits=frameRequestLimits(result.provider.frameRequestLimits);
    setTimeoutMinutes(String(savedLimits.timeoutMinutes));setMaxImages(String(savedLimits.maxImages));setMaxImageMiB(String(savedLimits.maxImageMiB));
    if(event)notify({ kind: "success", message: "基础设置已保存。" });
    return true;
  };
  usePageSave(baseDirty,()=>save());
  const testProvider = async (kind: ProviderTestResult["kind"]) => {
    const result = await run(`测试模型-${kind}`, () => window.studio.call("provider.test", { kind }));
    if (result) setResults((previous) => [...previous.filter((item) => item.kind !== kind), result]);
  };
  const testNas = async () => {
    const result = await run("测试团队库读写", () => window.studio.call("library.test", { path: nasPath }));
    if (!result) return;
    setNasResult(result);
    if (result.passed) {
      setNasDraft(undefined);
      notify({ kind: "success", message: "NAS 已关联，目录读写正常。" });
    }
  };
  const discoverNas=async()=>{
    setNasSearchPending(true);
    setNasResult(null);
    try{
      const status=await window.studio.call('library.reconnect');
      if(status)setNasConnection(status);
    }catch{
      setNasConnection({state:'offline',detail:'暂时无法自动搜寻，可浏览或输入共享目录。'});
    }finally{
      setNasSearchPending(false);
    }
  };
  const repairRuntime=async()=>{
    setRuntimeChecking(true);
    setRuntimeError('');
    try{
      const statuses=await window.studio.call('system.repairDependencies');
      if(statuses)setDeps(statuses);
    }catch{
      setRuntimeError('检查未完成，请重新检查。');
    }finally{
      setRuntimeChecking(false);
    }
  };
  const providerLabels = { text: "文字", generation: "生成连接", tools: "工具调用", vision: "图片识别" };
  /**
   * 生成服务操作没有并发守卫：连续点击会重复 invoke（可能重复付费生成），
   * 而且两个并发请求的 finally 会提前清空 busy 态。
   * 用 in-flight 引用做互斥，并在真正结束的那一次才释放 busy。
   */
  const productionInFlight = useRef(false);
  const productionAct = createProductionAction(async (action, _payload, invoke) => {
    if (productionInFlight.current) return undefined;
    productionInFlight.current = true;
    setProductionBusy(action);
    const done=action==="settings.save"?captureCompletion():()=>{};
    try { const result=await invoke(); if(result!==undefined&&action==="settings.save")done();return result; }
    catch (error) { notify({ kind: "error", message: String(error) }); return undefined; }
    finally { productionInFlight.current = false; setProductionBusy(""); }
  });
  const reloadProductionSettings = async (saved = false) => {
    const settings = await call('settings.get');
    setProductionSettings(settings); setProductionDirty(false); setProductionError("");
    if (saved) notify({ kind: "success", message: "生成服务设置已保存。" });
  };
  const handleProductionDirty = useCallback((_key: string, value: boolean) => setProductionDirty(value), []);

  const currentSection=settingSections.find(item=>item.id===section)!;
  const providerReady=configured(data);
  const nasSearching=nasSearchPending||nasConnection?.state==='searching';
  const nasState=nasSearching?'searching':nasConnection?.state;
  const nasStatusLabel=nasState&&nasStatusLabels[nasState];
  const runtimeInstalling=deps.some(dependency=>dependency.state==='installing');
  const pendingBySection={model:baseUrl!==data.settings.provider.baseUrl||model!==data.settings.provider.model||!!apiKey||requestLimitsDirty,services:productionDirty,storage:author!==data.settings.author||workspacePath!==data.settings.workspacePath||nasDirty,movies:movieSearchUrl!==data.settings.movieSearchUrl,runtime:false};
  const statusBySection={model:providerReady?"已配置":"待配置",services:imageServiceConfigured(productionSettings?.image)?"已配置图片服务":"图片 · 视频 · 微信",storage:nasStatusLabel||(data.settings.nasId?"已关联团队库":"本机工作区"),movies:movieSearchUrl?"自定义服务":"本机服务",runtime:deps.length?`${deps.filter(item=>item.ready).length} / ${deps.length} 就绪`:"待检查"};
  const panelProps=(id:SettingsSection)=>({id:`${viewId}-${id}`,role:"tabpanel",'aria-labelledby':`${viewId}-${id}-tab`,hidden:section!==id,'data-settings-panel':id});
  return <section className="settings-page settings-desk">
    <header className="settings-heading"><span><Settings2 size={23}/></span><h1>设置</h1>{dirty&&<small className="settings-dirty"><i/>未保存</small>}</header>
    <form ref={form} className="settings-layout" noValidate onSubmit={save}>
      <nav className="settings-index" role="tablist" aria-label="设置分类" aria-orientation="vertical">
        <div className="settings-index-bar" aria-hidden="true"><span className="script-window-dots"><i/><i/><i/></span><span/></div>
        {settingSections.map((item,index)=><button type="button" role="tab" aria-label={item.label} id={`${viewId}-${item.id}-tab`} aria-controls={`${viewId}-${item.id}`} aria-selected={section===item.id} tabIndex={section===item.id?0:-1} key={item.id} onClick={()=>setSection(item.id)} onKeyDown={event=>{const next=event.key==='ArrowDown'?(index+1)%settingSections.length:event.key==='ArrowUp'?(index+settingSections.length-1)%settingSections.length:event.key==='Home'?0:event.key==='End'?settingSections.length-1:-1;if(next<0)return;event.preventDefault();setSection(settingSections[next].id);document.getElementById(`${viewId}-${settingSections[next].id}-tab`)?.focus();}}>
          <span className="settings-index-icon"><item.icon size={18}/></span><span><strong>{item.label}</strong><small>{statusBySection[item.id]}</small></span>{pendingBySection[item.id]&&<i className="settings-change-dot" aria-label="有未保存修改"/>}
        </button>)}
      </nav>
      <div className="settings-workspace">
        <header className="settings-window-bar"><span className="script-window-dots" aria-hidden="true"><i/><i/><i/></span><h2>{currentSection.label}</h2>{pendingBySection[section]?<span className="settings-status">未保存</span>:<span className="settings-status">{statusBySection[section]}</span>}</header>
        <div className="settings-content">
          <section {...panelProps("model")} className="settings-panel settings-base-panel">
            <div className="settings-model-lead"><span className="settings-chip-art" aria-hidden="true"><Cpu size={32}/><i/></span><div><h3>连接文字模型</h3><p>{providerReady?data.settings.provider.model:"填写接口与密钥"}</p></div></div>
            <section className="settings-connection-module"><h3>模型接口</h3>
            <Field label="接口地址"><input type="url" placeholder="https://your-provider.example/v1" value={baseUrl} onChange={event=>setBaseUrl(event.target.value)}/></Field>
            <div className="field-grid">
              <Field label="模型名称"><input placeholder="模型 ID" value={model} onChange={event=>setModel(event.target.value)}/></Field>
              <Field label="API Key"><span className="settings-key-field"><input type={showKey?"text":"password"} autoComplete="new-password" placeholder={data.settings.provider.hasKey?"留空保留现有密钥":"填写 API Key"} value={apiKey} onChange={event=>setApiKey(event.target.value)}/><button type="button" aria-label={showKey?"隐藏密钥":"显示密钥"} aria-pressed={showKey} onClick={()=>setShowKey(value=>!value)}>{showKey?<EyeOff size={17}/>:<Eye size={17}/>}</button></span></Field>
            </div>
            <p className="storage-note"><ShieldCheck size={14}/>{data.settings.keyStorage==="encrypted"?"系统加密保存":data.settings.keyStorage==="session"?"仅本次会话有效":"密钥仅保存在本机"}</p>
            </section>
            <details className="settings-request-limits"><summary>创作请求容量</summary>
              <p>按当前文字服务的实际能力设置。素材库完整保留；单次超限会提示调整，不会自动删图、缩图或拆分创作请求。新设置用于后续请求。</p>
              <Field label="创作等待时间（分钟）"><input type="number" required min={FRAME_REQUEST_LIMIT_BOUNDS.timeoutMinutes.min} max={FRAME_REQUEST_LIMIT_BOUNDS.timeoutMinutes.max} step="1" value={timeoutMinutes} onChange={event=>setTimeoutMinutes(event.target.value)}/></Field>
              <div className="field-grid"><Field label="单次参考图片上限（张）"><input type="number" required min={FRAME_REQUEST_LIMIT_BOUNDS.maxImages.min} max={FRAME_REQUEST_LIMIT_BOUNDS.maxImages.max} step="1" value={maxImages} onChange={event=>setMaxImages(event.target.value)}/></Field>
              <Field label="单次参考图片总量（MiB）"><input type="number" required min={FRAME_REQUEST_LIMIT_BOUNDS.maxImageMiB.min} max={FRAME_REQUEST_LIMIT_BOUNDS.maxImageMiB.max} step="1" value={maxImageMiB} onChange={event=>setMaxImageMiB(event.target.value)}/></Field></div>
            </details>
            <section className="capability-tests"><header><h3><PlugZap size={16}/>连接测试</h3><details className="settings-test-help"><summary aria-label="连接测试说明"><Info size={16}/></summary><p>使用已保存的配置，可能产生费用。生成连接测试最长等待 90 秒，不提交图片或视频。</p></details></header>
              <div className="settings-test-buttons">{(["text","generation","tools","vision"] as const).map(kind=>{const result=results.find(item=>item.kind===kind);return <button key={kind} type="button" className="button" data-result={result?.passed?"passed":result?"failed":undefined} disabled={!!busy||!providerReady||baseDirty} onClick={()=>testProvider(kind)} aria-label={`测试${providerLabels[kind]}`}>{busy===`测试模型-${kind}`?<LoaderCircle size={15} className="spin"/>:result?result.passed?<CheckCircle2 size={15}/>:<CircleAlert size={15}/>:<span className="settings-test-dot"/>}{providerLabels[kind]}</button>;})}</div>
              {baseDirty&&<small className="settings-test-hint">保存后可测试</small>}
              {results.map(result=><div key={result.kind} role="status" className={`test-result ${result.passed?"passed":"failed"}`}>{result.passed?<CheckCircle2 size={16}/>:<CircleAlert size={16}/>}<div><strong>{providerLabels[result.kind]} · {result.passed?"通过":"未通过"}</strong><p>{result.detail}</p></div></div>)}
            </section>
          </section>
          <section {...panelProps("services")} className="settings-panel settings-services-panel">
            {productionSettings?<ProductionConfig settings={productionSettings} act={productionAct} busy={productionBusy} onSaved={()=>void reloadProductionSettings(true).catch(error=>notify({kind:"error",message:String(error)}))} dirty={handleProductionDirty}/>:<div className="settings-loading">{productionError?<><CircleAlert size={25}/><span>服务配置读取失败</span><button type="button" className="button" onClick={()=>{setProductionError("");void reloadProductionSettings().catch(error=>setProductionError(String(error)));}}>重新读取</button></>:<Spinner label="读取服务配置"/>}</div>}
          </section>
          <section {...panelProps("storage")} className="settings-panel settings-base-panel">
            <Field label="作者署名"><input placeholder="名字或团队称呼" value={author} onChange={event=>setAuthor(event.target.value)}/></Field>
            <Field label="本机工作区"><div className="path-field"><input value={workspacePath} onChange={event=>setWorkspacePath(event.target.value)}/><button type="button" className="button" disabled={!!busy} onClick={()=>selectDir(setWorkspacePath)}><FolderOpen size={16}/>选择</button></div></Field>
            <div className="settings-nas-block"><h3><HardDrive size={17}/>团队存储</h3>
              {nasStatusLabel&&<div className="settings-nas-status" role="status">
                {nasSearching?<LoaderCircle className="spin" size={16} aria-hidden="true"/>:nasState==='connected'?<CheckCircle2 size={16} aria-hidden="true"/>:<HardDrive size={16} aria-hidden="true"/>}
                <div><strong>{nasStatusLabel}</strong>
                  {nasConnection&&nasConnection.state===nasState&&nasConnection.detail!==nasStatusLabel&&<p>{nasConnection.detail}</p>}
                </div>
              </div>}
              {!nasSearching&&nasConnection?.state!=='connected'&&!!nasConnection?.servers?.length&&<details className="settings-nas-servers"><summary>发现的服务器</summary><ul>{nasConnection.servers.map(server=><li key={server}>{server}</li>)}</ul></details>}
              <Field label="NAS 共享目录"><NasDirectoryPicker value={nasPath} onChange={directory=>{setNasDraft(directory===data.settings.nasPath?undefined:directory);setNasResult(null);}} busy={!!busy} run={run} discover={discoverNas} discovering={nasSearching}/></Field>
              <div className="nas-actions"><button type="button" className="button" disabled={!!busy||!nasPath} onClick={testNas}>{busy==="测试团队库读写"?<Spinner label="正在测试"/>:<><HardDrive size={15}/>{data.settings.nasId&&nasPath===data.settings.nasPath?"测试连接":"连接 NAS"}</>}</button></div>
              {nasResult&&<div role="status" className={`test-result ${nasResult.passed?"passed":"failed"}`}>{nasResult.passed?<CheckCircle2 size={16}/>:<CircleAlert size={16}/>}<p>{nasResult.detail}</p></div>}
            </div>
          </section>
          <section {...panelProps("movies")} className="settings-panel settings-base-panel">
            <div className="settings-model-lead"><span className="settings-chip-art movie" aria-hidden="true"><Film size={32}/></span><div><h3>影片检索服务</h3><p>留空使用本机服务</p></div></div>
            <Field label="LibreTV 地址"><input type="url" placeholder="http://127.0.0.1:8787" value={movieSearchUrl} onChange={event=>setMovieSearchUrl(event.target.value)}/></Field>
            <button type="button" className="button" disabled={!!busy||baseDirty} onClick={()=>run("打开影片检索",()=>window.studio.call("movies.open"))}><Film size={16}/>测试连接</button>
          </section>
          <section {...panelProps("runtime")} className="settings-panel settings-runtime-panel">
            <div className="settings-runtime-heading"><h3>工具状态</h3><button type="button" className="button" title="检查并安装缺失工具" disabled={!!busy||runtimeChecking||runtimeInstalling} onClick={()=>void repairRuntime()}><RefreshCw size={15} className={runtimeChecking?'spin':undefined}/>重新检查</button></div>
            {runtimeInstalling&&<p className="settings-runtime-feedback" role="status"><LoaderCircle className="spin" size={15} aria-hidden="true"/>正在后台安装工具</p>}
            {runtimeError&&<p className="settings-runtime-feedback" role="alert"><CircleAlert size={15} aria-hidden="true"/>{runtimeError}</p>}
            <div className="dependency-list">{deps.map(dependency=><details key={dependency.name}><summary><span className={`dependency-dot ${dependency.ready?"ready":""}`}/><strong>{dependency.name}</strong><span>{dependency.ready?<><Check size={14}/>就绪</>:dependency.state==='installing'?<><LoaderCircle className="spin" size={14}/>安装中</>:<><CircleAlert size={14}/>{dependency.state==='failed'?'安装失败':'未就绪'}</>}</span></summary><p>{dependency.detail}</p>{dependency.path&&<code>{dependency.path}</code>}</details>)}</div>
            {!deps.length&&!runtimeError&&<div className="settings-no-tools"><Activity size={32}/><span>尚未读取工具状态</span></div>}
            <div className="settings-runtime-heading"><h3>最近后台异常</h3><button type="button" className="button" disabled={diagnosticLoading} onClick={()=>setDiagnosticRefresh(value=>value+1)}><RefreshCw size={15} className={diagnosticLoading?'spin':''}/>刷新记录</button></div>
            <p className="storage-note">记录异常出现次数与最近发生时间，供排查后台中断；历史记录不表示问题仍未恢复。</p>
            {diagnosticError&&<p role="alert">后台异常记录读取失败：{diagnosticError}</p>}
            {diagnosticLoading&&!diagnostics&&<Spinner label="读取后台异常记录"/>}
            {diagnostics?.length===0&&<p role="status">暂无后台异常记录</p>}
            <div className="dependency-list">{diagnostics?.map(row=><details key={row.source}><summary><span className="dependency-dot"/><strong>{diagnosticLabels[row.source]||'后台操作'}</strong><span>累计 {row.count} 次</span></summary><p>最近发生：{new Date(row.lastSeenAt).toLocaleString()}；首次发生：{new Date(row.firstSeenAt).toLocaleString()}</p><code>{row.category}{row.code?` · ${row.code}`:''}</code></details>)}</div>
          </section>
        </div>
        {(section!=="services"&&section!=="runtime"||baseDirty)&&<footer className="settings-save"><span>{baseDirty?<><i/>未保存</>:section==="model"&&!providerReady?<>待配置</>:<><Check size={14}/>已保存</>}</span><button type="submit" className="button primary" disabled={!!busy||!baseDirty}>{busy==="保存设置"?<Spinner label="正在保存"/>:<><Check size={16}/>保存设置</>}</button></footer>}
      </div>
    </form>
  </section>;
}
