import { createDecipheriv, randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

interface Encryption { url: string; iv?: Buffer; }
interface HlsSegment { url: string; start: number; duration: number; sequence: number; encryption?: Encryption; discontinuity: boolean; }
interface HlsPlaylist { segments: HlsSegment[]; duration: number; }
export interface CachedHlsSource {
  duration: number;
  inputs: Array<{ filename: string; seconds: number }>;
  downloadedSegments: number;
  downloadedBytes: number;
  cleanup(): Promise<void>;
}
const limits = { manifestBytes: 2 * 1024 * 1024, segmentBytes: 32 * 1024 * 1024, totalBytes: 256 * 1024 * 1024, segments: 600, playlistSegments: 20000 };

function remoteUrl(value: string, parent?: string): URL {
  const url = new URL(value, parent);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('HLS 地址必须为不含账号密码的 HTTP 或 HTTPS 链接');
  if (parent?.startsWith('https:') && url.protocol !== 'https:') throw new Error('HLS 拒绝将 HTTPS 传输降为 HTTP');
  url.hash = '';
  return url;
}

function attributes(value: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of value.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) result[match[1]] = match[2].replace(/^"|"$/g, '');
  return result;
}

export function parseHlsPlaylist(contents: string, baseUrl: string): HlsPlaylist {
  if (!contents.trimStart().startsWith('#EXTM3U')) throw new Error('HLS 服务返回的不是有效播放清单');
  if (!/#EXT-X-ENDLIST\s*(?:\r?\n|$)/.test(contents)) throw new Error('暂不支持直播或未结束的 HLS 清单，请使用已完成影片');
  if (/#EXT-X-BYTERANGE:|#EXT-X-MAP:|#EXT-X-I-FRAMES-ONLY|#EXT-X-GAP/.test(contents)) throw new Error('暂不支持 HLS 字节区间、fMP4 初始化段或缺失分片，请改用普通 MPEG-TS 点播源或本地视频');
  const sequenceText = contents.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)?.[1] || '0';
  let sequence = Number(sequenceText);
  if (!Number.isSafeInteger(sequence) || sequence < 0) throw new Error('HLS 分片序号无效');
  let duration = 0;
  let pendingDuration: number | undefined;
  let encryption: Encryption | undefined;
  let discontinuity = false;
  const segments: HlsSegment[] = [];
  for (const original of contents.split(/\r?\n/)) {
    const line = original.trim();
    if (line.startsWith('#EXTINF:')) {
      pendingDuration = Number(line.slice(8).split(',')[0]);
      if (!Number.isFinite(pendingDuration) || pendingDuration <= 0 || pendingDuration > 120) throw new Error('HLS 分片时长无效或超过 120 秒');
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const key = attributes(line.slice(11));
      if (key.METHOD === 'NONE') encryption = undefined;
      else {
        if (key.METHOD !== 'AES-128' || key.KEYFORMAT && key.KEYFORMAT !== 'identity' || !key.URI) throw new Error('暂不支持此 HLS 加密格式，仅支持普通 AES-128 点播分片');
        if (key.IV && !/^0x[a-f0-9]{32}$/i.test(key.IV)) throw new Error('HLS AES-128 初始向量无效');
        encryption = { url: remoteUrl(key.URI, baseUrl).href, iv: key.IV ? Buffer.from(key.IV.slice(2), 'hex') : undefined };
      }
    } else if (line === '#EXT-X-DISCONTINUITY') discontinuity = true;
    else if (line && !line.startsWith('#')) {
      if (pendingDuration === undefined) throw new Error('HLS 分片缺少时长');
      segments.push({ url: remoteUrl(line, baseUrl).href, start: duration, duration: pendingDuration, sequence: sequence++, encryption, discontinuity });
      duration += pendingDuration;
      pendingDuration = undefined;
      discontinuity = false;
      if (segments.length > limits.playlistSegments || duration > 24 * 60 * 60) throw new Error('HLS 影片超出 20000 分片或 24 小时上限，请缩小来源');
    }
  }
  if (!segments.length || pendingDuration !== undefined) throw new Error('HLS 清单为空或末段不完整');
  return { segments, duration };
}

export async function cacheHlsSamples(url: string, directory: string, selectTimes: (duration: number) => number[], signal: AbortSignal, progress: (message: string) => void): Promise<CachedHlsSource> {
  signal.throwIfAborted();
  const controller = new AbortController();
  const combined = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(5 * 60 * 1000)]);
  let downloadedBytes = 0;
  async function download(target: string, maximum: number): Promise<{ bytes: Buffer; url: string }> {
    let current = remoteUrl(target);
    for (let redirects = 0; redirects <= 5; redirects++) {
      combined.throwIfAborted();
      let response: Response;
      try { response = await fetch(current, { redirect: 'manual', signal: AbortSignal.any([combined, AbortSignal.timeout(20000)]) }); }
      catch (error) {
        if (combined.aborted) throw error;
        const cause = (error as { cause?: { code?: string } }).cause?.code;
        throw new Error(`HLS HTTPS 读取失败（${current.hostname}${cause ? `，${cause}` : ''}）：${error instanceof Error ? error.message : String(error)}`);
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get('location');
        if (!location || redirects === 5) throw new Error('HLS 重定向过多或缺少目标地址');
        current = remoteUrl(location, current.href);
        continue;
      }
      if (!response.ok || response.status === 206) { await response.body?.cancel(); throw new Error(`HLS 文件读取失败（${current.hostname}，HTTP ${response.status}）`); }
      if (Number(response.headers.get('content-length')) > maximum) { await response.body?.cancel(); throw new Error('HLS 文件超过单项大小上限'); }
      const reader = response.body?.getReader();
      if (!reader) throw new Error('HLS 文件响应为空');
      const chunks: Buffer[] = [];
      let length = 0;
      try {
        while (true) {
          combined.throwIfAborted();
          const part = await reader.read();
          if (part.done) break;
          length += part.value.length;
          downloadedBytes += part.value.length;
          if (length > maximum || downloadedBytes > limits.totalBytes) throw new Error('HLS 采样缓存超过大小上限（单段 32 MB、合计 256 MB），请减少帧数或范围');
          chunks.push(Buffer.from(part.value));
        }
      } finally { await reader.cancel().catch(() => undefined); }
      if (!length) throw new Error('HLS 文件为空');
      return { bytes: Buffer.concat(chunks), url: current.href };
    }
    throw new Error('HLS 重定向失败');
  }
  async function playlist(target: string, visited = new Set<string>()): Promise<HlsPlaylist> {
    if (visited.size >= 4 || visited.has(target)) throw new Error('HLS 主清单嵌套过深或循环');
    visited.add(target);
    const result = await download(target, limits.manifestBytes);
    const contents = result.bytes.toString('utf8').replace(/^\uFEFF/, '');
    if (!contents.trimStart().startsWith('#EXTM3U')) throw new Error('HLS 服务返回的不是有效播放清单');
    const lines = contents.split(/\r?\n/).map(line => line.trim());
    const variants = lines.flatMap((line, index) => {
      if (!line.startsWith('#EXT-X-STREAM-INF:')) return [];
      const info = attributes(line.slice(18));
      const uri = lines[index + 1];
      if (!uri || uri.startsWith('#')) throw new Error('HLS 主清单缺少播放地址');
      const codecs=info.CODECS?.split(',').map(codec=>codec.trim().toLowerCase());
      const audioOnly=Boolean(!info.RESOLUTION && codecs?.length && codecs.every(codec=>/^(?:mp4a|ac-3|ec-3|opus|vorbis|flac|alac|mha1|mhm1)(?:\.|$)/.test(codec)));
      return [{ url: remoteUrl(uri, result.url).href, height: Number(info.RESOLUTION?.split('x')[1]) || 0, bandwidth: Number(info.BANDWIDTH) || 0, audioOnly }];
    });
    if (variants.length) {
      if (variants.length > 100) throw new Error('HLS 主清单分支过多');
      const videoVariants=variants.filter(variant=>!variant.audioOnly);
      if(!videoVariants.length) throw new Error('HLS 主清单只有音频，无法抽取视频参考帧');
      const candidates = videoVariants.filter(variant => !variant.height || variant.height <= 1080);
      const selected = (candidates.length ? candidates : videoVariants).sort((first, second) => second.height - first.height || second.bandwidth - first.bandwidth)[0];
      return playlist(selected.url, visited);
    }
    return parseHlsPlaylist(contents, result.url);
  }
  const folder = path.join(directory, `.hls-${randomUUID()}`);
  const cleanup = async () => { controller.abort(); await rm(folder, { recursive: true, force: true }); };
  try {
    const source = await playlist(remoteUrl(url).href);
    const times = selectTimes(source.duration);
    if (times.length > 300 || !times.length || times.some(time => !Number.isFinite(time) || time < 0 || time >= source.duration)) throw new Error('HLS 采样时间无效或超过 300 帧');
    const windows = times.map(seconds => {
      const index = source.segments.findIndex(segment => segment.start + segment.duration > seconds + 0.00001);
      const first = index > 0 && !source.segments[index].discontinuity ? index - 1 : index;
      return { first, last: index };
    });
    const selected = [...new Set(windows.flatMap(window => Array.from({ length: window.last - window.first + 1 }, (_, index) => window.first + index)))];
    if (selected.length > limits.segments) throw new Error('HLS 采样超过 600 个分片，请减少帧数');
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const keys = new Map<string, Promise<Buffer>>();
    let cursor = 0;
    let complete = 0;
    const workers = await Promise.allSettled(Array.from({ length: Math.min(2, selected.length) }, async () => {
      while (cursor < selected.length) {
        combined.throwIfAborted();
        const index = selected[cursor++];
        const segment = source.segments[index];
        let bytes = (await download(segment.url, limits.segmentBytes)).bytes;
        if (segment.encryption) {
          const encryption = segment.encryption;
          let key = keys.get(encryption.url);
          if (!key) { key = download(encryption.url, 16).then(result => { if (result.bytes.length !== 16) throw new Error('HLS AES-128 密钥长度无效'); return result.bytes; }); keys.set(encryption.url, key); }
          const iv = encryption.iv || Buffer.alloc(16);
          if (!encryption.iv) iv.writeBigUInt64BE(BigInt(segment.sequence), 8);
          const decipher = createDecipheriv('aes-128-cbc', await key, iv);
          try { bytes = Buffer.concat([decipher.update(bytes), decipher.final()]); }
          catch { throw new Error('HLS AES-128 解密失败，分片或密钥无效'); }
        }
        combined.throwIfAborted();
        await writeFile(path.join(folder, `segment-${index}.ts`), bytes, { flag: 'wx', mode: 0o600 });
        progress(`已缓存采样分片 ${++complete}/${selected.length}`);
      }
    }).map(promise => promise.catch(error => { controller.abort(); throw error; })));
    const failure = workers.find((worker): worker is PromiseRejectedResult => worker.status === 'rejected');
    if (failure) throw failure.reason;
    const inputs = [];
    for (const [index, window] of windows.entries()) {
      combined.throwIfAborted();
      const segments = source.segments.slice(window.first, window.last + 1);
      const filename = path.join(folder, `sample-${index}.m3u8`);
      const contents = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...segments.map(segment => segment.duration)))}`, '#EXT-X-MEDIA-SEQUENCE:0', ...segments.flatMap((segment, offset) => [`#EXTINF:${segment.duration},`, `segment-${window.first + offset}.ts`]), '#EXT-X-ENDLIST', ''].join('\n');
      await writeFile(filename, contents, { flag: 'wx', mode: 0o600 });
      inputs.push({ filename, seconds: times[index] - source.segments[window.first].start });
    }
    return { duration: source.duration, inputs, downloadedSegments: selected.length, downloadedBytes, cleanup };
  } catch (error) { await cleanup(); throw error; }
}
