import {frameSourceContext} from '../../shared/frame-source';
import type {ProductionProject, ProductionTask} from '../../shared/production-types';
import {projectOutputs, type OutputCitation} from './result-target';

export function videoInputCitations(project:ProductionProject, task:ProductionTask):OutputCitation[] {
  if (task.projectId !== project.id || !task.frame || task.kind !== 'video') return [];
  const program = project.frame?.programs.find(item => item.id === task.frame!.programId);
  const digits = '零一二三四五六七八九';
  const base = '本次视频任务 '+task.id+'，方案 '+task.frame.programId+'，片段 '+task.frame.segmentId;
  const rows:OutputCitation[] = [];
  if (program?.scriptText) {
    rows.push({key:task.id+':script', category:'剧本', title:'当次剧本 · 方案 v'+program.revision, identity:base, excerpt:program.scriptText});
    const scenes:Array<{heading:string;narrative:string}> = [];
    const parsed:Array<{heading:string;narrative:string}> = [];
    if (!scenes.length) {
      const {units,metadata} = frameSourceContext(program.scriptText);
      const headings = new Set(metadata.filter(item=>item.kind==='scene-heading').map(item=>item.id));
      for (const unit of units) {
        if (headings.has(unit.id)) parsed.push({heading:unit.text,narrative:''});
        else if (parsed.length) parsed[parsed.length-1].narrative += unit.text+'\n';
      }
    }
    (scenes.length ? scenes : parsed).forEach((scene,i)=>{
      const n=i+1;
      const ordinal=n<10?digits[n]:n<100?(n>=20?digits[Math.floor(n/10)]:'')+'十'+(n%10?digits[n%10]:''):String(n);
      const heading=scene.heading.replace(/^(?:第[零一二三四五六七八九十百\d]+场|场景?\s*[\d零一二三四五六七八九十百]+)\s*[·｜|：:]\s*/u,'');
      rows.push({key:task.id+':scene:'+i,category:'分场',title:'第'+ordinal+'场 · '+heading,identity:base+'，第'+n+'场',excerpt:scene.narrative});
    });
  }
  if (task.prompt) rows.push({key:task.id+':prompt',category:'视频提示词',title:'当次实际提示词',identity:base,excerpt:task.prompt});
  const assets = projectOutputs(project,[]).filter(row=>row.reference?.kind==='asset');
  const count=Math.max(task.inputRevisionIds.length,task.inputImagePaths?.length||0);
  for(let i=0;i<count;i++){
    const id=task.inputRevisionIds[i],path=task.inputImagePaths?.[i];
    const owner=task.inputAssetReferenceIds?.[i];
    const matches=id?assets.filter(row=>row.reference?.revisionId===id && (!owner || row.reference?.id===owner)):[];
    if(matches.length===1)rows.push(matches[0]);
    else if(path)rows.push({key:task.id+':image:'+i,category:'资产',title:path===task.frame.tailFramePath?'上一段尾帧':'当次参考图 '+(i+1),identity:base,image:path,sourceFile:path});
  }
  rows.push({key:task.id+':video',category:'视频',title:'本次视频结果',identity:base,reference:{kind:'video',id:task.frame.segmentId,revisionId:task.id,label:'本次视频结果'}});
  return rows;
}
