import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {resolveStartupProfile,TEST_PACKAGE_DATA_DIRECTORY} from '../src/main/startup-profile';
import {AppNavigation} from '../src/renderer/app/AppNavigation';

test('normal startup retains the default session directory and existing data-only override',()=>{
 const live='/example/live';
 assert.deepEqual(resolveStartupProfile({},live),{testMode:false,dataDir:live,userDataDir:live});
 assert.deepEqual(resolveStartupProfile({STUDIO_DATA_DIR:'/example/custom'},live),{testMode:false,dataDir:'/example/custom',userDataDir:live});
 assert.equal(resolveStartupProfile({STUDIO_TEST_MODE:'0'},live).testMode,false);
 assert.throws(()=>resolveStartupProfile({STUDIO_TEST_MODE:'true',STUDIO_DATA_DIR:'/example/custom'},live),/明确设为 1/);
});

test('test startup rejects absent, relative and live directory aliases before writing anything',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-profile-'));
 try {
  const live=path.join(root,'production');await fs.mkdir(live);
  const alias=path.join(root,'alias');await fs.symlink(live,alias,'dir');
  for(const requested of [undefined,'relative',live,path.join(live,'child'),root,'/',alias,path.join(alias,'child'),path.join(root,'x','..','production')]) {
   assert.throws(()=>resolveStartupProfile({STUDIO_TEST_MODE:'1',STUDIO_DATA_DIR:requested},live),requested);
  }
  const file=path.join(root,'file');await fs.writeFile(file,'unchanged');
  assert.throws(()=>resolveStartupProfile({STUDIO_TEST_MODE:'1',STUDIO_DATA_DIR:file},live),/目录/);
  const broken=path.join(root,'broken');await fs.symlink(path.join(root,'missing'),broken);
  assert.throws(()=>resolveStartupProfile({STUDIO_TEST_MODE:'1',STUDIO_DATA_DIR:path.join(broken,'child')},live));
  assert.deepEqual(await fs.readdir(live),[]);assert.equal(await fs.readFile(file,'utf8'),'unchanged');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('test startup selects one independent canonical directory for data and browser sessions',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-profile-independent-'));
 try {
  const live=path.join(root,'production'), packaged=path.join(root,'packaged');await fs.mkdir(live);await fs.mkdir(packaged);
  const target=path.join(root,'test','new');
  const profile=resolveStartupProfile({STUDIO_TEST_MODE:'1',STUDIO_DATA_DIR:target},live,[packaged]);
  assert.equal(profile.testMode,true);assert.equal(profile.dataDir,profile.userDataDir);
  assert.equal(profile.dataDir,path.join(await fs.realpath(root),'test','new'));
  await assert.rejects(fs.stat(target),{code:'ENOENT'},'resolution alone cannot mutate profiles');
  assert.throws(()=>resolveStartupProfile({STUDIO_TEST_MODE:'1',STUDIO_DATA_DIR:packaged},live,[packaged]),/分离/);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});

test('navigation clearly identifies the isolated test profile without changing normal navigation',()=>{
 const props={page:'settings' as const,running:0,movieOpen:false,hasData:true,nasConnected:false,navigate:()=>{},onHome:()=>{}};
 const normal=renderToStaticMarkup(React.createElement(AppNavigation,props));
 const testing=renderToStaticMarkup(React.createElement(AppNavigation,{...props,testMode:true}));
 assert.doesNotMatch(normal,/测试版 · 独立数据/);assert.match(testing,/role="status">测试版 · 独立数据/);
 assert.match(normal,/主要导航/);assert.match(testing,/主要导航/);
});

test('double-clicked test packages default to isolated data, sessions and locks even without environment variables',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-package-profile-'));
 try {
  const live=path.join(root,'Skill Studio'), testing=path.join(root,TEST_PACKAGE_DATA_DIRECTORY);
  const profile=resolveStartupProfile({},live,[],testing);
  assert.equal(profile.testMode,true);
  assert.equal(profile.dataDir,path.join(await fs.realpath(root),TEST_PACKAGE_DATA_DIRECTORY));
  assert.equal(profile.userDataDir,profile.dataDir);
  assert.deepEqual(resolveStartupProfile({STUDIO_TEST_MODE:'0'},live,[],testing),profile,'a packaged test build must never fall back to live data');
  await assert.rejects(fs.stat(testing),{code:'ENOENT'});
  assert.throws(()=>resolveStartupProfile({STUDIO_DATA_DIR:live},live,[],testing),/分离/);
  assert.throws(()=>resolveStartupProfile({STUDIO_DATA_DIR:'relative'},live,[],testing),/绝对路径/);
  const custom=path.join(root,'another-test');
  assert.equal(resolveStartupProfile({STUDIO_TEST_MODE:'1',STUDIO_DATA_DIR:custom},live,[],testing).dataDir,path.join(await fs.realpath(root),'another-test'));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
