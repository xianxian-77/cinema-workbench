import {promises as fs} from 'node:fs';
import path from 'node:path';
import {confined,ensure,safeRelative} from '../core/files';
import {SKILL_RULE_LIMITS} from '../core/skill-rules';

export type SkillApplicationScope = 'script'|'character'|'scene'|'prop'|'video'|'edit';

const excludedRuntimeDocuments=new Set(['安装与迁移.md','快速使用.md','交付验收.md','覆盖矩阵.md','逐片研究.md']);
const evidenceCardDirectories=new Set(['人物表演分析','情绪色彩氛围分析','构图分析','逐帧分析']);
const imageScopes=new Set<SkillApplicationScope>(['character','scene','prop']);
const promptScopes=new Set<SkillApplicationScope>(['character','scene','prop','video','edit']);
const sceneScopes=new Set<SkillApplicationScope>(['scene','prop','video']);
const performanceScopes=new Set<SkillApplicationScope>(['script','character','video']);
const documentScopes:Record<string,ReadonlySet<SkillApplicationScope>>={
  'MJ提示词适配.md':imageScopes,
  '用户提示词表达经验.md':promptScopes,
  '光影分类草案.md':promptScopes,
  '光影参数与重建方法.md':promptScopes,
  '构图分类草案.md':promptScopes,
  '场景构图研究.md':sceneScopes,
  '场景情绪色彩氛围研究.md':sceneScopes,
  '情绪色彩氛围分类.md':sceneScopes,
  '场景光影研究.md':sceneScopes,
  '场景地图.md':new Set(['scene','prop','video']),
  '场景人物表演研究.md':performanceScopes,
  '人物表演分类与观察方法.md':performanceScopes,
  '表情与情绪表演方法.md':performanceScopes,
  '视频光影与调色写法.md':new Set(['video','edit']),
};
const applicationScopes:SkillApplicationScope[]=['script','character','scene','prop','video','edit'];
export type ApplicationManifest={schemaVersion:1;documents:Array<{path:string;scopes:SkillApplicationScope[]}>};
export async function applicationManifest(snapshot:string):Promise<ApplicationManifest|undefined>{
  let filename:string;
  try{filename=await confined(snapshot,'application-manifest.json');}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;}
  const info=await fs.stat(filename);ensure(info.isFile()&&info.size<=256*1024,'Skill 应用清单过大或不是文件');
  const manifest=JSON.parse(await fs.readFile(filename,'utf8')) as ApplicationManifest;
  ensure(manifest.schemaVersion===1&&Array.isArray(manifest.documents)&&manifest.documents.length<=SKILL_RULE_LIMITS.documents,'Skill 应用清单格式无效');
  const seen=new Set<string>();
  for(const document of manifest.documents){
    ensure(document&&typeof document.path==='string'&&document.path.endsWith('.md'),'Skill 应用清单文档无效');
    safeRelative(document.path);ensure(!document.path.includes('\\')&&!seen.has(document.path),'Skill 应用清单路径无效或重复');seen.add(document.path);
    ensure(Array.isArray(document.scopes)&&document.scopes.every(scope=>applicationScopes.includes(scope)),'Skill 应用清单阶段无效');
  }
  return manifest;
}

export function applicationDocumentScopes(relative:string,manifest?:ApplicationManifest):SkillApplicationScope[]{
  if(relative==='SKILL.md')return [...applicationScopes];
  if(manifest){const document=manifest.documents.find(row=>row.path===relative);ensure(document,'新增 Skill 文档尚未声明适用阶段，请更新 application-manifest.json');return document.scopes;}
  const name=path.posix.basename(relative),applicable=documentScopes[name];
  if(excludedRuntimeDocuments.has(name)||relative.split('/').slice(0,-1).some(segment=>evidenceCardDirectories.has(segment)))return [];
  return applicable?[...applicable]:[...applicationScopes];
}
