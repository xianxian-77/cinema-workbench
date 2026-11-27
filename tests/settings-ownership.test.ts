import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createCore} from '../src/main/core';
import {Store} from '../src/main/core/store';
import {createProductionService} from '../src/main/production/service';
import {runtimePaths} from '../src/main/runtime';

test('movie URL migrates once into core and both settings interfaces read the same owner across restart', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-setting-owner-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const legacy = new Store(path.join(directory, 'production'));
  legacy.put('settings', 'main', {movieSearchUrl: 'https://old-movie.example.test/catalog', video: {cliPath: ''}, wechat: {enabled: false}});
  legacy.close();
  const secrets = {get: async () => undefined, set: async () => 'session' as const};
  const create = async () => {
    const core = await createCore({dataDir: directory, resourcesDir: path.resolve('resources'), runtime: runtimePaths(path.resolve('resources')), emit: () => {}, secrets, prepareSources: async () => []});
    const production = await createProductionService({dataDir: directory, core, movieSearchSettings: core.movieSearchSettings, ffmpeg: '', ffprobe: '', imageSecrets: secrets, wechatSecrets: secrets, emit: () => {}});
    return {core, production, close: () => {production.close(); core.close();}};
  };
  let service = await create();
  try {
    assert.equal(service.core.settings().movieSearchUrl, 'https://old-movie.example.test/catalog');
    assert.equal(service.production.settings().movieSearchUrl, service.core.settings().movieSearchUrl);
    await service.production.dispatch({action: 'settings.save', payload: {movieSearchUrl: 'https://new-movie.example.test/'}});
    assert.equal(service.core.settings().movieSearchUrl, 'https://new-movie.example.test/');
    await service.core.call('settings.save', {...service.core.settings(), provider: {baseUrl: 'https://model.example.test/v1', model: 'fixture'}, movieSearchUrl: 'https://core-movie.example.test/'});
    assert.equal(service.production.settings().movieSearchUrl, 'https://core-movie.example.test/');
    const store = new Store(path.join(directory, 'production'));
    try {
      assert.equal(Object.hasOwn(store.get<Record<string, unknown>>('settings', 'main')!, 'movieSearchUrl'), false);
      assert.equal(store.get('movie-search-settings', 'url'), undefined);
    } finally {store.close();}
  } finally {service.close();}
  service = await create();
  try {assert.equal(service.production.settings().movieSearchUrl, 'https://core-movie.example.test/');}
  finally {service.close();}
});

test('standalone production keeps one movie owner and failed delegated saves do not change the projection', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-setting-owner-failure-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  let url = 'https://movie.example.test/';
  let fail = false;
  const secrets = {get: async () => undefined, set: async () => undefined};
  const production = await createProductionService({dataDir: directory, core: {call: async () => undefined, runProduction: async () => ({text: '{}'})}, movieSearchSettings: {get: () => url, set: value => {if (fail) throw new Error('owner unavailable'); url = value;}}, ffmpeg: '', ffprobe: '', imageSecrets: secrets, wechatSecrets: secrets, emit: () => {}});
  try {
    fail = true;
    await assert.rejects(production.dispatch({action: 'settings.save', payload: {movieSearchUrl: 'https://next.example.test/'}}), /owner unavailable/);
    assert.equal(production.settings().movieSearchUrl, 'https://movie.example.test/');
  } finally {production.close();}
  const standalone = await createProductionService({dataDir: directory, core: {call: async () => undefined, runProduction: async () => ({text: '{}'})}, ffmpeg: '', ffprobe: '', imageSecrets: secrets, wechatSecrets: secrets, emit: () => {}});
  try {
    await standalone.dispatch({action: 'settings.save', payload: {movieSearchUrl: 'https://standalone.example.test/'}});
    const store = new Store(path.join(directory, 'production'));
    try {
      assert.equal(store.get('movie-search-settings', 'url'), 'https://standalone.example.test/');
      assert.equal(Object.hasOwn(store.get<Record<string, unknown>>('settings', 'main')!, 'movieSearchUrl'), false);
    } finally {store.close();}
  } finally {standalone.close();}
});
