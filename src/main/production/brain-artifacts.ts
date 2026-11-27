import type {ProductionProject,ProductionTask} from '../../shared/production-types';
import type {ProductionBrainArtifactKind} from '../../shared/production-brain';
import {frameSegmentVideo} from './frame/state';

type Artifact={kinds:Set<ProductionBrainArtifactKind>;completedKinds:Set<ProductionBrainArtifactKind>};
export interface BrainArtifactPort {
  getProject(id: unknown): ProductionProject;
  groupProjectIds(id: string): string[];
  artifactRecords(projectIds: string[]): Array<{id: string; kind: string; payload: string}>;
}
export function productionBrainArtifacts(runtime:BrainArtifactPort,projectId:string,episodeId?:string):Map<string,Artifact>{
  const root=runtime.getProject(projectId),ownerId=root.parentProjectId||root.id;
  const projectIds=episodeId?[episodeId]:runtime.groupProjectIds(ownerId);
  const projects=projectIds.map(id=>runtime.getProject(id)).filter(project=>!project.archivedAt);
  const owner=runtime.getProject(ownerId),artifacts=new Map<string,Artifact>();
  const add=(id:string|undefined,kinds:ProductionBrainArtifactKind[]=[],complete=true)=>{
    if(!id)return;
    const previous=artifacts.get(id);
    artifacts.set(id,{kinds:new Set([...(previous?.kinds||[]),...kinds]),completedKinds:new Set([...(previous?.completedKinds||[]),...(complete?kinds:[])])});
  };
  const snapshotEvidence=(value:unknown):void=>{
    if(Array.isArray(value)){value.forEach(snapshotEvidence);return;}
    if(!value||typeof value!=='object')return;
    const item=value as Record<string,unknown>;
    if(typeof item.id==='string')add(item.id);
    Object.values(item).forEach(snapshotEvidence);
  };
  const indexProject=(project:ProductionProject)=>{
    add(project.id,[],true);
    if(project.projectFramework)add(project.id,['framework']);
    if(project.script.trim())add(project.id,['story']);
    if(project.shots.length)add(project.id,['shots']);
    if(project.timeline.length||project.openFilm)add(project.id,['edit']);
    for(const revision of project.scriptRevisions||[])add(revision.id,['story'],!!revision.text.trim());
    for(const candidate of project.frame?.breakdownCandidates||[])add(candidate.id,['shots'],!!(candidate.stageSheet?.stages.length||candidate.output.shots.length));
    for(const shot of project.shots)add(shot.id,['shots']);
    for(const program of project.frame?.programs||[]){
      add(program.id,['program'],!!program.segments.length&&program.segments.every(segment=>!!segment.prompt.trim()));
      for(const segment of program.segments){add(segment.id,['program'],!!segment.prompt.trim());add(segment.id,['video'],false);}
    }
    for(const clip of project.timeline)add(clip.id,['edit']);
    for(const collection of [project.references,project.referenceFrames,project.analysisCards,project.samplingBatches,project.promptRevisions,project.versionSnapshots,project.frame?.creativeReferences]){
      for(const item of collection||[])add(item.id);
    }
    snapshotEvidence(project.versionSnapshots);
    for(const asset of project.assets){
      add(asset.id,['asset'],asset.revisions.some(revision=>!!revision.imagePath));
      for(const revision of asset.revisions)add(revision.id,['asset'],!!revision.imagePath);
    }
  };
  for(const project of projects)indexProject(project);
  for(const asset of owner.assets){
    add(asset.id,['asset'],asset.revisions.some(revision=>!!revision.imagePath));
    for(const revision of asset.revisions)add(revision.id,['asset'],!!revision.imagePath);
  }
  for(const collection of [owner.references,owner.referenceFrames,owner.analysisCards,owner.frame?.creativeReferences])for(const item of collection||[])add(item.id);
  if(!projectIds.length)return artifacts;
  const records=runtime.artifactRecords(projectIds);
  const tasks:ProductionTask[]=[];
  for(const row of records){
    if(row.kind==='task'){
      const task=JSON.parse(row.payload) as ProductionTask;
      tasks.push(task);
      const kind=task.kind==='video'?'video':task.kind==='image'?'asset':task.kind==='export'?'edit':undefined;
      add(row.id,kind?[kind]:[],task.status==='completed'&&!!task.filePath);
    }else {
      add(row.id,[],true);
      if(row.kind==='assistant-session'||row.kind==='assistant-workspace'){
        const saved=JSON.parse(row.payload) as {requestState?:{receipts?:Array<{id:string;sources?:Array<{id:string}>}>};candidateReceipts?:Array<{id:string;sources?:Array<{id:string}>}>};
        for(const receipt of [...(saved.requestState?.receipts||[]),...(saved.candidateReceipts||[])]){
          add(receipt.id);
          for(const source of receipt.sources||[])add(source.id);
        }
      }
    }
  }
  for(const project of projects)for(const program of project.frame?.programs||[])for(const segment of program.segments){
    if(frameSegmentVideo(project,segment,tasks))add(segment.id,['video']);
  }
  return artifacts;
}
