import test from 'node:test';
import assert from 'node:assert/strict';
import {hasFrameAutomationContext,withFrameAutomationContext} from '../src/main/production/frame/automation-context';

test('automatic authority stays inside its project dispatch across asynchronous work',async()=>{
  assert.equal(hasFrameAutomationContext('project-a'),false);
  await withFrameAutomationContext('project-a',async()=>{
    await Promise.resolve();
    assert.equal(hasFrameAutomationContext('project-a'),true);
    assert.equal(hasFrameAutomationContext('project-b'),false);
    await withFrameAutomationContext('project-b',async()=>{
      await Promise.resolve();
      assert.equal(hasFrameAutomationContext('project-b'),true);
      assert.equal(hasFrameAutomationContext('project-a'),false);
    });
    assert.equal(hasFrameAutomationContext('project-a'),true);
  });
  assert.equal(hasFrameAutomationContext('project-a'),false);
});

test('concurrent public calls cannot borrow a running automatic dispatch',async()=>{
  let release!:()=>void;
  let entered!:()=>void;
  const suspended=new Promise<void>(resolve=>{release=resolve;});
  const started=new Promise<void>(resolve=>{entered=resolve;});
  const automatic=withFrameAutomationContext('project-a',async()=>{
    entered();
    await suspended;
    assert.equal(hasFrameAutomationContext('project-a'),true);
  });
  await started;
  assert.equal(hasFrameAutomationContext('project-a'),false);
  await Promise.resolve();
  assert.equal(hasFrameAutomationContext('project-a'),false);
  release();
  await automatic;
  assert.equal(hasFrameAutomationContext('project-a'),false);
});

test('failed automatic dispatch restores the caller authority',async()=>{
  await assert.rejects(withFrameAutomationContext('project-a',async()=>{
    await Promise.resolve();
    throw new Error('dispatch failed');
  }),/dispatch failed/);
  assert.equal(hasFrameAutomationContext('project-a'),false);
});
