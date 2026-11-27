import test from 'node:test';
import assert from 'node:assert/strict';
import {generationTaskLabel} from '../src/renderer/production/generation-activity';
import type {WorkspaceTaskSummary} from '../src/shared/production-types';
const base:WorkspaceTaskSummary={id:'one',projectId:'project',kind:'image',targetId:'hero',status:'pending',createdAt:'',updatedAt:''};
test('generation status remains visible during submission, uncertainty and pause; terminal states end it',()=>{
 assert.equal(generationTaskLabel({...base,submissionState:'submitting'}),'图片生成中');
 assert.equal(generationTaskLabel({...base,status:'unknown',submissionState:'unknown'}),'图片结果待核对');
 assert.equal(generationTaskLabel({...base,queuePaused:true}),'图片生成已暂停');
 assert.equal(generationTaskLabel({...base,status:'cancelled',remoteId:'external'}),'图片结果待核对');
 for(const status of ['completed','failed','cancelled'] as const)assert.equal(generationTaskLabel({...base,status}),undefined);
});
