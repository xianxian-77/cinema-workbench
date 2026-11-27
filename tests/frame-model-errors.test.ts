import test from 'node:test';
import assert from 'node:assert/strict';
import {frameExecutionFailure,isStreamTransportFailure} from '../src/main/core/frame-model-errors';

test('stream transport failures identify the text stage and do not suggest an image submission occurred',()=>{
  const failure=new Error('Reconnecting... 1/5 (stream disconnected before completion: Transport error: network error: error decoding response body)');
  assert.equal(isStreamTransportFailure(failure),true);
  assert.equal(isStreamTransportFailure(new Error('stream disconnected: idle timeout waiting for SSE')),false);
  const error=frameExecutionFailure(failure,false);
  assert.ok(error instanceof Error);
  assert.match(error.message,/文字模型的流式回复时连接中断/);
  assert.match(error.message,/尚未提交图片或即梦视频/);
  assert.match(error.message,/测试生成连接/);
  assert.doesNotMatch(error.message,/^Reconnecting/);
});
