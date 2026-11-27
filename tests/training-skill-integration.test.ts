import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createCore, type CoreOptions, type TrainingImageRequest} from '../src/main/core/index';
import {Store} from '../src/main/core/store';
import {sha256} from '../src/main/core/files';
import {compactReportFeedback, TRAINING_REPORT_FILE} from '../src/main/core/training-budget';
import type {Runner, RunRequest} from '../src/main/core/model';
import type {SkillRecord, TrainingJob} from '../src/shared/types';

async function fixture(t: {after: (fn: () => Promise<void>) => void}, run: Runner, image: NonNullable<CoreOptions['generateTrainingImage']>, resolveTrainingReferences?: CoreOptions['resolveTrainingReferences']) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'training-full-skill-'));
  const root = path.join(directory, 'skill');
  await fs.mkdir(path.join(root, 'references'), {recursive:true});
  await fs.mkdir(path.join(root, 'assets'), {recursive:true});
  await fs.writeFile(path.join(root, 'SKILL.md'), `---\nname: film-test\ndescription: 电影风格验证\n---\n${'a'.repeat(61000)}\nMAIN_RULE_TAIL`);
  await fs.writeFile(path.join(root, 'references', 'unlinked.md'), 'UNLINKED_STYLE_RULE：二维剪纸，红围巾不可更改。');
  await sharp({create:{width:12,height:12,channels:3,background:'#abc'}}).png().toFile(path.join(root,'assets','frame.png'));
  await fs.writeFile(path.join(root,'references','library.json'), JSON.stringify({frames:[{id:'F01',image:'assets/frame.png'}]}));
  const store = new Store(path.join(directory,'data'));
  const skill: SkillRecord = {id:'skill-one',title:'Old style',slug:'film-test',template:'film',root,version:'1',description:'fixture',createdAt:'',updatedAt:'',quality:{structure:'passed',behavior:'passed',coverage:'partial',human:'approved'}};
  store.put('skill',skill.id,skill);
  let key: string | undefined;
  const core = await createCore({dataDir:path.join(directory,'data'),resourcesDir:path.resolve('resources'),runtime:{codex:'',python:'/usr/bin/true',ffmpeg:'',ffprobe:'',ytdlp:''},secrets:{get:async()=>key,set:async value=>{key=value;return 'session';}},emit(){},prepareSources:async()=>[],runnerFactory:()=>run,generateTrainingImage:image,resolveTrainingReferences});
  await core.call('settings.save',{author:'fixture',workspacePath:path.join(directory,'work'),provider:{baseUrl:'https://fixture.invalid/v1',model:'fixture',apiKey:'fixture-key'}});
  t.after(async()=>{core.close();store.close();await fs.rm(directory,{recursive:true,force:true});});
  return {core,store,skill,directory};
}

async function resultImage(input: TrainingImageRequest) {
  const file = path.join(input.outputDir, 'actual.png');
  await fs.mkdir(input.outputDir,{recursive:true});
  await sharp({create:{width:10,height:10,channels:3,background:'#f00'}}).png().toFile(file);
  return file;
}

test('手改提示词完整应用未链接规则和主文件尾部，同请求恢复复用编译且版本来源冻结',async t=>{
  const requests: RunRequest[] = [], images: TrainingImageRequest[] = [];
  let release!:()=>void,started!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;}), reached=new Promise<void>(resolve=>{started=resolve;});
  const f=await fixture(t,async input=>{requests.push(input);started();await gate;return {text:JSON.stringify({prompt:'COMPILED：红围巾不变，纸片老鼠说“我的面包呢？”'}),usageTokens:1};},async input=>{images.push(input);return resultImage(input);});
  const payload={id:f.skill.id,projectId:'episode-2',requestKey:'same-attempt',prompt:'USER_EDIT 保留原对白“我的面包呢？”',projectContext:'x'.repeat(65000)+'PROJECT_END'};
  const pending=f.core.call('skills.try',payload);await reached;
  f.store.put('skill',f.skill.id,{...f.skill,title:'New style',version:'2'});
  release();
  const result=await pending as {skillVersion:string;skillHash:string;requestKey:string};
  assert.equal(requests.length,1);assert.equal(requests[0].readOnly,true);
  for(const marker of ['MAIN_RULE_TAIL','UNLINKED_STYLE_RULE','USER_EDIT','PROJECT_END'])assert.ok(requests[0].prompt.includes(marker),marker);
  assert.match(images[0].prompt,/COMPILED/);assert.doesNotMatch(images[0].prompt,/5%|8%/);
  assert.equal(images[0].meta.projectId,'episode-2');assert.equal(images[0].meta.skillName,'Old style');assert.equal(images[0].meta.skillVersion,'1');
  assert.equal(result.skillVersion,'1');assert.equal(result.skillHash,images[0].meta.skillHash);
  f.store.put('skill',f.skill.id,f.skill);
  await f.core.call('skills.try',payload);
  assert.equal(requests.length,1,'同请求重复查询不重新编写可能变化的付费输入');
  assert.equal(images[1].prompt,images[0].prompt);assert.equal(images[1].meta.requestKey,images[0].meta.requestKey);
});

test('图片未知结果保留任务标识与请求标识，不把错误当模型限流自动重试',async t=>{
  let submissions=0;
  const f=await fixture(t,async()=>({text:JSON.stringify({prompt:'具体剪纸画面'}),usageTokens:0}),async()=>{submissions++;throw Object.assign(new Error('429 [训练图片任务:original-task] 原请求结果不明'),{taskId:'original-task',status:'unknown'});});
  const result=await f.core.call('skills.try',{id:f.skill.id,prompt:'手工画面',requestKey:'recover'}) as {taskId:string;status:string;requestKey:string;images:string[]};
  assert.equal(result.taskId,'original-task');assert.equal(result.status,'unknown');assert.equal(result.requestKey,'recover');assert.deepEqual(result.images,[]);assert.equal(submissions,1);
});

for(const tamper of [false,true])test(`自动验证完整规则先编写后生图，独立评估${tamper?'拦截生成图改动':'收到图像与完整输出映射'}`,async t=>{
  const order:string[]=[], metas:TrainingImageRequest['meta'][]=[];
  let f: Awaited<ReturnType<typeof fixture>>;
  f=await fixture(t,async input=>{
    if(input.readOnly){order.push('compile');assert.match(input.prompt,/UNLINKED_STYLE_RULE/);return {text:JSON.stringify({prompt:'APPLIED_RULE_IMAGE'}),usageTokens:0};}
    if(input.schema){
      order.push('assess');assert.match(input.prompt,/UNLINKED_STYLE_RULE/);
      const rows=JSON.parse(await fs.readFile(path.join(input.directory,'results.json'),'utf8'));
      for(const row of rows){
        if(row.kind==='image'){assert.ok(row.generatedImage?.path);assert.ok(input.images?.includes(path.join(input.directory,row.generatedImage.path)));}else assert.equal(row.generatedImage,undefined);
        const complete=await fs.readFile(path.resolve(input.directory,row.resultPath),'utf8');assert.match(complete,/RESULT_END/);
        if(!tamper&&row.generatedImage)assert.equal(sha256(await fs.readFile(path.join(input.directory,row.generatedImage.path))),row.generatedImage.sha256);
      }
      return {text:JSON.stringify({cases:rows.map((row:{name:string})=>({name:row.name,passed:true,detail:'已核验实际画面'})),summary:'fixture'}),usageTokens:0};
    }
    order.push('trial');assert.match(input.prompt,/MAIN_RULE_TAIL/);
    await fs.writeFile(path.join(input.directory,'result.md'),'x'.repeat(13000)+'RESULT_END');
    await fs.writeFile(path.join(input.directory,'evidence-review.json'),JSON.stringify({inspectedFrameIds:['F01'],unavailableFrameIds:[],limitations:'仅一帧'}));
    if(tamper&&input.prompt.includes('用例类型：image'))await fs.writeFile(input.images!.at(-1)!,'tampered image');
    return {text:'written',usageTokens:0};
  },async input=>{order.push('image');metas.push(input.meta);assert.equal(input.prompt,'APPLIED_RULE_IMAGE');return resultImage(input);});
  const created=await f.core.call('skills.validate',{id:f.skill.id}) as TrainingJob;
  let job=created;
  for(let i=0;i<300 && ['queued','running'].includes(job.status);i++){await new Promise(resolve=>setTimeout(resolve,10));job=await f.core.call('jobs.get',{id:created.id}) as TrainingJob;}
  assert.equal(job.status,'review',job.error);
  assert.deepEqual(order,['trial','trial','compile','image','trial','trial','assess']);
  assert.equal(metas.length,1);assert.equal(metas[0].requestKey,`training:${job.id}:case:2`);
  assert.equal(job.reports[0].coverage?.temporal,'unverified');
  if(tamper)assert.ok(job.reports[0].cases.some(row=>!row.passed&&/生成图在/.test(row.detail)));
  const report=JSON.parse(await fs.readFile(path.join(f.directory,'work','jobs',job.id,TRAINING_REPORT_FILE),'utf8'));
  assert.deepEqual(report,job.reports[0]);
});

test('长失败报告保留每项名称且明确可读取完整报告',()=>{
  const cases=Array.from({length:15},(_,i)=>({name:`FAIL_${i}`,passed:false,detail:'原因'.repeat(500)}));
  const summary=compactReportFeedback({round:2,structure:'failed',behavior:'failed',cases,summary:'失败',createdAt:''});
  for(const row of cases)assert.ok(summary.includes(row.name));
  assert.match(summary,/详细依据摘要已截断/);assert.ok(summary.includes(TRAINING_REPORT_FILE));
});

test('项目参考资产仅经宿主解析，真实图片副本传入编写与生成',async t=>{
  const planned:RunRequest[]=[], generated:TrainingImageRequest[]=[];
  let source='';
  const f=await fixture(t,async input=>{planned.push(input);return {text:JSON.stringify({prompt:'角色参考的剪纸画面'}),usageTokens:0};},async input=>{generated.push(input);return resultImage(input);},async (projectId,assetIds)=>{assert.equal(projectId,'episode-2');assert.deepEqual(assetIds,['adopted-hero']);return [source];});
  source=path.join(f.skill.root,'assets','frame.png');
  await f.core.call('skills.tryPrompt',{id:f.skill.id,projectId:'episode-2',referenceAssetIds:['adopted-hero']});
  await f.core.call('skills.try',{id:f.skill.id,projectId:'episode-2',referenceAssetIds:['adopted-hero'],requestKey:'project-refs'});
  assert.equal(planned.length,2);assert.equal(generated.length,1);
  assert.ok(planned.every(input=>input.images?.[0].includes('uploaded-references')));
  assert.ok(planned.every(input=>input.prompt.includes('前 1 张附件') && input.prompt.includes('其余附件仅用于理解 Skill 风格证据')));
  assert.deepEqual(await fs.readFile(generated[0].references[0]),await fs.readFile(source));
  await assert.rejects(f.core.call('skills.try',{id:f.skill.id,referenceAssetIds:['adopted-hero']}),/关联项目/);
});
