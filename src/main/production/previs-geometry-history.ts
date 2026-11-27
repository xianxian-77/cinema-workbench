import {promises as fs} from 'node:fs';
import {confined,confinedMetadata} from '../core/files';
import type {readPrevisAudit} from './previs-geometry';

/** Only reuse measurements from the same revision lineage. Older jobs have these on disk. */
export async function priorPrevisGeometryNote(root:string,taskId:string):Promise<string|undefined>{
  const directory='frame/previs/'+taskId+'/render';
  try{
    const attempts=await fs.readdir(await confined(root,directory),{withFileTypes:true});
    const reports=await Promise.all(attempts.filter(entry=>entry.isDirectory()).map(entry=>
      confinedMetadata(root,directory+'/'+entry.name+'/audit.json').catch(()=>undefined)));
    const files=reports.filter((row):row is NonNullable<typeof row>=>row!==undefined&&row.info.isFile());
    const last=files.sort((a,b)=>b.info.mtimeMs-a.info.mtimeMs)[0];
    if(!last||last.info.size>20*1024*1024)return;
    const audit:Awaited<ReturnType<typeof readPrevisAudit>>=JSON.parse(await fs.readFile(last.filename,'utf8'));
    if(audit.version!=='1.0'||audit.status!=='failed'||!Array.isArray(audit.checks))return;
    const failed=audit.checks.filter(check=>check.violationCount>0&&check.worstViolation);
    if(!failed.length)return;
    const pairs=new Map<string,typeof failed[number]>();
    for(const check of failed){
      const key=JSON.stringify([check.kind,check.subjectId,check.otherId,check.axis]);
      const prev=pairs.get(key);
      if(!prev||prev.violationCount<check.violationCount)pairs.set(key,check);
    }
    const summary=Array.from(pairs.values()).slice(0,32).map(check=>({
      kind:check.kind,subject:check.subjectId,other:check.otherId,axis:check.axis,
      frames:[check.start,check.end],firstFrame:check.firstViolation?.frame,
      worst:check.worstViolation,expectedMeters:check.expectedMeters,toleranceMeters:check.toleranceMeters
    }));
    return '上一版最后一次 Blender 实测仍有 '+failed.length+' 项几何失败。以本段原稿、正式参考图和已采用镜头为准，重建有问题的代理与关键帧。真实接触部位应建模并归入对应层级，按接触时段指定实际支撑面。在保持尺寸、接触和镜头约束下校正；逐对核对以下世界坐标测量（米）：'+JSON.stringify(summary);
  }catch{
    // Some old or interrupted jobs never produced a readable report.
    return undefined;
  }
}
