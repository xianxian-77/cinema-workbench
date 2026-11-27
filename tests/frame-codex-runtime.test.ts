import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createServer} from 'node:http';
import {gunzipSync, zstdDecompressSync} from 'node:zlib';
import sharp from 'sharp';
import {createCore, type SecretStore} from '../src/main/core/index';
import {codexExecutablePresentSync, probeCodexRuntime, reportSkip} from './helpers/environment';

const executable = path.resolve('resources/runtime/bin/codex');

test('FRAME uses the packaged Codex executable with actual reference images and fresh creative sessions', {timeout: 30000}, async context => {
  if (process.platform !== 'darwin' || !codexExecutablePresentSync(executable)) {
    reportSkip('frame-codex-runtime', `未找到可用的 Codex 可执行文件：${executable}`);
    context.skip('Packaged Mac runtime is not installed'); return;
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-frame-codex-'));
  const probe = await probeCodexRuntime({executable, configDirectory: path.join(directory, 'probe-home')});
  if (!probe.available) {
    reportSkip('frame-codex-runtime', probe.reason); context.skip(probe.reason);
    await fs.rm(directory, {recursive: true, force: true}); return;
  }
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/v1/responses');
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      let body = Buffer.concat(chunks);
      if (request.headers['content-encoding'] === 'gzip') body = gunzipSync(body);
      if (request.headers['content-encoding'] === 'zstd') body = zstdDecompressSync(body);
      requests.push(JSON.parse(body.toString()));
      const text = JSON.stringify(requests.at(-1)!.input).includes('Respond with exactly STUDIO_OK') ? 'STUDIO_OK' : JSON.stringify({title: `frame-codex-answer-${requests.length}`});
      const item = {id: `message-${requests.length}`, type: 'message', role: 'assistant', status: 'completed', content: [{type: 'output_text', text, annotations: []}]};
      const result = {id: `response-${requests.length}`, object: 'response', model: 'frame-fixture-model', status: 'completed', output: [item], usage: {input_tokens: 10, output_tokens: 5, total_tokens: 15}};
      const events = [
        {type: 'response.created', response: {...result, status: 'in_progress', output: []}},
        {type: 'response.output_item.added', output_index: 0, item: {...item, status: 'in_progress', content: []}},
        {type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0, part: {type: 'output_text', text: '', annotations: []}},
        {type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: text},
        {type: 'response.output_text.done', item_id: item.id, output_index: 0, content_index: 0, text},
        {type: 'response.content_part.done', item_id: item.id, output_index: 0, content_index: 0, part: item.content[0]},
        {type: 'response.output_item.done', output_index: 0, item},
        {type: 'response.completed', response: result},
      ];
      response.writeHead(200, {'Content-Type': 'text/event-stream'});
      response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
    } catch (error) {response.writeHead(500); response.end(String(error));}
  });
  let core: Awaited<ReturnType<typeof createCore>> | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); assert.ok(address && typeof address === 'object');
    let key = '';
    const secrets: SecretStore = {get: async () => key, set: async value => {key = value; return 'session';}};
    core = await createCore({
      dataDir: path.join(directory, 'data'), resourcesDir: path.resolve('resources'),
      runtime: {codex: executable, python: process.execPath, ffmpeg: '/usr/bin/false', ffprobe: '/usr/bin/false', ytdlp: '/usr/bin/false'},
      secrets, emit: () => {}, prepareSources: async () => [],
    });
    await core.call('settings.save', {author: 'fixture', workspacePath: path.join(directory, 'workspace'), provider: {
      baseUrl: `http://127.0.0.1:${address.port}/v1`, model: 'frame-fixture-model', apiKey: 'local-fixture-only', frameProtocol: 'chat-completions',
    }});
    const reference = path.join(directory, 'reference.png');
    await sharp({create: {width: 32, height: 32, channels: 3, background: '#cb526a'}}).png().toFile(reference);
    const project = path.join(directory, 'project');
    const schema = JSON.parse(await fs.readFile(path.resolve('resources/frame/content/script-breakdown/assets/output.schema.json'), 'utf8'));
    const first = await core.runFrame(project, 'frame-first-screenplay-marker', schema, {images: [reference]});
    const second = await core.runFrame(project, 'frame-second-breakdown-marker', {type: 'object', additionalProperties: true});
    assert.equal(JSON.parse(first.text).title, 'frame-codex-answer-1');
    assert.equal(JSON.parse(second.text).title, 'frame-codex-answer-2');
    assert.equal(requests.length, 2);
    assert.equal(requests[0].stream, true, '实际 Codex SDK 发起流式请求');
    assert.equal(requests[0].model, 'frame-fixture-model');
    const initial = JSON.stringify(requests[0].input);
    assert.match(initial, /frame-first-screenplay-marker/);
    assert.match(initial, /oneOf/);
    assert.match(initial, /input_image/);
    assert.match(initial, /data:image\//, '参考图内容实际送入 Codex 请求');
    const next = JSON.stringify(requests[1].input);
    assert.match(next, /frame-second-breakdown-marker/);
    assert.doesNotMatch(next, /frame-first-screenplay-marker|frame-codex-answer-1/);
    const names = (requests[0].tools as Array<{name: string}>).map(tool => tool.name);
    assert.equal(names.some(name => /shell|exec|apply_patch|view_image|browser|studio|projects_/.test(name)), false, '创作任务不开放 shell、文件修改或制作工具');
    const home = path.join(directory, 'data/frame-runtime/codex');
    assert.ok((await fs.readdir(path.join(home, 'sessions'))).length, '实际二进制在隔离目录保存了会话');
    const connection = await core.call('provider.test', {kind: 'generation'}) as {passed: boolean; detail: string};
    assert.equal(connection.passed, true, connection.detail);
    assert.equal(requests.length, 3);
    assert.equal(requests[2].stream, true);
    const connectionInput = JSON.stringify(requests[2].input);
    assert.match(connectionInput, /Respond with exactly STUDIO_OK/);
    assert.doesNotMatch(connectionInput, /input_image|frame-first-screenplay-marker|frame-second-breakdown-marker/);
    assert.deepEqual(requests[2].tools, requests[0].tools, '探针与 FRAME 禁用相同原生工具');
  } finally {
    core?.close(); server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(directory, {recursive: true, force: true});
  }
});
