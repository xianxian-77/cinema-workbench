import { promises as fs } from 'node:fs';
import {prepareImageReferencesForInlineUpload} from './image-reference-transport';
import type { ImageGenerationInput, ImageResult, ProductionExecutionSettings } from '../../shared/production-types';
import { grsaiParameters } from '../../shared/image-settings';
import { boundedBytes, httpUrl, SubmissionRejectedError, SubmissionUnknownError } from './image-http';
import {saveGeneratedImagePng} from './image-result-file';

type ImageSettings = ProductionExecutionSettings['image'];

export function grsaiEndpoint(baseUrl: string, operation: 'generate' | 'result'): URL {
  const url = httpUrl(baseUrl);
  url.pathname = url.pathname.replace(/\/(?:v1(?:\/api(?:\/(?:generate|result))?)?)\/?$/, '').replace(/\/$/, '') + '/v1/api/' + operation;
  url.search = '';
  url.hash = '';
  return url;
}

function detail(value: unknown, key: string): string {
  const message = typeof value === 'string' ? value : value && typeof value === 'object' && 'message' in value ? String(value.message) : '图片服务请求失败';
  return message.split(key).join('[隐藏]').slice(0, 500);
}

async function readResult(response: Response, key: string): Promise<Record<string, any>> {
  const text = (await boundedBytes(new Response(response.body, { status: 200 }), 1024 * 1024)).toString();
  let result: Record<string, any>;
  try { result = JSON.parse(text); }
  catch { throw new Error(`Grsai 返回了非 JSON 内容（${response.status}）`); }
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Grsai 返回格式无效');
  if ((!response.ok || result.error) && !(result.id && ['failed', 'violation'].includes(result.status))) {
    if (response.status >= 500) throw new Error(`Grsai 服务暂时异常（${response.status}），无法确认请求结果`);
    throw new SubmissionRejectedError(`Grsai 接口错误（${response.status}）：${detail(result.error || result.message, key)}`);
  }
  return result;
}

async function saveResult(result: Record<string, any>, outputDir: string, key: string, signal: AbortSignal): Promise<ImageResult> {
  const remoteId = typeof result.id === 'string' && result.id.trim() ? result.id : undefined;
  if (!remoteId) throw new SubmissionUnknownError('Grsai 未返回任务编号，请核对服务端记录后再重试');
  const progress = Number.isFinite(result.progress) ? Math.max(0, Math.min(100, result.progress)) : undefined;
  if (['failed', 'violation'].includes(result.status)) return { status: 'failed', remoteId, progress, error: detail(result.error || (result.status === 'violation' ? '请求未通过服务审核' : '生成失败'), key) };
  if (result.status !== 'succeeded') return { status: 'pending', remoteId, progress, ...(!['running', 'queued', 'pending'].includes(result.status) ? {error: '服务返回未知状态，已保留原任务编号，请重新查询。'} : {}) };
  try {
    const imageUrl = result.results?.[0]?.url;
    if (typeof imageUrl !== 'string') throw new Error('生成成功但尚无图片地址');
    const bytes = await boundedBytes(await fetch(httpUrl(imageUrl), { signal, redirect: 'error' }));
    signal.throwIfAborted();
    const filePath=await saveGeneratedImagePng(bytes,outputDir);
    return { status: 'completed', remoteId, filePath, progress: 100 };
  } catch (error) {
    return { status: 'pending', remoteId, progress, error: `原图片已生成，文件尚未保存：${detail((error as Error).message, key)}。请查询原任务，无需重新生成。` };
  }
}

export async function grsaiGenerate(input: ImageGenerationInput, settings: ImageSettings, key: string, replyType: 'async' | 'json' = 'async'): Promise<ImageResult> {
  const aspectRatio = settings.aspectRatio || '16:9';
  const parameters = grsaiParameters(settings, aspectRatio);
  const endpoint = grsaiEndpoint(settings.baseUrl, 'generate');
  const originals: Buffer[] = [];
  for (const filename of input.references) {
    const stat = await fs.stat(filename);
    if (stat.size > 50 * 1024 * 1024) throw new Error('参考图片超过 50 MB');
    const original=await fs.readFile(filename);
    if(original.length>50*1024*1024)throw new Error('参考图片超过 50 MB');
    originals.push(original);
  }
  const prepared=await prepareImageReferencesForInlineUpload(originals,50*1024*1024,50000000,input.signal);
  const images=prepared.map(image=>`data:${image.mimeType};base64,${image.bytes.toString('base64')}`);
  const signal = AbortSignal.any([AbortSignal.timeout(300000), ...(input.signal ? [input.signal] : [])]);
  signal.throwIfAborted();
  let result: Record<string, any>;
  try {
    result = await readResult(await fetch(endpoint, {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: settings.model, prompt: input.prompt, images, ...parameters, replyType }),
      signal, redirect: 'error',
    }), key);
  } catch (error) {
    if (error instanceof SubmissionRejectedError) throw error;
    throw new SubmissionUnknownError(`Grsai 提交结果无法确认：${detail((error as Error).message, key)}。请核对服务端记录，避免重复计费。`);
  }
  // Return the ID before attempting downloads so a restart can query the same generation.
  if (replyType === 'async' && result.status === 'succeeded' && result.id) return { status: 'pending', remoteId: String(result.id), progress: 100 };
  return saveResult(result, input.outputDir, key, signal);
}

export async function grsaiQuery(remoteId: string, outputDir: string, settings: ImageSettings, key: string, abort?: AbortSignal): Promise<ImageResult> {
  const endpoint = grsaiEndpoint(settings.baseUrl, 'result');
  endpoint.searchParams.set('id', remoteId);
  const signal = AbortSignal.any([AbortSignal.timeout(90000), ...(abort ? [abort] : [])]);
  const result = await readResult(await fetch(endpoint, { headers: { Authorization: `Bearer ${key}` }, signal, redirect: 'error' }), key);
  if (result.id !== remoteId) throw new Error('Grsai 查询返回的任务编号不匹配，未采用此结果');
  return saveResult(result, outputDir, key, signal);
}
