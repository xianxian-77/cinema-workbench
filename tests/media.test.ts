import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, mkdir, readdir, writeFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createCipheriv } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { createSourcePreparer, runMediaProcess, safeSourceName, sampleTimes } from '../src/main/media';
import { runtimePaths } from '../src/main/runtime';
import { cacheHlsSamples, parseHlsPlaylist } from '../src/main/hls-source';

const runtime=runtimePaths(path.resolve('resources'));
const options={startSeconds:0,intervalSeconds:30,maxFrames:12,continuous:false};

test('distributed and continuous sampling retain accurate source times and boundaries',()=>{
  assert.deepEqual(sampleTimes(120,{...options,maxFrames:4}),[0,30,60,90]);
  assert.deepEqual(sampleTimes(120,{...options,startSeconds:10,endSeconds:12,intervalSeconds:0.5,maxFrames:3,continuous:true}),[10,10.5,11]);
  assert.throws(()=>sampleTimes(5,{...options,startSeconds:5}),/范围/);
  assert.throws(()=>sampleTimes(NaN,options),/时长/);
  assert.equal(sampleTimes(1,{...options,maxFrames:1000,intervalSeconds:0.001,continuous:true}).length,10);
});

test('30 second intervals remain fixed under the frame budget; distribution must be explicit',()=>{
  const fixed=sampleTimes(5595.1,{...options,maxFrames:60});
  assert.equal(fixed.length,60);
  assert.equal(fixed.at(-1),1770);
  assert.ok(fixed.every((time,index)=>time===index*30));
  const complete=sampleTimes(5595.1,{...options,maxFrames:300});
  assert.equal(complete.length,187);
  assert.equal(complete.at(-1),5580);
  const spread=sampleTimes(5595.1,{...options,maxFrames:60,samplingMode:'distributed'});
  assert.ok(Math.abs(spread[1]-93.2516666667)<1e-6);
  assert.equal(sampleTimes(0.001,{...options})[0],0);
});

test('source names cannot introduce a parent path',()=>{
  assert.equal(safeSourceName('../../参考帧?.png'),'参考帧_.png');
  assert(!safeSourceName('a\u0000b').includes('\u0000'));
});

test('text and real images import locally with an explicit visual-only evidence state',async()=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'studio-media-'));
  try {
    const source=path.join(folder,'原图.png');
    await sharp({create:{width:80,height:60,channels:3,background:'#2f9674'}}).png().toFile(source);
    const job=path.join(folder,'job');await mkdir(job);
    const prepared=await createSourcePreparer(runtime)([{kind:'text',value:'只读这些资料，生成测试。'},{kind:'file',value:source}],job,options,new AbortController().signal,()=>{});
    assert.equal(prepared[0].status,'ready');
    assert.equal(await readFile(prepared[0].textPath!,'utf8'),'只读这些资料，生成测试。');
    assert.equal(prepared[1].frames.length,1);
    assert.equal(prepared[1].visualOnly,true);
    assert.equal((await sharp(prepared[1].frames[0].path).metadata()).width,80);
    assert.equal((await sharp(source).metadata()).format,'png');
  }finally{await rm(folder,{recursive:true,force:true});}
});

test('unreadable files and unsupported URL protocols fail honestly per source',async()=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'studio-media-'));
  try {
    const prepared=await createSourcePreparer(runtime)([{kind:'file',value:path.join(folder,'missing.pdf')},{kind:'url',value:'file:///etc/passwd'}],folder,options,new AbortController().signal,()=>{});
    assert(prepared.every(source=>source.status==='failed'));
    assert.match(prepared[1].detail,/HTTP/);
    assert(prepared.every(source=>source.frames.length===0));
  }finally{await rm(folder,{recursive:true,force:true});}
});

test('source recovery keeps successful frame paths and IDs while retrying only the original failed source',async()=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'studio-media-resume-'));
  try {
    const first=path.join(folder,'first.png');
    const second=path.join(folder,'second.png');
    await sharp({create:{width:80,height:60,channels:3,background:'#2f9674'}}).png().toFile(first);
    const inputs=[{kind:'file' as const,value:first},{kind:'file' as const,value:second}];
    const job=path.join(folder,'job');
    const prepare=createSourcePreparer(runtime);
    const initial=await prepare(inputs,job,options,new AbortController().signal,()=>{});
    assert.equal(initial[0].status,'ready');
    assert.equal(initial[1].status,'failed');
    const firstFrame=await readFile(initial[0].frames[0].path);
    await rm(first);
    await sharp({create:{width:90,height:50,channels:3,background:'#456789'}}).png().toFile(second);
    const resumed=await prepare(inputs,job,options,new AbortController().signal,()=>{},initial);
    assert.deepEqual(resumed[0],initial[0]);
    assert.deepEqual(await readFile(resumed[0].frames[0].path),firstFrame);
    assert.equal(resumed[1].status,'ready');
    assert.equal(resumed[1].id,'S002');
    assert.equal(resumed[1].frames[0].id,'S002-F0001');
    assert.equal((await sharp(resumed[1].frames[0].path).metadata()).width,90);
  }finally{await rm(folder,{recursive:true,force:true});}
});

test('stopped jobs do not launch a processing child',async()=>{
  const controller=new AbortController();controller.abort();
  await assert.rejects(runMediaProcess('/does-not-exist',[],controller.signal));
});

for(const output of ['missing','corrupt']) test(`failed-source retry rejects ${output} new output even when an old JPEG exists`,async()=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'studio-media-stale-'));
  try {
    const video=path.join(folder,'source.mp4');await writeFile(video,'fixture');
    const frameDir=path.join(folder,'job/input/S001/frames');await mkdir(frameDir,{recursive:true});
    const old=path.join(frameDir,'S001-F0001.jpg');
    await sharp({create:{width:16,height:16,channels:3,background:'red'}}).jpeg().toFile(old);
    const original=await readFile(old);
    const executable=path.join(folder,'media-tool');
    await writeFile(executable,`#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);if(args.includes('-show_entries')){console.log(JSON.stringify({format:{duration:2}}));}else if(${JSON.stringify(output)}==='corrupt'){fs.writeFileSync(args.at(-1),'invalid image');}\n`);
    await chmod(executable,0o755);
    const prepared=await createSourcePreparer({...runtime,ffmpeg:executable,ffprobe:executable})([{kind:'file',value:video}],path.join(folder,'job'),{...options,maxFrames:1},new AbortController().signal,()=>{});
    assert.equal(prepared[0].status,'failed');
    assert.deepEqual(prepared[0].frames,[]);
    assert.equal(prepared[0].textPath,undefined);
    assert.deepEqual(await readFile(old),original);
    assert.deepEqual(await readdir(frameDir),['S001-F0001.jpg']);
  }finally{await rm(folder,{recursive:true,force:true});}
});

test('failed frame batch waits for delayed siblings before removing this attempt',async()=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'studio-media-siblings-'));
  try {
    const video=path.join(folder,'source.mp4');await writeFile(video,'fixture');
    const marker=path.join(folder,'sibling-finished');
    const jpeg=await sharp({create:{width:16,height:16,channels:3,background:'blue'}}).jpeg().toBuffer();
    const executable=path.join(folder,'media-tool');
    await writeFile(executable,`#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);if(args.includes('-show_entries')){console.log(JSON.stringify({format:{duration:2}}));}else if(args[args.indexOf('-ss')+1]==='0'){process.exitCode=1;}else{setTimeout(()=>{fs.writeFileSync(args.at(-1),Buffer.from(${JSON.stringify(jpeg.toString('base64'))},'base64'));fs.writeFileSync(${JSON.stringify(marker)},'done');},100);}\n`);
    await chmod(executable,0o755);
    const prepared=await createSourcePreparer({...runtime,ffmpeg:executable,ffprobe:executable})([{kind:'file',value:video}],path.join(folder,'job'),{...options,intervalSeconds:1,maxFrames:2,continuous:true},new AbortController().signal,()=>{});
    assert.equal(prepared[0].status,'failed');
    assert.deepEqual(prepared[0].frames,[]);
    assert.equal(await readFile(marker,'utf8'),'done');
    assert.deepEqual(await readdir(path.join(folder,'job/input/S001/frames')),[]);
  }finally{await rm(folder,{recursive:true,force:true});}
});

test('cancelling extraction waits for child shutdown before clearing partial images',async()=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'studio-media-cancel-'));
  const controller=new AbortController();
  try {
    const video=path.join(folder,'source.mp4');await writeFile(video,'fixture');
    const started=path.join(folder,'started');const stopped=path.join(folder,'stopped');
    const executable=path.join(folder,'media-tool');
    await writeFile(executable,`#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);if(args.includes('-show_entries')){console.log(JSON.stringify({format:{duration:2}}));}else{const output=args.at(-1);process.on('SIGTERM',()=>{setTimeout(()=>{fs.writeFileSync(output,'last partial');fs.writeFileSync(${JSON.stringify(stopped)},'done');process.exit(0);},50);});fs.writeFileSync(output,'partial');fs.writeFileSync(${JSON.stringify(started)},'done');setInterval(()=>{},1000);}\n`);
    await chmod(executable,0o755);
    const pending=createSourcePreparer({...runtime,ffmpeg:executable,ffprobe:executable})([{kind:'file',value:video}],path.join(folder,'job'),{...options,maxFrames:1},controller.signal,()=>{});
    const rejected=assert.rejects(pending,/停止|abort/i);
    const deadline=Date.now()+5000;
    while(!existsSync(started)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));
    assert(existsSync(started),'extraction child did not start');
    controller.abort();
    await rejected;
    assert.equal(await readFile(stopped,'utf8'),'done');
    assert.deepEqual(await readdir(path.join(folder,'job/input/S001/frames')),[]);
  }finally{controller.abort();await rm(folder,{recursive:true,force:true});}
});

test('bundled native video tools create and sample a real video',{skip:!existsSync(runtime.ffmpeg)||!existsSync(runtime.ffprobe)},async()=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'studio-video-'));
  try {
    const video=path.join(folder,'测试视频.mp4');const signal=new AbortController().signal;
    await runMediaProcess(runtime.ffmpeg,['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=green:s=120x80:r=10','-t','2','-pix_fmt','yuv420p',video],signal);
    const prepared=await createSourcePreparer(runtime)([{kind:'file',value:video}],path.join(folder,'job'),{...options,endSeconds:1.5,intervalSeconds:0.5,maxFrames:3,continuous:true},signal,()=>{});
    assert.equal(prepared[0].status,'limited',prepared[0].detail);
    assert.deepEqual(prepared[0].frames.map(frame=>frame.seconds),[0,0.5,1]);
    assert.match(prepared[0].detail,/声音、字幕和 OCR 均未分析/);
    assert.equal((await sharp(prepared[0].frames[0].path).metadata()).width,120);
  }finally{await rm(folder,{recursive:true,force:true});}
});

test('direct HLS URLs sample frames without invoking yt-dlp',{skip:!existsSync(runtime.ffmpeg)||!existsSync(runtime.ffprobe)},async()=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'studio-hls-'));
  const hls=path.join(folder,'hls');await mkdir(hls);
  const video=path.join(folder,'source.mp4');const signal=new AbortController().signal;
  const server=createServer(async(req,res)=>{
    try {
      const name=path.basename(new URL(req.url||'/',`http://127.0.0.1`).pathname);
      const data=await readFile(path.join(hls,name));
      res.setHeader('Content-Type',name.endsWith('.m3u8')?'application/vnd.apple.mpegurl':'video/mp2t');
      res.end(data);
    } catch {res.statusCode=404;res.end();}
  });
  try {
    await runMediaProcess(runtime.ffmpeg,['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=s=160x90:r=10','-t','6','-g','10','-bf','2','-pix_fmt','yuv420p',video],signal);
    await runMediaProcess(runtime.ffmpeg,['-hide_banner','-loglevel','error','-i',video,'-c','copy','-output_ts_offset','7','-f','hls','-hls_time','1','-hls_list_size','0',path.join(hls,'playlist.m3u8')],signal);
    const timing=JSON.parse(await runMediaProcess(runtime.ffprobe,['-v','error','-show_entries','format=start_time','-of','json',path.join(hls,'playlist.m3u8')],signal));
    assert(Number(timing.format.start_time)>7);
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const port=(server.address() as AddressInfo).port;
    const prepared=await createSourcePreparer({...runtime,ytdlp:'/does-not-exist'})([{kind:'url',value:`http://127.0.0.1:${port}/playlist.m3u8`}],path.join(folder,'job'),{...options,endSeconds:5,intervalSeconds:4,maxFrames:2,continuous:true},signal,()=>{});
    assert.equal(prepared[0].status,'limited',prepared[0].detail);
    assert.deepEqual(prepared[0].frames.map(frame=>frame.seconds),[0,4]);
    for(const frame of prepared[0].frames) {
      assert.equal((await sharp(frame.path).metadata()).format,'jpeg');
      const expected=path.join(folder,`expected-${frame.seconds}.jpg`);
      await runMediaProcess(runtime.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-y','-i',video,'-ss',String(frame.seconds),'-frames:v','1','-q:v','2',expected],signal);
      const actualPixels=await sharp(frame.path).raw().toBuffer();
      const expectedPixels=await sharp(expected).raw().toBuffer();
      assert.deepEqual(actualPixels,expectedPixels);
    }
    assert.match(await readFile(prepared[0].textPath!,'utf8'),/playlist\.m3u8/);
  } finally {
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await rm(folder,{recursive:true,force:true});
  }
});

test('HLS parser follows VOD EXTINF timing, resolves relative AES-128 key and rejects byte ranges or live playlists',()=>{
  const playlist='#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-MEDIA-SEQUENCE:41\n#EXT-X-KEY:METHOD=AES-128,URI="keys/aes.key"\n#EXTINF:3.25,\none.ts\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:4.5,\n../two.ts\n#EXT-X-ENDLIST\n';
  const parsed=parseHlsPlaylist(playlist,'https://media.example/path/list.m3u8');
  assert.equal(parsed.duration,7.75);
  assert.equal(parsed.segments[0].sequence,41);
  assert.equal(parsed.segments[0].url,'https://media.example/path/one.ts');
  assert.equal(parsed.segments[0].encryption?.url,'https://media.example/path/keys/aes.key');
  assert.equal(parsed.segments[1].url,'https://media.example/two.ts');
  assert.equal(parsed.segments[1].encryption,undefined);
  assert.throws(()=>parseHlsPlaylist('#EXTM3U\n#EXT-X-BYTERANGE:10@0\n#EXTINF:3,\na.ts\n#EXT-X-ENDLIST\n','https://media.example/list.m3u8'),/字节区间/);
  assert.throws(()=>parseHlsPlaylist('#EXTM3U\n#EXTINF:3,\na.ts\n','https://media.example/list.m3u8'),/直播/);
  assert.throws(()=>parseHlsPlaylist('#EXTM3U\n#EXTINF:3,\nhttp://media.example/a.ts\n#EXT-X-ENDLIST\n','https://media.example/list.m3u8'),/降为 HTTP/);
});

test('bounded HLS cache follows a master, decrypts AES-128 locally and never writes the remote key or source URL',async()=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'studio-hls-cache-'));
  const key=Buffer.from('0123456789abcdef');
  const plain=Buffer.from('sample transport stream fixture');
  const cipher=createCipheriv('aes-128-cbc',key,Buffer.alloc(16));
  const encrypted=Buffer.concat([cipher.update(plain),cipher.final()]);
  let requests=0;
  const server=createServer(async(req:IncomingMessage,res:ServerResponse)=>{
    requests++;
    const url=new URL(req.url||'/',`http://127.0.0.1`);
    if(url.pathname==='/master.m3u8') {res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=256000,CODECS="mp4a.40.2"\naudio.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="avc1.4d401f,mp4a.40.2"\nvariants/media.m3u8\n');return;}
    if(url.pathname==='/variants/media.m3u8') {res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-KEY:METHOD=AES-128,URI="../key.bin"\n#EXTINF:2,\n../seg.ts\n#EXTINF:2,\n../seg2.ts\n#EXT-X-ENDLIST\n');return;}
    if(url.pathname==='/key.bin') {res.end(key);return;}
    if(url.pathname==='/seg.ts') {res.end(encrypted);return;}
    if(url.pathname==='/seg2.ts') {const enc=createCipheriv('aes-128-cbc',key,Buffer.alloc(16));res.end(Buffer.concat([enc.update(Buffer.from('second segment')),enc.final()]));return;}
    res.statusCode=404;res.end();
  });
  try {
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const port=(server.address() as AddressInfo).port;
    const source=await cacheHlsSamples(`http://127.0.0.1:${port}/master.m3u8?token=must-not-leak`,path.join(folder,'job'),()=>[0.5],new AbortController().signal,()=>{});
    try {
      assert.equal(source.duration,4);
      assert.equal(source.downloadedSegments,1);
      assert.equal(requests,4);
      const manifest=await readFile(source.inputs[0].filename,'utf8');
      const cachedSegment=path.join(path.dirname(source.inputs[0].filename),'segment-0.ts');
      assert.match(manifest,/segment-0\.ts/);
      assert.deepEqual(await readFile(cachedSegment),plain);
      const files=await readdir(path.dirname(cachedSegment));
      assert.equal(files.some(file=>file.includes('token')||file.includes('key.bin')),false);
      assert.doesNotMatch(manifest,/127\.0\.0\.1|token/);
    } finally {await source.cleanup();}
    assert.deepEqual(await readdir(path.join(folder,'job')).catch(()=>[]),[]);
  } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(folder,{recursive:true,force:true});}
});

test('stopping a pending HLS segment aborts transport and removes every partial cache file',async()=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'studio-hls-stop-'));
  const controller=new AbortController();
  let segmentRequested!:()=>void;
  const requested=new Promise<void>(resolve=>{segmentRequested=resolve;});
  const server=createServer((req,res)=>{
    if(req.url==='/list.m3u8') {res.end('#EXTM3U\n#EXTINF:5,\nseg.ts\n#EXT-X-ENDLIST\n');return;}
    segmentRequested();
    res.writeHead(200,{'content-length':'1000000'});res.write(Buffer.alloc(1024));
    req.on('close',()=>res.destroy());
  });
  try {
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const port=(server.address() as AddressInfo).port;
    const pending=cacheHlsSamples(`http://127.0.0.1:${port}/list.m3u8`,path.join(folder,'job'),()=>[0.5],controller.signal,()=>{});
    await requested;
    controller.abort();
    await assert.rejects(pending,/abort|停止/i);
    assert.deepEqual(await readdir(path.join(folder,'job')).catch(()=>[]),[]);
  } finally {controller.abort();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(folder,{recursive:true,force:true});}
});
