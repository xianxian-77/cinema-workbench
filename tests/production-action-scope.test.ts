import test from 'node:test';
import assert from 'node:assert/strict';
import {actionScopeConflicts,productionActionScope} from '../src/renderer/production/action-scope';

test('asset actions lock by card while unrelated asset cards may submit concurrently',()=>{
  assert.equal(productionActionScope('frame.asset.generate',{projectId:'p',assetId:'a'}),'asset:p:a');
  assert.equal(productionActionScope('assets.generate',{projectId:'p',assetId:'a'}),'asset:p:a');
  assert.equal(productionActionScope('frame.asset.plan',{projectId:'p',assetId:'a'}),'asset:p:a');
  assert.notEqual(productionActionScope('frame.asset.generate',{projectId:'p',assetId:'b'}),'asset:p:a');
  assert.equal(productionActionScope('tasks.resume',{id:'t1'}),'task:t1');
  assert.equal(productionActionScope('tasks.cancel',{id:'t1'}),'task:t1');
  assert.notEqual(productionActionScope('tasks.resume',{id:'t2'}),'task:t1');
  assert.equal(actionScopeConflicts(new Set(['asset:p:a']),'task:t1'),false);
  assert.equal(actionScopeConflicts(new Set(['asset:p:a']),'asset:p:b'),false);
  assert.equal(actionScopeConflicts(new Set(['asset:p:a']),'asset:p:a'),true);
  assert.equal(actionScopeConflicts(new Set(['asset:p:a']),'global'),true);
});

test('新增氛围图与其它资产提交独立，同项目重复设计和全局互斥仍有效',()=>{
  const design=productionActionScope('frame.atmosphere.prepare',{projectId:'p'});
  const other=productionActionScope('frame.atmosphere.prepare',{projectId:'q'});
  assert.equal(actionScopeConflicts(new Set(['asset:p:old-image']),design),false);
  assert.equal(actionScopeConflicts(new Set([design]),design),true);
  assert.equal(actionScopeConflicts(new Set([design]),other),false);
  assert.equal(actionScopeConflicts(new Set([design]),'global'),true);
  assert.equal(actionScopeConflicts(new Set(['global']),design),true);
});
