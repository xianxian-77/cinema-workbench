import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {confinedMetadata,ensure,fileList} from './files';

/** File names and link examples inside code are documentation, not required local dependencies. */
function markdownLinkText(body: string): string {
  let fence: {marker: string; length: number} | undefined;
  const prose=body.split('\n').map(line=>{
    const marker=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if(fence){
      if(marker && marker[1][0]===fence.marker && marker[1].length>=fence.length && !marker[2].trim())fence=undefined;
      return '';
    }
    if(marker){fence={marker:marker[1][0],length:marker[1].length};return '';}
    return line;
  }).join('\n');
  return prose.replace(/(`+)[\s\S]*?\1(?!`)/g,'');
}

// A film library includes four analysis cards per frame plus its shared methods.
// Allow a full sampled library; keep a bounded local-file read instead of truncating rules.
export const SKILL_RULE_LIMITS = {documents: 2048, bytes: 2 * 1024 * 1024} as const;

/** Read every local Markdown rule without silent truncation or executing package content. */
export interface SkillRuleResource {text: string; contentHash: string; documents: number; bytes: number; cacheHit: boolean;}
async function readRuleSnapshot(root:string):Promise<{signature:string;resource:Omit<SkillRuleResource,'cacheHit'>}> {
  const markdown = (await fileList(root)).filter(file => /\.md$/i.test(file.path) && file.path !== 'SKILL.md');
  const seen = new Set<string>(), queue: Array<{relative: string; source?: string}> = ['SKILL.md', ...markdown.map(file => file.path)].map(relative=>({relative})), documents: string[] = [];
  const hash = createHash('sha256');
  let bytes = 0;
  while (queue.length) {
    const {relative,source} = queue.shift()!;
    if (seen.has(relative)) continue;
    seen.add(relative); ensure(seen.size <= SKILL_RULE_LIMITS.documents, `所选 Skill 规则超过 ${SKILL_RULE_LIMITS.documents} 份，请拆分资料后重试；未截断规则`);
    const {filename, info: before} = await confinedMetadata(root, relative).catch(error=>{
      if(source)throw new Error(`Skill 规则引用缺失或不可读：${source} → ${relative}（${error instanceof Error?error.message:String(error)}）`);
      throw error;
    });
    ensure(before.isFile(), `Skill 规则不是文件：${relative}`);
    ensure(bytes + before.size <= SKILL_RULE_LIMITS.bytes, `所选 Skill 规则超过 ${SKILL_RULE_LIMITS.bytes / 1024 / 1024} MiB，请拆分资料后重试；未截断规则`);
    hash.update(relative).update('\0').update(String(before.size)).update('\0');
    const chunks:Buffer[] = [];
    let readBytes = 0;
    for await (const chunk of createReadStream(filename)) {
      readBytes += chunk.length;
      ensure(bytes + readBytes <= SKILL_RULE_LIMITS.bytes, `所选 Skill 规则超过 ${SKILL_RULE_LIMITS.bytes / 1024 / 1024} MiB，请拆分资料后重试；未截断规则`);
      hash.update(chunk);
      chunks.push(chunk);
    }
    const after = await fs.stat(filename);
    ensure(readBytes === before.size && after.size === before.size && after.mtimeMs === before.mtimeMs && after.ctimeMs === before.ctimeMs && after.ino === before.ino, 'Skill 规则在读取期间已有修改，请重试');
    bytes += readBytes;
    const body = Buffer.concat(chunks).toString('utf8');
    documents.push(`文件：${relative}\n${body}`);
    const prose = markdownLinkText(body);
    const links = [...prose.matchAll(/\[[^\]]*\]\((?:<([^>]+)>|([^\s)]+))(?:\s+[^)]*)?\)/g)].map(match => match[1] || match[2]);
    const definitions = [...prose.matchAll(/^\s*\[[^\]]+\]:\s*(?:<([^>]+)>|(\S+))/gm)].map(match => match[1] || match[2]);
    for (let link of [...links, ...definitions]) {
      if (/^[a-z][a-z\d+.-]*:|^#|^\/\//i.test(link)) continue;
      link = link.split('#')[0];
      try {link = decodeURIComponent(link);} catch {throw new Error('Skill Markdown 引用编码无效');}
      if (!/\.md$/i.test(link)) continue;
      const target = path.normalize(path.join(path.dirname(relative), link));
      ensure(!path.isAbsolute(link) && target !== '..' && !target.startsWith('../'), 'Skill 规则引用超出冻结快照');
      if (!seen.has(target)) queue.push({relative:target,source:relative});
    }
  }
  const text=documents.join('\n\n');
  return {signature:hash.digest('hex'),resource:{text,contentHash:createHash('sha256').update(text).digest('hex'),documents:documents.length,bytes:Buffer.byteLength(text)}};
}

const rulesCache=new Map<string,{value:Promise<Omit<SkillRuleResource,'cacheHit'>>}>();
const metadataRulesCache=new Map<string,{value:Promise<Omit<SkillRuleResource,'cacheHit'>>}>();
const persistentRuleCache=path.join(tmpdir(),'skill-studio-rule-cache');
const ruleCacheVersion=1;

async function pruneRuleCache(current:string){
  const entries=await fs.readdir(persistentRuleCache,{withFileTypes:true}).catch(()=>[]);
  const files=await Promise.all(entries.filter(entry=>entry.isFile()&&/^[a-f0-9]{64}\.json$/.test(entry.name)).map(async entry=>{
    const filename=path.join(persistentRuleCache,entry.name),info=await fs.stat(filename);
    return {filename,bytes:info.size,modified:info.mtimeMs};
  }));
  files.sort((first,second)=>Number(second.filename===current)-Number(first.filename===current)||second.modified-first.modified);
  let bytes=0;
  for(const [index,file] of files.entries()){
    bytes+=file.bytes;
    if(index>=16||bytes>32*1024*1024)await fs.unlink(file.filename).catch(error=>{if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;});
  }
}

async function readPersistentRuleCache(root:string,metadataSignature:string):Promise<Omit<SkillRuleResource,'cacheHit'>|undefined>{
  const key=createHash('sha256').update(root).update('\0').update(metadataSignature).digest('hex');
  const filename=path.join(persistentRuleCache,`${key}.json`);
  try{
    const value=JSON.parse(await fs.readFile(filename,'utf8')) as {version?:number;root?:string;metadataSignature?:string;resource?:Omit<SkillRuleResource,'cacheHit'>};
    if(value.version!==ruleCacheVersion||value.root!==root||value.metadataSignature!==metadataSignature||!value.resource)return undefined;
    const {text,contentHash,documents,bytes}=value.resource;
    if(typeof text!=='string'||typeof contentHash!=='string'||typeof documents!=='number'||typeof bytes!=='number')return undefined;
    ensure(contentHash===createHash('sha256').update(text).digest('hex'),'Skill 规则缓存内容不一致');
    ensure(bytes===Buffer.byteLength(text),'Skill 规则缓存长度不一致');
    return {text,contentHash,documents,bytes};
  }catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;
    return undefined;
  }
}

async function writePersistentRuleCache(root:string,metadataSignature:string,resource:Omit<SkillRuleResource,'cacheHit'>):Promise<void>{
  const key=createHash('sha256').update(root).update('\0').update(metadataSignature).digest('hex');
  await fs.mkdir(persistentRuleCache,{recursive:true,mode:0o700});
  const filename=path.join(persistentRuleCache,`${key}.json`);
  const temporary=path.join(persistentRuleCache,`.${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  await fs.writeFile(temporary,JSON.stringify({version:ruleCacheVersion,root,metadataSignature,resource}),{encoding:'utf8',mode:0o600});
  await fs.rename(temporary,filename);
  await pruneRuleCache(filename);
}

/** Enumerate and stat all Markdown dependencies on every read; edits, deletions and symlinks invalidate. */
export async function skillDocumentSignature(root:string):Promise<string>{
  const files=(await fileList(root)).filter(file=>/\.md$/i.test(file.path));
  return JSON.stringify(await Promise.all(files.map(async file=>{const {info}=await confinedMetadata(root,file.path);return [file.path,info.size,info.mtimeMs,info.ctimeMs,info.ino];})));
}
export async function readSkillRuleResource(root:string):Promise<SkillRuleResource>{
  root=await fs.realpath(root);
  const metadataSignature=await skillDocumentSignature(root);
  const metadataKey=`${root}\0${metadataSignature}`,fileCached=metadataRulesCache.get(metadataKey);
  if(fileCached){metadataRulesCache.delete(metadataKey);metadataRulesCache.set(metadataKey,fileCached);return {...await fileCached.value,cacheHit:true};}
  const persisted=await readPersistentRuleCache(root,metadataSignature);
  if(persisted){
    const entry={value:Promise.resolve(persisted)};
    metadataRulesCache.set(metadataKey,entry);
    while(metadataRulesCache.size>16)metadataRulesCache.delete(metadataRulesCache.keys().next().value!);
    return {...persisted,cacheHit:true};
  }
  const snapshot=await readRuleSnapshot(root),signature=snapshot.signature,prior=rulesCache.get(signature);
  if(prior){rulesCache.delete(signature);rulesCache.set(signature,prior);return {...await prior.value,cacheHit:true};}
  const entry={value:(async()=>{
    ensure((await skillDocumentSignature(root))===metadataSignature,'Skill 规则在读取期间已有修改，请重试');
    return snapshot.resource;
  })()};rulesCache.set(signature,entry);
  metadataRulesCache.set(metadataKey,entry);
  while(rulesCache.size>8)rulesCache.delete(rulesCache.keys().next().value!);
  while(metadataRulesCache.size>16)metadataRulesCache.delete(metadataRulesCache.keys().next().value!);
  try{
    const resource=await entry.value;
    await writePersistentRuleCache(root,metadataSignature,resource).catch(()=>undefined);
    return {...resource,cacheHit:false};
  }catch(error){
    if(rulesCache.get(signature)===entry)rulesCache.delete(signature);
    if(metadataRulesCache.get(metadataKey)===entry)metadataRulesCache.delete(metadataKey);
    throw error;
  }
}
export async function readSkillRules(root:string):Promise<string>{
  return (await readSkillRuleResource(root)).text;
}
