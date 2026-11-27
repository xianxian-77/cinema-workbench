import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,readdir,access} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {keyShotIntents,reviewPrevisKeyShots,type BlindAsk} from '../src/main/production/previs-blind-review';
import type {PrevisCameraShot} from '../src/shared/previs-render-types';

const shot:PrevisCameraShot={id:'secret-action',description:'保密叙事',keys:[],lens:40,startFrame:1,endFrame:10,qaFrames:{start:2,contact:5,end:9}};
const intent={id:shot.id,intent:'预期动作：可见物体改变方向'};
async function images(t:{after:(fn:()=>Promise<void>)=>void}){
  const dir=await mkdtemp(path.join(os.tmpdir(),'secret-project-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return Promise.all([1,2,5,9,10].map(async f=>{
    const file=path.join(dir,String(f).padStart(6,'0')+'.png');await writeFile(file,'fixture');return file;
  }));
}

test('盲看传匿名、有序实帧；意图只在新目录的独立比对轮出现',async t=>{
  const files=await images(t),directories:string[]=[];
  const ask:BlindAsk=async(prompt,_schema,media,stage,cwd)=>{
    directories.push(cwd);assert(!prompt.includes(shot.id));assert(!prompt.includes(shot.description));
    if(stage==='observe'){
      assert(!prompt.includes(intent.intent));assert.equal(media.length,5);
      assert.deepEqual((await readdir(cwd)).sort(),['image-1.png','image-2.png','image-3.png','image-4.png','image-5.png']);
      for(const f of media)assert.equal(path.dirname(f),cwd);
      return JSON.stringify({shots:[{take:1,frames:[2,3,4],observation:'细杆从倾斜到直立，顶端在末帧朝右。',ambiguity:''}]});
    }
    assert(prompt.includes(intent.intent));assert.equal(media.length,0);assert.deepEqual(await readdir(cwd),[]);
    assert.notEqual(cwd,directories[0]);await assert.rejects(access(directories[0]));
    return JSON.stringify({shots:[{take:1,readable:true,reason:'末帧顶端指向与先前不同。',framing:'none'}]});
  };
  const [result]=await reviewPrevisKeyShots({shots:[shot],previewPaths:files.reverse(),intents:[intent],ask});
  assert.equal(result.readable,true);assert.deepEqual(result.frames,[2,5,9]);await assert.rejects(access(directories[1]));
});

test('盲审拒绝杜撰帧、漏关键时相，并保留自发观片的歧义',async t=>{
  const previewPaths=await images(t);
  const compare=JSON.stringify({shots:[{take:1,readable:false,reason:'遮挡后看不到其方向。',framing:'occluded'}]});
  const observation=(frames:number[])=>JSON.stringify({shots:[{take:1,frames,observation:'两处轮廓重合后分开。',ambiguity:'轮廓后方无法辨认。'}]});
  const ask:BlindAsk=async(_p,_s,_m,phase)=>phase==='observe'?observation([2,4]):compare;
  const input={shots:[shot],previewPaths,intents:[intent],ask};
  assert.equal((await reviewPrevisKeyShots(input))[0].readable,false);
  const missingContact=await reviewPrevisKeyShots({...input,ask:async(_p,_s,_im,stage)=>stage==='observe'?observation([2,4]):JSON.stringify({shots:[{take:1,readable:true,reason:'两端的位置改变。',framing:'none'}]})});
  assert.equal(missingContact[0].readable,false);
  assert.match(missingContact[0].reason,/缺少/);
  await assert.rejects(reviewPrevisKeyShots({...input,ask:async()=>observation([999])}),/未提供/);
  await assert.rejects(reviewPrevisKeyShots({...input,previewPaths:previewPaths.filter(f=>!f.endsWith('000005.png'))}),/缺少/);
});

test('只有明确关键线索或旧镜头的多主体关系进入后台盲审',()=>{
  const generic=keyShotIntents([shot],[{id:shot.id,action:'一个可调镜',audience_cue:null}],[]);
  assert.deepEqual(generic,[]);
  assert.deepEqual(keyShotIntents([shot],[{id:shot.id,action:'内容',audience_cue:intent.intent}],[]),[intent]);
  const historical={...shot,motionBeats:[{startFrame:1,endFrame:10,mode:'action' as const,objectIds:['body1','body2'],reason:'叙事关系发生变化'}]};
  assert.deepEqual(keyShotIntents([historical],[{id:shot.id,action:'背景人物路过',audience_cue:null}],[]),[]);
  assert.deepEqual(keyShotIntents([historical],[],[{id:shot.id,primary_action:'旧镜关系发生变化'}]),[{id:shot.id,intent:'旧镜关系发生变化'}]);
});
