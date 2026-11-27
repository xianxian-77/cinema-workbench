import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createMovieService } from '../src/main/movies';
import { episodeMediaUrl, isLocalMovieSearch, localMovieSearchUrl, movieReferenceUrl, movieSelection, selectMovieSearchUrl } from '../src/shared/movies';

test('影片地址迁移保留自部署地址，合并旧演示站和本机设置', () => {
  assert.equal(selectMovieSearchUrl('https://tv.bagiinlink.eu.org', localMovieSearchUrl), localMovieSearchUrl);
  assert.equal(selectMovieSearchUrl(localMovieSearchUrl, 'http://192.168.0.11:8080'), 'http://192.168.0.11:8080/');
  assert.equal(selectMovieSearchUrl('https://movies.example/film', 'http://nas.example:8080'), 'https://movies.example/film');
  assert.equal(isLocalMovieSearch('http://localhost:8787/'), true);
  assert.equal(isLocalMovieSearch('http://localhost:9999/'), false);
});

test('加入参考提取实际视频地址，拦截搜索页与非 HTTP 播放地址', () => {
  const video = 'https://media.example/film/index.m3u8?token=example';
  assert.equal(movieReferenceUrl(`${localMovieSearchUrl}watch?url=${encodeURIComponent(video)}`, localMovieSearchUrl), video);
  assert.throws(() => movieReferenceUrl(`${localMovieSearchUrl}?q=movie`, localMovieSearchUrl), /播放页/);
  assert.throws(() => movieReferenceUrl(`${localMovieSearchUrl}watch`, localMovieSearchUrl), /播放地址/);
  assert.throws(() => movieReferenceUrl(`${localMovieSearchUrl}watch?url=javascript:alert(1)`, localMovieSearchUrl), /无效/);
  assert.throws(() => movieReferenceUrl('https://user:secret@example.com/video', localMovieSearchUrl), /无效/);
});

test('未安装时给出明确错误，自部署不启动本机服务', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-movies-'));
  const service = createMovieService({resourcesDir: directory, dataDir: directory, authenticate: async () => {throw new Error('不应登录');}});
  try {
    assert.deepEqual(await service.prepare('https://movies.example/'), {url:'https://movies.example/', local:false});
    await assert.rejects(service.prepare(localMovieSearchUrl), /尚未安装/);
  } finally {service.close(); await rm(directory, {recursive:true, force:true});}
});

test('新版 LibreTV 播放页通过影片 ID、集数和来源解析，兼容旧版直链', () => {
  const selection = movieSelection(`${localMovieSearchUrl}watch?source=custom_0&id=134020&index=0&sourceUrl=https%3A%2F%2Fbfzyapi.com%2Fapi.php%2Fprovide%2Fvod`, localMovieSearchUrl);
  assert.deepEqual(selection, {id:'134020', index:0, source:{key:'custom_0', name:'影片来源', url:'https://bfzyapi.com/api.php/provide/vod'}});
  assert.equal(episodeMediaUrl('第1集$https://media.example/index.m3u8'), 'https://media.example/index.m3u8');
  assert.equal(episodeMediaUrl('https://media.example/index.m3u8'), 'https://media.example/index.m3u8');
  assert.throws(() => episodeMediaUrl(undefined), /播放地址/);
  assert.throws(() => episodeMediaUrl('第1集$javascript:alert(1)'), /无效/);
  assert.throws(() => movieSelection(`${localMovieSearchUrl}watch?id=movie&index=-1&sourceUrl=https://media.example/api`, localMovieSearchUrl), /影片信息/);
});

test('本机服务合并并发启动、自动认证，退出后释放监听端口', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-movies-'));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  await mkdir(path.join(directory, 'libretv'));
  await writeFile(path.join(directory, 'libretv/server.js'), `
    const http = require('node:http');
    const server = http.createServer((request, response) => {
      response.setHeader('Content-Type', 'application/json');
      if (request.url === '/api/status') return response.end(JSON.stringify({version:'fixture',passwordRequired:true}));
      let body = '';
      request.on('data', chunk => body += chunk);
      request.on('end', () => response.end(JSON.stringify({success:JSON.parse(body).password === process.env.PASSWORD})));
    });
    server.listen(Number(process.env.PORT), process.env.HOSTNAME);
  `);
  let authentications = 0;
  const service = createMovieService({resourcesDir:directory, dataDir:directory, port, authenticate:async(url, password) => {
    authentications++;
    assert.ok(password.length >= 24);
    const response = await fetch(new URL('api/auth', url), {method:'POST', body:JSON.stringify({password})});
    assert.deepEqual(await response.json(), {success:true});
  }});
  try {
    const occupied = createServer();
    await new Promise<void>(resolve => occupied.listen(port, '127.0.0.1', resolve));
    await assert.rejects(service.prepare(localMovieSearchUrl), /端口.*占用/);
    assert.equal(occupied.listening, true);
    assert.equal(authentications, 0);
    await new Promise<void>((resolve, reject) => occupied.close(error => error ? reject(error) : resolve()));
    const [first, second] = await Promise.all([service.prepare(localMovieSearchUrl), service.prepare(localMovieSearchUrl)]);
    assert.deepEqual(first, second);
    assert.equal(first.version, 'fixture');
    assert.equal(authentications, 1);
    await service.prepare(localMovieSearchUrl);
    assert.equal(authentications, 2);
  } finally {
    service.close();
    await assert.rejects(service.prepare(localMovieSearchUrl), /退出/);
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 4000;
      const check = () => {
        const listener = createServer();
        listener.once('error', () => Date.now() < deadline ? setTimeout(check, 50) : reject(new Error('服务未释放端口')));
        listener.listen(port, '127.0.0.1', () => listener.close(() => resolve()));
      };
      check();
    });
    await rm(directory, {recursive:true, force:true});
  }
});
