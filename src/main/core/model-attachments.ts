import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import sharp, {type Sharp} from 'sharp';
import {sha256} from './files';
import {BoundedCache} from './bounded-cache';

const MIN_TRANSPORT_BYTES = 160 * 1024;
const CACHE_VERSION = 'lossless-webp-v1';
const verifiedCopies=new BoundedCache<string,boolean>(64);

export async function withAttachmentImage<T>(image:Sharp,signal:AbortSignal|undefined,operation:(image:Sharp)=>Promise<T>):Promise<T> {
  const abort=()=>{image.destroy();};
  try {
    signal?.throwIfAborted();
    signal?.addEventListener('abort',abort,{once:true});
    const result=await operation(image);
    signal?.throwIfAborted();
    return result;
  } catch(error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort',abort);
    image.destroy();
  }
}

// Metadata() does not expose every PNG colour declaration or APNG control chunk.
// Keep those sources intact even when the decoder reports a single sRGB frame.
function plainPng(original: Buffer): boolean {
  for (let offset = 8; offset + 12 <= original.length;) {
    const length = original.readUInt32BE(offset);
    const type = original.toString('ascii', offset + 4, offset + 8);
    if (offset + 12 + length > original.length) return false;
    if (['iCCP', 'gAMA', 'cHRM', 'cICP', 'mDCV', 'cLLI', 'acTL', 'fcTL', 'fdAT'].includes(type)) return false;
    if (type === 'IEND') return true;
    offset += 12 + length;
  }
  return false;
}

/** Transport only: never resize or replace the source used by media generation. */
export async function prepareLosslessAttachment(source: string, cacheDirectory: string, signal?:AbortSignal): Promise<string> {
  let temporary: string | undefined;
  try {
    signal?.throwIfAborted();
    const stat = await fs.stat(source);
    signal?.throwIfAborted();
    if (!stat.isFile() || stat.size <= MIN_TRANSPORT_BYTES) return source;
    // Use one immutable read for encoding and comparison if the original is replaced concurrently.
    const original = await fs.readFile(source,{signal});
    signal?.throwIfAborted();
    if(!original.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return source;
    const sourceHash=sha256(original);
    const target = path.join(cacheDirectory, `${CACHE_VERSION}-${sourceHash}.webp`);
    let cached:Buffer|undefined;
    try {cached=await fs.readFile(target,{signal});} catch {signal?.throwIfAborted();}
    signal?.throwIfAborted();
    const identity=(encoded:Buffer)=>`${sourceHash}:${sha256(encoded)}`;
    if(cached&&verifiedCopies.get(identity(cached)))return target;
    const metadata = await withAttachmentImage(sharp(original),signal,image=>image.metadata());
    // Preserve uncommon colour/orientation/animation semantics by using the original unchanged.
    if (metadata.format !== 'png' || !plainPng(original) || metadata.depth !== 'uchar' || metadata.space !== 'srgb' ||
        metadata.icc || (metadata.orientation && metadata.orientation !== 1) ||
        (metadata.pages || 1) !== 1 || !metadata.width || !metadata.height ||
        metadata.width > 16383 || metadata.height > 16383) return source;
    const pixels = await withAttachmentImage(sharp(original),signal,image=>image.ensureAlpha().raw().toBuffer({resolveWithObject: true}));
    const equivalent = async (encoded: Buffer): Promise<boolean> => {
      if (encoded.length >= original.length) return false;
      signal?.throwIfAborted();
      const info = await withAttachmentImage(sharp(encoded),signal,image=>image.metadata());
      if (info.format !== 'webp' || info.width !== metadata.width || info.height !== metadata.height ||
          (info.pages || 1) !== 1 || info.icc || info.orientation && info.orientation !== 1) return false;
      const decoded = await withAttachmentImage(sharp(encoded),signal,image=>image.ensureAlpha().raw().toBuffer({resolveWithObject: true}));
      return decoded.info.width === pixels.info.width && decoded.info.height === pixels.info.height &&
        decoded.info.channels === pixels.info.channels && decoded.data.equals(pixels.data);
    };
    try {if (cached&&await equivalent(cached)){verifiedCopies.set(identity(cached),true);return target;}} catch {signal?.throwIfAborted(); /* Rebuild a missing or damaged cache. */ }
    const encoded = await withAttachmentImage(sharp(original),signal,image=>image.webp({lossless: true, effort: 4}).toBuffer());
    // Some encoders discard invisible RGB in fully transparent pixels. Equality is required too.
    if (!await equivalent(encoded)) return source;
    await fs.mkdir(cacheDirectory, {recursive: true, mode: 0o700});
    signal?.throwIfAborted();
    temporary = `${target}.${randomUUID()}.tmp`;
    await fs.writeFile(temporary, encoded, {mode: 0o600,signal});
    signal?.throwIfAborted();
    await fs.rename(temporary, target);
    temporary = undefined;
    signal?.throwIfAborted();
    verifiedCopies.set(identity(encoded),true);
    return target;
  } catch {
    signal?.throwIfAborted();
    // An optimisation failure must not remove a reference or prevent the normal request.
    return source;
  } finally {
    if (temporary) await fs.rm(temporary, {force: true}).catch(() => {});
  }
}

/** Serial conversion bounds memory while retaining every reference and its original numbering. */
export async function prepareLosslessAttachments(images: string[], cacheDirectory: string, signal?:AbortSignal): Promise<string[]> {
  const prepared: string[] = [];
  signal?.throwIfAborted();
  for (const source of images) {
    signal?.throwIfAborted();
    prepared.push(await prepareLosslessAttachment(source, cacheDirectory,signal));
  }
  return prepared;
}
