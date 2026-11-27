import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {productionCommandOwners,type ProductionAction} from '../src/shared/production-commands';
import {enterProductionCommand} from '../src/main/production/command-entry';
import type {ProductionProject} from '../src/shared/production-types';

const modules={
  project:'handlers/project.ts',reference:'handlers/reference.ts',training:'handlers/training.ts',media:'handlers/media.ts',settings:'handlers/settings.ts',
  timeline:'handlers/timeline.ts',storage:'handlers/storage.ts',openfilm:'handlers/openfilm.ts',frame:'handlers/frame.ts',frameContent:'frame/content.ts',
  frameImport:'frame/import.ts',frameReference:'frame/reference-inputs.ts',frameAsset:'frame/asset-generation.ts',episodes:'episodes.ts',service:'service-dispatch.ts',
  trainingImages:'training-images.ts',frameAutomation:'frame/automation.ts',
  frameRevision:'handlers/frame-revision.ts',
} as const;
function actionsIn(filename:string):Set<string> {
  const source=ts.createSourceFile(filename,fs.readFileSync(filename,'utf8'),ts.ScriptTarget.Latest,true);
  const literals=new Map<string,ts.ArrayLiteralExpression>(),actions=new Set<string>();
  const action=(node:ts.Node)=>['action','request.action'].includes(node.getText(source));
  const add=(node:ts.Node)=>{if(ts.isStringLiteral(node)&&/^[a-z][A-Za-z]*(?:\.[A-Za-z]+)*$/.test(node.text))actions.add(node.text);};
  function visit(node:ts.Node){
    if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.initializer&&ts.isArrayLiteralExpression(node.initializer))literals.set(node.name.text,node.initializer);
    if(ts.isCaseClause(node)&&ts.isSwitchStatement(node.parent.parent)&&action(node.parent.parent.expression))add(node.expression);
    if(ts.isBinaryExpression(node)&&[ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind)){
      if(action(node.left))add(node.right);if(action(node.right))add(node.left);
    }
    if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&node.expression.name.text==='includes'&&node.arguments.length===1&&action(node.arguments[0])){
      const receiver=node.expression.expression,array=ts.isArrayLiteralExpression(receiver)?receiver:ts.isIdentifier(receiver)?literals.get(receiver.text):undefined;
      array?.elements.forEach(add);
    }
    ts.forEachChild(node,visit);
  }
  visit(source);return actions;
}

test('registry covers real action branches including includes guards and selects a reachable owner',()=>{
  const sources=Object.fromEntries(Object.entries(modules).map(([owner,file])=>[owner,actionsIn(path.resolve('src/main/production',file))]));
  for(const [owner,actions] of Object.entries(sources))for(const action of actions){
    assert.ok(Object.hasOwn(productionCommandOwners,action),`${owner} handles unregistered ${action}`);
  }
  for(const [action,owner] of Object.entries(productionCommandOwners)){
    assert.ok(sources[owner].has(action),`${action} is unreachable in its registered ${owner} owner`);
  }
  assert.equal(productionCommandOwners['frame.asset.updateReferences'],'frameContent');
  assert.equal(productionCommandOwners['frame.asset.remove'],'frameContent');
  assert.equal(productionCommandOwners['frame.script.save'],'frameContent');
  assert.equal(productionCommandOwners['frame.script.breakdown.remove'],'frameContent');
  assert.equal(productionCommandOwners['frame.program.remove'],'frame');
  assert.equal(productionCommandOwners['frame.asset.reference.upload'],'frameReference');
  for(const action of ['frame.references.upload','frame.references.update','frame.references.remove'] as const)assert.equal(productionCommandOwners[action],'frameReference');
});

test('entry boundary validates unknown transport and adapts only documented legacy aliases',()=>{
  const frame={id:'frame',frame:{version:1}} as ProductionProject;
  const context={isClosed:()=>false,getProject:()=>frame};
  assert.throws(()=>enterProductionCommand({action:'does.not.exist'},context),/不支持/);
  assert.throws(()=>enterProductionCommand({action:'tasks.pause',payload:[]},context),/参数/);
  assert.throws(()=>enterProductionCommand({action:'tasks.pause',payload:{id:3}},context),/制作参数无效.*payload.id/);
  assert.throws(()=>enterProductionCommand({action:'tasks.pause',payload:{id:' ' }},context),/id 无效/);
  assert.throws(()=>enterProductionCommand({action:'tasks.pause',payload:{id:'valid'}},{...context,isClosed:()=>true}),/已关闭/);
  for(const action of ['automation.start','scripts.generate'] as ProductionAction[])assert.throws(()=>enterProductionCommand({action,payload:{projectId:'frame'}},context),/FRAME|新版/);
  assert.deepEqual(enterProductionCommand({action:'workbench.frameActivity'},context),{action:'workbench.frameActivity',payload:{}});
});
