import test from 'node:test';
import assert from 'node:assert/strict';
import {frameStageCount, frameStageLabels, frameDeliveredStages} from '../src/shared/frame-types';

/**
 * The stage labels must follow the same array the delivered stages come from,
 * so a skipped stage keeps its own name instead of shifting the later ones.
 */
test('stage labels stay aligned with the weight array when stages are skipped', () => {
  const weights = [0, 0, 0, 0, 100];
  const labels = frameStageLabels(frameStageCount({pacing: {stage_weights: weights}}));
  assert.equal(labels.length, 5);
  assert.equal(labels[4], '余韵');

  const delivered = frameDeliveredStages({pacing: {stage_weights: weights}}, [0, 0, 0, 0, 100]);
  assert.deepEqual(delivered, [5]);
  // The delivered stage keeps its real number, so its label is the fifth one.
  assert.equal(labels[delivered[0] - 1], '余韵');
});

test('seven stages keep their own labels instead of repeating the first five', () => {
  const labels = frameStageLabels(7);
  assert.deepEqual(labels, ['建立', '推进', '变化', '高潮', '余韵', '阶段6', '阶段7']);
});
