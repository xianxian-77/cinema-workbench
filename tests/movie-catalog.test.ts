import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMovieCatalog, selectedMovieSources } from '../src/main/movie-catalog';

const configuredSource = {key: 'custom_0', name: '我的影片源', url: 'https://source.example/api?key=private-source-token'};
const deployment = 'https://movies.example/workbench/';

test('影片助手复用启用来源，保留实际电影编号并只返回必要元数据', async () => {
  const calls: {url: string; init?: RequestInit}[] = [];
  const catalog = createMovieCatalog({
    prepare: async () => ({url: deployment, local: false}),
    configuration: async () => ({state: {customAPIs: [configuredSource, {key: 'custom_1', name: '未选择', url: 'https://other.example/api'}], selectedKeys: ['custom_0'], yellowFilter: true, unrelated: 'private-preference'}}),
    request: async (url, init) => {
      calls.push({url, init});
      assert.equal(init?.redirect, 'error');
      assert.ok(init?.signal instanceof AbortSignal);
      if (url.endsWith('/api/status')) return Response.json({verified: true, defaultSources: []});
      assert.equal(url, `${deployment}api/search`);
      assert.equal(init?.method, 'POST');
      assert.deepEqual(JSON.parse(String(init?.body)), {wd: '花与爱丽丝', sources: [{...configuredSource, isAdult: false}], filterAdult: true});
      return Response.json({list: [
        {sourceKey: 'custom_0', vodId: 'movie-12', name: '<b>花与爱丽丝</b>', year: '2004', typeName: '剧情', pic: 'https://posters.example/movie.jpg', sourceUrl: configuredSource.url, arbitrary: 'ignore'},
        {sourceKey: 'unselected', vodId: 'bad', name: '不是所选来源'},
        {sourceKey: 'custom_0', vodId: '../../etc/passwd', name: '无效编号'},
      ], failures: []});
    },
  });
  const result = await catalog.search(' 花与爱丽丝 ');
  assert.equal(calls.length, 2);
  assert.equal(result.movies.length, 1);
  assert.deepEqual(result.movies[0], {sourceId: 'custom_0', sourceName: '我的影片源', id: 'movie-12', title: '花与爱丽丝', year: '2004', type: '剧情', area: '', cover: 'https://posters.example/movie.jpg', remarks: ''});
  assert.doesNotMatch(JSON.stringify(result), /private-source-token|private-preference|sourceUrl|arbitrary/);
  assert.match(result.detail, /尚未检查播放可用性/);
});

test('影片来源选择尊重关闭、成人过滤、健康暂停及环境默认来源选择', () => {
  const defaults = [{key: 'env_0', name: '默认', url: 'https://default.example/api'}, {key: 'env_1', name: '成人', url: 'https://adult.example/api', isAdult: true}];
  const state = {customAPIs: [configuredSource], selectedKeys: ['custom_0'], sourceHealth: {custom_0: {disabledUntil: Date.now() + 60000}}};
  assert.deepEqual(selectedMovieSources(state, defaults).sources.map(item => item.key), ['env_0']);
  assert.deepEqual(selectedMovieSources({...state, envKeysSeen: ['env_0', 'env_1']}, defaults).sources, []);
  assert.deepEqual(selectedMovieSources({customAPIs: [configuredSource], selectedKeys: ['custom_0'], sourceHealth: {custom_0: {permanent: true}}}, []).sources, []);
  assert.deepEqual(selectedMovieSources({customAPIs: [{...configuredSource, url: 'https://user:password@source.example/api'}], selectedKeys: ['custom_0']}, []).sources, []);
  const subscriptionUrl = 'https://subscription.example/films';
  let hash = 5381;
  for (let index = 0; index < subscriptionUrl.length; index++) hash = ((hash << 5) + hash + subscriptionUrl.charCodeAt(index)) >>> 0;
  const subscriptionSource = {...configuredSource, key: `sub_${hash.toString(36)}_0`};
  assert.deepEqual(selectedMovieSources({customAPIs: [subscriptionSource], selectedKeys: [subscriptionSource.key], subscriptions: [{url: subscriptionUrl, enabled: false}]}, []).sources, []);
});

test('没有启用影片源时给出明确状态，不向影片搜索接口发送空请求', async () => {
  let calls = 0;
  const catalog = createMovieCatalog({prepare: async () => ({url: deployment, local: false}), configuration: async () => ({}), request: async () => {calls++; return Response.json({defaultSources: []});}});
  const result = await catalog.search('对标影片');
  assert.equal(calls, 1);
  assert.equal(result.movies.length, 0);
  assert.match(result.detail, /没有已启用/);
  await assert.rejects(catalog.search(''), /关键词/);
  await assert.rejects(catalog.search('字'.repeat(101)), /关键词/);
  assert.equal(calls, 1);
});

test('影片详情仅接受已配置的来源编号，提取真实集数并拒绝非 HTTP 地址', async () => {
  let detailCalls = 0;
  const catalog = createMovieCatalog({prepare: async () => ({url: deployment, local: false}), configuration: async () => ({customAPIs: [configuredSource], selectedKeys: ['custom_0']}), request: async (url) => {
    if (url.endsWith('/api/status')) return Response.json({defaultSources: []});
    detailCalls++;
    const endpoint = new URL(url);
    assert.equal(endpoint.pathname, '/workbench/api/detail');
    assert.equal(endpoint.searchParams.get('id'), '123');
    assert.equal(JSON.parse(endpoint.searchParams.get('source')!).url, configuredSource.url);
    return Response.json({episodes: ['第1集$https://media.example/1.m3u8', 'javascript:alert(1)', 'https://media.example/3.m3u8'], videoInfo: {title: '片名', desc: '<p>简介</p>', sourceUrl: configuredSource.url}});
  }});
  const result = await catalog.detail('custom_0', '123');
  assert.equal(detailCalls, 1);
  assert.equal(result.description, '简介');
  assert.deepEqual(result.episodes, [{index: 0, name: '第 1 集', url: 'https://media.example/1.m3u8'}, {index: 2, name: '第 3 集', url: 'https://media.example/3.m3u8'}]);
  assert.doesNotMatch(JSON.stringify(result), /private-source-token|javascript/);
  await assert.rejects(catalog.detail('https://arbitrary.example/api', '123'), /编号无效/);
  await assert.rejects(catalog.detail('custom_0', '../secret'), /编号无效/);
  await assert.rejects(catalog.detail('custom_1', '123'), /已停用或不存在/);
  assert.equal(detailCalls, 1);
});

test('影片接口超时、未登录、格式错误和源失败均返回真实原因且不回显凭据', async () => {
  const make = (request: (url: string, init?: RequestInit) => Promise<Response>) => createMovieCatalog({prepare: async () => ({url: deployment, local: false}), configuration: async () => ({customAPIs: [configuredSource], selectedKeys: ['custom_0']}), request});
  await assert.rejects(make(async () => new Response('private-cookie', {status: 401})).search('电影'), /需要登录/);
  await assert.rejects(make(async () => {throw new Error('timeout https://secret.example?token=private-key');}).search('电影'), error => error instanceof Error && /超时/.test(error.message) && !/private-key|secret.example/.test(error.message));
  await assert.rejects(make(async () => Response.json({list: 'bad'})).search('电影'), /格式无效/);
  const result = await make(async url => url.endsWith('api/status') ? Response.json({defaultSources: []}) : Response.json({list: [], failures: [{sourceKey: 'custom_0', error: `failed: ${configuredSource.url}`, timedOut: true}]})).search('电影');
  assert.match(result.detail, /查询失败/);
  assert.deepEqual(result.failures, [{sourceId: 'custom_0', sourceName: '我的影片源', detail: '该来源查询超时'}]);
  assert.doesNotMatch(JSON.stringify(result), /private-source-token/);
});
