import {createHash,randomUUID} from 'node:crypto';
import {createReadStream,existsSync,mkdirSync,promises as fs,renameSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import {confined,ensure} from '../core/files';
import type {ProductionRuntime} from './contracts';
import type {ProductionProject} from '../../shared/production-types';
import type {OpenFilmDocument} from '../../shared/openfilm-types';

type Resources=NonNullable<OpenFilmDocument['resources']>;
async function digest(filename:string) {
  const hash=createHash('sha256');for await(const chunk of createReadStream(filename))hash.update(chunk);return `sha256:${hash.digest('hex')}`;
}
function validRelative(value:string) {
  return !!value&&!path.isAbsolute(value)&&!value.includes('\\')&&value.split('/').every(part=>!!part&&part!=='.'&&part!=='..'&&!['.film','.git','node_modules'].includes(part))&&!['film.html','project-map.json'].includes(value);
}
export async function captureOpenFilmResources(runtime:Pick<ProductionRuntime,'projectRoot'>,project:ProductionProject,records:Array<[string,string]>):Promise<Resources> {
  const root=runtime.projectRoot(project.id),resources:Resources=[];
  let bytes=0;
  for(const [relativePath,hash] of records){
    ensure(validRelative(relativePath)&&/^sha256:[a-f0-9]{64}$/.test(hash),'剪辑资源恢复记录无效');
    const source=await confined(root,`edit/openfilm/${relativePath}`),stat=await fs.stat(source);
    bytes+=stat.size;ensure(bytes<=50*1024**3,'剪辑恢复资源超过50GB，请使用完整项目备份');
    const snapshotPath=`edit/openfilm-snapshots/blobs/${hash.slice(7)}`;
    const target=await confined(root,snapshotPath,true);
    await fs.mkdir(path.dirname(target),{recursive:true});
    if(await digest(target).catch(()=>undefined)!==hash){
      const pending=`${target}.${randomUUID()}.tmp`;
      try{await fs.copyFile(source,pending);ensure(await digest(pending)===hash,'保存剪辑恢复点期间资源已变化，请重试');await fs.rename(pending,target);}
      finally{await fs.rm(pending,{force:true});}
    }
    resources.push({relativePath,hash,snapshotPath});
  }
  return resources;
}

export async function prepareOpenFilmResourceRestore(runtime:Pick<ProductionRuntime,'projectRoot'>,project:ProductionProject,target:Resources|undefined,current:Resources) {
  ensure(target!==undefined||current.length===0,'旧恢复点没有冻结剪辑资源，不能保证完整恢复；请使用完整项目备份');
  const desired=target||[],root=runtime.projectRoot(project.id),entries=new Map<string,Resources[number]>();
  ensure(desired.length<=10000,'恢复点资源过多');
  for(const resource of desired){
    ensure(validRelative(resource.relativePath)&&!entries.has(resource.relativePath)&&/^sha256:[a-f0-9]{64}$/.test(resource.hash),'恢复点资源记录无效');
    entries.set(resource.relativePath,resource);
  }
  const transaction=await confined(root,`edit/openfilm/.film/resource-transactions/${randomUUID()}`,true);
  await fs.mkdir(transaction,{recursive:true});
  const changes:Array<{target:string;pending?:string;backup:string;oldMoved?:boolean;newMoved?:boolean}>=[];
  let bytes=0;
  try{
    for(const relativePath of new Set([...current.map(item=>item.relativePath),...desired.map(item=>item.relativePath)])){
      const destination=await confined(root,`edit/openfilm/${relativePath}`,true),resource=entries.get(relativePath);
      const destinationStat=await fs.stat(destination).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;});
      ensure(!destinationStat||destinationStat.isFile(),'恢复资源目标不是普通文件，当前工程未修改');
      const index=changes.length,backup=path.join(transaction,`${index}.old`),pending=resource?path.join(transaction,`${index}.new`):undefined;
      if(resource){
        const relativeSnapshot=path.isAbsolute(resource.snapshotPath)?path.relative(root,resource.snapshotPath):resource.snapshotPath;
        ensure(/^edit\/openfilm-snapshots\/blobs\/[a-f0-9]{64}$/.test(relativeSnapshot.split(path.sep).join('/')),'恢复点资源路径无效');
        const blob=await confined(root,relativeSnapshot);bytes+=(await fs.stat(blob)).size;ensure(bytes<=50*1024**3,'恢复点资源超过50GB');
        ensure(await digest(blob)===resource.hash,'恢复点资源缺失或已损坏，当前工程未修改');
        await fs.copyFile(blob,pending!);ensure(await digest(pending!)===resource.hash,'恢复点资源复制校验失败');
      }
      changes.push({target:destination,pending,backup});
    }
    return {
      apply(){for(const change of changes){mkdirSync(path.dirname(change.target),{recursive:true});if(existsSync(change.target)){renameSync(change.target,change.backup);change.oldMoved=true;}if(change.pending){renameSync(change.pending,change.target);change.newMoved=true;}}},
      rollback(){for(const change of [...changes].reverse()){if(change.newMoved&&existsSync(change.target))unlinkSync(change.target);if(change.oldMoved)renameSync(change.backup,change.target);}},
      cleanup:()=>fs.rm(transaction,{recursive:true,force:true}),
    };
  }catch(error){await fs.rm(transaction,{recursive:true,force:true});throw error;}
}
