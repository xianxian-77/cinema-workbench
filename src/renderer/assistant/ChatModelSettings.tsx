import {useRef, useState, type FormEvent} from 'react';
import type {AssistantChatMessage} from '../../shared/assistant-conversations';
import type {Input, ModelProfile} from '../../shared/types';
import {textModelSetupMessages} from '../../shared/text-model-settings';

export interface ChatModelConnection {
  profile: ModelProfile;
  save: (input: Input<'settings.saveTextModel'>) => Promise<void>;
}

export function chatModelSetupIssue(message: AssistantChatMessage, profile?: ModelProfile) {
  if (message.role !== 'assistant') return;
  const issue = Object.values(textModelSetupMessages).find(value => message.text.includes(value));
  if (issue) return issue;
  if (message.text.includes('请先在设置中配置模型地址、模型名称和密钥')) {
    return profile?.baseUrl && profile.model ? textModelSetupMessages.missingKey : textModelSetupMessages.missingConnection;
  }
}

export function ChatModelSettings({connection, onClose}: {connection: ChatModelConnection; onClose: () => void}) {
  const {profile, save} = connection;
  const [baseUrl, setBaseUrl] = useState(profile.baseUrl);
  const [model, setModel] = useState(profile.model);
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const saving = useRef(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const key = apiKey.trim();
      await save({baseUrl: baseUrl.trim(), model: model.trim(), ...(key ? {apiKey: key} : {})});
      setApiKey('');
      onClose();
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : '';
      setError(message.replace(/^Error invoking remote method 'studio:call':\s*(?:Error:\s*)?/, '') || '未能保存文字模型，请重试。');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return <form className="codex-model-settings" aria-label="文字模型设置" onSubmit={submit}>
    <div><h3>文字模型</h3><p>与工作台共用</p></div>
    <label>接口地址<input type="url" autoFocus required value={baseUrl} disabled={busy} placeholder="https://example.com/v1" onChange={e => setBaseUrl(e.target.value)}/></label>
    <label>模型名称<input required value={model} disabled={busy} placeholder="模型 ID" onChange={e => setModel(e.target.value)}/></label>
    <label>API Key<input type="password" autoComplete="new-password" required={!profile.hasKey} value={apiKey} disabled={busy} placeholder={profile.hasKey ? '留空保留现有密钥' : '填写 API Key'} onChange={e => setApiKey(e.target.value)}/></label>
    {error && <p role="alert">{error}</p>}
    <footer><button type="button" className="button" onClick={onClose} disabled={busy}>取消</button><button type="submit" className="button primary" disabled={busy}>{busy ? '保存中…' : '保存'}</button></footer>
  </form>;
}
