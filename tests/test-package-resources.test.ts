import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
// @ts-expect-error The packaging helpers run directly under Node, independently of the app bundle.
import {stageTestResources,assertPortableTree,testPackageConfiguration,missingPreparedOpenFilmFiles} from '../scripts/test-package-resources.mjs';

async function manifest(source:string,files:Record<string,string>){
 await fs.mkdir(path.join(source,'openfilm'),{recursive:true});
 await fs.writeFile(path.join(source,'openfilm/manifest.json'),JSON.stringify({files:Object.fromEntries(Object.entries(files).map(([name,content])=>[name,createHash('sha256').update(content).digest('hex')]))}));
}

test('prepared resources become independent files and do not borrow arbitrary files from the donor',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-test-package-'));
 try {
  const source=path.join(root,'source'), donor=path.join(root,'donor'), stage=path.join(root,'stage');
  for(const base of [source,donor])await fs.mkdir(base);
  for(const relative of ['runtime','libretv','openfilm/browsers','openfilm/node_modules/playwright-core']){
   const directory=path.join(donor,relative);await fs.mkdir(directory,{recursive:true});await fs.writeFile(path.join(directory,'binary'),'prepared');
  }
  const driver=JSON.stringify({name:'playwright-core',version:'1.61.1'});
  await fs.writeFile(path.join(donor,'openfilm/node_modules/playwright-core/package.json'),driver);
  await fs.mkdir(path.join(donor,'openfilm/server-package/studio/ui/dist/assets'),{recursive:true});
  await fs.writeFile(path.join(donor,'openfilm/server-package/studio/ui/dist/assets/app.css'),'compiled CSS');
  await fs.writeFile(path.join(donor,'openfilm/server-package/studio/ui/dist/assets/app.js'),'compiled JS');
  await fs.writeFile(path.join(donor,'openfilm/server-package/studio/ui/dist/assets/unlisted.js'),'not in current manifest');
  await fs.mkdir(path.join(source,'openfilm/node_modules/playwright-core'),{recursive:true});
  await fs.writeFile(path.join(source,'openfilm/server.mjs'),'current server');
  await fs.writeFile(path.join(donor,'openfilm/server.mjs'),'old donor server');
  await fs.writeFile(path.join(donor,'openfilm/node_modules/provider-key.enc'),'must not ship');
  await fs.writeFile(path.join(source,'current-skill.md'),'current rules');
  await fs.writeFile(path.join(donor,'provider-key.enc'),'must not ship');
  await fs.symlink(path.join(donor,'runtime'),path.join(source,'runtime'),'dir');
  await manifest(source,{'server.mjs':'current server','browsers/binary':'prepared','node_modules/playwright-core/binary':'prepared','node_modules/playwright-core/package.json':driver,'server-package/studio/ui/dist/assets/app.css':'compiled CSS','server-package/studio/ui/dist/assets/app.js':'compiled JS'});
  await stageTestResources(source,donor,stage);
  await assertPortableTree(stage,true);
  assert.equal((await fs.lstat(path.join(stage,'runtime'))).isSymbolicLink(),false);
  assert.equal(await fs.readFile(path.join(stage,'current-skill.md'),'utf8'),'current rules');
  assert.equal(await fs.readFile(path.join(stage,'openfilm/server.mjs'),'utf8'),'current server','only prepared dependencies can be borrowed');
  assert.equal(JSON.parse(await fs.readFile(path.join(stage,'openfilm/node_modules/playwright-core/package.json'),'utf8')).version,'1.61.1');
  assert.equal(await fs.readFile(path.join(stage,'openfilm/server-package/studio/ui/dist/assets/app.css'),'utf8'),'compiled CSS');
  assert.equal(await fs.readFile(path.join(stage,'openfilm/server-package/studio/ui/dist/assets/app.js'),'utf8'),'compiled JS');
  await assert.rejects(fs.stat(path.join(stage,'openfilm/server-package/studio/ui/dist/assets/unlisted.js')),{code:'ENOENT'});
  await assert.rejects(fs.stat(path.join(stage,'provider-key.enc')),{code:'ENOENT'});
  await assert.rejects(fs.stat(path.join(stage,'openfilm/node_modules/provider-key.enc')),{code:'ENOENT'});
  await fs.rm(donor,{recursive:true});
  assert.equal(await fs.readFile(path.join(stage,'runtime','binary'),'utf8'),'prepared','moving the app away from its donor must not break the runtime');
  assert.equal(await fs.readFile(path.join(stage,'openfilm/node_modules/playwright-core/binary'),'utf8'),'prepared');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('an absent prepared OpenFilm driver fails before staging or removing existing output',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-test-package-driver-'));
 try{
  const source=path.join(root,'source'),donor=path.join(root,'donor'),stage=path.join(root,'stage');
  for(const relative of ['runtime','libretv','openfilm/browsers','openfilm/node_modules'])await fs.mkdir(path.join(source,relative),{recursive:true});
  await manifest(source,{'node_modules/playwright-core/package.json':'driver'});
  await fs.mkdir(donor);await fs.mkdir(stage);await fs.writeFile(path.join(stage,'keep'),'untouched');
  await assert.rejects(stageTestResources(source,undefined,stage),/openfilm\/node_modules\/playwright-core/);
  await assert.rejects(stageTestResources(source,donor,stage),{code:'ENOENT'});
  assert.equal(await fs.readFile(path.join(stage,'keep'),'utf8'),'untouched');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('OpenFilm missing artifacts must match current hashes and cannot escape the manifest root',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-test-package-hashes-'));
 try{
  const source=path.join(root,'source'),donor=path.join(root,'donor'),stage=path.join(root,'stage');
  for(const relative of ['runtime','libretv'])await fs.mkdir(path.join(source,relative),{recursive:true});
  await fs.mkdir(path.join(donor,'openfilm'),{recursive:true});await fs.writeFile(path.join(donor,'openfilm/artifact.js'),'different build');
  await fs.mkdir(stage);await fs.writeFile(path.join(stage,'keep'),'untouched');
  await manifest(source,{'artifact.js':'expected build'});
  await assert.rejects(stageTestResources(source,donor,stage),/与当前清单不一致/);
  assert.equal(await fs.readFile(path.join(stage,'keep'),'utf8'),'untouched');
  await manifest(source,{'../outside':'expected build'});
  await assert.rejects(missingPreparedOpenFilmFiles(source,donor),/无效路径/);
  await manifest(source,{'artifact.js':'expected build'});
  await fs.writeFile(path.join(source,'openfilm/artifact.js'),'current source');
  assert.deepEqual(await missingPreparedOpenFilmFiles(source,donor),[],'existing local code is never replaced by a donor; the final package checker validates its hash');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('bundle audit rejects outside links and local credentials while allowing internal framework links and Tcl encodings',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-test-package-audit-'));
 try {
  const bundle=path.join(root,'bundle');await fs.mkdir(bundle);
  await fs.writeFile(path.join(bundle,'cp869.enc'),'Tcl encoding');
  await fs.symlink('cp869.enc',path.join(bundle,'internal'));
  await assertPortableTree(bundle,true);
  await fs.writeFile(path.join(root,'external'),'outside');await fs.symlink('../external',path.join(bundle,'external-link'));
  await assert.rejects(assertPortableTree(bundle),/外部符号链接/);await fs.unlink(path.join(bundle,'external-link'));
  await fs.writeFile(path.join(bundle,'provider-key.enc'),'fake credential');
  await assert.rejects(assertPortableTree(bundle,true),/凭据/);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('the builder loads only staged resources and dir targets without merging the production configuration',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-test-package-config-'));
 try {
  const base={appId:'production',mac:{target:['dmg','zip']},extraResources:[{from:'resources',to:'studio',filter:['**/*']}],files:['dist/**/*','package.json']};
  await fs.writeFile(path.join(root,'package.json'),JSON.stringify({name:'config-fixture',version:'1.0.0',build:base}));
  const configFile=path.join(root,'test-config.json'), resources=path.join(root,'stage/resources');
  await fs.writeFile(configFile,JSON.stringify(testPackageConfiguration(base,{root,resources,output:path.join(root,'release'),checkHook:path.join(root,'check.cjs')})));
  const {getConfig}=createRequire(import.meta.url)('app-builder-lib/out/util/config/config.js');
  const config=await getConfig(root,configFile,undefined);
  assert.deepEqual(config.extraResources,[{from:resources,to:'studio',filter:['**/*']}]);
  assert.deepEqual(config.mac.target,['dir']);
  assert.equal(config.appId,'studio.skill.story-test');assert.equal(config.npmRebuild,false);
  assert.deepEqual(config.files,[{filter:['dist-test/**/*','package.json']}]);
  assert.equal(config.extraMetadata.main,'dist-test/main/main.cjs');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
