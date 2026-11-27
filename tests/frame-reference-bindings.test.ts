import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {framePreparationFixture} from './helpers/frame-preparation';
import {captureFrameReferenceBindings,validateFrameReferenceBindings,frameReferenceImpacts,resolveFrameSegmentReference} from '../src/main/production/frame/reference-bindings';
import {frameSegmentSignature,frameSegmentReady} from '../src/main/production/frame/state';
import {framePrevisSourceSignature} from '../src/main/production/frame/previs-state';

test('adopting a newer image preserves fixed plan signatures and reports its explicit refresh opportunity',async context=>{
  const {runtime,root}=await framePreparationFixture(context),project=runtime.getProject('p'),program=project.frame!.programs[0],segment=program.segments[0];
  const signature=frameSegmentSignature(project,program,segment),previs=framePrevisSourceSignature(project,program,segment);
  const asset=project.assets[0],next=path.join(root,'new.png');await fs.copyFile(asset.revisions[0].imagePath,next);
  asset.revisions.push({...asset.revisions[0],id:'a-r2',number:2,imagePath:next});asset.adoptedRevisionId='a-r2';asset.description='Updated library description';
  assert.equal(frameSegmentSignature(project,program,segment),signature);assert.equal(frameSegmentReady(project,segment),true);
  assert.equal(framePrevisSourceSignature(project,program,segment),previs);
  await validateFrameReferenceBindings(runtime,project,segment);
  assert.equal(resolveFrameSegmentReference(project,segment,'a')?.revision.id,'a-r1');
  assert.deepEqual(frameReferenceImpacts(project,program.id,'a').map(impact=>impact.status),['newer-adopted']);
  const independent=frameSegmentSignature(project,program,program.segments[1]);
  segment.referenceBindings=await captureFrameReferenceBindings(runtime,project,['a']);
  assert.notEqual(frameSegmentSignature(project,program,segment),signature);assert.equal(frameSegmentReady(project,segment),true);
  assert.equal(frameSegmentSignature(project,program,program.segments[1]),independent);assert.equal(frameSegmentReady(project,program.segments[1]),true);
});

test('missing pinned revisions and changed pinned bytes never fall back to current library adoption',async context=>{
  const {runtime}=await framePreparationFixture(context),project=runtime.getProject('p'),segment=project.frame!.programs[0].segments[0],asset=project.assets[0];
  asset.revisions.push({...asset.revisions[0],id:'new'});asset.adoptedRevisionId='new';
  const original=asset.revisions.shift()!;
  assert.equal(resolveFrameSegmentReference(project,segment,'a'),undefined);
  assert.equal(frameSegmentReady(project,segment),false);
  await assert.rejects(validateFrameReferenceBindings(runtime,project,segment),/固定图片版本缺失/);
  asset.revisions.push(original);await fs.appendFile(original.imagePath,'changed');
  await assert.rejects(validateFrameReferenceBindings(runtime,project,segment),/固定图片内容已变化/);
});

test('independent previs ignores unrelated shots and a prompt change needs no new approval to generate',async context=>{
  const {runtime}=await framePreparationFixture(context),project=runtime.getProject('p'),program=project.frame!.programs[0],first=program.segments[0],second=program.segments[1];
  const independentPrevis=framePrevisSourceSignature(project,program,second);
  project.shots[0].action='Girl waves.';
  assert.equal(framePrevisSourceSignature(project,program,second),independentPrevis);
  second.continuityMode='previous';
  assert.equal(frameSegmentReady(project,second),true);
  const previousVideoInput=frameSegmentSignature(project,program,first);
  first.prompt+=' Girl leaves.';
  assert.notEqual(frameSegmentSignature(project,program,first),previousVideoInput);
  assert.equal(frameSegmentReady(project,first),true);assert.equal(frameSegmentReady(project,second),true);
});

test('an explicitly empty source-shot scope does not inherit every project shot',async context=>{
  const {runtime}=await framePreparationFixture(context),project=runtime.getProject('p'),program=project.frame!.programs[0],segment=program.segments[0];
  segment.sourceShotIds=[];const before=frameSegmentSignature(project,program,segment);
  project.shots[0].action='Changed unrelated shot.';assert.equal(frameSegmentSignature(project,program,segment),before);
});
