import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeFrameContentSettings, frameBreakdownPacingRequest} from '../src/main/production/frame/content-validation';
import {frameStageCount, frameStageLabels, frameDeliveredStages} from '../src/shared/frame-types';

test('the stage-structured contract carries any stage count, not a fixed five', () => {
  const seven = normalizeFrameContentSettings(
    {count: 1, targetDurationSec: 70, density: 'balanced', pacing: {stage_weights: [15, 15, 14, 14, 14, 14, 14]}, sceneStructure: 'five_stage'},
    'script',
  );
  assert.equal(seven.pacing.stage_weights.length, 7);
  assert.equal(frameStageCount(seven), 7);
  assert.equal(frameStageLabels(7).length, 7);
  assert.deepEqual(frameBreakdownPacingRequest(seven), {
    target_duration_sec:70,density:'balanced',pacing:seven.pacing,pacing_budget_sec:[10,10,10,10,10,10,10],
  });
});

test('a zero-weight stage is skipped instead of rejected', () => {
  const settings = normalizeFrameContentSettings(
    {count: 1, targetDurationSec: 100, density: 'balanced', pacing: {stage_weights: [0, 0, 0, 0, 100]}},
    'script',
  );
  assert.deepEqual(frameDeliveredStages(settings, [0, 0, 0, 0, 100]), [5]);
});
