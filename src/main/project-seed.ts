import {DatabaseSync} from 'node:sqlite';
import {access, cp, mkdir, rename, rm} from 'node:fs/promises';
import path from 'node:path';

const exists=async(filename:string)=>{try{await access(filename);return true;}catch{return false;}};

/** Install the optional bundled project only when this user has no production database yet. */
export async function installBundledProject(dataDir:string,resourcesDir:string):Promise<boolean>{
  const seedRoot=path.join(resourcesDir,'project-seed');
  const seedDatabase=path.join(seedRoot,'studio.seed');
  const targetProduction=path.join(dataDir,'production');
  const targetDatabase=path.join(targetProduction,'studio.sqlite');
  if(!await exists(seedDatabase)||await exists(targetDatabase))return false;

  const staging=path.join(dataDir,`.project-seed-${process.pid}-${Date.now()}`);
  await mkdir(staging,{recursive:true});
  try{
    await cp(seedDatabase,path.join(staging,'studio.sqlite'));
    const projects=path.join(seedRoot,'projects');
    if(await exists(projects))await cp(projects,path.join(staging,'projects'),{recursive:true,preserveTimestamps:true});
    const database=new DatabaseSync(path.join(staging,'studio.sqlite'));
    try{
      const escapedDataDir=JSON.stringify(dataDir).slice(1,-1);
      database.prepare('UPDATE records SET payload=replace(payload,?,?)').run('__STUDIO_DATA_DIR__',escapedDataDir);
      const projects=database.prepare("SELECT id,payload FROM records WHERE kind='project'").all() as Array<{id:string;payload:string}>;
      for(const row of projects){
        const project=JSON.parse(row.payload);
        for(const version of [project,...(project.versionSnapshots||[])]){
          delete version.confirmedStages;
          if(version.summary)delete version.summary.confirmedStages;
          delete version.draftCheckpoints;delete version.draftReadyStages;
          if(version.frame){
            delete version.frame.confirmations;delete version.frame.automaticChecks;delete version.frame.segmentChecks;delete version.frame.breakdownScriptSignature;delete version.frame.automation;delete version.frame.promptTaskId;
            for(const settings of Object.values(version.frame.assetReferences||{})){const legacy=settings as Record<string,unknown>;delete legacy.referenceBindingReviewSignature;delete legacy.referenceIdentityNotes;}
            for(const program of version.frame.programs||[])if(program.constraintReview)delete program.constraintReview.humanReviewedStages;
          }
        }
        database.prepare("UPDATE records SET payload=? WHERE kind='project' AND id=?").run(JSON.stringify(project),row.id);
      }
      const active=database.prepare("SELECT COUNT(*) AS count FROM records WHERE kind IN ('task','frame-previs-task','frame-prompt-task') AND json_extract(payload,'$.status') IN ('queued','running','pending','unknown','planning','rendering')").get() as {count:number};
      if(active.count)throw new Error('随包项目包含未结束任务，未安装；请停止并核实原任务后重新导出');
      database.exec('VACUUM');
    }finally{database.close();}
    await mkdir(targetProduction,{recursive:true});
    if(await exists(path.join(staging,'projects'))&&!await exists(path.join(targetProduction,'projects')))
      await rename(path.join(staging,'projects'),path.join(targetProduction,'projects'));
    await rename(path.join(staging,'studio.sqlite'),targetDatabase);
    return true;
  }finally{
    await rm(staging,{recursive:true,force:true});
  }
}
