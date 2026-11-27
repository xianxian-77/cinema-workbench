import {promises as fs} from 'node:fs';
import path from 'node:path';
import {confined, copyTree, ensure, atomicJson, fileList} from '../core/files';
import {applicationManifest,applicationDocumentScopes,type ApplicationManifest} from './skill-application-manifest';
import {assertSkillApprovedContent,captureSkillContent,type SkillContentIdentity} from '../core/skill-approval';
import {readSkillRules} from '../core/skill-rules';
import {importSkillEvidence, mergeProjectEvidence, snapshotHash} from './evidence';
import {ownerProjectId, sharedProjectRoot} from './episodes';
import {projectSkillBinding} from './skill-context';
import type {ProductionOptions,ProductionRuntime} from './contracts';
import type {Store} from '../core/store';
import {unverifiedQuality} from '../core/training-state';
import type {SkillRecord} from '../../shared/types';
import type {ProductionProject,ProjectSkillBinding} from '../../shared/production-types';
import {validateSkillBindingSources, type SkillBindingReader} from './skill-binding-validation';
import type {SkillReadIdentity} from '../core/skill-lifecycle';

const roles = {'project-style':'项目主风格', 'visual-reference':'补充视觉证据', 'asset-method':'资产一致性方法'} as const;
export type SkillBindingRuntime=Pick<ProductionRuntime,'root'|'uid'|'timestamp'|'getProject'|'saveProject'|'withSubmissionLock'|'resetStages'> & {
  store:Pick<Store,'get'>;
  options:Pick<ProductionOptions,'resourcesDir'>;
} & SkillBindingReader;

type CompositionSource=Pick<SkillRecord,'id'|'title'|'version'|'root'|'quality'|'review'>;
type Selection=Pick<ProjectSkillBinding,'id'|'version'|'role'>;

async function frozenSource(runtime:SkillBindingRuntime,project:ProductionProject,selection:Selection) {
  if(!project.skillSnapshotPath)return;
  const binding=project.skillBindings?.find(item=>item.id===selection.id&&item.version===selection.version);
  const legacy=!project.skillBindings?.length&&project.skillId===selection.id&&project.skillVersion===selection.version;
  const hash=binding?.hash||(legacy?project.skillHash:undefined);
  if(!hash)return;
  const snapshot=await confined(sharedProjectRoot(runtime,project),project.skillSnapshotPath);
  const root=binding?await confined(snapshot,binding.path):snapshot;
  ensure(await snapshotHash(root)===hash,'项目中冻结的 Skill 文件已经变化，请重新选择该 Skill');
  const quality=binding?.quality||unverifiedQuality;
  return {
    source:{id:selection.id,title:binding?.name||project.skillName||selection.id,version:selection.version,root,quality},
    reviewed:quality.human==='approved',
    hash,
  };
}

function invalidateStyleOutputs(runtime:SkillBindingRuntime,project:ProductionProject) {
  project.shots.forEach(shot=>{if(shot.videoPath)shot.stale=true;});
  runtime.resetStages(project,'video');
}

/** A composition is a new immutable snapshot; original packages and their quality states are retained. */
export async function bindProjectSkills(runtime: SkillBindingRuntime, input: Record<string,unknown>) {
  const editing=input.editSelection===true;
  ensure(Array.isArray(input.skills)&&(editing||input.skills.length>0)&&input.skills.length<=8,editing?'最多选择 8 个 Skill':'请选择 1–8 个 Skill');
  const selected = input.skills.map(value=>{
    ensure(value && typeof value==='object', 'Skill 选择无效');
    const row=value as Record<string,unknown>;
    ensure(typeof row.id==='string' && typeof row.version==='string' && typeof row.role==='string' && Object.hasOwn(roles,row.role), 'Skill 版本或职责无效');
    return {id:row.id,version:row.version,role:row.role as ProjectSkillBinding['role']};
  });
  ensure(new Set(selected.map(row=>row.id)).size===selected.length, '同一 Skill 不能重复选择');
  ensure(!selected.length||selected.filter(row=>row.role==='project-style').length===1, '请选择一个项目主风格');
  return runtime.withSubmissionLock(`skill-binding:${ownerProjectId(runtime.store,String(input.projectId))}`, async()=>{
    const project=runtime.getProject(input.projectId), previous=projectSkillBinding(project);
    ensure(!project.archivedAt, '项目已归档，请先恢复');
    if(!selected.length){
      if(!project.skillId&&!project.skillSnapshotPath&&!project.skillBindings?.length)return project;
      delete project.skillId;delete project.skillName;delete project.skillVersion;
      delete project.skillSnapshotPath;delete project.skillHash;delete project.skillBindings;
      invalidateStyleOutputs(runtime,project);
      return runtime.saveProject(project);
    }
    const sources:CompositionSource[]=[];
    const frozenLayers=new Map<number,{reviewed:boolean;hash:string}>();
    const identities:SkillContentIdentity[]=[];
    const revisions:SkillReadIdentity[]=[];
    for(const [index,selection] of selected.entries()){
      const skill=editing?await runtime.getSkill(selection.id).catch(()=>undefined):await runtime.getSkill(selection.id);
      if(editing&&skill?.version!==selection.version){
        const frozen=await frozenSource(runtime,project,selection);
        if(frozen){
          ensure(input.allowUnreviewed===true||frozen.reviewed,`「${frozen.source.title}」待人工复核`);
          frozenLayers.set(index,frozen);
          sources.push(frozen.source);
          identities.push(await captureSkillContent(frozen.source));
          continue;
        }
      }
      ensure(skill,'找不到选择的 Skill，请重新选择');
      ensure(skill.version===selection.version, `「${skill.title}」版本已变化，请重新选择`);
      if(input.allowUnreviewed!==true)ensure(skill.quality.human==='approved',`「${skill.title}」待人工复核`);
      revisions.push(runtime.captureSkillIdentity(skill));
      identities.push(input.allowUnreviewed===true?await captureSkillContent(skill):await assertSkillApprovedContent(skill));
      sources.push(structuredClone(skill));
    }
    const relative=path.posix.join('skills',`composition-${runtime.uid()}`), root=await confined(sharedProjectRoot(runtime,project),relative,true);
    let saved=false;
    try{
      const bindings:ProjectSkillBinding[]=[];
      const frames:Record<string,unknown>[]=[];
      const manifest:ApplicationManifest={schemaVersion:1,documents:[]};
      for(let index=0;index<sources.length;index++){
        const skill=sources[index], layer=`layers/${index+1}`, sourceHash=await snapshotHash(skill.root);
        const frozen=frozenLayers.get(index);
        ensure(!frozen||frozen.hash===sourceHash,'项目中冻结的 Skill 文件已经变化，请重新选择该 Skill');
        const destination=path.join(root,layer);
        await copyTree(skill.root,destination);
        ensure(await snapshotHash(destination)===sourceHash, 'Skill 复制过程中内容变化，请重试');
        ensure((await captureSkillContent({root:destination,version:skill.version})).hash===identities[index].hash,'Skill 复制内容与核对的内容不一致，请重新复核');
        const layerManifest=await applicationManifest(destination);
        for(const file of (await fileList(destination)).filter(file=>/\.md$/i.test(file.path))){
          manifest.documents.push({path:path.posix.join(layer,file.path),scopes:applicationDocumentScopes(file.path,layerManifest)});
        }
        const reviewed=frozen?.reviewed??(skill.quality.human==='approved'&&skill.review?.version===skill.version&&skill.review.contentHash===identities[index].hash);
        bindings.push({id:skill.id,name:skill.title,version:skill.version,hash:sourceHash,role:selected[index].role,path:layer,quality:{...skill.quality,human:reviewed?'approved':'pending'}});
        let library:{frames?:Record<string,unknown>[]}|undefined;
        try{library=JSON.parse(await fs.readFile(await confined(destination,'references/library.json'),'utf8'));}
        catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
        for(const row of library?.frames || []){
          ensure(typeof row.id==='string', 'Skill 图库缺少帧 ID');
          const transformed={...row,id:`L${index+1}:${row.id}`,source_id:`L${index+1}:${row.source_id || 'source'}`,skill:skill.title,skillVersion:skill.version};
          for(const field of ['image','annotated_image','card','composition_card','atmosphere_card','performance_card'])if(typeof row[field]==='string'){
            await confined(destination,row[field] as string);
            (transformed as Record<string,unknown>)[field]=path.posix.join(layer,row[field] as string);
          }
          frames.push(transformed);
        }
      }
      await fs.mkdir(path.join(root,'references'),{recursive:true});
      await atomicJson(path.join(root,'references/library.json'),{frames});
      await atomicJson(path.join(root,'bindings.json'),bindings);
      await atomicJson(path.join(root,'application-manifest.json'),manifest);
      const compositionTemplate=await fs.readFile(path.join(runtime.options.resourcesDir||path.resolve('resources'),'production','skill-composition.md'),'utf8');
      const bindingRows=bindings.map(row=>`- ${roles[row.role]}：[${row.name} v${row.version}](${row.path}/SKILL.md)。结构 ${row.quality.structure}；行为 ${row.quality.behavior}；人工 ${row.quality.human}。`).join('\n');
      await fs.writeFile(path.join(root,'SKILL.md'),compositionTemplate.replace('{{bindings}}',bindingRows));
      await readSkillRules(root); // Resolve every rule now, before saving a partially usable binding.
      for(let index=0;index<sources.length;index++){
        if(frozenLayers.has(index))continue;
        const current=await runtime.getSkill(sources[index].id);
        ensure(current.version===sources[index].version && current.root===sources[index].root && JSON.stringify(current.quality)===JSON.stringify(sources[index].quality) && await snapshotHash(current.root)===bindings[index].hash, '组合期间 Skill 已更新，请重新核对所选版本');
        ensure((await captureSkillContent(current)).hash===identities[index].hash,'组合期间 Skill 内容已变化，请重新核对');
        if(input.allowUnreviewed!==true)ensure(current.review?.version===identities[index].version&&current.review.contentHash===identities[index].hash,'组合期间 Skill 复核身份已变化，请重新核对');
      }
      const primary=bindings.find(row=>row.role==='project-style')!;
      const hash=await snapshotHash(root);
      if(project.skillHash===hash && project.skillSnapshotPath){
        const frozen=await confined(sharedProjectRoot(runtime,project),project.skillSnapshotPath);
        if(await snapshotHash(frozen)===hash){
          const fresh=runtime.getProject(project.id);
          ensure(projectSkillBinding(fresh)===previous, '核对期间项目绑定已变化，请重试');
          if(revisions.length)runtime.assertSkillIdentity(revisions);
          return fresh;
        }
      }
      await importSkillEvidence(runtime,project,{id:primary.id,title:primary.name,version:primary.version,root},hash);
      await validateSkillBindingSources(sources,identities);
      const fresh=runtime.getProject(project.id);
      ensure(projectSkillBinding(fresh)===previous, '组合期间项目绑定已变化，请重试');
      mergeProjectEvidence(fresh,project);
      Object.assign(fresh,{skillId:primary.id,skillName:primary.name,skillVersion:primary.version,skillHash:hash,skillSnapshotPath:relative,skillBindings:bindings});
      invalidateStyleOutputs(runtime,fresh);
      if(revisions.length)runtime.assertSkillIdentity(revisions);
      const result=runtime.saveProject(fresh);saved=true;return result;
    }finally{if(!saved)await fs.rm(root,{recursive:true,force:true});}
  });
}
