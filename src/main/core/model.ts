import type {ModelUsage,ModelTimingObserver} from '../../shared/model-metrics';
import type {ModelExecutionOptions} from '../../shared/model-execution';
import {timeModelPhase} from './model-timing';
import type {UserInput, CodexOptions} from '@openai/codex-sdk';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import type {ModelProfile, ProviderTestResult} from '../../shared/types';
import {ensure, sha256} from './files';
import {conversationFile, conversationIdentity, conversationNeedsRefresh, missingConversation, readConversationCheckpoint, withConversation, writeConversation, type ConversationCheckpoint} from './conversation';
import {prepareLosslessAttachments,withAttachmentImage} from './model-attachments';
import {isParallelAssistantAction, type ParallelToolCall} from '../../shared/assistant-parallel';
import {modelExecutionPolicy} from './model-execution-policy';
import type {FrameRequestLimits} from '../../shared/frame-request-limits';

export type RuntimePaths = Omit<import('../runtime').RuntimePaths, 'dreamina' | 'dreaminaCanvas'>;
export interface RunRequest extends ModelExecutionOptions {
  frameRequestLimits?: FrameRequestLimits;
  directory: string; prompt: string; images?: string[]; signal?: AbortSignal;
  onTiming?:ModelTimingObserver;
  schema?: unknown; log?: (text: string) => void;
  readOnly?: boolean; conversationConfigDirectory?: string;
  continuationPrompt?: string;
  conversationVersion?: string;
  restartConversation?: boolean;
  /**
   * 本轮下发给模型的原生函数列表。
   *
   * `mutates` / `approval` / `core` 三个标记决定这个工具能不能与其它
   * 只读工具放进同一个并行批：模型接口侧据此决定是否开启并行调用，
   * 宿主侧据此决定这一批能不能整体并行执行。
   */
  workbenchTools?: Array<{name: string; description: string; input: unknown; mutates?: boolean; approval?: boolean; core?: boolean}>;
  workbenchGuide?: string;
}
export interface RunResult {
  text: string;
  nativeToolAction?: string;
  usageTokens: number;
  usage?: ModelUsage;
  /**
   * 原生函数调用路径返回的一批调用。
   *
   * 只有一轮里出现**多个** function_call 时才存在；
   * 单个调用仍然走 `text` 里的单决策 JSON，旧行为完全不变。
   */
  toolCalls?: ParallelToolCall[];
}
export type Runner = (request: RunRequest) => Promise<RunResult>;

/**
 * 附件图片的最大边长。
 *
 * 训练任务一次会附上十几张 1920×1080 的抽帧原图（每张几百 KB），
 * 同一批帧会在生成轮、每个独立试跑和评估轮里反复附上，
 * 附件体积因此远大于 prompt 文本。
 *
 * 视觉模型判断构图、光影、色彩并不需要原始分辨率，
 * 而**原图始终留在工作区**，模型随时可以按路径读取真正的原文件，
 * 因此这里只压缩「随消息附上的这份副本」，不删任何证据。
 */
export const ATTACHMENT_MAX_EDGE = 1280;
/** 超过这个体积的附件才需要重新编码；小图直接原样附上。 */
export const ATTACHMENT_MAX_BYTES = 160 * 1024;

/** 把一张图压成适合随消息附上的副本；返回副本路径或原始路径。 */
export async function prepareAttachment(source: string, cacheDirectory: string, signal?:AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {stat = await fs.stat(source);}
  catch {signal?.throwIfAborted();return source;}
  signal?.throwIfAborted();
  if (!stat.isFile() || stat.size <= ATTACHMENT_MAX_BYTES) return source;
  let width = 0;
  let height = 0;
  try {
    const metadata = await withAttachmentImage(sharp(source),signal,image=>image.metadata());
    width = metadata.width || 0;
    height = metadata.height || 0;
  } catch {signal?.throwIfAborted();return source;}
  if (!width || !height || Math.max(width, height) <= ATTACHMENT_MAX_EDGE) return source;
  await fs.mkdir(cacheDirectory, {recursive: true, mode: 0o700});
  signal?.throwIfAborted();
  // 缓存键必须由**内容**决定：同一路径下的文件可能被重新生成，
  // 用路径做键会让缓存返回过期的画面，那等于篡改证据。
  let original:Buffer;
  try {original = await fs.readFile(source,{signal});}
  catch(error){signal?.throwIfAborted();throw error;}
  signal?.throwIfAborted();
  const digest = sha256(original);
  const target = path.join(cacheDirectory, `${digest.slice(0, 40)}.jpg`);
  const existing = await fs.stat(target).then(info => info.isFile() && info.size > 0).catch(() => false);
  signal?.throwIfAborted();
  if (existing) return target;
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const encoded = await withAttachmentImage(sharp(source),signal,image=>image.rotate().resize(ATTACHMENT_MAX_EDGE, ATTACHMENT_MAX_EDGE, {fit: 'inside', withoutEnlargement: true}).jpeg({quality: 82}).toBuffer());
    await fs.writeFile(temporary, encoded, {mode: 0o600,signal});
    signal?.throwIfAborted();
    await fs.rename(temporary, target);
    signal?.throwIfAborted();
  } catch {
    await fs.rm(temporary, {force: true}).catch(() => undefined);
    signal?.throwIfAborted();
    return source;
  }
  return target;
}

type TextProtocol = NonNullable<ModelProfile['frameProtocol']>;
export function resolveTextProtocol(baseUrl: string, configured?: TextProtocol): TextProtocol {
  const path = baseUrl.trim().replace(/\/$/, '');
  if (path.endsWith('/chat/completions')) return 'chat-completions';
  if (path.endsWith('/responses')) return 'responses';
  return configured ?? 'responses';
}

export function normalizeEndpoint(value: string): string {
  const url = new URL(value.trim());
  ensure(['https:', 'http:'].includes(url.protocol) && !url.username && !url.password, '请输入有效的 HTTP(S) API 地址，不要在地址中放密钥');
  ensure(!url.search && !url.hash, 'API 地址不能包含查询参数或片段');
  url.pathname = url.pathname.replace(/\/(?:responses|chat\/completions)\/?$/, '').replace(/\/$/, '');
  return url.toString().replace(/\/$/, '');
}
export function normalizeHttpUrl(value: string, label = '网址'): string {
  const url = new URL(value.trim());
  ensure(['https:', 'http:'].includes(url.protocol) && !url.username && !url.password, `${label}必须是有效的 HTTP(S) 地址，且不能包含账号信息`);
  return url.toString();
}
export function redact(text: string, secret?: string): string {
  let result = String(text);
  if (secret) result = result.split(secret).join('[密钥已隐藏]');
  return result.replace(/\b(?:sk-proj-|sk-ant-api)[A-Za-z0-9_-]{10,}\b/g, '[密钥已隐藏]')
    .replace(/(Authorization\s*[:=]\s*Bearer\s+)\S+/gi, '$1[已隐藏]');
}
function networkError(error: unknown, endpoint: string): Error {
  const failure = error as Error & {cause?: {code?: string; message?: string}};
  if (failure.name === 'TimeoutError' || failure.name === 'AbortError')
    return new Error(`模型接口 ${endpoint} 请求超时。请检查网络、代理和服务端响应时间。`);
  const code = failure.cause?.code;
  const detail = code ? `（${code}）` : '';
  return new Error(`无法连接模型接口 ${endpoint}${detail}。请检查 API 地址、网络、代理或 TLS 证书；若服务在 NAS/局域网，请确认本机可访问该地址。`);
}
async function runWorkbenchDecision(request: RunRequest, baseUrl: string, profile: ModelProfile, key: string, protocol: TextProtocol): Promise<RunResult> {
  const {model, reasoningEffort} = profile;
  const tools = request.workbenchTools || [];
  const names = new Map(tools.map(tool => [tool.name.replace(/[^a-zA-Z0-9_-]/g, '_'), tool.name]));
  ensure(names.size === tools.length, '工作台工具名称冲突');
  // 本轮是否允许并行调用。
  //
  // 只有当本轮下发的原生函数里**存在可并行的只读工具**时才开：
  // 否则模型就算返回多个调用，宿主也会因为混入了写操作而整批降级为串行，
  // 这时候开着并行只是让模型多返回一个注定被拆开的调用。
  //
  // 安全边界不靠模型自觉：这里的 `isParallelAssistantAction` 只认工具契约里的
  // `mutates` / `approval` / `core` 标记，宿主侧还会用同一把尺子再判一次。
  const parallelCandidates = tools.filter(tool => isParallelAssistantAction(tool.name, tool));
  const parallelToolCalls = parallelCandidates.length > 0;
  const chat = protocol === 'chat-completions';
  const content: Array<Record<string, unknown>> = [{type: chat ? 'text' : 'input_text', text: request.prompt}];
  for (const file of request.images || []) {
    const image = await sharp(file).rotate().resize(1600, 1600, {fit: 'inside', withoutEnlargement: true}).jpeg({quality: 85}).toBuffer();
    const imageUrl = `data:image/jpeg;base64,${image.toString('base64')}`;
    content.push(chat ? {type: 'image_url', image_url: {url: imageUrl}} : {type: 'input_image', image_url: imageUrl});
  }
  const functions = tools.map(tool => ({name: tool.name.replace(/[^a-zA-Z0-9_-]/g, '_'), description: tool.description, parameters: tool.input, strict: false}));
  const format = {name:'workbench_decision', schema:request.schema, strict:false};
  const guide = request.workbenchGuide || '';
  const payload = chat ? {
    model, ...(reasoningEffort ? {reasoning_effort: reasoningEffort} : {}), messages: [{role: 'system', content: guide}, {role:'user', content}], stream:false,
    ...(functions.length ? {tools: functions.map(fn => ({type:'function', function:fn})), parallel_tool_calls:parallelToolCalls} : {}),
    ...(request.schema ? {response_format:{type:'json_schema', json_schema:format}} : {}),
  } : {
    model, ...(reasoningEffort ? {reasoning: {effort: reasoningEffort}} : {}), input: [{role:'developer', content:[{type:'input_text', text:guide}]}, {role:'user', content}],
    stream:false, store:false, parallel_tool_calls:parallelToolCalls, tools:functions.map(fn => ({type:'function', ...fn})),
    ...(request.schema ? {text:{format:{type:'json_schema', ...format}}} : {}),
  };
  const signal = request.signal ? AbortSignal.any([request.signal, AbortSignal.timeout(20 * 60 * 1000)]) : AbortSignal.timeout(20 * 60 * 1000);
  const endpoint = baseUrl + (chat ? '/chat/completions' : '/responses');
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method:'POST', redirect:'error', headers:{'Content-Type':'application/json', Authorization:`Bearer ${key}`},
      body:JSON.stringify(payload), signal,
    });
  } catch (error) {
    if (request.signal?.aborted) throw error;
    throw networkError(error, endpoint);
  }
  const data = await modelResponse(response, key, protocol);
  const output = Array.isArray(data.output) ? data.output as Array<Record<string, unknown>> : [];
  const message = chat ? chatMessage(data) : undefined;
  const calls = message ? (message.tool_calls || []).map(call => {
    ensure(call?.type === 'function' && call.function, '无效的模型工具调用');
    return call.function;
  }) : output.filter(item => item.type === 'function_call');
  const mapped = calls.map(call => {
    const action = names.get(String(call.name || ''));
    ensure(action, `模型调用了未知工作台工具：${redact(String(call.name || ''), key)}`);
    ensure(typeof call.arguments === 'string', '模型工具参数不是 JSON 字符串');
    return {action, input:redact(call.arguments, key)};
  });
  let text = message ? message.content || '' : responseText(data);
  if (mapped.length === 1) {
    text = JSON.stringify({kind:'tool', ...mapped[0], message:'', attachments:'none'});
  } else if (mapped.length > 1) {
    text = JSON.stringify({kind:'tools', calls:mapped});
  }
  ensure(text.trim(), '模型没有返回操作或文字结果');
  request.log?.(redact(text.slice(0, 1500), key));
  const usage = data.usage as Record<string, unknown> | undefined;
  const usageTokens = Number((chat ? usage?.prompt_tokens : usage?.input_tokens) || 0) + Number((chat ? usage?.completion_tokens : usage?.output_tokens) || 0);
  return {text:redact(text, key), usageTokens, ...(mapped.length === 1 ? {nativeToolAction:mapped[0].action} : {}),
    ...(mapped.length > 1 ? {toolCalls:mapped} : {})};
}

function blockedTrainingCommand(command: string): boolean {
  const value = command.toLowerCase();
  if (value.includes('/applications')) return true;
  if (/(^|[\s/'"(])blender(?:[\s/'".)]|$)/.test(value)) return true;
  if (/(^|[\s/'"(])(?:krita|photoshop|after\s*effects)(?:[\s/'".)]|$)/.test(value)) return true;
  if (/(^|[\s/'"(])(?:open|osascript)(?:[\s/'".)]|$)/.test(value) && /(?:-a\s+|tell\s+application|\.app\b)/.test(value)) return true;
  return false;
}

export function createRunner(profile: ModelProfile, key: string, runtime: RuntimePaths): Runner {
  ensure(profile.model.trim(), '请填写模型名称');
  const baseUrl = normalizeEndpoint(profile.baseUrl);
  const protocol = resolveTextProtocol(profile.baseUrl, profile.textProtocol);
  const config: NonNullable<CodexOptions['config']> = {
    model_provider: 'skill_studio',
    model_providers: {skill_studio: {name: 'Skill Studio', base_url: baseUrl, env_key: 'SKILL_STUDIO_MODEL_API_KEY', wire_api: 'responses', supports_websockets: false}},
    analytics: {enabled: false},
    history: {persistence: 'none'},
    web_search: 'disabled'
  };
  const environment: Record<string, string> = {};
  const windows = process.platform === 'win32';
  const hostVariables = windows ? ['SystemRoot', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'ComSpec', 'PATHEXT'] : [];
  for (const name of ['HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL', 'SSL_CERT_FILE', 'SSL_CERT_DIR', ...hostVariables]) {
    if (process.env[name]) environment[name] = process.env[name]!;
  }
  const systemBin = environment.SystemRoot && path.join(environment.SystemRoot, 'System32');
  const systemPaths = windows
    ? (systemBin ? [systemBin, path.join(systemBin, 'WindowsPowerShell', 'v1.0')] : [])
    : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  environment.PATH = [...new Set([path.dirname(runtime.python), path.dirname(runtime.ffmpeg), ...systemPaths])].join(path.delimiter);
  if (windows) environment.PYTHONIOENCODING = 'utf-8';
  environment.STUDIO_PYTHON = runtime.python;
  environment.SKILL_STUDIO_MODEL_API_KEY = key;
  return async request => {
    request.signal?.throwIfAborted();
    if (request.workbenchTools?.length || (protocol === 'chat-completions' && request.workbenchGuide)) {
      ensure(request.workbenchGuide, '工作台会话缺少运行手册');
      return runWorkbenchDecision(request, baseUrl, profile, key, protocol);
    }
    if (protocol === 'chat-completions' && request.readOnly) {
      // HTTP calls are independent. The full prompt carries the current workflow state.
      return runWorkbenchDecision({...request, workbenchGuide:'按用户要求回复；有输出格式时按指定结构返回。'}, baseUrl, profile, key, protocol);
    }
    ensure(runtime.codex && await fs.stat(runtime.codex).then(info => info.isFile()).catch(() => false), '内置执行器不可用，请检查依赖状态');
    request.signal?.throwIfAborted();
    const {Codex} = await import('@openai/codex-sdk');
    request.signal?.throwIfAborted();
    const policy = modelExecutionPolicy(request);
    const planningConfig = {...config, features: policy.features};
    await fs.mkdir(policy.configDirectory, {recursive: true, mode: 0o700});
    request.signal?.throwIfAborted();
    const childEnvironment = {...environment, CODEX_HOME: policy.configDirectory};
    const codex = new Codex({codexPathOverride: runtime.codex, config: planningConfig, env: childEnvironment});
    const threadOptions = {model: profile.model, modelReasoningEffort: profile.reasoningEffort, workingDirectory: request.directory, skipGitRepoCheck: true, sandboxMode: policy.sandboxMode, approvalPolicy: 'never' as const, networkAccessEnabled: false, webSearchMode: 'disabled' as const};
    const executionGuard = new AbortController();
    const deadline = AbortSignal.timeout((request.frameRequestLimits?.timeoutMinutes ?? 20) * 60 * 1000);
    const signal = AbortSignal.any([
      ...(request.signal ? [request.signal] : []),
      executionGuard.signal,
      deadline,
    ]);
    const identity = conversationIdentity(baseUrl, profile.model, request.directory, request.conversationVersion);
    const standaloneAssetPlan=request.executionContext?.workload==='asset-plan'&&!request.continuationPrompt&&!request.conversationVersion;
    const checkpoint = request.readOnly&&!standaloneAssetPlan ? conversationFile(request.conversationConfigDirectory!, identity) : undefined;
    // 附件副本放在工作区内的 .studio/ 目录下：
    //   1. codex 子进程的沙箱只允许读工作区内的文件，副本必须在里面；
    //   2. .studio 已被 fileList 排除，不会被 copyTree/createPackage 带进正式技能包。
    // 缓存键由内容决定，同一张原图在多轮之间可以复用同一份副本。
    const attachmentCache = path.join(request.directory, '.studio', 'attachments');
    // Only autonomous training workers can reopen the original to inspect fine detail.
    // Read-only writers cannot reopen originals: use only smaller, pixel-identical transport copies.
    const images = await timeModelPhase('attachments',request.onTiming,async()=>{
      if(request.readOnly)return prepareLosslessAttachments(request.images || [], attachmentCache,signal);
      const prepared:string[]=[];
      for(const source of request.images || []){
        signal.throwIfAborted();
        prepared.push(await prepareAttachment(source,attachmentCache,signal));
      }
      return prepared;
    });
    signal.throwIfAborted();
    const execute = async (saved?: ConversationCheckpoint): Promise<RunResult> => {
      signal.throwIfAborted();
      const threadId = saved?.threadId;
      const thread = threadId ? codex.resumeThread(threadId, threadOptions) : codex.startThread(threadOptions);
      const prompt = (threadId && request.continuationPrompt ? request.continuationPrompt : request.prompt) + (request.readOnly ? '' : `\n\n运行 Python 脚本时使用随包解释器 ${JSON.stringify(runtime.python)}（环境变量 STUDIO_PYTHON）；不要使用登录 shell 重置后的系统 python3。随包解释器包含 PyYAML，格式校验失败应保留实际错误。`);
      const input: UserInput[] = [{type: 'text', text: prompt}, ...images.map(file => ({type: 'local_image' as const, path: file}))];
      try {
      const stream = await thread.runStreamed(input, {signal, outputSchema: request.schema});
      let text = '';
      let usageTokens = 0;
      let completed = false;
      const usage:ModelUsage={inputTokens:0,outputTokens:0,cachedInputTokens:0};
      let activeThreadId = threadId;
      const budget = {turns: (saved?.turns || 0) + 1, submittedCharacters: (saved?.submittedCharacters || 0) + prompt.length, inputTokens: saved?.inputTokens || 0};
      for await (const event of stream.events) {
        if (event.type === 'thread.started') {
          activeThreadId = event.thread_id;
          if (checkpoint) await writeConversation(checkpoint, identity, activeThreadId, budget);
        }
        if (event.type === 'error') throw new Error(redact(event.message, key));
        if (event.type === 'turn.failed') throw new Error(redact(event.error.message, key));
        if (event.type === 'turn.completed') {
          completed = true;
          usageTokens += event.usage.input_tokens + event.usage.output_tokens;
          usage.inputTokens+=event.usage.input_tokens;usage.outputTokens+=event.usage.output_tokens;usage.cachedInputTokens!+=(event.usage as {cached_input_tokens?:number}).cached_input_tokens||0;
          budget.inputTokens = event.usage.input_tokens;
          if (checkpoint && activeThreadId) await writeConversation(checkpoint, identity, activeThreadId, budget);
        }
        if ((event.type === 'item.started' || event.type === 'item.updated') && event.item.type === 'command_execution' && blockedTrainingCommand(event.item.command)) {
          executionGuard.abort();
          request.log?.('检测到训练任务的桌面应用命令，已请求中断；执行事件检测不替代操作系统沙箱。');
          throw new Error('训练任务禁止启动 Blender 或其他桌面应用；请仅使用工作区文件和内置命令完成验证');
        }
        if (event.type === 'item.completed') {
          if (event.item.type === 'agent_message') {text = event.item.text; request.log?.(redact(text.slice(0, 1500), key));}
          if (event.item.type === 'file_change') request.log?.(`文件更新：${event.item.changes.map(change => change.path).join('、')}`);
          if (event.item.type === 'command_execution') request.log?.(`执行步骤${event.item.status === 'failed' ? '失败' : '完成'}：${redact(event.item.command.slice(0, 160), key)}`);
          if (event.item.type === 'error') request.log?.(redact(event.item.message, key));
        }
      }
      ensure(completed, '内置执行器未确认本轮完成，已保留写入文件；请检查日志后重试');
      ensure(text.trim(), '模型没有返回结果，请检查模型是否兼容 Responses 和流式工具调用');
      return {text: redact(text, key), usageTokens,usage};
      } catch (error) {
        if (deadline.aborted && !request.signal?.aborted && !executionGuard.signal.aborted) throw new Error('本次模型执行超过 20 分钟，已中断；已写入的文件保留，继续时会先核对已有样本并补齐剩余步骤。');
        if (request.signal?.aborted) throw request.signal.reason || new Error('任务已停止，已写入的文件保留');
        throw error;
      }
    };
    if (!checkpoint) return timeModelPhase('response',request.onTiming,()=>execute());
    return timeModelPhase('response',request.onTiming,()=>withConversation(checkpoint, signal, async () => {
      const saved = request.restartConversation ? undefined : await readConversationCheckpoint(checkpoint, identity);
      const refresh = saved && conversationNeedsRefresh(saved);
      if (refresh) request.log?.('项目会话已按上下文预算重建，保留当前目标、计划、任务和待核对记录。');
      try { return await execute(refresh ? undefined : saved); }
      catch (error) {
        if (!saved || refresh || signal.aborted || !missingConversation(error)) throw error;
        await fs.rm(checkpoint, {force: true});
        request.log?.('项目会话记录已失效，已根据保存的目标、产物和操作记录重建上下文。');
        return execute();
      }
    }));
  };
}
async function modelResponse(response: Response, key: string, protocol: TextProtocol): Promise<Record<string, unknown>> {
  const body = await response.text();
  if (!response.ok) throw Object.assign(new Error(`模型接口返回 ${response.status}：${redact(body.slice(0, 600), key)}`), {status: response.status, headers: response.headers});
  try {return JSON.parse(body);} catch {throw new Error(`模型接口未返回有效的 ${protocol === 'responses' ? 'Responses' : 'Chat Completions'} JSON`);}
}

type ChatMessage = {content?:string|null; refusal?:string; tool_calls?:Array<{type:string; function:{name:unknown; arguments:unknown}}>};
function chatMessage(data: Record<string, unknown>): ChatMessage {
  const choices = data.choices as Array<{message?:ChatMessage; finish_reason?:string}> | undefined;
  const choice = choices?.[0];
  ensure(choice?.message && ['stop','tool_calls'].includes(choice.finish_reason || ''), '模型回复未完整结束');
  ensure(!choice.message.refusal, '模型拒绝了本次请求');
  ensure(choice.message.content == null || typeof choice.message.content === 'string', '模型回复文字格式无效');
  ensure(choice.message.tool_calls == null || Array.isArray(choice.message.tool_calls), '模型工具调用格式无效');
  return choice.message;
}

function responseText(data: Record<string, unknown>): string {
  if (typeof data.output_text === 'string') return data.output_text;
  return ((data.output || []) as {content?: {type: string; text?: string}[]}[]).flatMap(item => item.content || []).filter(item => item.type === 'output_text').map(item => item.text || '').join('\n');
}
export async function providerProbe(kind: ProviderTestResult['kind'], profile: ModelProfile, key: string, runtime: RuntimePaths, directory: string, options: {signal?: AbortSignal; throwOnFailure?: boolean} = {}): Promise<ProviderTestResult> {
  try {
    ensure(profile.model && key, '请先保存模型地址、名称和 API Key');
    const base = normalizeEndpoint(profile.baseUrl);
    const protocol = resolveTextProtocol(profile.baseUrl, profile.textProtocol);
    if (protocol === 'chat-completions') {
      return await probeChatModel(kind, profile, key, runtime, directory, options.signal);
    }
    if (kind === 'generation') {
      const timeout = AbortSignal.timeout(90000);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      try {
        signal.throwIfAborted();
        await fs.mkdir(directory, {recursive: true});
        const result = await createRunner(profile, key, runtime)({
          directory, signal, readOnly: true, restartConversation: true,
          conversationConfigDirectory: path.join(directory, 'codex'),
          prompt: 'Respond with exactly STUDIO_OK',
        });
        ensure(/^STUDIO_OK[.!。\s]*$/.test(result.text.trim()), '模型未返回 STUDIO_OK，生成连接测试未通过');
        return {kind, passed: true, detail: '内置 Codex 只读流式连接已通过。仅验证最小文字请求，尚未验证完整 Skill、多图请求或即梦服务。'};
      } catch (error) {
        if (options.signal?.aborted) throw options.signal.reason || error;
        if (timeout.aborted) throw new Error('生成连接测试等待超过 90 秒，已中断；内置 Codex 未完成最小请求，尚未涉及图片或即梦提交。请检查模型服务响应与网络连接。');
        const detail = /idle timeout waiting for SSE/i.test(String(error)) ? '等待模型流式响应超时' : (error instanceof Error ? error.message : String(error));
        throw new Error(`生成连接测试失败：${redact(detail, key)}。尚未涉及图片或即梦提交。`);
      }
    }
    if (kind === 'tools') {
      await fs.mkdir(directory, {recursive: true});
      const token = randomUUID();
      const file = `probe-${token}.txt`;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 90000);
      try {
        await createRunner(profile, key, runtime)({directory, signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal, prompt: `这是一个最小工具调用兼容测试。请使用你的文件或命令工具在当前目录创建 ${file}，文件内容必须恰好为 ${token}。不要仅在对话中给出代码。完成后简短确认。`});
        ensure((await fs.readFile(path.join(directory, file), 'utf8')).trim() === token, '模型未完成实际文件操作，工具调用测试未通过');
        return {kind, passed: true, detail: '内置执行器已通过该接口完成实际文件写入，流式工具调用可用。'};
      } finally {clearTimeout(timeout); await fs.rm(path.join(directory, file), {force: true}).catch(() => {});}
    }
    let input: unknown = 'Respond with exactly STUDIO_OK';
    if (kind === 'vision') {
      const image = await sharp({create: {width: 64, height: 64, channels: 3, background: '#e93030'}}).png().toBuffer();
      input = [{role: 'user', content: [{type: 'input_text', text: 'Inspect the attached solid-color image. Is the predominant color red or blue? Respond with exactly RED or BLUE.'}, {type: 'input_image', image_url: `data:image/png;base64,${image.toString('base64')}`}]}];
    }
    const timeout = AbortSignal.timeout(60000);
    let response: Response;
    try {
      response = await fetch(`${base}/responses`, {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: `Bearer ${key}`}, body: JSON.stringify({model: profile.model, input, stream: false, store: false}), signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout});
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw networkError(error, base + '/responses');
    }
    const body = await response.text();
    if (!response.ok) throw Object.assign(new Error(`接口返回 ${response.status}：${redact(body.slice(0, 300), key)}`), {status: response.status, headers: response.headers});
    let parsed: Record<string, unknown>;
    try {parsed = JSON.parse(body);} catch {throw new Error('接口未返回 Responses JSON；请确认接口协议与地址');}
    const text = responseText(parsed).trim();
    const expected = kind === 'vision' ? /^RED[.!。\s]*$/i : /^STUDIO_OK[.!。\s]*$/;
    ensure(expected.test(text), `${kind === 'vision' ? '图片识别' : '文字'}结果不符合测试要求：${text.slice(0, 150) || '空响应'}`);
    return {kind, passed: true, detail: kind === 'vision' ? '模型正确识别测试图片的主色，可继续验证电影视觉任务。' : '普通 Responses 文字请求已通过；创作流程还需单独测试生成连接。'};
  } catch (error) {
    if (options.throwOnFailure) throw error;
    return {kind, passed: false, detail: redact((error as Error).message, key)};
  }
}

async function probeChatModel(kind: ProviderTestResult['kind'], profile: ModelProfile, key:string, runtime:RuntimePaths, directory:string, signal?:AbortSignal): Promise<ProviderTestResult> {
  const deadline = AbortSignal.timeout(90000);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  requestSignal.throwIfAborted();
  if (kind === 'tools') {
    const token = randomUUID();
    const result = await createRunner(profile, key, runtime)({
      directory, signal:requestSignal, workbenchGuide:'调用指定工具进行连接测试。',
      prompt:`请调用 studio_probe，并传入 token ${token}。`,
      workbenchTools:[{name:'studio_probe', description:'返回连接测试标识', input:{type:'object', properties:{token:{type:'string'}}, required:['token'], additionalProperties:false}}],
    });
    ensure(result.nativeToolAction === 'studio_probe', '模型未按要求调用测试工具');
    const choice = JSON.parse(result.text);
    ensure(choice.kind === 'tool' && choice.action === 'studio_probe' && JSON.parse(choice.input).token === token, '模型未按要求调用测试工具');
    return {kind, passed:true, detail:'文字模型已返回正确的工作台工具调用。'};
  }
  let content: string | Array<Record<string, unknown>> = 'Respond with exactly STUDIO_OK';
  if (kind === 'vision') {
    const png = await sharp({create:{width:64,height:64,channels:3,background:'#e93030'}}).png().toBuffer();
    content = [{type:'text',text:'Is this image red or blue? Respond with exactly RED or BLUE.'}, {type:'image_url',image_url:{url:`data:image/png;base64,${png.toString('base64')}`}}];
  }
  if (kind === 'generation') content = 'Return JSON with exactly one field "ok" set to true.';
  const endpoint = normalizeEndpoint(profile.baseUrl) + '/chat/completions';
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method:'POST', redirect:'error', headers:{'Content-Type':'application/json', Authorization:`Bearer ${key}`}, signal:requestSignal,
      body:JSON.stringify({model:profile.model, messages:[{role:'user',content}], stream:false, ...(kind === 'generation' ? {response_format:{type:'json_object'}} : {})}),
    });
  } catch (error) {
    requestSignal.throwIfAborted();
    throw networkError(error, endpoint);
  }
  const text = chatMessage(await modelResponse(response, key, 'chat-completions')).content?.trim() || '';
  const passed = kind === 'generation' ? JSON.parse(text).ok === true : (kind === 'vision' ? /^RED[.!。\s]*$/i : /^STUDIO_OK[.!。\s]*$/).test(text);
  ensure(passed, '模型返回的测试结果不正确');
  return {kind, passed:true, detail:kind === 'vision' ? '模型正确识别了测试图片。' : kind === 'generation' ? '模型已按要求生成结构化结果。' : '文字模型连接成功。'};
}
