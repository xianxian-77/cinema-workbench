import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localMediaResponse } from '../src/main/media-protocol';

test('local media responses support video byte ranges and seeking', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'media-protocol-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'clip.mp4');
  await fs.writeFile(filename, Buffer.from('0123456789'));

  const partial = await localMediaResponse(filename, 'bytes=2-5');
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('accept-ranges'), 'bytes');
  assert.equal(partial.headers.get('content-range'), 'bytes 2-5/10');
  assert.equal(partial.headers.get('content-length'), '4');
  assert.equal(partial.headers.get('content-type'), 'video/mp4');
  assert.equal(Buffer.from(await partial.arrayBuffer()).toString(), '2345');

  const openEnded = await localMediaResponse(filename, 'bytes=6-');
  assert.equal(openEnded.status, 206);
  assert.equal(Buffer.from(await openEnded.arrayBuffer()).toString(), '6789');

  const invalid = await localMediaResponse(filename, 'bytes=12-');
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), 'bytes */10');
});
