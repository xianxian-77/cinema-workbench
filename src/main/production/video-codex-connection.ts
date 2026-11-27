import { DEFAULT_VIDEO_CODEX_SETTINGS, type VideoCodexSettings } from '../../shared/video-codex-settings';
import type { ProductionSettings } from '../../shared/production-types';
import { teamoBaseUrl } from '../../shared/image-settings';
import { normalizeEndpoint } from '../core/model';
import { ensure } from '../core/files';
import type { ProductionOptions } from './contracts';
import { record, text } from './validation';

const teamoOrigin = new URL(teamoBaseUrl).origin;
type ImageEndpoint = Pick<ProductionSettings['image'], 'provider' | 'baseUrl'>;

// Saving the active image credential and looking up its origin must not interleave.
export function createVideoCodexConnection(settings: ProductionSettings, dedicatedSecrets: ProductionOptions['videoCodexSecrets'], readImageKey: (endpoint: ImageEndpoint) => Promise<string | undefined>) {
  let pending = Promise.resolve();
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = pending.then(work);
    pending = result.then(() => {}, () => {});
    return result;
  }
  function profile(): VideoCodexSettings {
    return settings.videoCodex ?? DEFAULT_VIDEO_CODEX_SETTINGS;
  }
  async function keyFor(config: VideoCodexSettings): Promise<string | undefined> {
    const origin = new URL(config.baseUrl).origin;
    if (config.keySource === 'teamo-image') {
      if (origin !== teamoOrigin) return;
      const key = await readImageKey({provider:'teamorouter', baseUrl:teamoBaseUrl});
      return key && !/\s/.test(key) ? key : undefined;
    }
    const saved = await dedicatedSecrets?.get();
    if (!saved) return;
    const scoped = JSON.parse(saved);
    return scoped.origin === origin && typeof scoped.apiKey === 'string' ? scoped.apiKey : undefined;
  }
  async function refresh() {
    const config = profile();
    settings.videoCodex = { ...config, hasKey: Boolean(await keyFor(config)) };
  }
  async function save(value: unknown) {
    const input = record(value);
    const current = profile();
    const baseUrl = normalizeEndpoint(text(input.baseUrl ?? current.baseUrl, '视频 Codex 地址', 3000));
    const model = text(input.model ?? current.model, '视频 Codex 模型', 150);
    const reasoningEffort = input.reasoningEffort ?? current.reasoningEffort;
    const keySource = input.keySource ?? current.keySource;
    ensure(reasoningEffort === 'low' || reasoningEffort === 'medium' || reasoningEffort === 'high', '视频 Codex 推理强度无效');
    ensure(keySource === 'teamo-image' || keySource === 'dedicated', '视频 Codex 密钥来源无效');
    const origin = new URL(baseUrl).origin;
    ensure(keySource === 'dedicated' || origin === teamoOrigin, '复用 Teamo 图片密钥时，请使用 Teamo 官方地址');
    if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
      ensure(keySource === 'dedicated', '请在图片服务设置中修改共用的 Teamo 密钥');
      ensure(dedicatedSecrets, '视频 Codex 专用凭据存储不可用');
      const apiKey = input.apiKey.trim();
      ensure(!/\s/.test(apiKey) && apiKey.length <= 8192, '视频 Codex 密钥格式无效');
      await dedicatedSecrets.set(JSON.stringify({origin, apiKey}));
    }
    const config: VideoCodexSettings = {baseUrl, model, reasoningEffort, keySource, hasKey: false};
    settings.videoCodex = {...config, hasKey: Boolean(await keyFor(config))};
  }
  function connect() {
    return exclusive(async () => {
      const config = profile();
      const apiKey = await keyFor(config);
      ensure(apiKey, config.keySource === 'dedicated' ? '请填写当前服务地址的专用视频 Codex 密钥' : '请在图片服务中配置 Teamo 官方接口的密钥，或选择专用视频 Codex 密钥');
      return {baseUrl: config.baseUrl, model: config.model, reasoningEffort: config.reasoningEffort, apiKey};
    });
  }
  return {exclusive, refresh, save, connect};
}
