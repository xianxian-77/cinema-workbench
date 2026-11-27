import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {projectSkillApplicationInstructions,projectSkillInstructions} from '../src/main/production/skill-context';
import {checkSkillReferences} from '../src/main/core/skill-validation';
import {fileList} from '../src/main/core/files';
import type {ProductionProject} from '../src/shared/production-types';
import {SKILL_RULE_LIMITS} from '../src/main/core/skill-rules';

async function fixture(t: {after: (fn: () => Promise<void>) => void}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'project-skill-context-')),snapshot=path.join(root,'style');
  await fs.mkdir(path.join(snapshot,'references'),{recursive:true});
  await fs.writeFile(path.join(snapshot,'SKILL.md'),'# 风格\n使用克制的表演。');
  const project={id:'fixture',skillSnapshotPath:'style'} as ProductionProject;
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  return {root,snapshot,project,read:()=>projectSkillInstructions({projectRoot:()=>root},project)};
}

test('the real film workflow package loads every Markdown document despite explanatory SKILL.md file names',async()=>{
  const template=path.resolve('resources/templates/film-style-dna-workflow');
  assert((await checkSkillReferences(template)).every(result=>result.passed));
  const rules=await projectSkillInstructions({projectRoot:()=>path.dirname(template)},{id:'template',skillSnapshotPath:path.basename(template)} as ProductionProject);
  for(const file of (await fileList(template)).filter(file=>/\.md$/i.test(file.path))){
    assert(rules.includes(`文件：${file.path}\n${await fs.readFile(path.join(template,file.path),'utf8')}`),file.path);
  }
  assert.match(rules,/根目录下有 `SKILL\.md`/);
});

test('inline file names and code examples are retained as rules without becoming required files',async t=>{
  const f=await fixture(t);
  const instructions=['# 安装说明','根目录下有 `SKILL.md`，输出可以保存为 `result.md` 或 `未创建的示例.md`。',
    '行内链接示例：`[模板](missing-inline.md)`。',
    '```md','[输出示例](missing-fenced.md)','[example]: missing-definition.md','```',
    '~~~~markdown','[另一个例子](missing-tilde.md)','~~~~~',
    '参考实际规则：[表演](acting.md)。'].join('\n');
  await fs.writeFile(path.join(f.snapshot,'references','使用说明.md'),instructions);
  await fs.writeFile(path.join(f.snapshot,'references','acting.md'),'表演规则：先停顿后抬眼。');
  await fs.writeFile(path.join(f.snapshot,'references','unlinked.md'),'未链接的摄影规则：保留负空间。');
  const rules=await f.read();
  assert(rules.includes(instructions));assert.match(rules,/表演规则：先停顿后抬眼/);assert.match(rules,/未链接的摄影规则/);
});

test('runtime rule packs keep curated project rules and exclude per-frame evidence without deleting the full package',async t=>{
  const f=await fixture(t);
  await fs.writeFile(path.join(f.snapshot,'references','acting.md'),'表演规则：先停顿再抬眼。');
  await fs.writeFile(path.join(f.snapshot,'references','安装与迁移.md'),'安装说明不应进入创作请求。');
  await fs.mkdir(path.join(f.snapshot,'references','逐帧分析'),{recursive:true});
  await fs.writeFile(path.join(f.snapshot,'references','逐帧分析','frame.md'),'逐帧证据卡不应在每张资产中重复。');
  const full=await f.read();
  const pack=await projectSkillApplicationInstructions({projectRoot:()=>f.root},f.project,'character');
  assert.match(pack,/项目 Skill 应用包 · character/);assert.match(pack,/先停顿再抬眼/);assert.match(pack,/完整冻结 Skill：4 份 Markdown/);
  assert.doesNotMatch(pack,/安装说明不应进入创作请求|逐帧证据卡不应在每张资产中重复/);
  assert.match(full,/安装说明不应进入创作请求/);assert.match(full,/逐帧证据卡不应在每张资产中重复/);
});

test('known production documents are routed by stage while unknown custom rules remain included',async t=>{
  const f=await fixture(t);
  await fs.mkdir(path.join(f.snapshot,'rules'),{recursive:true});
  await fs.writeFile(path.join(f.snapshot,'references','场景地图.md'),'场景地图：只用于空间阶段。');
  await fs.writeFile(path.join(f.snapshot,'references','视频光影与调色写法.md'),'视频调色：只用于视频与剪辑阶段。');
  await fs.writeFile(path.join(f.snapshot,'rules','custom.md'),'自定义规则：任何阶段都保留。');
  const character=await projectSkillApplicationInstructions({projectRoot:()=>f.root},f.project,'character');
  const video=await projectSkillApplicationInstructions({projectRoot:()=>f.root},f.project,'video');
  assert.match(character,/自定义规则：任何阶段都保留/);assert.doesNotMatch(character,/场景地图：只用于空间阶段|视频调色：只用于视频与剪辑阶段/);
  assert.match(video,/场景地图：只用于空间阶段|视频调色：只用于视频与剪辑阶段/);assert.match(video,/自定义规则：任何阶段都保留/);
});

test('explicit application manifests survive renamed documents and reject undeclared additions',async t=>{
  const f=await fixture(t),runtime={projectRoot:()=>f.root};
  await fs.writeFile(path.join(f.snapshot,'references','renamed-custom-rule.md'),'只用于视频的自定义规则。');
  const manifest={schemaVersion:1,documents:[{path:'references/renamed-custom-rule.md',scopes:['video']}]};
  const filename=path.join(f.snapshot,'application-manifest.json');
  await fs.writeFile(filename,JSON.stringify(manifest));
  assert.doesNotMatch(await projectSkillApplicationInstructions(runtime,f.project,'character'),/只用于视频的自定义规则/);
  assert.match(await projectSkillApplicationInstructions(runtime,f.project,'video'),/只用于视频的自定义规则/);
  manifest.documents[0].scopes=['character'];await fs.writeFile(filename,JSON.stringify(manifest));
  assert.match(await projectSkillApplicationInstructions(runtime,f.project,'character'),/只用于视频的自定义规则/);
  await fs.writeFile(path.join(f.snapshot,'references','undeclared.md'),'未声明阶段');
  await assert.rejects(projectSkillApplicationInstructions(runtime,f.project,'video'),/尚未声明适用阶段/);
});

test('application pack disk retention is bounded without deleting project evidence',async t=>{
  const f=await fixture(t),directory=path.join(f.root,'.studio','skill-packs');
  await fs.mkdir(directory,{recursive:true});
  for(let index=0;index<40;index++)await fs.writeFile(path.join(directory,`video-${index.toString(16).padStart(64,'0')}.txt`),'old generated cache');
  await fs.writeFile(path.join(directory,'keep-evidence.txt'),'user evidence');
  await projectSkillApplicationInstructions({projectRoot:()=>f.root},f.project,'video');
  assert.equal((await fs.readdir(directory)).filter(name=>/^video-[a-f0-9]{64}\.txt$/.test(name)).length,32);
  assert.equal(await fs.readFile(path.join(directory,'keep-evidence.txt'),'utf8'),'user evidence');
});

test('application packs persist by frozen Skill, stage and project framework without stale framework reuse',async t=>{
  const f=await fixture(t);
  const project={...f.project,projectFramework:{methodVersion:1 as const,version:1,compiledAt:'',facts:[{topic:'尺度',value:'角色体长 1.2 厘米',source:'user' as const}],openQuestions:[],workingAssumptions:[{topic:'比例',value:'按尺寸表',basis:'项目设定',constraint:'同框保持比例'}],scaleAnchors:[{name:'角色',quantity:1,lengthCm:1.2,widthCm:.45,heightCm:.45,source:'derived' as const},{name:'容器',quantity:1,lengthCm:15,widthCm:15,heightCm:12,source:'derived' as const}]}};
  const first=await projectSkillApplicationInstructions({projectRoot:()=>f.root},project,'character');
  assert.match(first,/角色体长 1.2 厘米/);
  const directory=path.join(f.root,'.studio','skill-packs');
  assert.equal((await fs.readdir(directory)).filter(name=>name.endsWith('.txt')).length,1);
  const changed={...project,projectFramework:{...project.projectFramework,version:2,facts:[{topic:'尺度',value:'角色体长 1.8 厘米',source:'user' as const}]}};
  const second=await projectSkillApplicationInstructions({projectRoot:()=>f.root},changed,'character');
  assert.match(second,/角色体长 1\.8 厘米/);assert.doesNotMatch(second,/角色体长 1\.2 厘米/);
  assert.equal((await fs.readdir(directory)).filter(name=>name.endsWith('.txt')).length,2);
});

test('missing real Markdown links and reference definitions still fail with their source and target',async t=>{
  const f=await fixture(t);
  for(const content of ['[表演规则](missing.md)','[表演][acting]\n[acting]: missing.md', '[`表演.md`](missing.md)']){
    await fs.writeFile(path.join(f.snapshot,'references','guide.md'),content);
    await assert.rejects(f.read(),error=>{assert.match(String(error),/Skill 规则引用缺失或不可读/);assert.match(String(error),/references\/guide\.md → references\/missing\.md/);return true;});
  }
});

test('real Markdown links cannot escape the snapshot and external or fragment links need no local file',async t=>{
  const f=await fixture(t);
  for(const target of ['../outside.md','%2E%2E/outside.md','/private/tmp/outside.md']){
    await fs.writeFile(path.join(f.snapshot,'SKILL.md'),`[非法引用](${target})`);
    await assert.rejects(f.read(),/超出冻结快照/);
  }
  await fs.writeFile(path.join(f.snapshot,'SKILL.md'),'[远程](https://example.invalid/rules.md) [本页](#rules)');
  assert.match(await f.read(),/远程/);
  await fs.writeFile(path.join(f.root,'outside.md'),'外部规则');
  await fs.symlink(path.join(f.root,'outside.md'),path.join(f.snapshot,'references','linked.md'));
  await assert.rejects(f.read(),/拒绝符号链接/);
});

test('full film libraries above 256 KiB and 256 cards load without dropping unlinked rules',async t=>{
  const f=await fixture(t);
  const cards=Array.from({length: 300},(_,index)=>({name:`frame-${String(index).padStart(3,'0')}.md`,body:`# 四维分析 ${index}\n${'保留真实光影与角色表演。'.repeat(50)}\n完整末尾_${index}`}));
  await Promise.all(cards.map(card=>fs.writeFile(path.join(f.snapshot,'references',card.name),card.body)));
  assert(cards.reduce((bytes,card)=>bytes+Buffer.byteLength(card.body),0)>256*1024);
  const rules=await f.read();
  for(const card of cards)assert(rules.includes(`文件：references/${card.name}\n${card.body}`),card.name);
});

test('oversized rule packages fail explicitly instead of forwarding a truncated subset',async t=>{
  const f=await fixture(t);
  await fs.writeFile(path.join(f.snapshot,'references','oversized.md'),'x'.repeat(SKILL_RULE_LIMITS.bytes));
  await assert.rejects(f.read(),/超过 2 MiB.*未截断规则/);
});
