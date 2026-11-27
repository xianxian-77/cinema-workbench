import { normalizeEndpoint, normalizeHttpUrl } from "../../core/model";
import { record, text } from "../validation";
import { UNHANDLED } from "../contracts";
import type {ProductionAdapters,ProductionSettings,WechatBridge} from '../../../shared/production-types';
import type {ProductionOptions} from '../contracts';
import type {Store} from '../../core/store';
import { dreaminaImageParameters, grsaiParameters, teamoParameters, imageCredentialScope, imageProvider, imageProviderDefaults } from "../../../shared/image-settings";
import {createImageCredentials,type ImageCredentials} from '../image-credentials';
import { ensure } from "../../core/files";
import {recentBackgroundDiagnostics} from '../../core/background-diagnostics';
import { createVideoCodexConnection } from '../video-codex-connection';

export interface SettingsRuntime {
  videoCodex: ReturnType<typeof createVideoCodexConnection>;
  settings: ProductionSettings;
  imageCredentials: ImageCredentials;
  image: Pick<ProductionAdapters,'imageProbe'|'imageLogin'|'imageLoginWait'>;
  video: Pick<ProductionAdapters,'videoProbe'|'videoLogin'|'videoLoginCheck'>;
  wechat: Pick<WechatBridge,'login'|'checkLogin'|'cancelLogin'|'status'>;
  diagnostics(): ReturnType<typeof recentBackgroundDiagnostics>;
  persistSettings(): void;
  setMovieSearchUrl(value: string): Promise<void>;
}

export function createSettingsRuntime(host: {
  settings: ProductionSettings;
  options: Pick<ProductionOptions,'imageSecrets'|'videoCodexSecrets'>;
  imageCredentials?: ImageCredentials;
  adapters: SettingsRuntime['video'];
  imageAdapters?: Pick<ProductionAdapters,'imageProbe'|'imageLogin'|'imageLoginWait'>;
  getWechat(): SettingsRuntime['wechat'];
  store: Pick<Store,'query'>;
  persistSettings(): void;
  setMovieSearchUrl(value: string): Promise<void>;
}): SettingsRuntime {
  let credentials=host.imageCredentials;
  const imageCredentials=()=>credentials??=createImageCredentials(host.options.imageSecrets,host.settings.image);
  return {
    settings: host.settings,
    get imageCredentials(){return imageCredentials();},
    videoCodex: createVideoCodexConnection(host.settings, host.options.videoCodexSecrets, endpoint=>imageCredentials().get(endpoint)),
    image: host.imageAdapters ? {
      ...(host.imageAdapters.imageProbe ? {imageProbe:host.imageAdapters.imageProbe} : {}),
      ...(host.imageAdapters.imageLogin ? {imageLogin:host.imageAdapters.imageLogin} : {}),
      ...(host.imageAdapters.imageLoginWait ? {imageLoginWait:host.imageAdapters.imageLoginWait} : {}),
    } : {},
    video: {
      videoProbe: () => host.adapters.videoProbe(),
      videoLogin: () => host.adapters.videoLogin(),
      videoLoginCheck: code => host.adapters.videoLoginCheck(code),
    },
    wechat: {
      login: () => host.getWechat().login(),
      checkLogin: code => host.getWechat().checkLogin(code),
      cancelLogin: code => host.getWechat().cancelLogin?.(code),
      status: () => host.getWechat().status(),
    },
    diagnostics: () => recentBackgroundDiagnostics({query: host.store.query.bind(host.store)}),
    persistSettings: () => host.persistSettings(),
    setMovieSearchUrl: value => host.setMovieSearchUrl(value),
  };
}

async function saveProductionSettings(input: Record<string, unknown>, runtime: SettingsRuntime) {
  const {settings,persistSettings} = runtime;
  if (input.image) {
    const image = record(input.image);
    const previousProvider=imageProvider(settings.image);
    const provider = image.provider ?? (image.baseUrl !== undefined ? imageProvider({baseUrl:String(image.baseUrl).trim()}) : previousProvider);
    ensure(provider === "openai" || provider === "grsai" || provider === "teamorouter" || provider === "dreamina", "图片接口类型无效");
    const profile=provider===previousProvider?settings.image:settings.imageProfiles?.[provider]??imageProviderDefaults[provider];
    const baseUrl=String(image.baseUrl??profile.baseUrl).trim();
    if (baseUrl) normalizeEndpoint(baseUrl);
    const model = text(image.model ?? profile.model, "图片模型", 150);
    const size = String(image.size ?? profile.size);
    const quality = String(image.quality ?? profile.quality);
    if (provider === "grsai") {
      grsaiParameters({model, size, quality}, '16:9');
    }
    if (provider === "teamorouter") teamoParameters({model, size, quality});
    if (provider === 'dreamina') dreaminaImageParameters({model,size});
    const dreaminaCanvasCliPath=String(image.dreaminaCanvasCliPath??profile.dreaminaCanvasCliPath??'').trim();
    ensure(dreaminaCanvasCliPath.length<=3000,'即梦画布 CLI 路径不能超过 3000 字');
    const dreaminaCreditCeiling=Number(image.dreaminaCreditCeiling??profile.dreaminaCreditCeiling??0);
    ensure(Number.isInteger(dreaminaCreditCeiling)&&dreaminaCreditCeiling>=0&&dreaminaCreditCeiling<=1000000,'即梦单张积分上限须为 0 到 1000000 的整数');
    const next:ProductionSettings['image'] = {
      provider,
      baseUrl: provider === 'dreamina' ? '' : baseUrl,
      model,
      quality,
      size,
      hasKey: false,
      dreaminaCanvasCliPath,
      dreaminaCreditCeiling,
    };
    const {imageCredentials}=runtime;
    const scope=imageCredentialScope(next),previousScope=imageCredentialScope(settings.image);
    const key=typeof image.apiKey==='string'?image.apiKey.trim():'';
    if(provider!=='dreamina'&&key)await imageCredentials.set(next,key);
    else if(scope&&scope!==previousScope&&!(await imageCredentials.get(next)))
      throw new Error('切换图片服务地址时，请同时填写该服务的 API 密钥');
    await imageCredentials.migrate();
    next.hasKey=Boolean(await imageCredentials.get(next));
    settings.imageCredentialScopes=await imageCredentials.scopes();
    settings.imageProfiles={...settings.imageProfiles,[previousProvider]:settings.image,[provider]:next};
    settings.image=next;
  }
  if (input.video) {
    const video = record(input.video);
    const cliPath=String(video.cliPath ?? settings.video.cliPath).trim();
    ensure(cliPath.length<=3000,'CLI 路径不能超过 3000 字');
    settings.video = {
      cliPath,
      model: text(video.model ?? settings.video.model, "视频模型", 100),
      resolution: String(video.resolution ?? settings.video.resolution),
      ratio: String(video.ratio ?? settings.video.ratio),
    };
  }
  if (input.movieSearchUrl !== undefined) {
    await runtime.setMovieSearchUrl(input.movieSearchUrl
      ? normalizeHttpUrl(String(input.movieSearchUrl), "影片检索地址")
      : "http://127.0.0.1:8787/");
  }
  if (input.videoCodex) await runtime.videoCodex.save(input.videoCodex);
  else if (input.image) await runtime.videoCodex?.refresh();
  persistSettings();
  return settings;
}

export async function handleSettingsAction(
  action: string,
  input: Record<string, unknown>,
  runtime: SettingsRuntime,
): Promise<unknown | typeof UNHANDLED> {
  const {
    settings,
    image,
    video: adapters,
    wechat,
  } = runtime;

  switch (action) {
      case "settings.get":
        return settings;
      case "diagnostics.recent":
        return runtime.diagnostics();
      case "settings.save": {
        const save = () => saveProductionSettings(input, runtime);
        return runtime.videoCodex ? runtime.videoCodex.exclusive(save) : save();
      }
      case "video.probe":
        return adapters.videoProbe();
      case "image.probe": {
        ensure(image.imageProbe,'当前图片服务不支持连接检查');
        return image.imageProbe();
      }
      case "image.login": {
        ensure(image.imageLogin,'当前图片服务不支持登录');
        return image.imageLogin();
      }
      case "image.loginWait": {
        ensure(image.imageLoginWait,'当前图片服务不支持登录检查');
        return image.imageLoginWait(text(input.deviceCode, "授权码", 1000));
      }
      case "movies.probe": {
        const url = normalizeHttpUrl(
          String(input.url || settings.movieSearchUrl),
          "影片检索地址",
        );
        try {
          const result = await fetch(url, {
            signal: AbortSignal.timeout(10000),
            redirect: "follow",
          });
          await result.body?.cancel();
          return {
            ready: result.ok,
            detail: result.ok
              ? "影片检索服务可访问"
              : `影片服务返回 HTTP ${result.status}`,
          };
        } catch (error) {
          return {
            ready: false,
            detail: `影片服务不可访问：${error instanceof Error ? error.message : String(error)}`,
          };
        }
      }
      case "video.login":
        return adapters.videoLogin();
      case "video.loginCheck":
        return adapters.videoLoginCheck(text(input.deviceCode, "授权码", 1000));
      case "wechat.login":
        return wechat.login();
      case "wechat.checkLogin":
        return wechat.checkLogin(text(input.qrCode, "二维码", 5000));
      case "wechat.cancelLogin":
        wechat.cancelLogin?.(text(input.qrCode, "二维码", 5000));
        return null;
      case "wechat.status":
        return wechat.status();
    default:
      return UNHANDLED;
  }
}
