import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { ProductionConfig } from "../src/renderer/production/EditingPanel";
import type { ProductionSettings } from "../src/shared/production-types";
import type { Action } from "../src/renderer/production/shared";
import {createImageCredentials} from '../src/main/production/image-credentials';

function settings(patch: Partial<ProductionSettings["image"]> = {}): ProductionSettings {
  return {
    image: {
      provider: "grsai",
      baseUrl: "https://grsai.dakka.com.cn",
      model: "gpt-image-2.5-sunburst",
      hasKey: true,
      quality: "high",
      size: "2K",
      ...patch,
    },
    video: { cliPath: "", model: "dreamina", resolution: "720p", ratio: "16:9" },
    wechat: { enabled: false, baseUrl: "", connected: false },
    movieSearchUrl: "",
  };
}

test("生产服务配置按已保存的 provider 渲染图片服务分支", () => {
  const act = (async () => undefined) as unknown as Action;
  const html = renderToStaticMarkup(
    <ProductionConfig settings={settings()} act={act} busy="" onSaved={() => {}} dirty={() => {}} />,
  );
  assert.match(html, /图片服务/);
  assert.match(html, /Grsai/);
  // Grsai 分支才有的分辨率说明，说明 provider 确实参与了渲染分支。
  assert.match(html, /画幅跟随项目/);
  assert.match(html, /GPT Image 2\.6/);
  assert.match(html, /gpt-image-2\.6-sunburst/);
  assert.match(html, /gpt-image-2\.6-flare/);
  assert.match(html, /gpt-image-2\.6/);
  assert.doesNotMatch(html, /自定义尺寸按填写的像素生成/);
});

test('TeamoRouter 按系列列出模型且保留已保存的 2.6 选择',()=>{
  const html=renderToStaticMarkup(<ProductionConfig settings={settings({provider:'teamorouter',model:'gpt-image-2.6-flare',size:'project-2k'})} act={(async()=>undefined) as unknown as Action} busy="" onSaved={()=>{}} dirty={()=>{}} />);
  assert.match(html,/<optgroup label="GPT Image 2\.6">/);
  assert.match(html,/<optgroup label="GPT Image 2\.5">/);
  assert.match(html,/<option value="gpt-image-2\.6-flare" selected="">/);
  assert.match(html,/<option value="gpt-image-2\.5-sunburst-4k-upscale">[^<]*仅文生图/);
});

test("服务端保存按显式 provider 落盘，不受 baseUrl 域名影响", async () => {
  const { handleSettingsAction } = await import("../src/main/production/handlers/settings");
  const runtime = {
    settings: settings(),
    imageCredentials: createImageCredentials({get:async()=>"secret",set:async()=>{}},settings().image),
    video: { videoProbe: async () => ({}), videoLogin: async () => ({}), videoLoginCheck: async () => ({}) },
    wechat: { login: async () => ({}), checkLogin: async () => ({}), cancelLogin: async () => {}, status: async () => ({}) },
    diagnostics: () => [],
    persistSettings: () => {},
    setMovieSearchUrl: async () => {},
  } as never;
  // 用户选了 Grsai，却把地址改成内部域名：provider 必须仍然是 grsai。
  const saved = await handleSettingsAction(
    "settings.save",
    { image: { provider: "grsai", baseUrl: "https://internal.example/v1", model: "gpt-image-2.5-sunburst", size: "2K", quality: "high", apiKey: "k" } },
    runtime,
  );
  assert.equal((saved as ProductionSettings).image.provider, "grsai");
  // 用户选了 OpenAI 兼容接口，却填了 grsai 域名：provider 必须仍然是 openai。
  const savedOpenai = await handleSettingsAction(
    "settings.save",
    { image: { provider: "openai", baseUrl: "https://grsaiapi.com/v1", model: "m", size: "auto", quality: "auto", apiKey: "k" } },
    runtime,
  );
  assert.equal((savedOpenai as ProductionSettings).image.provider, "openai");
});

test('即梦图片保存模型和分辨率且不需要 API 密钥', async () => {
  const {handleSettingsAction}=await import('../src/main/production/handlers/settings');
  let secret='existing-key';
  const runtime={
    settings:settings(),imageCredentials:createImageCredentials({get:async()=>secret,set:async(value:string)=>{secret=value}},settings().image),
    image:{imageProbe:async()=>({ready:true,detail:'fixture'})},video:{videoProbe:async()=>({}),videoLogin:async()=>({}),videoLoginCheck:async()=>({})},
    wechat:{login:async()=>({}),checkLogin:async()=>({}),cancelLogin:async()=>{},status:async()=>({})},diagnostics:()=>[],
    persistSettings:()=>{},setMovieSearchUrl:async()=>{},
  } as never;
  const saved=await handleSettingsAction('settings.save',{image:{provider:'dreamina',baseUrl:'',model:'5.0Pro',size:'1.5k',quality:'auto'}},runtime) as ProductionSettings;
  assert.equal(saved.image.provider,'dreamina');assert.equal(saved.image.model,'5.0Pro');assert.equal(saved.image.size,'1.5k');
  assert.equal(saved.image.hasKey,false);
  assert.equal(await createImageCredentials({get:async()=>secret,set:async()=>{}}).get(settings().image),'existing-key');
  assert.deepEqual(await handleSettingsAction('image.probe',{},runtime),{ready:true,detail:'fixture'});
});

test('即梦图片显示独立模型与可用分辨率，无需 API 地址和密钥', () => {
  const html=renderToStaticMarkup(<ProductionConfig settings={settings({provider:'dreamina',model:'5.0Pro',size:'1.5k',hasKey:false,baseUrl:''})} act={(async()=>undefined) as unknown as Action} busy="" onSaved={()=>{}} dirty={()=>{}} />);
  assert.match(html,/<option value="dreamina" selected="">即梦 CLI/);
  assert.match(html,/<option value="5\.0Pro" selected="">即梦 5\.0Pro/);
  assert.match(html,/<option value="1\.5k" selected="">1\.5K/);
  assert.match(html,/即梦 CLI 路径/);
  assert.doesNotMatch(html,/图片 API 地址|API 密钥/);
});

test('Seedream 5.5 显示画布 CLI 路径和单张积分上限',()=>{
  const html=renderToStaticMarkup(<ProductionConfig settings={settings({provider:'dreamina',model:'5.5',size:'1.5k',hasKey:false,baseUrl:'',dreaminaCanvasCliPath:'/tmp/dreamina-canvas',dreaminaCreditCeiling:120})} act={(async()=>undefined) as unknown as Action} busy="" onSaved={()=>{}} dirty={()=>{}} />);
  assert.match(html,/<option value="5\.5" selected="">即梦 5\.5/);
  assert.match(html,/即梦画布 CLI 路径/);
  assert.match(html,/单张最多消耗积分/);
  assert.match(html,/value="120"/);
  assert.match(html,/登录即梦画布/);
  assert.match(html,/检查即梦图片可用性/);
});

test('即梦画布登录和授权检查使用独立命令',async()=>{
  const {handleSettingsAction}=await import('../src/main/production/handlers/settings');
  const calls:unknown[]=[];
  const runtime={
    settings:settings(),
    imageSecrets:{get:async()=>undefined,set:async()=>{}},
    image:{
      imageProbe:async()=>({ready:true,detail:'fixture'}),
      imageLogin:async()=>{calls.push('login');return {detail:'授权地址',url:'https://dreamina.example/device',deviceCode:'device-1',userCode:'CODE-1'};},
      imageLoginWait:async(deviceCode:string)=>{calls.push(deviceCode);return {connected:true,detail:'授权成功'};},
    },
    video:{videoProbe:async()=>({}),videoLogin:async()=>({}),videoLoginCheck:async()=>({})},
    wechat:{login:async()=>({}),checkLogin:async()=>({}),cancelLogin:async()=>{},status:async()=>({})},
    diagnostics:()=>[],persistSettings:()=>{},setMovieSearchUrl:async()=>{},
  } as never;
  assert.deepEqual(await handleSettingsAction('image.login',{},runtime),{detail:'授权地址',url:'https://dreamina.example/device',deviceCode:'device-1',userCode:'CODE-1'});
  assert.deepEqual(await handleSettingsAction('image.loginWait',{deviceCode:'device-1'},runtime),{connected:true,detail:'授权成功'});
  assert.deepEqual(calls,['login','device-1']);
});

test('Seedream 5.5 保存画布路径和积分上限',async()=>{
  const {handleSettingsAction}=await import('../src/main/production/handlers/settings');
  const runtime={settings:settings(),imageCredentials:createImageCredentials({get:async()=>undefined,set:async()=>{}}),image:{imageProbe:async()=>({ready:true,detail:'fixture'})},video:{videoProbe:async()=>({}),videoLogin:async()=>({}),videoLoginCheck:async()=>({})},wechat:{login:async()=>({}),checkLogin:async()=>({}),cancelLogin:async()=>{},status:async()=>({})},diagnostics:()=>[],persistSettings:()=>{},setMovieSearchUrl:async()=>{}} as never;
  const saved=await handleSettingsAction('settings.save',{image:{provider:'dreamina',baseUrl:'',model:'5.5',size:'1.5k',quality:'auto',dreaminaCanvasCliPath:'/opt/dreamina-canvas',dreaminaCreditCeiling:120}},runtime) as ProductionSettings;
  assert.equal(saved.image.model,'5.5');assert.equal(saved.image.dreaminaCanvasCliPath,'/opt/dreamina-canvas');assert.equal(saved.image.dreaminaCreditCeiling,120);
});
