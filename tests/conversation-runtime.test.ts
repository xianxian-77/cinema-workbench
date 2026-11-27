import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { gunzipSync, zstdDecompressSync } from 'node:zlib';
import { createRunner } from '../src/main/core/model';
import { codexExecutablePresentSync, probeCodexRuntime, reportSkip } from './helpers/environment';

/**
 * 重型测试守卫：本文件依赖打包进来的 Codex 可执行文件。
 * 缺少二进制（或当前环境不允许运行它）时必须跳过而不是让整条测试链失败。
 */
const codexExecutable = path.resolve('resources/runtime/bin/codex');
const codexAvailable = process.platform === 'darwin' && codexExecutablePresentSync(codexExecutable);
if (!codexAvailable) {
  reportSkip('conversation-runtime', `未找到可用的 Codex 可执行文件：${codexExecutable}（平台 ${process.platform}）`);
}

test('the packaged Codex executable persists and resumes actual conversation history using a local Responses fixture', {timeout: 30000}, async context => {
  const executable = codexExecutable;
  if (!codexAvailable) {context.skip(`Packaged Mac runtime is not installed: ${executable}`); return;}
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-runtime-resume-'));
  const probe = await probeCodexRuntime({executable, configDirectory: path.join(directory, 'probe-home')});
  if (!probe.available) {reportSkip('conversation-runtime', probe.reason); context.skip(`Codex 运行环境不可用：${probe.reason}`); await fs.rm(directory, {recursive: true, force: true}); return;}
  const requests: string[] = [];
  let interruptNext: AbortController | undefined;
  const server = createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      let body = Buffer.concat(chunks);
      if (request.headers['content-encoding'] === 'gzip') body = gunzipSync(body);
      if (request.headers['content-encoding'] === 'zstd') body = zstdDecompressSync(body);
      requests.push(body.toString());
      const text = JSON.stringify({kind: 'reply', message: `runtime-answer-${requests.length}`, action: '', input: '{}', attachments: 'auto'});
      const item = {id: `message-${requests.length}`, type: 'message', role: 'assistant', status: 'completed', content: [{type: 'output_text', text, annotations: []}]};
      const result = {id: `response-${requests.length}`, object: 'response', model: 'fixture-model', status: 'completed', output: [item], usage: {input_tokens: 10, output_tokens: 5, total_tokens: 15}};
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
      if (interruptNext) {
        const controller = interruptNext;
        interruptNext = undefined;
        response.write(`event: ${events[0].type}\ndata: ${JSON.stringify(events[0])}\n\n`);
        setImmediate(() => controller.abort());
        return;
      }
      response.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
    } catch (error) {response.writeHead(500); response.end(String(error));}
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const profile = {baseUrl: `http://127.0.0.1:${address.port}/v1`, model: 'fixture-model', hasKey: true};
    const runtime = {codex: executable, python: process.execPath, ffmpeg: '/usr/bin/false', ffprobe: '/usr/bin/false', ytdlp: '/usr/bin/false'};
    const input = {directory, readOnly: true, conversationConfigDirectory: path.join(directory, 'isolated'), prompt: 'bootstrap-marker-first-project-goal', continuationPrompt: 'continuation-marker-latest-state', signal: AbortSignal.timeout(20000)};
    const first = await createRunner(profile, 'local-fixture-only', runtime)(input);
    assert.match(first.text, /runtime-answer-1/);
    const second = await createRunner(profile, 'local-fixture-only', runtime)(input);
    assert.match(second.text, /runtime-answer-2/);
    assert.equal(requests.length, 2);
    assert.match(requests[1], /bootstrap-marker-first-project-goal/);
    assert.match(requests[1], /runtime-answer-1/);
    assert.match(requests[1], /continuation-marker-latest-state/);
    assert.doesNotMatch(requests[0], /continuation-marker-latest-state/);
    interruptNext = new AbortController();
    await assert.rejects(createRunner(profile, 'local-fixture-only', runtime)({...input, continuationPrompt: 'interrupt-marker-prior-step', signal: interruptNext.signal}));
    const resumed = await createRunner(profile, 'local-fixture-only', runtime)({...input, continuationPrompt: 'after-steering-marker-new-requirement'});
    assert.match(resumed.text, /runtime-answer-4/);
    assert.equal(requests.length, 4);
    assert.match(requests[3], /bootstrap-marker-first-project-goal/);
    assert.match(requests[3], /runtime-answer-2/);
    assert.match(requests[3], /after-steering-marker-new-requirement/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(directory, {recursive: true, force: true});
  }
});

test('workbench decisions expose native functions and return one operation to the host', async () => {
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    let body = Buffer.concat(chunks);
    if (request.headers['content-encoding'] === 'gzip') body = gunzipSync(body);
    if (request.headers['content-encoding'] === 'zstd') body = zstdDecompressSync(body);
    requests.push(JSON.parse(body.toString()));
    response.writeHead(200, {'Content-Type': 'application/json'});
    response.end(JSON.stringify({id: 'response-tool', object: 'response', model: 'fixture-model', status: 'completed', output: [{id: 'tool-project', type: 'function_call', name: 'projects_get', call_id: 'call-project', arguments: '{"projectId":"project-1"}', status: 'completed'}], usage: {input_tokens: 10, output_tokens: 5, total_tokens: 15}}));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const runtime = {codex: '', python: process.execPath, ffmpeg: '/usr/bin/false', ffprobe: '/usr/bin/false', ytdlp: '/usr/bin/false'};
    const profile = {baseUrl: `http://127.0.0.1:${address.port}/v1`, model: 'fixture-model', hasKey: true};
    const result = await createRunner(profile, 'local-fixture-only', runtime)({directory: os.tmpdir(), readOnly: true, prompt: 'Use the film workbench project tool', workbenchGuide: 'Only use verified workbench functions.', workbenchTools: [{name: 'projects.get', description: 'Read a project', input: {type: 'object', properties: {projectId: {type: 'string'}}, required: ['projectId']}}]});
    assert.deepEqual(JSON.parse(result.text), {kind: 'tool', action: 'projects.get', input: '{"projectId":"project-1"}', message: '', attachments: 'none'});
    assert.equal(result.usageTokens, 15);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].store, false);
    // `parallel_tool_calls` 由本轮下发的工具契约动态决定：
    // `projects.get` 没有 mutates / approval / core 标记，是可并行的只读工具，
    // 因此本轮允许它与其它只读工具同批返回。
    assert.equal(requests[0].parallel_tool_calls, true);
    assert.match(JSON.stringify(requests[0].input), /Only use verified workbench functions/);
    assert.equal((requests[0].tools as Array<Record<string, unknown>>)[0].name, 'projects_get');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
