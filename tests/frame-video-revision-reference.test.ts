import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveRevisionReference} from '../src/main/production/frame/video-revision-reference';
import type {ProductionAsset, ProductionProject, ProductionTask} from '../src/shared/production-types';

function asset(name: string): ProductionAsset {
  const revisions = [1, 2].map(number => ({
    id: name + number, number, imagePath: name + number + '.png',
    prompt: '', changeRequest: '', createdAt: '',
  }));
  return {id: name, kind: 'prop', name, description: '', prompt: '', revisions, adoptedRevisionId: revisions[1].id};
}

test('单次换图定位冻结视频中的素材，不能改另一素材或接续尾帧', async () => {
  const project = {id: 'p', assets: [asset('box'), asset('plate')]} as ProductionProject;
  const task = {projectId: 'p', inputRevisionIds: ['box2', 'plate1'], inputImagePaths: ['a', 'b', 'tail']} as ProductionTask;
  const port = {resolveAsset: async (projectId: string, filename: string) => ({root: projectId, filename})};
  assert.equal(await resolveRevisionReference(port, project, task, undefined), undefined);
  assert.deepEqual(await resolveRevisionReference(port, project, task, {index: 0, revisionId: 'box1'}),
    {index: 0, revisionId: 'box1', filename: 'box1.png'});
  await assert.rejects(resolveRevisionReference(port, project, task, {index: 0, revisionId: 'plate2'}));
  await assert.rejects(resolveRevisionReference(port, project, task, {index: 2, revisionId: 'box1'}));
  assert.equal(project.assets[0].adoptedRevisionId, 'box2');
  assert.deepEqual(task.inputRevisionIds, ['box2', 'plate1']);
});
