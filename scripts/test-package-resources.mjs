import {packageBuildConfiguration} from './build-contract.mjs';
import {cp, lstat, mkdir, readFile, readdir, realpath, rm, stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';

const localStateFile = /^(?:(?:provider-key|image-api-key|wechat-channel)\.enc|(?:auth|settings|credentials?|secrets?)\.(?:json|yaml|yml|toml|ini|conf|env|txt)|\.env(?:\..*)?)$|\.(?:db|sqlite|sqlite3|p12|pfx|key)$/i;

export function testPackageConfiguration(base, {root,resources,output,checkHook}) {
  return {
    ...packageBuildConfiguration(base, 'test'), extends:null,
    appId:'studio.skill.story-test', productName:'源筑映画-测试版',
    electronDist:path.join(root,'node_modules/electron/dist'),
    directories:{...base.directories,output}, npmRebuild:false,
    beforePack:checkHook,
    extraResources:[{from:resources,to:'studio',filter:base.extraResources[0].filter}],
    extraMetadata:{...packageBuildConfiguration(base, 'test').extraMetadata,studioTestPackage:true},
    mac:{...base.mac,target:['dir'],identity:'-',hardenedRuntime:false,signIgnore:['/studio/']},
  };
}

/** Verify the finished bundle, not merely the developer's source links. */
export async function assertPortableTree(root, checkLocalState = false) {
  const base = await realpath(root);
  async function visit(directory) {
    for (const entry of await readdir(directory, {withFileTypes:true})) {
      const filename = path.join(directory,entry.name);
      if (entry.isSymbolicLink()) {
        const resolved = await realpath(filename);
        if (resolved !== base && !resolved.startsWith(base + path.sep)) throw new Error(`测试包仍依赖外部符号链接：${path.relative(base,filename)}`);
      } else if (entry.isDirectory()) await visit(filename);
      else if (checkLocalState && localStateFile.test(entry.name)) throw new Error(`测试包不能包含本机配置或凭据：${path.relative(base,filename)}`);
    }
  }
  await visit(base);
}

/** The checked-in manifest, not a donor directory, defines OpenFilm's complete runtime. */
export async function missingPreparedOpenFilmFiles(source,fallback) {
  const manifest=JSON.parse(await readFile(path.join(source,'openfilm/manifest.json'),'utf8'));
  if(!manifest.files||typeof manifest.files!=='object'||Array.isArray(manifest.files)||!Object.keys(manifest.files).length)throw new Error('当前 OpenFilm 清单缺少文件哈希，不能补齐运行依赖。');
  const missing=[];
  for(const [relative,expected] of Object.entries(manifest.files)){
    if(!relative||path.isAbsolute(relative)||relative.split(/[\\/]/).some(part=>part==='..'||part==='')||relative.includes('\0')||typeof expected!=='string'||!/^[a-f0-9]{64}$/.test(expected))throw new Error('当前 OpenFilm 清单含无效路径或哈希');
    const resource=path.join('openfilm',relative);
    try {
      const existing=await stat(path.join(source,resource));
      if(!existing.isFile())throw new Error(`OpenFilm 清单引用的路径不是文件：${relative}`);
      continue;
    }catch(error){if(error.code!=='ENOENT')throw error;}
    if(!fallback)throw new Error(`缺少 ${resource}；请提供 --prepared-resources，或先准备运行依赖。`);
    const donor=path.join(fallback,resource),hash=createHash('sha256');
    for await(const chunk of createReadStream(donor))hash.update(chunk);
    if(hash.digest('hex')!==expected)throw new Error(`准备目录中的 OpenFilm 文件与当前清单不一致：${relative}`);
    missing.push(resource);
  }
  return missing;
}

/** Runtime/LibreTV are prepared units; OpenFilm additions use exact manifest paths. */
export async function stageTestResources(source, fallback, destination) {
  const supplemental = [];
  for (const relative of ['runtime','libretv']) {
    try {await lstat(path.join(source,relative));}
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (!fallback) throw new Error(`缺少 ${relative}；请提供 --prepared-resources，或先准备运行依赖。`);
      await lstat(path.join(fallback,relative));
      supplemental.push(relative);
    }
  }
  // Validate every missing driver, UI bundle, browser and other artifact before
  // removing any prior stage or copying large directories. Existing code wins.
  const openFilmFiles=await missingPreparedOpenFilmFiles(source,fallback);
  // Never run prepare-runtime/openfilm against the shared source symlinks.
  await rm(destination,{recursive:true,force:true});
  await mkdir(path.dirname(destination),{recursive:true});
  const options = {recursive:true,dereference:true,filter:filename=>!['.DS_Store','__pycache__','.links'].includes(path.basename(filename))};
  await cp(source,destination,options);
  for (const relative of supplemental) await cp(path.join(fallback,relative),path.join(destination,relative),options);
  for(const relative of openFilmFiles){
    await mkdir(path.dirname(path.join(destination,relative)),{recursive:true});
    await cp(path.join(fallback,relative),path.join(destination,relative),{dereference:true});
  }
  await assertPortableTree(destination,true);
}
