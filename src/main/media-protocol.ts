import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

const mediaTypes: Record<string, string> = {
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.mov': 'video/quicktime',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
};

function byteRange(value: string | null, size: number): { start: number; end: number } | undefined {
  if (!value) return undefined;
  const match = /^bytes=(\d+)-(\d*)$/.exec(value.trim());
  if (!match) return { start: -1, end: -1 };
  const start = Number(match[1]);
  const requestedEnd = match[2] ? Number(match[2]) : size - 1;
  const end = Math.min(requestedEnd, size - 1);
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && start <= end
    ? { start, end }
    : { start: -1, end: -1 };
}

/** Serve local media with byte ranges so Chromium can stream and seek video files. */
export async function localMediaResponse(filename: string, rangeHeader: string | null): Promise<Response> {
  const info = await stat(filename);
  if (!info.isFile()) return new Response('Not found', { status: 404 });
  const range = byteRange(rangeHeader, info.size);
  if (range?.start === -1) {
    return new Response(null, {
      status: 416,
      headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${info.size}` },
    });
  }
  const headers = {
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
    'Content-Type': mediaTypes[path.extname(filename).toLowerCase()] || 'application/octet-stream',
  };
  if (!range) {
    return new Response(Readable.toWeb(createReadStream(filename)) as unknown as BodyInit, {
      status: 200,
      headers: { ...headers, 'Content-Length': String(info.size) },
    });
  }
  return new Response(Readable.toWeb(createReadStream(filename, range)) as unknown as BodyInit, {
    status: 206,
    headers: {
      ...headers,
      'Content-Length': String(range.end - range.start + 1),
      'Content-Range': `bytes ${range.start}-${range.end}/${info.size}`,
    },
  });
}
