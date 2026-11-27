import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import AdmZip from 'adm-zip';
import sharp from 'sharp';
import {ensure} from '../../core/files';
import {UNHANDLED, type ProductionRuntime, type ProductionOptions} from '../contracts';
import type {Store} from '../../core/store';
import type {ProductionAsset, ProductionProject, ProductionTask} from '../../../shared/production-types';
import type {FrameProjectState, FrameVideoProgram, FrameBreakdownOutput} from '../../../shared/frame-types';
import {frameProgramInputSignature, frameScriptSignature} from './state';
import {frameSourceUnits, normalizeFrameContentSettings, readFrameBreakdownCandidates, renderFrameScreenplay, type ContentRecord} from './content-validation';
import {text} from '../validation';
import {defaultFrameCreativeSettings,normalizeFrameCreativeSettings} from '../../../shared/frame-screenplay';
import type {FrameCreativeReference} from '../../../shared/frame-references';

export type FrameImportPort = Pick<ProductionRuntime,'root'|'saveProject'|'saveTask'|'uid'|'timestamp'> & {
  store: Pick<Store,'put'|'transaction'>;
  options: Pick<ProductionOptions,'resourcesDir'|'emit'>;
};

type FrameProject = ProductionProject & {frame?: FrameProjectState};
const object = (value: unknown): value is ContentRecord => !!value && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown): ContentRecord[] => Array.isArray(value) ? value.filter(object) : [];
const safeId = (value: unknown) => typeof value === 'string' && !['__proto__','prototype','constructor'].includes(value) && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,250}$/.test(value);
function validateTree(value: unknown, depth = 0, budget = {count: 0}): void {
  ensure(depth <= 100 && ++budget.count <= 600000, '备份内容过于复杂');
  if (!value || typeof value !== 'object') return;
  for (const [key, entry] of Object.entries(value)) {ensure(!['__proto__','prototype','constructor'].includes(key), '备份包含不安全字段'); validateTree(entry, depth + 1, budget);}
}
function checkedArchive(bytes: Buffer): AdmZip {
  const archive = new AdmZip(bytes), entries = archive.getEntries();
  ensure(entries.length <= 10000, '迁移包包含过多文件');
  let total = 0; const names = new Set<string>();
  for (const entry of entries) {
    ensure(!names.has(entry.entryName) && !entry.entryName.startsWith('/') && !entry.entryName.includes('\\') && !entry.entryName.split('/').includes('..'), '迁移包含重复或不安全路径'); names.add(entry.entryName);
    total += entry.header.size; ensure(entry.header.size <= 600 * 1024 * 1024 && total <= 2 * 1024 ** 3, '迁移包解压内容过大');
    ensure((entry.attr >>> 16 & 0o170000) !== 0o120000, '迁移包不接受符号链接');
  }
  return archive;
}
function validateFrameBackup(value: unknown): asserts value is ContentRecord {
  ensure(object(value) && value.format === 'frame-project-backup' && value.version === 1 && safeId(value.projectId), '请选择 FRAME 项目备份 v1');
  ensure(object(value.state) && value.state.canvas?.schema === 2 && Array.isArray(value.state.nodes), '备份项目结构无效');
  ensure(Array.isArray(value.images) && value.images.length <= 2000, '备份图片目录无效');
  ensure(!value.missingImages || Array.isArray(value.missingImages) && !value.missingImages.length, '备份有缺失图片，请重新导出完整备份');
  ensure(JSON.stringify(value.state).length <= 12000000, '备份正文过大'); validateTree(value.state);
  const ids = new Set();
  for (const image of value.images) {ensure(object(image) && safeId(image.id) && !ids.has(image.id), '图片标识重复或无效'); ids.add(image.id);}
  const nodeIds = new Set();
  for (const node of value.state.nodes) {ensure(object(node) && safeId(node.id) && !nodeIds.has(node.id) && ['script','character','scene','prop','shot'].includes(node.type), '节点标识或类型无效'); nodeIds.add(node.id);}
  ensure(nodeIds.has('script'), '备份缺少剧本节点');
  const references = value.state.canvas.references || []; ensure(Array.isArray(references) && references.length <= 2000, '参考图目录无效');
  const refs = new Set(); for (const ref of references) {ensure(object(ref) && safeId(ref.id) && !refs.has(ref.id) && ids.has(ref.imageId) && (!ref.originalImageId || ids.has(ref.originalImageId)), '备份包含缺失或重复的参考图片'); refs.add(ref.id);}
}
async function readPackage(filename: string) {
  const details = await fs.stat(filename); ensure(details.isFile() && details.size <= 600 * 1024 * 1024, '备份必须是 600 MB 以内的文件');
  const bytes = await fs.readFile(filename); let backup: ContentRecord, local: AdmZip | undefined;
  if (path.extname(filename).toLowerCase() === '.zip') {
    const archive = checkedArchive(bytes);
    const candidates = archive.getEntries().filter(entry => !entry.isDirectory && entry.entryName.endsWith('.json') && entry.header.size <= 300 * 1024 * 1024 && (entry.entryName.includes('迁移数据/') || entry.entryName.endsWith('backup.json')));
    const backups = candidates.map(entry => {try {return JSON.parse(entry.getData().toString('utf8'));} catch {return null;}}).filter(value => value?.format === 'frame-project-backup');
    ensure(backups.length === 1, '迁移包须包含一份项目备份；多项目请分别导入 JSON'); backup = backups[0];
    const locals = archive.getEntries().filter(entry => /(?:^|\/)本地记录\.zip$/.test(entry.entryName)); ensure(locals.length <= 1, '本地记录包不唯一');
    if (locals[0]) local = checkedArchive(locals[0].getData());
  } else {ensure(path.extname(filename).toLowerCase() === '.json', '请选择项目 JSON 或 FRAME 迁移 ZIP'); backup = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));}
  validateFrameBackup(backup);
  if (local) {
    const entry = local.getEntry('manifest.json'); ensure(entry && entry.header.size < 2 * 1024 * 1024, '本地记录缺少清单');
    const manifest = JSON.parse(entry.getData().toString('utf8')); ensure(manifest.format === 'frame-local-migration' && manifest.version === 1 && Array.isArray(manifest.files), '本地记录清单无效');
    const declared = new Set<string>();
    for (const item of manifest.files) {
      const itemPath = item.path || item.name; ensure(typeof itemPath === 'string' && typeof item.sha256 === 'string', '本地清单字段无效');
      ensure(!declared.has(itemPath), '本地清单含重复文件'); declared.add(itemPath);
      const file = local.getEntry(itemPath); ensure(file && !file.isDirectory && file.header.size === item.size && createHash('sha256').update(file.getData()).digest('hex') === item.sha256, '本地记录校验不通过');
    }
    ensure(local.getEntries().filter(entry => !entry.isDirectory && entry.entryName !== 'manifest.json').every(entry => declared.has(entry.entryName)), '本地记录包含清单外文件');
  }
  return {backup, local, bytes};
}
/** Imports into a fresh project only. Original browser state and task records remain archived for lossless recovery. */
export async function handleFrameImportAction(action: string, input: Record<string, unknown>, runtime: FrameImportPort): Promise<unknown | typeof UNHANDLED> {
  if (action !== 'frame.import') return UNHANDLED;
  const filename = text(input.path, '迁移备份'), {backup, local, bytes} = await readPackage(filename);
  const canvas = backup.state.canvas, selected = canvas.workflow?.sourceKey;
  const now = runtime.timestamp(), id = runtime.uid(), root = path.join(runtime.root, id);
  const project: FrameProject = {id, title: String(backup.projectName || 'FRAME 导入项目') + '（导入）', brief: '', styleGoal: '', aspectRatio: '16:9', exportPreset: 'landscape', script: '', scriptRevisions: [], references: [], assets: [], shots: [], timeline: [], musicVolume: .2, createdAt: now, updatedAt: now, automationPolicy: {mode: 'manual', maxSubmissions: 500, maxRetries: 0}, frame: {version:1,programs:[]}};
  const report = {projectId: id, sourceProjectId: backup.projectId, images: 0, assets: 0, scripts: 0, programs: 0, videos: 0, archivedRecords: 0, warnings: [] as string[]};
  const maps: Record<string, Record<string, string>> = {images: {}, references: {}, referenceRevisions: {}, scripts: {}, nodes: {}, programs: {}, segments: {}, tasks: {}, breakdowns: {}};
  const tasks: ProductionTask[] = [];
  await fs.mkdir(path.join(root, 'frame-import'), {recursive: true});
  try {
    await fs.writeFile(path.join(root, 'frame-import', `original${path.extname(filename).toLowerCase()}`), bytes, {flag: 'wx'});
    await fs.mkdir(path.join(root, 'uploads', 'frame'), {recursive: true});
    for (const image of backup.images) {
      const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(image.data_url || ''); ensure(match, '备份图片编码无效');
      const data = Buffer.from(match[2], 'base64'); ensure(data.length <= 40 * 1024 * 1024 && data.toString('base64') === match[2], '备份图片超过上限或编码不完整');
      const metadata = await sharp(data, {limitInputPixels: 100000000}).metadata(); ensure(metadata.width && metadata.height, '备份图片不可解码');
      const dest = path.join(root, 'uploads', 'frame', `${runtime.uid()}.${match[1]}`); await fs.writeFile(dest, data); maps.images[image.id] = dest; report.images++;
    }
    const importedScripts:Array<{id:string;title:string;text:string}>=[];
    const addScript = (key: string, title: string, script: string, _synopsis?: unknown) => {
      if (!script.trim()) return; const candidateId = runtime.uid(); maps.scripts[key] = candidateId;
      importedScripts.push({id:candidateId,title:String(title),text:script});
    };
    for (const entry of list(canvas.scriptImports)) addScript(`import:${entry.id}`, entry.title || project.title, String(entry.source_text || ''));
    for (const entry of list(canvas.breakdownRuns)) addScript(`breakdown:${entry.id}`, entry.output?.title || project.title, String(entry.request?.source_text || ''));
    for (const entry of list(backup.state.results)) for (const candidate of list(entry.output?.candidates || entry.candidates)) addScript(`candidate:${candidate.id}`, candidate.title || project.title, renderFrameScreenplay(candidate), candidate.synopsis);
    const scriptNode = backup.state.nodes.find((node: ContentRecord) => node.id === 'script');
    if (!importedScripts.length) addScript('script', scriptNode?.title || project.title, String(scriptNode?.description || scriptNode?.idea || ''));
    ensure(importedScripts.length, '备份中未找到可导入的剧本正文');
    const chosen = importedScripts.find(item => item.id === maps.scripts[selected]) || importedScripts.at(-1)!;
    if (!maps.scripts[selected]) report.warnings.push('原制作来源未能唯一映射，已选择最近一份原稿，请核对制作来源。');
    project.script = chosen.text; report.scripts = importedScripts.length;
    project.styleGoal = ['visual_style','palette','materials','era','notes'].map(key => typeof canvas.projectStyle?.[key] === 'string' ? canvas.projectStyle[key] : '').filter(Boolean).join('\n');
    if (scriptNode) {
      const defaults=defaultFrameCreativeSettings(),preferences=scriptNode.creativePreferences || {};
      try {project.frame!.creativeSettings=normalizeFrameCreativeSettings({genre:typeof scriptNode.genre==='string'?scriptNode.genre.split(/[、,，]/).map((value:string)=>value.trim()).filter(Boolean):defaults.genre,themes:scriptNode.themes ?? defaults.themes,durationToleranceSec:scriptNode.tolerance ?? defaults.durationToleranceSec,dialogueMode:preferences.dialogue_mode ?? defaults.dialogueMode,emotion:preferences.emotion ?? defaults.emotion,narrativeOrder:preferences.narrative_order ?? defaults.narrativeOrder,characterLimit:scriptNode.limits?.characters ?? defaults.characterLimit,propLimit:scriptNode.limits?.props ?? defaults.propLimit,allowVoiceover:scriptNode.allowVoiceover ?? defaults.allowVoiceover,endingPreference:scriptNode.ending ?? defaults.endingPreference,requiredElements:scriptNode.required ?? defaults.requiredElements,forbiddenElements:scriptNode.forbidden ?? defaults.forbiddenElements,filmReferences:scriptNode.filmRefs ?? defaults.filmReferences});}
      catch {report.warnings.push('旧创意边界不符合当前范围，已保留在原始备份，请重新核对。');}
    }
    if (scriptNode?.pacing || scriptNode?.duration !== undefined || scriptNode?.candidateCount !== undefined) {
      try {project.frame!.scriptSettings=normalizeFrameContentSettings({count:scriptNode.candidateCount,targetDurationSec:scriptNode.duration,pacing:scriptNode.pacing,density:scriptNode.pacing?.density},'script');}
      catch {report.warnings.push('旧创意参数不符合当前范围，已保留在原始备份，请重新核对。');}
    }
    const selectedBreakdown=list(canvas.breakdownRuns).find(entry=>`breakdown:${entry.id}`===selected);
    const breakdownInput=selectedBreakdown?.request || list(canvas.scriptImports).find(entry=>`import:${entry.id}`===selected) || list(canvas.scriptImports).at(-1);
    if (breakdownInput) {
      try {project.frame!.breakdownSettings=normalizeFrameContentSettings(breakdownInput,'breakdown');}
      catch {report.warnings.push('旧拆解参数不符合当前范围，已保留在原始备份，请重新核对。');}
    }
    const breakdownSchema=JSON.parse(await fs.readFile(path.join(runtime.options.resourcesDir || path.resolve('resources'),'frame/content/script-breakdown/assets/output.schema.json'),'utf8'));
    project.frame!.breakdownCandidates=[];
    for (const entry of list(canvas.breakdownRuns)) {
      try {
        const settings=normalizeFrameContentSettings(entry.request || {},'breakdown');
        const source=String(entry.request?.source_text || '');
        const sourceUnits=frameSourceUnits(source);
        const {accepted:[output]}=readFrameBreakdownCandidates(entry.output,breakdownSchema,sourceUnits);
        const candidateId=runtime.uid();maps.breakdowns[entry.id]=candidateId;
        const sourceProject=source===project.script?project:{...project,script:source};
        project.frame!.breakdownCandidates.push({id:candidateId,title:output.title,createdAt:typeof entry.createdAt==='string'?entry.createdAt:now,scriptSignature:frameScriptSignature(sourceProject),sourceText:source,sourceUnits,settings,output:output as FrameBreakdownOutput});
        if (`breakdown:${entry.id}`===selected) project.frame!.selectedBreakdownId=candidateId;
      } catch {report.warnings.push('有旧拆解方案的结构或引用无法读取，原件已归档，未作为可采用候选。');}
    }
    const declaredReferences=list(selectedBreakdown?.request?.visual_references || scriptNode?.generated?.brief?.visual_references);
    if (declaredReferences.length) {
      project.frame!.creativeReferences=declaredReferences.flatMap(reference=>{
        const original=list(canvas.references).find(item=>item.id===reference.id),imagePath=original&&maps.images[original.originalImageId || original.imageId];
        if(!imagePath){report.warnings.push(`创作参考 ${String(reference.id)} 缺少可映射的图片，完整记录已归档，请核对。`);return [];}
        return [{id:runtime.uid(),type:(['character','scene','prop','atmosphere','form'].includes(reference.type)?reference.type:'form') as FrameCreativeReference['type'],designMode:reference.designMode==='preserve'?'preserve' as const:'adapt' as const,scope:'project' as const,name:String(reference.name || original.name),note:typeof reference.note==='string'?reference.note:'',imagePath}];
      });
      if(project.frame!.creativeReferences.length>FRAME_PRODUCT_CAPACITY.referenceLibraryItems)report.warnings.push(`原创作参考超过 ${FRAME_PRODUCT_CAPACITY.referenceLibraryItems} 张参考库容量，全部参考及用途已导入，请明确调整项目参考后继续生成。`);
    }
    const entities = new Map<string, {kind: ProductionAsset['kind']; name: string; description: string}>();
    for (const entry of list(canvas.breakdownRuns)) for (const [field, kind] of [['characters','character'],['locations','scene'],['props','prop']] as const) for (const entity of list(entry.output?.[field])) entities.set(`breakdown:${entry.id}:craft:${entity.id}`, {kind, name: String(entity.name || ''), description: String(entity.description || '')});
    const refs = list(canvas.references);
    const grouped = new Map<string, ProductionAsset>();
    const revisionRanks = new Map<string, number>();
    for (const ref of refs) {
      const generated = object(ref.generated) ? ref.generated : {};
      const sourceKey = String(generated.sourceKey || ref.id), mode = String(generated.mode || 'identity');
      if (mode === 'expression' || mode === 'action') continue;
      const entity = entities.get(sourceKey);
      const key = `${sourceKey}:${mode}`, kind = entity?.kind || (ref.type === 'scene' || mode === 'scene' ? 'scene' : ['prop','form'].includes(ref.type) || mode === 'prop' ? 'prop' : 'character');
      let asset = grouped.get(key);
      if (!asset) {asset = {id: runtime.uid(), kind, name: String(entity?.name || ref.name || '参考图片'), description: String(ref.note || entity?.description || ''), prompt: String(generated.prompt || ref.note || ''), sourceKey, purpose: (kind === 'character' ? 'identity' : kind === 'scene' ? 'environment' : 'prop') as ProductionAsset['purpose'], revisions: []}; grouped.set(key,asset); project.assets.push(asset);}
      const revisionId = runtime.uid(); asset.revisions.push({id: revisionId, number: asset.revisions.length + 1, imagePath: maps.images[ref.originalImageId || ref.imageId], prompt: String(generated.prompt || ref.note || ''), changeRequest: 'FRAME 导入历史', createdAt: typeof generated.createdAt === 'string' ? generated.createdAt : now});
      maps.referenceRevisions[ref.id] = revisionId; revisionRanks.set(revisionId, revisionRanks.size);
      maps.references[ref.id] = asset.id; if (mode === 'identity' || kind !== 'character') maps.nodes[sourceKey] = asset.id;
      const board = canvas.characterAssets?.[sourceKey] || canvas.sceneAssets?.[sourceKey] || canvas.propAssets?.[sourceKey];
      if (board?.currentResults?.[mode] === ref.id || board?.currentResultId === ref.id || !generated.sourceKey) asset.adoptedRevisionId = revisionId;
    }
    // A single-image library item can replace a workboard and holds multiple reference IDs.
    // Merge those versions into its canonical asset, keeping references and optional children connected.
    for (const item of list(canvas.assetLibrary?.items)) {
      const currentId = maps.references[item.referenceId];
      const asset = project.assets.find(asset => asset.id === currentId);
      if (!asset) continue;
      const referenceIds = new Set([item.referenceId, ...list(item.versions).map(version => version.id)]);
      const mergeIds = new Set([...referenceIds].map(referenceId => maps.references[referenceId]).filter(Boolean));
      if (item.sourceKey && maps.nodes[item.sourceKey]) mergeIds.add(maps.nodes[item.sourceKey]);
      mergeIds.delete(asset.id);
      for (const otherId of mergeIds) {
        const other = project.assets.find(candidate => candidate.id === otherId); if (!other || other.parentAssetId) continue;
        for (const revision of other.revisions) if (!asset.revisions.some(existing => existing.id === revision.id)) asset.revisions.push({...revision, number: asset.revisions.length + 1});
        for (const [referenceId, target] of Object.entries(maps.references)) if (target === otherId) maps.references[referenceId] = asset.id;
        for (const [nodeKey, target] of Object.entries(maps.nodes)) if (target === otherId) maps.nodes[nodeKey] = asset.id;
        for (const child of project.assets) if (child.parentAssetId === otherId) child.parentAssetId = asset.id;
        project.assets = project.assets.filter(candidate => candidate.id !== otherId);
      }
      asset.name = String(item.title || asset.name); asset.description = String(item.note || item.description || asset.description); asset.frameLayout = 'single';
      if (['character','scene','prop'].includes(item.group)) asset.kind = item.group;
      asset.purpose = asset.kind === 'character' ? 'identity' : asset.kind === 'scene' ? 'environment' : 'prop';
      if (typeof item.sourceKey === 'string' && item.sourceKey) {asset.sourceKey = item.sourceKey; maps.nodes[item.sourceKey] = asset.id;}
      const ref = refs.find(ref => ref.id === item.referenceId);
      if (ref) {
        asset.adoptedRevisionId = maps.referenceRevisions[ref.id];
        asset.referenceRevisionId = asset.adoptedRevisionId;
      }
    }
    // Preserve planned entities even when they have no generated/uploaded image yet.
    for (const [sourceKey, entity] of entities) {
      if (maps.nodes[sourceKey]) continue;
      const asset: ProductionAsset = {id: runtime.uid(),kind:entity.kind,name:entity.name,description:entity.description,prompt:entity.description,sourceKey,purpose:entity.kind === 'character' ? 'identity' : entity.kind === 'scene' ? 'environment' : 'prop',revisions:[]};
      project.assets.push(asset); maps.nodes[sourceKey] = asset.id;
    }
    for (const asset of project.assets) asset.revisions = asset.revisions.sort((first, second) => (revisionRanks.get(first.id) || 0) - (revisionRanks.get(second.id) || 0)).map((revision, index) => ({...revision, number: index + 1}));
    // Resolve dependencies only after all references and library merges exist.
    // A missing declaration is unknown provenance, never the currently picked mother.
    for (const asset of project.assets.filter(item=>item.parentAssetId)) {
      for (const revision of asset.revisions) {
        revision.sourceRevisionIds=[];
        const reference=refs.find(item=>maps.referenceRevisions[item.id]===revision.id),generated=reference?.generated;
        if (!object(generated)) continue;
        let dependencies:unknown=generated.characterDependencies;
        if (dependencies===undefined && typeof generated.characterInputStamp==='string') {
          try {dependencies=JSON.parse(generated.characterInputStamp).dependencies;} catch { /* Older records may have opaque stamps. */ }
        }
        if (Array.isArray(dependencies)) {
          const mothers=list(dependencies).filter(item=>item.mode==='identity');
          if (mothers.length!==1) continue;
          const mother=mothers[0],original=refs.find(item=>item.id===mother.id);
          if (original && maps.references[original.id]===asset.parentAssetId && maps.referenceRevisions[original.id] && (!mother.imageId || mother.imageId===original.imageId)) revision.sourceRevisionIds=[maps.referenceRevisions[original.id]];
        } else if (Array.isArray(generated.referenceIds)) {
          const mothers=[...new Set(generated.referenceIds.filter((id:unknown)=>typeof id==='string'&&maps.references[id]===asset.parentAssetId&&maps.referenceRevisions[id]))] as string[];
          if (mothers.length===1) revision.sourceRevisionIds=[maps.referenceRevisions[mothers[0]]];
        }
      }
    }
    const run = list(canvas.breakdownRuns).find(entry => `breakdown:${entry.id}` === selected);
    if (run?.output?.shots && project.frame!.selectedBreakdownId) {
      const sourceMap = new Map(frameSourceUnits(project.script).map(unit => [unit.id, unit.text]));
      project.shots = list(run.output.shots).map((shot, index) => {const scene = list(run.output.scenes).find(scene => scene.id === shot.scene_id); return {id: runtime.uid(), order: index + 1, title: `${scene?.heading || '镜头'} ${index + 1}`, scriptSegment: (shot.source_ids || []).map((key: string) => sourceMap.get(key) || '').join('\n'), duration: Number(shot.duration_sec) || 1, prompt: String(shot.visual || ''), action: String(shot.visual || ''), dialogue: list(shot.dialogue).map(line => `${line.speaker}：${line.text}`).join('\n'), scene: String(scene?.heading || ''), assetIds: [scene?.location_id, ...(scene?.character_ids || []), ...(scene?.prop_ids || [])].map(key => maps.nodes[`${selected}:craft:${key}`]).filter(Boolean), stale: false};});
    }
    for (const [key, value] of Object.entries(canvas.videoPrograms || {})) {
      if (!object(value) || !Array.isArray(value.plan?.output?.segments)) continue;
      const program: FrameVideoProgram = {id: runtime.uid(), revision: Number(value.plan.revision) || 1, inputSignature: '', scriptText: project.script, notes: String(value.notes || ''), createdAt: String(value.plan.createdAt || now), overview: String(value.plan.output.overview || ''), segments: []};
      for (const [index, segment] of list(value.plan.output.segments).entries()) {
        const segmentId = runtime.uid(); maps.segments[`video-segment:${key}:${segment.id}`] = segmentId;
        const references = (segment.reference_ids || []).map((id: string) => maps.references[id]);
        const referenceBindings:NonNullable<FrameVideoProgram['segments'][number]['referenceBindings']>=[];
        const boundIds=new Set<string>();
        for (const referenceId of segment.reference_ids || []) {
          const assetId=maps.references[referenceId],revisionId=maps.referenceRevisions[referenceId];
          const asset=project.assets.find(candidate=>candidate.id===assetId);
          const revision=asset?.revisions.find(item=>item.id===revisionId);
          if(!asset||!revision?.imagePath||boundIds.has(assetId))continue;
          const imageHash=createHash('sha256').update(await fs.readFile(revision.imagePath)).digest('hex');
          referenceBindings.push({assetId,revisionId,imagePath:revision.imagePath,imageHash,name:asset.name,description:asset.description,prompt:asset.prompt,selectionMode:'fixed'});
          boundIds.add(assetId);
        }
        const referenceAssetIds=(segment.reference_ids||[]).map((referenceId:string,index:number)=>{
          const assetId=references[index];
          const binding=referenceBindings.find(item=>item.assetId===assetId);
          return binding?.revisionId===maps.referenceRevisions[referenceId]&&binding?assetId:`import-missing:${referenceId}`;
        });
        if(referenceAssetIds.some((id:string)=>id.startsWith('import-missing:')))report.warnings.push('有片段缺少可还原的原始参考图，已保留方案，请为该片段重新选择图片。');
        program.segments.push({id: segmentId, order: index + 1, title: String(segment.title || `片段 ${index + 1}`), duration: Number(segment.duration_sec), prompt: String(segment.output?.prompt || ''), referenceAssetIds, referenceBindings, sourceShotIds: [], sourceUnitIds: segment.source_unit_ids || []});
      }
      program.inputSignature=frameProgramInputSignature(project);
      maps.programs[key] = program.id; project.frame!.programs.push(program);
      if (key === selected) project.frame!.selectedProgramId = program.id;
    }
    if (local) {
      for (const entry of local.getEntries().filter(entry => !entry.isDirectory && entry.entryName !== 'manifest.json')) {
        const dest = path.join(root, 'frame-import', 'records', entry.entryName); await fs.mkdir(path.dirname(dest), {recursive:true}); await fs.writeFile(dest, entry.getData()); report.archivedRecords++;
      }
      for (const entry of local.getEntries().filter(entry => /^video-jobs\/[^/]+\/job\.json$/.test(entry.entryName))) {
        const job = JSON.parse(entry.getData().toString('utf8')); if (job.projectId !== backup.projectId) continue;
        const taskId = runtime.uid(), targetId = maps.segments[job.nodeKey]; maps.tasks[job.id] = taskId;
        if (job.status !== 'success' || !job.media?.file || !targetId) {report.warnings.push('有历史任务未关联到当前视频片段，仅保留原始记录；未恢复执行。'); continue;}
        const mediaName = path.posix.join(path.posix.dirname(entry.entryName), job.media.file);
        ensure(typeof job.media.file === 'string' && !path.posix.isAbsolute(job.media.file) && !job.media.file.split('/').includes('..'), '视频记录路径无效');
        const media = local.getEntry(mediaName); ensure(media && /\.(mp4|mov|webm)$/i.test(mediaName), '已完成视频的媒体文件缺失');
        const filePath = path.join(root, 'frame-import', 'records', mediaName);
        const program = project.frame!.programs.find(program => program.segments.some(segment => segment.id === targetId))!;
        tasks.push({id: taskId, projectId: id, kind: 'video', targetType: 'segment', targetId, status: 'completed', remoteId: job.submit_id, filePath, prompt: String(job.prompt || ''), inputRevisionIds: [], sourceDuration: Number(job.duration) || 0, frame: {programId: program.id, segmentId: targetId, inputSignature: `imported:${job.inputStamp || ''}`}, createdAt: String(job.createdAt || now), updatedAt: now, error: '导入的历史视频保留供核对；尚未认定为当前提示词与素材版本的产物。'}); report.videos++;
      }
    }
    report.assets = project.assets.length; report.programs = project.frame!.programs.length;
    report.warnings.push('旧确认已清空；历史任务和对话原件已存档，不自动恢复提交。');
    await fs.writeFile(path.join(root,'frame-import','mapping.json'), JSON.stringify(maps,null,2));
    await fs.writeFile(path.join(root,'frame-import','report.json'), JSON.stringify(report,null,2));
    runtime.store.transaction(() => {runtime.saveProject(project); for (const task of tasks) runtime.saveTask(task); runtime.store.put('frame-import', id, report);});
    runtime.options.emit(); return {project, report};
  } catch (error) {await fs.rm(root, {recursive: true, force: true}); throw error;}
}
