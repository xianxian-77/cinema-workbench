import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProductionService, type ProductionOptions } from '../src/main/production/service';
import { Store } from '../src/main/core/store';
import { createImageCredentials } from '../src/main/production/image-credentials';
import { imageProviderDefaults } from '../src/shared/image-settings';
import { DEFAULT_VIDEO_CODEX_SETTINGS } from '../src/shared/video-codex-settings';

function secrets() {
  let key: string | undefined;
  return {get: async () => key, set: async (value: string) => { key = value; }};
}

test('video Codex resolves the current origin-scoped credential and only returns public settings to the renderer', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'video-codex-settings-'));
  const options: ProductionOptions = {
    dataDir, ffmpeg: '/unused', ffprobe: '/unused',
    imageSecrets: secrets(), wechatSecrets: secrets(), videoCodexSecrets: secrets(), emit() {},
    core: {call: async () => {throw new Error('unexpected call');}, runProduction: async () => {throw new Error('unexpected model call');}},
  };
  let service = await createProductionService(options);
  t.after(async () => {service.close(); await rm(dataDir, {recursive: true, force: true});});
  const save = async (payload: Record<string, unknown>) => service.dispatch({action: 'settings.save', payload});
  assert.deepEqual(service.settings().videoCodex, DEFAULT_VIDEO_CODEX_SETTINGS);
  await assert.rejects(service.getVideoCodexConnection(), /密钥/);

  await save({image: {...imageProviderDefaults.teamorouter, apiKey: 'fixture-image-key'}});
  assert.equal(service.settings().videoCodex?.hasKey, true);
  await save({videoCodex: {model: 'example-model', reasoningEffort: 'medium'}});
  const connection = await service.getVideoCodexConnection();
  assert.deepEqual(connection, {baseUrl: DEFAULT_VIDEO_CODEX_SETTINGS.baseUrl, model: 'example-model', reasoningEffort: 'medium', apiKey: 'fixture-image-key'});
  await assert.rejects(save({videoCodex: {baseUrl: 'https://api.teamorouter.com.example.test/v1'}}), /官方/);

  const dedicated = {baseUrl: 'https://example.test/v1', keySource: 'dedicated', reasoningEffort: 'low', apiKey: 'fixture-separate-key'};
  await save({videoCodex: dedicated});
  assert.equal((await service.getVideoCodexConnection()).apiKey, dedicated.apiKey);
  assert.equal(await createImageCredentials(options.imageSecrets).get(imageProviderDefaults.teamorouter), 'fixture-image-key');
  assert.doesNotMatch(JSON.stringify(await service.dispatch({action: 'settings.get'})), /fixture-(image|separate)-key/);
  const store = new Store(path.join(dataDir, 'production'));
  try { assert.doesNotMatch(JSON.stringify(store.get('settings', 'main')), /fixture-(image|separate)-key/); }
  finally {store.close();}

  service.close();
  service = await createProductionService(options);
  assert.equal((await service.getVideoCodexConnection()).reasoningEffort, 'low');
  assert.equal((await service.getVideoCodexConnection()).apiKey, dedicated.apiKey);
  await save({videoCodex: {baseUrl: 'https://elsewhere.test/v1'}});
  assert.equal(service.settings().videoCodex?.hasKey, false);
  await assert.rejects(service.getVideoCodexConnection(), /专用/);
  await save({videoCodex: {baseUrl: dedicated.baseUrl}});
  assert.equal((await service.getVideoCodexConnection()).apiKey, dedicated.apiKey);

  await save({videoCodex: {keySource: 'teamo-image', baseUrl: DEFAULT_VIDEO_CODEX_SETTINGS.baseUrl}});
  await save({image: {...imageProviderDefaults.grsai, apiKey: 'fixture-other-provider-key'}});
  assert.equal(service.settings().videoCodex?.hasKey, true);
  assert.equal((await service.getVideoCodexConnection()).apiKey, 'fixture-image-key');
  await save({image: {...imageProviderDefaults.teamorouter, baseUrl:'https://other.example/v1', apiKey:'fixture-custom-key'}});
  assert.equal((await service.getVideoCodexConnection()).apiKey, 'fixture-image-key');
});
