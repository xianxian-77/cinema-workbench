import { createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { httpUrl } from "./adapters";
import type { WechatReply } from "../../shared/production-types";

export const officialWechatBase = "https://ilinkai.weixin.qq.com";
export const wechatCdnBase = "https://novac2c.cdn.weixin.qq.com/c2c";
export const wechatMediaLimit = 100 * 1024 * 1024;

const wechatTextLimit = 2000;
const textSegmenter = new Intl.Segmenter("zh", { granularity: "grapheme" });

function splitWechatText(text: string, limit: number): string[] {
  const segments = Array.from(textSegmenter.segment(text), ({ segment }) => segment.length > limit ? Array.from(segment) : [segment]).flat();
  const chunks: string[] = [];
  let start = 0;
  while (start < segments.length) {
    let end = start;
    let chunk = "";
    const boundaries = new Map<number, number>();
    while (end < segments.length && chunk.length + segments[end].length <= limit) {
      chunk += segments[end++];
      boundaries.set(chunk.length, end);
    }
    if (end < segments.length) {
      for (const pattern of [/\r?\n[ \t]*\r?\n/g, /\r\n|\n|\r/g, /[。！？；][”’」』）】》"']*/g]) {
        let splitAt = 0;
        for (const match of chunk.matchAll(pattern)) {
          const position = match.index + match[0].length;
          if (position >= limit / 2 && boundaries.has(position)) splitAt = position;
        }
        if (splitAt) {
          end = boundaries.get(splitAt)!;
          chunk = chunk.slice(0, splitAt);
          break;
        }
      }
    }
    chunks.push(chunk);
    start = end;
  }
  return chunks;
}

function wechatProjectTitle(value: string): string {
  let title = "";
  for (const { segment } of textSegmenter.segment(value.replace(/\r\n|\r|\n/g, " "))) {
    if (title.length + segment.length > 120) break;
    title += segment;
  }
  return title.trim() || "当前项目";
}

export function wechatTextParts(reply: Pick<WechatReply, "text" | "textChunks">, projectTitle?: string): string[] {
  const supplied = reply.textChunks?.some((value) => value.trim()) ? reply.textChunks : undefined;
  let source = (supplied || [reply.text]).filter((value) => value.length);
  if (supplied && source.length > 1) {
    const headings = source.map((value) => value.match(/^(?:项目：([^\n]+) · )?第 (\d+) \/ 共 (\d+) 段\n/));
    if (headings.every((heading, index) => heading && Number(heading[2]) === index + 1 && Number(heading[3]) === source.length && heading[1] === headings[0]?.[1])) {
      projectTitle ??= headings[0]![1];
      source = source.map((value, index) => value.slice(headings[index]![0].length));
    }
  }
  if (source.length < 2 && (source[0]?.length || 0) <= wechatTextLimit) return source;
  const title = projectTitle === undefined ? undefined : wechatProjectTitle(projectTitle);
  const heading = (index: number, total: number) => `${title === undefined ? "" : `项目：${title} · `}第 ${index} / 共 ${total} 段\n`;
  let count = source.length;
  let chunks: string[];
  do {
    const limit = wechatTextLimit - heading(count, count).length;
    chunks = source.flatMap((value) => splitWechatText(value, limit));
    if (chunks.length === count) break;
    count = chunks.length;
  } while (true);
  return chunks.map((value, index) => heading(index + 1, chunks.length) + value);
}

export function encryptWechatMedia(bytes: Buffer, key: Buffer): Buffer {
  const cipher = createCipheriv("aes-128-ecb", key, null);
  return Buffer.concat([cipher.update(bytes), cipher.final()]);
}

export function decryptWechatMedia(bytes: Buffer, key: Buffer): Buffer {
  const cipher = createDecipheriv("aes-128-ecb", key, null);
  return Buffer.concat([cipher.update(bytes), cipher.final()]);
}

export function wechatServiceUrl(value: string): string {
  const url = httpUrl(value);
  if (url.protocol !== "https:" || !url.hostname.endsWith(".weixin.qq.com")) {
    throw new Error("微信服务地址必须属于官方 weixin.qq.com 域名");
  }
  return url.origin;
}

export function wechatCdnUrl(value: string): URL {
  const url = httpUrl(value);
  if (url.protocol !== "https:" || !url.hostname.endsWith(".weixin.qq.com")) {
    throw new Error("微信媒体地址不属于官方服务");
  }
  return url;
}

export function wechatMediaKey(item: Record<string, any> | undefined): string | undefined {
  const media = item?.image_item?.media || item?.video_item?.media || item?.file_item?.media;
  return media?.encrypt_query_param ? `media:${media.encrypt_query_param}` : undefined;
}

export function wechatReplyMarker(reply: WechatReply): string {
  return reply.projectId
    ? `[项目:${reply.projectId}${reply.assetId ? ` 素材:${reply.assetId}` : ""}${reply.revisionId ? ` 版本:${reply.revisionId}` : ""}${reply.shotId ? ` 镜头:${reply.shotId}` : ""}${reply.taskId ? ` 任务:${reply.taskId}` : ""}]`
    : "";
}

export function wechatTextKey(value: string): string {
  return `text:${createHash("sha256").update(value.trim()).digest("hex")}`;
}

export function wechatItemText(item: Record<string, any> | undefined): string {
  return String(item?.text_item?.text || item?.voice_item?.text || "").slice(0, 100000);
}

export function wechatImageExtension(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return ".png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return ".jpg";
  if (/^GIF8[79]a/.test(bytes.subarray(0, 6).toString("ascii"))) return ".gif";
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return ".webp";
  return undefined;
}

export function inboundWechatAesKey(media: Record<string, any>, image?: Record<string, any>): Buffer | undefined {
  if (image?.aeskey) {
    if (typeof image.aeskey !== "string" || !/^[a-f\d]{32}$/i.test(image.aeskey)) {
      throw new Error("微信图片解密参数无效，请重新发送");
    }
    return Buffer.from(image.aeskey, "hex");
  }
  if (!media.aes_key) return undefined;
  if (typeof media.aes_key !== "string" || media.aes_key.length > 128 || !/^[A-Za-z\d+/]+={0,2}$/.test(media.aes_key)) {
    throw new Error("微信附件解密参数无效，请重新发送");
  }
  const decoded = Buffer.from(media.aes_key, "base64");
  if (decoded.length === 16) return decoded;
  if (decoded.length === 32 && /^[a-f\d]{32}$/i.test(decoded.toString("ascii"))) {
    return Buffer.from(decoded.toString("ascii"), "hex");
  }
  throw new Error("微信附件解密参数无效，请重新发送");
}
