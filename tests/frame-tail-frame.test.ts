import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import sharp from 'sharp';
import {extractVideoTailFrame, extractVideoFrameAt, videoFrameTimeline} from '../src/main/production/frame/video-tail-frame';

const run=promisify(execFile),ffmpeg=path.resolve('resources/runtime/bin/ffmpeg'),ffprobe=path.resolve('resources/runtime/bin/ffprobe');
async function fixture(t:{after:(fn:()=>Promise<void>)=>void}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'frame-tail-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const filename=path.join(root,'input.mp4'),output=path.join(root,'tail.png');
  return {root,filename,output,extract:(signal=new AbortController().signal)=>extractVideoTailFrame({ffmpeg,ffprobe,filename,output,signal}),
    make:(args:string[])=>run(ffmpeg,['-hide_banner','-v','error','-y',...args,'-c:v','libx264','-pix_fmt','yuv420p',filename])};
}
const color=(name:string,duration=1,fps=10)=>['-f','lavfi','-i',`color=c=${name}:s=160x90:r=${fps}:d=${duration}`];
async function average(filename:string){return (await sharp(filename).stats()).channels.map(channel=>channel.mean);}

test('tail capture skips real trailing black frames and retains the latest visible frame at full dimensions',async t=>{
  const f=await fixture(t);
  await f.make([...color('red'),...color('blue',.1),...color('black',1.5),'-filter_complex','[0:v][1:v][2:v]concat=n=3:v=1:a=0']);
  const result=await f.extract(),rgb=await average(f.output);
  assert(rgb[2]>200&&rgb[0]<30);assert(Math.abs(result.seconds-1)<.001);assert.equal(result.skippedBlackFrames,15);
  const info=await sharp(f.output).metadata();assert.equal(info.width,160);assert.equal(info.height,90);
});

test('normal ending returns the actual final decoded frame, including a final one-frame color change',async t=>{
  const f=await fixture(t);
  await f.make([...color('red'),...color('blue',1/30,30),'-filter_complex','[0:v]fps=30[a];[a][1:v]concat=n=2:v=1:a=0']);
  const result=await f.extract(),rgb=await average(f.output);
  assert(rgb[2]>200&&rgb[0]<30);assert.equal(result.skippedBlackFrames,0);assert(Math.abs(result.seconds-1)<.001);
});

test('low-frame-rate clips and audio longer than the video still yield a real picture',async t=>{
  const f=await fixture(t);
  for(const fps of [1,10]){
    await f.make([...color('red',1,fps),'-f','lavfi','-i','sine=frequency=440:duration=3','-c:a','aac']);
    const result=await f.extract(),rgb=await average(f.output);
    assert(rgb[0]>200&&rgb[2]<30);assert.equal(result.skippedBlackFrames,0);assert(Math.abs(result.seconds-(1-1/fps))<.001);
  }
});

test('dark but visible final scenes are kept instead of replaced by an earlier bright frame',async t=>{
  const f=await fixture(t);
  await f.make([...color('red'),...color('0x101010'),'-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0']);
  const result=await f.extract(),rgb=await average(f.output);
  assert(rgb.every(value=>value>=10&&value<25));assert.equal(result.skippedBlackFrames,0);assert(Math.abs(result.seconds-1.9)<.001);
});

test('variable-frame-rate endings are selected by decoded index rather than an assumed frame interval',async t=>{
  const f=await fixture(t);
  await f.make([...color('red'),...color('blue'),'-filter_complex',"[0:v][1:v]concat=n=2:v=1:a=0,select='eq(n,0)+eq(n,2)+eq(n,7)+eq(n,19)'",'-vsync','vfr']);
  const result=await f.extract();assert((await average(f.output))[2]>200);assert.equal(result.skippedBlackFrames,0);assert(Math.abs(result.seconds-1.9)<.001);
});

test('long black endings search farther back, while all-black or aborted extraction never publishes a black image',async t=>{
  const f=await fixture(t);
  await f.make([...color('blue',1,2),...color('black',5,2),'-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0']);
  const result=await f.extract();assert((await average(f.output))[2]>200);assert.equal(result.skippedBlackFrames,10);
  const saved=await fs.readFile(f.output);
  await f.make(color('black'));
  await assert.rejects(f.extract(),/未找到可用的非黑画面/);assert.deepEqual(await fs.readFile(f.output),saved);
  const controller=new AbortController();controller.abort();
  await assert.rejects(f.extract(controller.signal),/abort/i);assert.deepEqual(await fs.readFile(f.output),saved);
  assert.deepEqual((await fs.readdir(f.root)).sort(),['input.mp4','tail.png']);
});

test('custom frame selection uses the displayed VFR picture at boundaries, between frames and at the final instant', async t => {
  const f = await fixture(t);
  await f.make([...color('red'), ...color('blue'), ...color('black'),
    '-filter_complex', "[0:v][1:v][2:v]concat=n=3:v=1:a=0,select='eq(n,0)+eq(n,2)+eq(n,7)+eq(n,13)+eq(n,20)'", '-vsync', 'vfr']);
  const input = {...f, ffmpeg, ffprobe, signal: new AbortController().signal};
  const timeline = await videoFrameTimeline(input);
  assert.deepEqual(timeline.seconds, [0, .2, .7, 1.3, 2]);
  assert.equal(await extractVideoFrameAt(input, 1.299), .7);
  assert.ok((await average(f.output))[0] > 200);
  assert.equal(await extractVideoFrameAt(input, 1.3), 1.3);
  assert.ok((await average(f.output))[2] > 200);
  assert.equal(await extractVideoFrameAt(input, timeline.duration), 2);
  assert.ok((await average(f.output)).every(value => value < 15));
  const saved = await fs.readFile(f.output);
  await assert.rejects(extractVideoFrameAt(input, timeline.duration + 1), /范围/);
  assert.deepEqual(await fs.readFile(f.output), saved);
});
