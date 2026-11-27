import type {AssetKind, ProductionAsset, ProductionProject} from '../../../shared/production-types';
import type {
  FrameAssetEvidence, FrameAssetIdentityOperation, FrameAssetLibraryDetail, FrameAssetLibraryReadInput,
  FrameAssetLibraryState, FrameAssetLibraryView, FrameAssetLibraryWriteInput, FrameAssetMatchInput,
  FrameAssetMergeInput, FrameAssetRecord, FrameAssetRequirementsInput, FrameAssetSplitInput,
  FrameAssetSubjectInput, FrameAssetBasis,
} from '../../../shared/frame-asset-library';
import {ensure} from '../../core/files';
import {text} from '../validation';
import {frameHash} from './hash';
import {frameStoryValid} from './story-source';
import {frameProjectCreativeReferences} from '../../../shared/frame-references';
import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {isScriptAssetEvidence} from '../../../shared/frame-asset-state';
import {frameSourceUnits} from '../../../shared/frame-source';
import {frameScriptAssetSource} from './script-asset-source';

export interface FrameAssetLibraryRuntime {
  readProject(id: string): ProductionProject;
  saveProject(project: ProductionProject): ProductionProject;
  uid(): string;
  timestamp(): string;
  captureBasis(project: ProductionProject, references: {assetId: string; revisionId: string}[]): Promise<FrameAssetBasis[]>;
}

const ownerOf = (project: ProductionProject) => project.parentProjectId || project.id;
const clone = <Value>(value: Value): Value => structuredClone(value);
const kinds: AssetKind[] = ['character', 'scene', 'prop'];

function legacyRoot(project:ProductionProject,asset:ProductionAsset):ProductionAsset {
  let root=asset;const seen=new Set<string>();
  while(root.parentAssetId&&!seen.has(root.id)){
    const parent=project.assets.find(item=>item.id===root.parentAssetId);if(!parent)break;
    seen.add(root.id);root=parent;
  }
  return seen.has(root.id)?project.assets.find(item=>seen.has(item.id))!:root;
}

function strings(value: unknown, label: string): string[] {
  ensure(Array.isArray(value), `${label}必须是数组`);
  const result = value.map(item => text(item, label));
  ensure(new Set(result).size === result.length, `${label}不能重复`);
  return result;
}

export function frameAssetLibraryRecord(asset: ProductionAsset): FrameAssetRecord {
  if (asset.library) return clone(asset.library);
  const identityPurpose = !asset.purpose || ['identity', 'environment', 'prop'].includes(asset.purpose);
  return {role: !asset.parentAssetId && identityPurpose ? 'subject' : 'legacy', traits: {}};
}

export function frameAssetLibraryRevision(project: ProductionProject): string {
  return frameHash(['frame-asset-library-v1', ownerOf(project), project.assets, project.assetLibrary || null,project.frame?.creativeReferences,project.frame?.assetReferences]);
}

export function frameAssetConfirmedMatch(library:FrameAssetLibraryState,requirementId:string) {
  const latest=library.matches.findLast(item=>item.requirementId===requirementId);
  if(!latest)return;
  let current=latest;const seen=new Set<string>();
  while(!seen.has(current.id)){
    seen.add(current.id);
    if(current.source==='human'&&current.confirmedAt)return latest;
    const previous=library.matches.find(item=>item.id===current.inheritedFromMatchId&&item.subjectId===current.subjectId);
    if(!previous)return;current=previous;
  }
}

export function selectFrameStoryAssetRevision(project:ProductionProject,asset:ProductionAsset,revisionId:string,identity:Pick<FrameAssetLibraryRuntime,'uid'|'timestamp'>):boolean {
  const library=project.assetLibrary,story=project.frame?.storyVersions?.find(item=>item.id===project.frame?.selectedStoryId);
  if(!library||!frameStoryValid(story,project.id)||story.scriptText!==project.script)return false;
  if(story.breakdownCandidateId&&project.frame?.selectedBreakdownId&&story.breakdownCandidateId!==project.frame.selectedBreakdownId)return false;
  ensure(asset.revisions.some(item=>item.id===revisionId),'所选图片版本不属于此资产');
  let changed=false;
  for(const requirement of library.requirements){
    if(requirement.evidence.projectId!==project.id||requirement.evidence.storyId!==story.id||requirement.kind!==asset.kind||requirement.status==='pending'||requirement.status==='needs-review')continue;
    const match=frameAssetConfirmedMatch(library,requirement.id);
    if(!match||match.subjectId!==asset.id||match.revisionId===revisionId)continue;
    const subject=project.assets.find(item=>item.id===match.subjectId);
    if(!subject||subject.kind!==requirement.kind||subject.library?.mergedIntoId)continue;
    library.matches.push({id:identity.uid(),requirementId:requirement.id,subjectId:subject.id,revisionId,
      source:'human',confirmedAt:identity.timestamp(),createdAt:identity.timestamp(),rationale:'人工在当前故事已确认资产上明确选择母图版本'});
    requirement.status='resolved';changed=true;
  }
  return changed;
}

function saveCreativeReferences(project:ProductionProject,asset:ProductionAsset,requested:string[]|undefined,source:'human'|'model') {
  if(requested===undefined)return;
  ensure(source==='human','模型不能代替人工确认上传参考选择');
  ensure(project.frame,'上传参考只适用于新版制作项目');
  const creativeReferenceIds=strings(requested,'上传参考图');
  ensure(creativeReferenceIds.length<=FRAME_PRODUCT_CAPACITY.referenceSelectionItems,`同一资产最多关联 ${FRAME_PRODUCT_CAPACITY.referenceSelectionItems} 张上传参考图`);
  const known=new Set((project.frame.creativeReferences||[]).map(item=>item.id));
  for(const id of creativeReferenceIds)ensure(known.has(id),`找不到上传参考图 ${id}`);
  const previous=project.frame.assetReferences?.[asset.id];
  project.frame.assetReferences||={};
  project.frame.assetReferences[asset.id]={...previous,assetIds:previous?.assetIds||[],notes:previous?.notes||'',creativeReferenceIds,
    excludedProjectCreativeReferenceIds:frameProjectCreativeReferences(project).map(item=>item.id).filter(id=>!creativeReferenceIds.includes(id))};
  delete asset.promptCompilation;
}

function state(project: ProductionProject): FrameAssetLibraryState {
  return project.assetLibrary || {schemaVersion: 1, requirements: [], matches: [], operations: []};
}

function assetLibraryWithLiveSubjects(project: ProductionProject): FrameAssetLibraryState {
  const library = state(project);
  const assetIds = new Set(project.assets.map(asset => asset.id));
  const latest = new Map(library.matches.map(match => [match.requirementId, match]));
  const exists = (match: FrameAssetLibraryState['matches'][number]) => assetIds.has(match.subjectId) && (!match.variantId || assetIds.has(match.variantId));
  const detached = new Set([...latest.values()].filter(match => !exists(match)).map(match => match.requirementId));
  return {...library,
    matches: library.matches.filter(match => !detached.has(match.requirementId) && exists(match)),
    requirements: library.requirements.map(requirement => {
      const candidateSubjectIds = requirement.candidateSubjectIds.filter(id => assetIds.has(id));
      const hasMatch = latest.has(requirement.id) && !detached.has(requirement.id);
      const lostCandidates = requirement.candidateSubjectIds.length > 0 && candidateSubjectIds.length === 0;
      const status = !hasMatch && (detached.has(requirement.id) || requirement.status === 'resolved' || requirement.status === 'missing-media' ||
        requirement.status === 'needs-review' && lostCandidates) ? 'pending' : requirement.status;
      return {...requirement, candidateSubjectIds, status};
    }),
  };
}

export function clearMissingFrameAssetSubjects(project: ProductionProject): void {
  if(project.assetLibrary)project.assetLibrary = assetLibraryWithLiveSubjects(project);
}

export function migrateFrameAssetLibrary(project: ProductionProject): void {
  for (const version of [project, ...(project.versionSnapshots || [])]) {
    ensure(!version.assetLibrary || version.assetLibrary.schemaVersion === 1, '资产库格式需要更新应用后读取，原记录已保留');
    if(version.frame?.assetWorkflow==='simple')continue;
    version.assetLibrary ||= {schemaVersion: 1, requirements: [], matches: [], operations: []};
    for (const asset of version.assets) asset.library ||= frameAssetLibraryRecord(asset);
  }
}

export function rebaseFrameAssetLibrary(project: ProductionProject, sourceProjectId: string, targetProjectId: string): void {
  for (const version of [project, ...(project.versionSnapshots || [])]) {
    for (const asset of version.assets) if (asset.library?.evidence?.projectId === sourceProjectId) asset.library.evidence.projectId = targetProjectId;
    for (const requirement of version.assetLibrary?.requirements || []) if (requirement.evidence.projectId === sourceProjectId) requirement.evidence.projectId = targetProjectId;
  }
}

function assetById(project: ProductionProject, id: string): ProductionAsset {
  const asset = project.assets.find(item => item.id === id);
  ensure(asset, '资产不存在或不属于当前项目');
  return asset;
}

export function frameAssetCanonicalSubject(project: ProductionProject, id: string): ProductionAsset {
  let current = assetById(project, text(id, '主体标识'));
  const seen = new Set<string>();
  const kind = current.kind;
  while (true) {
    ensure(!seen.has(current.id), '资产身份关系存在循环，请先核对');
    seen.add(current.id);
    const record = frameAssetLibraryRecord(current);
    if (record.role === 'variant' && record.subjectId) {current = assetById(project, record.subjectId); continue;}
    ensure(record.role === 'subject', '历史子资产需要先确认主体或变体关系');
    ensure(current.kind === kind, '主体与变体类别不一致');
    if (!record.mergedIntoId) return current;
    current = assetById(project, record.mergedIntoId);
  }
}

function validateEvidence(runtime: FrameAssetLibraryRuntime, project: ProductionProject, value: FrameAssetEvidence): FrameAssetEvidence {
  ensure(value && typeof value === 'object', '请提供剧情来源依据');
  const projectId = text(value.projectId, '来源分集标识');
  const source = projectId === project.id ? project : runtime.readProject(projectId);
  ensure(ownerOf(source) === ownerOf(project), '剧情依据不属于同一项目');
  const storyId = text(value.storyId, '来源故事标识');
  const sourceIds = strings(value.sourceIds, '剧情原文位置');
  ensure(sourceIds.length > 0, '剧情依据缺少原文位置');
  let script: string;
  let known: Set<string>;
  if (isScriptAssetEvidence({storyId})) {
    const current = frameScriptAssetSource(source);
    ensure(current.matches(storyId), '剧本正文已变化，请从当前剧本重新提取角色');
    script = current.script;
    known = new Set(frameSourceUnits(script).map(unit => unit.id));
  } else {
    const story = source.frame?.storyVersions?.find(item => item.id === storyId);
    ensure(frameStoryValid(story, source.id), '请提供已保存且来源完整的故事版本');
    script = story.scriptText;
    known = new Set([
      ...story.shots.flatMap(item => [item.id, ...(item.sourceBreakdownShotId ? [item.sourceBreakdownShotId] : [])]),
      ...(story.sourceUnits || []).map(item => item.id),
      ...(story.breakdown ? [...story.breakdown.characters, ...story.breakdown.locations, ...story.breakdown.props, ...story.breakdown.scenes, ...story.breakdown.shots].flatMap(item => [item.id, ...item.source_ids]) : []),
    ]);
  }
  ensure(sourceIds.every(id => known.has(id)), '剧情原文位置不属于指定故事');
  const quote = text(value.quote, '剧情原文');
  ensure(script.includes(quote), '剧情依据必须包含可核对的原文');
  return {projectId, storyId, sourceIds, quote, rationale: text(value.rationale, '剧情判断依据')};
}

function validateSubject(project: ProductionProject, id: string): ProductionAsset {
  const target = frameAssetCanonicalSubject(project, id);
  ensure(target.id === id, '请使用当前统一主体标识');
  return target;
}

function affectedPrograms(project: ProductionProject, assetIds: string[]): string[] {
  const ids = new Set(assetIds);
  return (project.frame?.programs || []).filter(program => program.segments.some(segment => segment.referenceAssetIds.some(id => ids.has(id)))).map(program => program.id);
}

export function createFrameAssetLibrary(runtime: FrameAssetLibraryRuntime) {
  const readProject = (projectId: string) => {
    const project = runtime.readProject(text(projectId, '项目标识'));
    ensure(!project.archivedAt, '项目已归档，请恢复后再操作');
    return project;
  };
  const editable = (input: FrameAssetLibraryWriteInput) => {
    const project = readProject(input.projectId);
    ensure(project.frame?.assetWorkflow!=='simple','当前项目直接使用角色卡和所选图片，无需操作旧资产身份库');
    ensure(text(input.expectedRevision, '资产库预期修订') === frameAssetLibraryRevision(project), '资产库已变化，请刷新后重新提交，原草稿已保留');
    project.assetLibrary = clone(state(project));
    migrateFrameAssetLibrary(project);
    clearMissingFrameAssetSubjects(project);
    return project;
  };
  const view = (project: ProductionProject, input: FrameAssetLibraryReadInput): FrameAssetLibraryView => {
    const offset = input.offset ?? 0, limit = input.limit ?? 40;
    ensure(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit >= 1 && limit <= 200, '资产列表分页范围无效');
    if (input.kind !== undefined) ensure(kinds.includes(input.kind), '资产类别无效');
    if (input.subjectId) assetById(project, input.subjectId);
    const values = project.assets.filter(asset => {
      if (input.kind && asset.kind !== input.kind) return false;
      const record = frameAssetLibraryRecord(asset);
      if(input.subjectsOnly&&(asset.purpose==='atmosphere'||record.mergedIntoId||record.role==='variant'||record.role==='legacy'&&legacyRoot(project,asset).id!==asset.id))return false;
      if (input.subjectId && (record.role==='legacy'?legacyRoot(project,asset).id:frameAssetCanonicalSubject(project,asset.id).id)!==input.subjectId) return false;
      return true;
    });
    const library = assetLibraryWithLiveSubjects(project);
    const currentScript = frameScriptAssetSource(project);
    const allRequirements = library.requirements.filter(item => item.kind==='character' && item.evidence.projectId === project.id && (input.storyId
      ? item.evidence.storyId === input.storyId
      : !isScriptAssetEvidence(item.evidence) || currentScript.matches(item.evidence.storyId)));
    const requirements = allRequirements.slice(offset, offset + limit);
    const ids = new Set(requirements.map(item => item.id));
    return {
      ownerProjectId: ownerOf(project), expectedRevision: frameAssetLibraryRevision(project),
      entries: values.slice(offset, offset + limit).map(asset => ({id: asset.id, kind: asset.kind, name: asset.name, aliases: clone(asset.aliases || []), description: asset.description, library: frameAssetLibraryRecord(asset), adoptedRevisionId: asset.adoptedRevisionId, revisionCount: asset.revisions.length})),
      requirements: clone(requirements), matches: clone(library.matches.filter(item => ids.has(item.requirementId))),
      operations: clone(library.operations.slice(offset, offset + limit)), total: values.length, requirementTotal: allRequirements.length, operationTotal: library.operations.length, offset,
    };
  };
  const save = (project: ProductionProject, expectedRevision: string) => {
    project.updatedAt = runtime.timestamp();
    const latest = readProject(project.id);
    ensure(frameAssetLibraryRevision(latest) === expectedRevision, '资产库发生并发变化，请刷新');
    return view(runtime.saveProject(project), {projectId: project.id});
  };
  const write = (input: FrameAssetLibraryWriteInput, work: (project: ProductionProject) => void) => {
    const project = editable(input);
    work(project);
    return save(project, input.expectedRevision);
  };

  return {
    read(input: FrameAssetLibraryReadInput): FrameAssetLibraryView {return view(readProject(input.projectId), input);},
    detail(input: {projectId: string; assetId: string}): FrameAssetLibraryDetail {
      const project = readProject(input.projectId), asset = assetById(project, input.assetId);
      const needsReview = frameAssetLibraryRecord(asset).role === 'legacy';
      return {expectedRevision: frameAssetLibraryRevision(project), asset: clone(asset), needsReview, ...(!needsReview ? {canonicalSubjectId: frameAssetCanonicalSubject(project, asset.id).id} : {})};
    },
    saveSubject(input: FrameAssetSubjectInput, source: 'human' | 'model' = 'human'): FrameAssetLibraryView {
      let createdAssetId:string|undefined;
      const result=write(input, project => {
        ensure(input.kind==='character', '资产库只建立角色资产');
        const name = text(input.name, '主体名称'), aliases = strings(input.aliases, '主体别名');
        ensure(typeof input.description === 'string' && typeof input.prompt === 'string', '主体说明和提示词必须是文字');
        const existing = input.assetId ? validateSubject(project, input.assetId) : undefined;
        ensure(!existing || existing.kind === input.kind, '不能修改主体类别');
        ensure(source === 'human' || !existing, '模型只能新增主体候选，不能覆盖已有人工设定');
        ensure(source === 'human' || !input.confirmed, '模型不能确认主体设定');
        ensure(source === 'human' || input.evidence, '模型新增主体必须提供可核对的剧情依据');
        const requirement = input.requirementId === undefined ? undefined : project.assetLibrary!.requirements.find(item => item.id === text(input.requirementId, '需求标识') && item.evidence.projectId === project.id);
        if (input.requirementId !== undefined) {
          ensure(source === 'human' && !existing, '从需求建立资产须由人工操作，已有资产请使用匹配');
          ensure(requirement, '找不到当前分集的资产需求');
          ensure(requirement.kind === input.kind, '主体与需求类别不一致');
          if(!isScriptAssetEvidence(requirement.evidence))ensure(requirement.evidence.storyId === project.frame?.selectedStoryId, '当前分场已变化，请刷新资产需求后再保存');
        }
        const evidence = requirement ? validateEvidence(runtime, project, requirement.evidence) : input.evidence ? validateEvidence(runtime, project, input.evidence) : existing?.library?.evidence;
        if(requirement)ensure(!project.assetLibrary!.matches.some(item => item.requirementId === requirement.id), '此需求已有对应资产，请刷新后核对，避免重复建立');
        const settingsChanged = !!existing && (existing.description !== input.description || existing.prompt !== input.prompt);
        const previousRecord = existing ? frameAssetLibraryRecord(existing) : undefined;
        const asset: ProductionAsset = existing || {id: runtime.uid(), kind: input.kind, name, description: input.description, prompt: input.prompt, revisions: []};
        Object.assign(asset, {name, description: input.description, prompt: input.prompt, aliases});
        asset.library = {...frameAssetLibraryRecord(asset), role: 'subject', traits: {}, ...(evidence ? {evidence} : {}), settingConfirmedAt: input.confirmed ? runtime.timestamp() : settingsChanged || input.confirmed === false ? undefined : previousRecord?.settingConfirmedAt};
        if (!existing){project.assets.push(asset);createdAssetId=asset.id;}
        saveCreativeReferences(project,asset,input.creativeReferenceIds,source);
        if (requirement) {
          project.assetLibrary!.matches.push({id: runtime.uid(), requirementId: requirement.id, subjectId: asset.id, rationale: '人工根据此故事需求建立主体', source: 'human', confirmedAt: runtime.timestamp(), createdAt: runtime.timestamp()});
          requirement.status = 'missing-media';
        }
      });
      return {...result,...(createdAssetId?{createdAssetId}:{})};
    },
    saveRequirements(input: FrameAssetRequirementsInput): FrameAssetLibraryView {
      return write(input, project => {
        const library = project.assetLibrary!, ids = new Set<string>();
        ensure(Array.isArray(input.requirements), '资产需求必须是数组');
        for (const value of input.requirements) {
          const id = text(value.id, '需求标识');
          ensure(!ids.has(id), '资产需求标识重复'); ids.add(id);
          ensure(value.kind==='character', '资产需求只接受角色');
          const evidence = validateEvidence(runtime, project, value.evidence);
          ensure(evidence.projectId === project.id && evidence.storyId === input.storyId, '资产需求的故事来源不一致');
          const existing = library.requirements.find(item => item.id === id);
          ensure(!existing || existing.evidence.projectId === project.id && existing.evidence.storyId === input.storyId, '需求标识已被另一故事使用');
          const candidates = strings(value.candidateSubjectIds, '候选主体');
          for (const candidate of candidates) ensure(validateSubject(project, candidate).kind === value.kind, '候选主体类别不一致');
          const next = {id, kind: value.kind, name: text(value.name, '需求名称'), traits: {}, evidence, candidateSubjectIds: candidates, status: 'pending' as const};
          if (existing) {
            const changed = frameHash([existing.kind, existing.traits, existing.evidence]) !== frameHash([next.kind, next.traits, next.evidence]);
            Object.assign(existing, next, {status: changed ? 'needs-review' : existing.status});
          } else library.requirements.push(next);
        }
      });
    },
    match(input: FrameAssetMatchInput, source: 'human' | 'model'): FrameAssetLibraryView {
      return write(input, project => {
        ensure(source === 'human' || source === 'model', '身份匹配来源无效');
        ensure(!Object.prototype.hasOwnProperty.call(input,'variantId'), '资产只使用母图，不能选择状态变体');
        const library = project.assetLibrary!, requirement = library.requirements.find(item => item.id === input.requirementId && item.evidence.projectId === project.id);
        ensure(requirement, '找不到当前分集的资产需求');
        if(isScriptAssetEvidence(requirement.evidence))validateEvidence(runtime,project,requirement.evidence);
        const rationale = text(input.rationale, '匹配依据');
        if (input.candidateSubjectIds !== undefined) {
          requirement.candidateSubjectIds = strings(input.candidateSubjectIds, '候选主体');
          for (const id of requirement.candidateSubjectIds) ensure(validateSubject(project, id).kind === requirement.kind, '候选主体类别不一致');
        }
        const human = frameAssetConfirmedMatch(library,requirement.id);
        if (source === 'model' && human) {
          if (input.conflict || input.subjectId && frameAssetCanonicalSubject(project, human.subjectId).id !== input.subjectId || human.variantId || human.revisionId && input.revisionId && human.revisionId !== input.revisionId) {requirement.status = 'needs-review';return;}
          if(!input.revisionId||human.revisionId)return;
        }
        if (!input.subjectId || input.conflict) {requirement.status = 'needs-review'; return;}
        const subject = validateSubject(project, input.subjectId);
        ensure(subject.kind === requirement.kind, '主体与需求类别不一致');
        if (input.revisionId) ensure(subject.revisions.some(item => item.id === input.revisionId), '图片版本不属于所选主体');
        library.matches.push({id: runtime.uid(), requirementId: requirement.id, subjectId: subject.id, ...(input.revisionId ? {revisionId: input.revisionId} : {}), rationale, source, ...(source === 'human' ? {confirmedAt: runtime.timestamp()} : human?{inheritedFromMatchId:human.id}:{}), createdAt: runtime.timestamp()});
        requirement.status = input.revisionId ? 'resolved' : 'missing-media';
      });
    },
    merge(input: FrameAssetMergeInput): FrameAssetLibraryView {
      return write(input, project => {
        const target = validateSubject(project, text(input.targetId, '归并目标主体'));
        const sourceIds = strings(input.sourceIds, '归并来源主体');
        ensure(sourceIds.length > 0 && !sourceIds.includes(target.id), '归并来源必须包含其他主体');
        const sources = sourceIds.map(id => validateSubject(project, id));
        ensure(sources.every(item => item.kind === target.kind), '不同类别的资产不能归并');
        const library = project.assetLibrary!;
        const before = [...sources, target].map(asset => ({assetId: asset.id, library: clone(asset.library), aliases: clone(asset.aliases)}));
        target.aliases = [...new Set([...(target.aliases || []), ...sources.flatMap(item => [item.name, ...(item.aliases || [])])])].filter(alias => alias !== target.name);
        for (const source of sources) source.library = {...frameAssetLibraryRecord(source), mergedIntoId: target.id};
        const requirements = library.matches.filter(item => sourceIds.includes(item.subjectId)).map(item => item.requirementId);
        library.operations.push({id: runtime.uid(), type: 'merge', sourceIds, targetId: target.id, requirementIds: [...new Set(requirements)], variantIds: project.assets.filter(item => item.library?.role === 'variant' && sourceIds.includes(item.library.subjectId || '')).map(item => item.id), revisionMappings: [], affectedProgramIds: affectedPrograms(project, sourceIds), before, rationale: text(input.rationale, '人工归并依据'), createdAt: runtime.timestamp()});
      });
    },
    split(input: FrameAssetSplitInput): FrameAssetLibraryView {
      return write(input, project => {
        const source = validateSubject(project, text(input.sourceId, '拆分来源主体'));
        const variantIds = strings(input.variantIds, '拆分变体'), revisionIds = strings(input.revisionIds, '拆分图片'), requirementIds = strings(input.requirementIds, '拆分使用记录');
        ensure(variantIds.length + revisionIds.length + requirementIds.length > 0, '请选择需要拆分的使用记录、变体或图片');
        const variants = variantIds.map(id => assetById(project, id));
        for (const variant of variants) ensure(variant.library?.role === 'variant' && frameAssetCanonicalSubject(project, variant.id).id === source.id, '拆分变体不属于来源主体');
        const revisions = revisionIds.map(id => {const revision = source.revisions.find(item => item.id === id); ensure(revision, '拆分图片不属于来源主体'); return revision;});
        const library = project.assetLibrary!;
        for (const id of requirementIds) {
          const currentMatch = library.matches.findLast(item => item.requirementId === id);
          ensure(library.requirements.some(item => item.id === id && item.evidence.projectId === project.id) && currentMatch && frameAssetCanonicalSubject(project, currentMatch.subjectId).id === source.id, '拆分使用记录不属于来源主体或当前分集');
        }
        const before = [source, ...variants].map(asset => ({assetId: asset.id, library: clone(asset.library), aliases: clone(asset.aliases)}));
        const targetId = runtime.uid(), revisionMappings: FrameAssetIdentityOperation['revisionMappings'] = [];
        const targetRevisions = revisions.map(revision => {
          const revisionId = runtime.uid();
          revisionMappings.push({sourceAssetId: source.id, sourceRevisionId: revision.id, assetId: targetId, revisionId});
          return {...clone(revision), id: revisionId, sourceRevisionIds: [...new Set([...(revision.sourceRevisionIds || []), revision.id])]};
        });
        ensure(typeof input.description === 'string' && typeof input.prompt === 'string', '拆分主体说明和提示词必须是文字');
        const target: ProductionAsset = {id: targetId, kind: source.kind, name: text(input.name, '新主体名称'), description: input.description, prompt: input.prompt, revisions: targetRevisions, library: {role: 'subject', traits: {}}};
        const adopted = revisionMappings.find(item => item.sourceRevisionId === source.adoptedRevisionId);
        if (adopted) target.adoptedRevisionId = adopted.revisionId;
        project.assets.push(target);
        for (const variant of variants) {variant.parentAssetId = targetId; variant.library = {...variant.library!, subjectId: targetId};}
        for (const id of requirementIds) {
          const previous = library.matches.findLast(item => item.requirementId === id)!;
          ensure(!previous.variantId || variantIds.includes(previous.variantId), '使用记录对应变体也必须纳入本次拆分');
          const mapped = previous.revisionId && !previous.variantId ? revisionMappings.find(item => item.sourceRevisionId === previous.revisionId) : undefined;
          ensure(!previous.revisionId || previous.variantId || mapped, '使用记录对应图片也必须纳入本次拆分');
          library.matches.push({...clone(previous), id: runtime.uid(), subjectId: targetId, ...(mapped ? {revisionId: mapped.revisionId} : {}), source: 'human', confirmedAt: runtime.timestamp(), createdAt: runtime.timestamp(), rationale: text(input.rationale, '人工拆分依据')});
          library.requirements.find(item => item.id === id)!.status = 'needs-review';
        }
        library.operations.push({id: runtime.uid(), type: 'split', sourceIds: [source.id], targetId, requirementIds, variantIds, revisionMappings, affectedProgramIds: affectedPrograms(project, [source.id, ...variantIds]), before, rationale: text(input.rationale, '人工拆分依据'), createdAt: runtime.timestamp()});
      });
    },
  };
}
