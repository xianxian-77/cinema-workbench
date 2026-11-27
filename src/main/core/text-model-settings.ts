import type {Settings} from '../../shared/types';
import {CodedError} from '../../shared/desktop-blocker-codes';
import {textModelSetupMessages, TEXT_MODEL_SETUP_REQUIRED} from '../../shared/text-model-settings';
import {frameRequestLimits} from '../../shared/frame-request-limits';
import {normalizeEndpoint, resolveTextProtocol} from './model';
import {ensure} from './files';

interface ModelSecrets {
  get(): Promise<string | undefined>;
  set(value: string): Promise<Settings['keyStorage']>;
}

export function requireTextModelKey(settings: Settings, key: string | undefined): asserts key is string {
  if (!settings.provider.baseUrl || !settings.provider.model) throw new CodedError(TEXT_MODEL_SETUP_REQUIRED, textModelSetupMessages.missingConnection);
  if (!key) throw new CodedError(TEXT_MODEL_SETUP_REQUIRED, settings.keyStorage === 'encrypted' ? textModelSetupMessages.unreadableKey : textModelSetupMessages.missingKey);
}

export async function updateTextModel(
  settings: Settings, profile: Record<string, unknown>, secrets: ModelSecrets, requireConnection: boolean,
) {
  const previous = settings.provider;
  const baseUrl = typeof profile.baseUrl === 'string' && profile.baseUrl.trim() ? normalizeEndpoint(profile.baseUrl) : '';
  const model = typeof profile.model === 'string' ? profile.model.trim().slice(0, 200) : '';
  if (requireConnection) ensure(baseUrl && model, textModelSetupMessages.missingConnection);
  const frameProtocol = profile.frameProtocol ?? previous.frameProtocol ?? 'responses';
  ensure(frameProtocol === 'responses' || frameProtocol === 'chat-completions', '制作文字协议无效');
  const previousProtocol = previous.baseUrl ? resolveTextProtocol(previous.baseUrl, previous.textProtocol) : 'responses';
  const sameProvider = Boolean(baseUrl && previous.baseUrl && new URL(baseUrl).origin === new URL(previous.baseUrl).origin);
  const textProtocol = baseUrl ? resolveTextProtocol(String(profile.baseUrl), sameProvider ? previousProtocol : undefined) : 'responses';
  const limits = frameRequestLimits(profile.frameRequestLimits === undefined ? previous.frameRequestLimits : profile.frameRequestLimits);
  const newKey = typeof profile.apiKey === 'string' ? profile.apiKey.trim() : '';
  const savedKey = newKey ? undefined : await secrets.get();
  if (requireConnection && !newKey && !savedKey) {
    throw new Error(settings.keyStorage === 'encrypted' ? textModelSetupMessages.unreadableKey : textModelSetupMessages.missingKey);
  }
  if (!newKey && savedKey && previous.baseUrl && baseUrl && !sameProvider) {
    throw new Error('更换接口服务时，请填写该服务的 API Key。');
  }
  const keyStorage = newKey ? await secrets.set(newKey) : settings.keyStorage;
  const updated = {baseUrl, model, textProtocol, frameProtocol, frameRequestLimits: limits, hasKey: Boolean(newKey || savedKey)} satisfies Settings['provider'];
  const changed = baseUrl !== previous.baseUrl || model !== previous.model || textProtocol !== previousProtocol ||
    frameProtocol !== previous.frameProtocol || Boolean(newKey) || JSON.stringify(limits) !== JSON.stringify(frameRequestLimits(previous.frameRequestLimits));
  return {connection: {provider: updated, keyStorage}, changed};
}
