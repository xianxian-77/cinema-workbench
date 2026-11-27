import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {confined, ensure, fileList} from '../core/files';
import {readSkillRuleResource,skillDocumentSignature,SKILL_RULE_LIMITS,type SkillRuleResource} from '../core/skill-rules';
import {BoundedCache} from '../core/bounded-cache';
import type {ProductionProject} from '../../shared/production-types';
import type {ProductionRuntime} from './contracts';
import {projectAspectRatio} from '../../shared/project-format';
import {applicationManifest,applicationDocumentScopes,type SkillApplicationScope} from './skill-application-manifest';
import {projectFrameworkContext} from '../../shared/project-framework';

/** Identity of the current episode's bound style, including unbinding and same-content version switches. */
export function projectSkillBinding(project: ProductionProject): string {
  return JSON.stringify({projectId: project.id, ownerProjectId: project.parentProjectId || project.id,
    skillId: project.skillId || '', skillVersion: project.skillVersion || '', skillSnapshotPath: project.skillSnapshotPath || '',
    skillHash: project.skillHash || '', skillBindings: project.skillBindings || [], styleGoal: project.styleGoal || '', frameworkVersion: project.projectFramework?.version || 0, aspectRatio: projectAspectRatio(project)});
}

/** Include confirmed project facts and every Markdown rule in the frozen package. */
export async function projectSkillInstructions(runtime: Pick<ProductionRuntime, 'projectRoot'>, project: ProductionProject): Promise<string> {
  return (await projectSkillInstructionResource(runtime,project)).text;
}

export async function projectSkillInstructionResource(runtime: Pick<ProductionRuntime,'projectRoot'>,project: ProductionProject):Promise<SkillRuleResource>{
  const framework=projectFrameworkContext(project.projectFramework);
  const frameworkContext=framework?`项目已确认框架（事实优先；未决问题不得自行补成事实）：\n${framework}`:'';
  const resource=project.skillSnapshotPath?await readSkillRuleResource(await confined(runtime.projectRoot(project.parentProjectId || project.id),project.skillSnapshotPath)):undefined;
  const rules=resource?.text||'';
  const text=frameworkContext?[frameworkContext,rules?`项目风格 Skill：\n${rules}`:''].filter(Boolean).join('\n\n'):rules;
  return {text,contentHash:createHash('sha256').update(text).digest('hex'),documents:resource?.documents||0,bytes:Buffer.byteLength(text),cacheHit:resource?.cacheHit||false};
}

export type {SkillApplicationScope} from './skill-application-manifest';
const applicationPackCache=new BoundedCache<string,Promise<string>>(8);
async function pruneApplicationFiles(directory:string,current:string):Promise<void>{
  const entries=await fs.readdir(directory,{withFileTypes:true});
  const files=await Promise.all(entries.filter(entry=>entry.isFile()&&/^(?:script|character|scene|prop|video|edit)-[a-f0-9]{64}\.txt$/.test(entry.name)).map(async entry=>{
    const filename=path.join(directory,entry.name),info=await fs.stat(filename);
    return {filename,bytes:info.size,modified:info.mtimeMs};
  }));
  files.sort((first,second)=>Number(second.filename===current)-Number(first.filename===current)||second.modified-first.modified);
  let bytes=0;
  for(const [index,file] of files.entries()){
    bytes+=file.bytes;
    if(index>=32||bytes>32*1024*1024)await fs.unlink(file.filename).catch(error=>{if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;});
  }
}

/**
 * Keep the complete frozen package as evidence, while sending only the curated
 * production rules to time-sensitive creative requests. Per-frame analysis
 * cards remain available for auditing but are not repeated for every asset.
 */
export async function projectSkillApplicationInstructions(
  runtime: Pick<ProductionRuntime,'projectRoot'>,
  project: ProductionProject,
  scope: SkillApplicationScope,
):Promise<string> {
  const includeScaleAnchors=scope==='script';
  if(!project.skillSnapshotPath) return projectFrameworkContext(project.projectFramework,{includeScaleAnchors});
  const ownerRoot=await fs.realpath(runtime.projectRoot(project.parentProjectId||project.id));
  const snapshot=await fs.realpath(await confined(ownerRoot,project.skillSnapshotPath));
  const framework=projectFrameworkContext(project.projectFramework,{includeScaleAnchors});
  const signature=await skillDocumentSignature(snapshot);
  const manifest=await applicationManifest(snapshot);
  const cacheKey=createHash('sha256').update(JSON.stringify([snapshot,project.skillHash||'',signature,manifest,scope,framework])).digest('hex');
  const cached=applicationPackCache.get(cacheKey);
  if(cached)return cached;
  const cacheDirectory=path.join(ownerRoot,'.studio','skill-packs');
  const cacheFile=path.join(cacheDirectory,`${scope}-${cacheKey}.txt`);
  try{const persisted=await fs.readFile(cacheFile,'utf8');if(persisted.trim()){applicationPackCache.set(cacheKey,Promise.resolve(persisted));await pruneApplicationFiles(cacheDirectory,cacheFile);return persisted;}}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  const value=(async()=>{
    const files=(await fileList(snapshot)).filter(file=>/\.md$/i.test(file.path));
    ensure(files.length<=SKILL_RULE_LIMITS.documents,'Skill 应用包文档过多；未截断规则');
    if(manifest){
      const paths=new Set(files.map(file=>file.path));
      ensure(manifest.documents.every(document=>paths.has(document.path)),'Skill 应用清单引用了不存在的文档');
      const declared=new Set(manifest.documents.map(document=>document.path));
      ensure(files.every(file=>file.path==='SKILL.md'||declared.has(file.path)),'新增 Skill 文档尚未声明适用阶段，请更新 application-manifest.json');
    }
    const selected=files.filter(file=>{
      return applicationDocumentScopes(file.path,manifest).includes(scope);
    }).sort((first,second)=>first.path==='SKILL.md'?-1:second.path==='SKILL.md'?1:first.path.localeCompare(second.path,'zh-CN'));
    const loaded=await Promise.all(selected.map(async file=>{
      const filename=await confined(snapshot,file.path);
      const body=await fs.readFile(filename,'utf8');
      return {path:file.path,body,bytes:Buffer.byteLength(body)};
    }));
    const selectedBytes=loaded.reduce((total,file)=>total+file.bytes,0);
    ensure(selectedBytes<=SKILL_RULE_LIMITS.bytes,'Skill 应用包超过 2 MiB；未截断规则');
    const header=[
      `项目 Skill 应用包 · ${scope}`,
      manifest?'规则范围：application-manifest.json 显式声明。':'规则范围：兼容旧包的文件名约定；可通过 application-manifest.json 显式声明。',
      `完整冻结 Skill：${files.length} 份 Markdown，hash ${project.skillHash||'未记录'}。`,
      `本次应用规则：${selected.length} 份，约 ${(selectedBytes/1024).toFixed(1)} KiB；逐帧分析卡和研究附录继续作为源证据保留，但不在每次资产或视频请求中重复发送。`,
      '以下文件是本次生成应完整遵守的项目规则。不要虚构未发送的逐帧卡内容，也不要仅复述规则名称。',
    ].join('\n');
    const pack=[header,...(framework?[`项目已确认框架（事实优先；未决问题不得自行补成事实）：\n${framework}`]:[]),...loaded.map(file=>`文件：${file.path}\n${file.body}`)].join('\n\n');
    await fs.mkdir(cacheDirectory,{recursive:true});
    const temporary=path.join(cacheDirectory,`.${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
    await fs.writeFile(temporary,pack,'utf8');
    await fs.rename(temporary,cacheFile);
    await pruneApplicationFiles(cacheDirectory,cacheFile);
    return pack;
  })();
  applicationPackCache.set(cacheKey,value);
  try{return await value;}catch(error){applicationPackCache.delete(cacheKey);throw error;}
}
