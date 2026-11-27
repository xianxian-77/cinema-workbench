import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';

const load=()=>import(pathToFileURL(path.resolve('resources/frame/video-program-director.mjs')).href);
const files=['vendor/seedance-25-director/SKILL.md','vendor/seedance-25-director/references/compact-prompt-structure.md'];
const request={notes:'超过2秒的镜头不超过1个。',source_script:{title:'取杯',text:'人物走向杯子并拿起。'},visual_references:[],platform:{durationMin:4,durationMax:15}};
const outline={segments:[{duration_sec:10},{duration_sec:10}]};
async function resourceFixture(t:any){
 const rootDir=await fs.mkdtemp(path.join(os.tmpdir(),'frame-rules-cache-'));
 t.after(()=>fs.rm(rootDir,{recursive:true,force:true}));
 for(const file of files){await fs.mkdir(path.dirname(path.join(rootDir,file)),{recursive:true});await fs.copyFile(path.resolve('resources/frame',file),path.join(rootDir,file));}
 return rootDir;
}

test('prepared prompt fills the remaining budget from completed results at consumption time',async()=>{
 const director=await load(),rootDir=path.resolve('resources/frame'),before=JSON.stringify([request,outline]);
 const build=await director.prepareVideoProgramSegmentPrompt(request,outline,1,{rootDir});
 const completed=[{output:{timeline:[{start_sec:0,end_sec:3}]}}];
 assert.equal(await build(completed),await director.videoProgramSegmentPrompt(request,outline,1,{rootDir,completed}));
 assert.notEqual(await build(completed),await build([]));
 assert.equal(JSON.stringify([request,outline]),before);
});

test('prepared prompts use updated authoring examples after prefetch',async t=>{
 const director=await load(),rootDir=await resourceFixture(t),file=path.join(rootDir,files[1]);
 await fs.appendFile(file,'\ncache-marker-A');
 const build=await director.prepareVideoProgramSegmentPrompt(request,outline,1,{rootDir}),before=await build([]),info=await fs.stat(file);
 const original=await fs.readFile(file,'utf8');await fs.writeFile(file,original.replace('cache-marker-A','cache-marker-B'));await fs.utimes(file,info.atime,info.mtime);
 const changed=await build([]);
 assert.match(before,/cache-marker-A/);assert.match(changed,/cache-marker-B/);assert.doesNotMatch(changed,/cache-marker-A/);
 assert.equal(changed,await director.videoProgramSegmentPrompt(request,outline,1,{rootDir}));
});

test('a prepared prompt refuses missing rules and can recover after resources are restored',async t=>{
 const director=await load(),rootDir=await resourceFixture(t);
 const build=await director.prepareVideoProgramSegmentPrompt(request,outline,0,{rootDir}),before=await build([]);
 for(const relative of files){
  const file=path.join(rootDir,relative);await fs.rename(file,file+'.saved');
  await assert.rejects(build([]),{code:'VIDEO_DIRECTOR_SKILL_UNAVAILABLE'});
  await assert.rejects(director.prepareVideoProgramSegmentPrompt(request,outline,0,{rootDir}),{code:'VIDEO_DIRECTOR_SKILL_UNAVAILABLE'});
  await fs.rename(file+'.saved',file);assert.equal(await build([]),before);
 }
});
