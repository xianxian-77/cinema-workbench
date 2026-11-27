import test from 'node:test';
import assert from 'node:assert/strict';
import {assistantToolByName} from '../src/main/production/assistant-tool-definitions';
import {parseProductionPayload} from '../src/shared/production-command-validation';

/**
 * The tool definition and the shared contract must agree on which fields each
 * stage needs. A stage that does not need a field must not force the model to
 * invent one, and a stage that does need it must not be accepted without it.
 */
test('the checkpoint tool declares the stage-specific fields as optional', () => {
  const tool = assistantToolByName.get('automation.checkpoint');
  assert.ok(tool, 'automation.checkpoint 必须出现在工具定义里');
  assert.equal(tool.fields.stage.optional, false);
  assert.equal(tool.fields.assessment.optional, false);
  // The three target fields depend on the stage, so none of them is globally required.
  assert.equal(tool.fields.targetId.optional, true);
  assert.equal(tool.fields.revisionId.optional, true);
  assert.equal(tool.fields.taskId.optional, true);
});

test('the checkpoint contract requires the fields the selected stage needs', () => {
  // script and shots need no target field.
  assert.doesNotThrow(() =>
    parseProductionPayload('automation.checkpoint', {projectId: 'p', stage: 'script', assessment: '已核对实际产物'}),
  );
  // assets needs the asset and its revision.
  assert.throws(() =>
    parseProductionPayload('automation.checkpoint', {projectId: 'p', stage: 'assets', assessment: '已核对实际产物'}),
  );
  assert.doesNotThrow(() =>
    parseProductionPayload('automation.checkpoint', {projectId: 'p', stage: 'assets', assessment: '已核对实际产物', targetId: 'a', revisionId: 'r'}),
  );
  // video needs the shot and its task.
  assert.throws(() =>
    parseProductionPayload('automation.checkpoint', {projectId: 'p', stage: 'video', assessment: '已核对实际产物'}),
  );
  assert.doesNotThrow(() =>
    parseProductionPayload('automation.checkpoint', {projectId: 'p', stage: 'video', assessment: '已核对实际产物', targetId: 's', taskId: 't'}),
  );
});
