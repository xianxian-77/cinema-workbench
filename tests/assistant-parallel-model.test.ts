/**
 * 模型接口侧的并行边界。
 *
 * 这一层决定「一轮能不能返回多个原生函数调用」，
 * 因此这里锁定三件事：
 *
 *  1. 本轮存在可并行的只读工具时，请求体里 `parallel_tool_calls` 为 true；
 *  2. 本轮只有写操作/需确认的工具时，`parallel_tool_calls` 为 false；
 *  3. 一轮里返回多个 function_call 时，逐项做名称合法化，
 *     并把它们编码成一批交给宿主；单个调用仍然编码成单决策 JSON。
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp, rm} from 'node:fs/promises';
import {createRunner, providerProbe} from '../src/main/core/model';

import {createModelGateway} from '../src/main/model-gateway';
import {DEFAULT_VIDEO_CODEX_SETTINGS} from '../src/shared/video-codex-settings';

const runtimePaths = {codex: '/usr/bin/true', python: '/usr/bin/true', ffmpeg: '/usr/bin/true', ffprobe: '/usr/bin/true', ytdlp: '/usr/bin/true'};

type Captured = {url: string; body: Record<string, unknown>};

function stubFetch(response: Record<string, unknown> | ((request: Captured) => Record<string, unknown>)) {
  const captured: Captured[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const request = {url: String(url), body: JSON.parse(String(init?.body || '{}')) as Record<string, unknown>};
    captured.push(request);
    const reply = typeof response === 'function' ? response(request) : response;
    return new Response(JSON.stringify(reply), {status: 200, headers: {'Content-Type': 'application/json'}});
  }) as typeof globalThis.fetch;
  return {captured, restore: () => {globalThis.fetch = original;}};
}

const guide = '工作台运行手册';

test('存在可并行的只读工具时开启 parallel_tool_calls', async () => {
  const stub = stubFetch({output: [{type: 'message', content: [{type: 'output_text', text: 'ok'}]}]});
  try {
    const runner = createRunner({baseUrl: 'https://models.example/v1', model: 'm'} as never, 'key', runtimePaths);
    await runner({directory: '/tmp', prompt: 'p', workbenchGuide: guide, workbenchTools: [
      {name: 'projects.get', description: 'd', input: {}, mutates: false, approval: false, core: false},
    ]});
    assert.equal(stub.captured[0].body.parallel_tool_calls, true);
  } finally {stub.restore();}
});

test('本轮只有写操作与需确认的工具时不开启 parallel_tool_calls', async () => {
  const stub = stubFetch({output: [{type: 'message', content: [{type: 'output_text', text: 'ok'}]}]});
  try {
    const runner = createRunner({baseUrl: 'https://models.example/v1', model: 'm'} as never, 'key', runtimePaths);
    await runner({directory: '/tmp', prompt: 'p', workbenchGuide: guide, workbenchTools: [
      {name: 'scripts.save', description: 'd', input: {}, mutates: true, approval: false, core: false},
      {name: 'assets.adopt', description: 'd', input: {}, mutates: true, approval: true, core: false},
      {name: 'skills.write', description: 'd', input: {}, mutates: false, approval: false, core: true},
    ]});
    assert.equal(stub.captured[0].body.parallel_tool_calls, false);
  } finally {stub.restore();}
});

test('一轮里返回多个 function_call 时编码成一批，并把合法化后的名字映射回原工具名', async () => {
  const stub = stubFetch({output: [
    {type: 'function_call', name: 'projects_get', arguments: '{"scope":"all"}'},
    {type: 'function_call', name: 'shots_list', arguments: '{}'},
  ]});
  try {
    const runner = createRunner({baseUrl: 'https://models.example/v1', model: 'm'} as never, 'key', runtimePaths);
    const result = await runner({directory: '/tmp', prompt: 'p', workbenchGuide: guide, workbenchTools: [
      {name: 'projects.get', description: 'd', input: {}, mutates: false, approval: false, core: false},
      {name: 'shots.list', description: 'd', input: {}, mutates: false, approval: false, core: false},
    ]});
    assert.deepEqual(result.toolCalls, [
      {action: 'projects.get', input: '{"scope":"all"}'},
      {action: 'shots.list', input: '{}'},
    ]);
    // 批次本身也是一段 JSON，宿主据此复原这一批。
    assert.deepEqual(JSON.parse(result.text), {kind: 'tools', calls: result.toolCalls});
  } finally {stub.restore();}
});

test('单个 function_call 仍然编码成单决策 JSON，旧行为不变', async () => {
  const stub = stubFetch({output: [{type: 'function_call', name: 'shots_list', arguments: '{}'}]});
  try {
    const runner = createRunner({baseUrl: 'https://models.example/v1', model: 'm'} as never, 'key', runtimePaths);
    const result = await runner({directory: '/tmp', prompt: 'p', workbenchGuide: guide, workbenchTools: [
      {name: 'shots.list', description: 'd', input: {}, mutates: false, approval: false, core: false},
    ]});
    assert.equal(result.toolCalls, undefined);
    assert.deepEqual(JSON.parse(result.text), {kind: 'tool', action: 'shots.list', input: '{}', message: '', attachments: 'none'});
  } finally {stub.restore();}
});

test('批里的未知工具名被拒绝，不会被悄悄忽略', async () => {
  const stub = stubFetch({output: [
    {type: 'function_call', name: 'projects_get', arguments: '{}'},
    {type: 'function_call', name: 'not_a_tool', arguments: '{}'},
  ]});
  try {
    const runner = createRunner({baseUrl: 'https://models.example/v1', model: 'm'} as never, 'key', runtimePaths);
    await assert.rejects(
      runner({directory: '/tmp', prompt: 'p', workbenchGuide: guide, workbenchTools: [
        {name: 'projects.get', description: 'd', input: {}, mutates: false, approval: false, core: false},
      ]}),
      /未知工作台工具/,
    );
  } finally {stub.restore();}
});

const chatProfile = {baseUrl: 'https://models.example/v1', model: 'chat-model', textProtocol: 'chat-completions' as const, hasKey: true};
const readTool = {name: 'projects.get', description: '读取项目', input: {type: 'object', properties: {id: {type: 'string'}}, required: ['id']}, mutates: false};
const chatReply = (message: Record<string, unknown>) => ({choices: [{index: 0, finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message: {role: 'assistant', ...message}}]});
const chatCall = (name: string, args: string, id = 'call-1') => ({id, type: 'function', function: {name, arguments: args}});

test('Chat Completions 的助手请求携带图片、结构与工具，并保留多次调用的顺序', async t => {
  const args = ['{"id":"second"}', '{"id":"first"}'];
  const stub = stubFetch(chatReply({content: null, tool_calls: args.map((input, index) => chatCall('projects_get', input, 'call-' + index))}));
  t.after(stub.restore);
  const runner = createRunner(chatProfile, 'fixture-key', runtimePaths);
  const schema = {type: 'object', properties: {message: {type: 'string'}}, required: ['message']};
  const answer = await runner({directory: tmpdir(), prompt: '查看这张图', workbenchGuide: guide, workbenchTools: [readTool], schema,
    images: [path.resolve('tests/fixtures/creative-workspace-assets/coast.png')]});
  assert.equal(stub.captured.length, 1);
  const {url, body} = stub.captured[0];
  assert.equal(url, 'https://models.example/v1/chat/completions');
  assert.equal(body.model, chatProfile.model);
  assert.equal(body.parallel_tool_calls, true);
  assert.ok(!('input' in body));
  const messages = body.messages as Array<{role: string; content: unknown}>;
  assert.deepEqual(messages.map(message => message.role), ['system', 'user']);
  assert.ok(JSON.stringify(messages[0].content).includes(guide));
  const input = messages[1].content as Array<{type: string; text?: string; image_url?: {url: string}}>;
  assert.deepEqual(input.map(part => part.type), ['text', 'image_url']);
  assert.equal(input[0].text, '查看这张图');
  assert.match(input[1].image_url!.url, /^data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+$/);
  const format = body.response_format as {type: string; json_schema?: {schema: unknown}};
  assert.equal(format.type, 'json_schema');
  assert.deepEqual(format.json_schema?.schema, schema);
  const tools = body.tools as Array<{type: string; function: {name: string; parameters: unknown}}>;
  assert.equal(tools.length, 1);
  assert.equal(tools[0].type, 'function');
  assert.equal(tools[0].function.name, 'projects_get');
  assert.deepEqual(tools[0].function.parameters, readTool.input);
  const calls = args.map(input => ({action: readTool.name, input}));
  assert.deepEqual(answer.toolCalls, calls);
  assert.deepEqual(JSON.parse(answer.text), {kind: 'tools', calls});
});

test('Chat Completions 在归集多个调用时拒绝其中的未知工具', async t => {
  const stub = stubFetch(chatReply({content: null, tool_calls: [chatCall('projects_get', '{}'), chatCall('unknown_action', '{}', 'call-2')]}));
  t.after(stub.restore);
  const runner = createRunner(chatProfile, 'fixture-key', runtimePaths);
  await assert.rejects(runner({directory: tmpdir(), prompt: '查看项目', workbenchGuide: guide, workbenchTools: [readTool]}), /未知工作台工具/);
});

test('Chat Completions 可以在带工具和空工具两种助手请求中直接返回结构化问候', async t => {
  const decision = {kind: 'complete', action: '', input: '{}', message: '你好', attachments: 'none'};
  const stub = stubFetch(chatReply({content: JSON.stringify(decision)}));
  t.after(stub.restore);
  const runner = createRunner(chatProfile, 'fixture-key', runtimePaths);
  for (const available of [[readTool], []]) {
    const reply = await runner({directory: tmpdir(), prompt: '你好', workbenchGuide: guide, workbenchTools: available});
    assert.deepEqual(JSON.parse(reply.text), decision);
    assert.equal(reply.toolCalls, undefined);
  }
  assert.deepEqual(stub.captured.map(request => request.url), [chatProfile.baseUrl + '/chat/completions', chatProfile.baseUrl + '/chat/completions']);
});

test('文字模型设置的 Chat 文字与工具测试请求当前接口并验证真实工具调用', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'studio-chat-provider-probe-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const stub = stubFetch(({body}) => {
    const messages = JSON.stringify(body.messages);
    const tools = body.tools as Array<{function: {name: string}}> | undefined;
    if (!tools?.length) return chatReply({content: 'STUDIO_OK'});
    assert.deepEqual(tools.map(tool => tool.function.name), ['studio_probe']);
    const token = messages.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i)?.[0];
    assert.ok(token, '工具探针必须包含本轮标识');
    if (stub.captured.length === 3) return chatReply({content: JSON.stringify({kind: 'tool', action: 'studio_probe', input: JSON.stringify({token}), message: '', attachments: 'none'})});
    return chatReply({content: null, tool_calls: [chatCall('studio_probe', JSON.stringify({token}))]});
  });
  t.after(stub.restore);
  const text = await providerProbe('text', chatProfile, 'fixture-key', runtimePaths, directory);
  assert.equal(text.passed, true, text.detail);
  const native = await providerProbe('tools', chatProfile, 'fixture-key', runtimePaths, directory);
  assert.equal(native.passed, true, native.detail);
  const proseOnly = await providerProbe('tools', chatProfile, 'fixture-key', runtimePaths, directory);
  assert.equal(proseOnly.passed, false, '仅回显标识不足以证明接口支持工具');
  assert.equal(stub.captured.length, 3);
  assert.ok(stub.captured.every(request => request.url === chatProfile.baseUrl + '/chat/completions'));
});

test('video feedback sends the configured model and reasoning effort without changing regular conversations', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'video-codex-model-'));
  const stub = stubFetch({output: [{type:'message', content:[{type:'output_text',text:'ok'}]}]});
  t.after(async () => {stub.restore(); await rm(dir, {recursive:true,force:true});});
  const ordinary = {baseUrl:'https://models.example/v1', model:'ordinary', hasKey:true};
  let video = {...DEFAULT_VIDEO_CODEX_SETTINGS, hasKey:true};
  const gateway = createModelGateway({
    dataDir:dir, resourcesDir:dir, isClosed:()=>false,
    runner:async()=>createRunner(ordinary,'ordinary-test',runtimePaths),
    connection:async()=>({profile:ordinary,key:'ordinary-test'}),
    videoCodex:async()=>({profile:video,key:'video-test',runner:createRunner(video,'video-test',runtimePaths)}),
  });
  const opts = {workbenchGuide:guide,workbenchTools:[{name:'projects.get',description:'查询',input:{}}]};
  await gateway.runConversation(dir,'普通对话',undefined,opts);
  await gateway.runConversation(dir,'视频复看',undefined,{...opts,modelScope:'video-codex'});
  video = {...video,baseUrl:'https://other.example/v1',model:'custom',reasoningEffort:'low'};
  await gateway.runConversation(dir,'继续复看',undefined,{...opts,modelScope:'video-codex'});
  assert.deepEqual(stub.captured.map(({url,body})=>[url,body.model,body.reasoning]),[
    ['https://models.example/v1/responses','ordinary',undefined],
    ['https://api.teamorouter.com/v1/responses','gpt-6.2-astra',{effort:'high'}],
    ['https://other.example/v1/responses','custom',{effort:'low'}],
  ]);
});
