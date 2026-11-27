/** Describe the content-generation stage without mistaking it for a media submission. */
export function isStreamTransportFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  if (/idle timeout waiting for SSE/i.test(message)) return false;
  return /Reconnecting\.\.\.|stream disconnected|error decoding response body|Transport error|network error/i.test(message);
}

export function frameExecutionFailure(error: unknown, deadlineExceeded: boolean, timeoutMinutes=20): unknown {
  const message = error instanceof Error ? error.message : String(error);
  if (deadlineExceeded || error instanceof Error && error.name === 'TimeoutError') {
    const limit = deadlineExceeded ? `等待超过 ${timeoutMinutes} 分钟` : '等待模型响应超时';
    return new Error(`内置 Codex 内容生成阶段${limit}，已中断；本阶段尚未进入图片或即梦视频提交。已保存的剧本、提示词和素材保留。请在设置中运行“测试生成连接”，检查模型服务后再重试。`, {cause: error});
  }
  if (/idle timeout waiting for SSE/i.test(message)) {
    return new Error('内置 Codex 内容生成阶段等待流式响应超时；本阶段尚未进入图片或即梦视频提交。请在设置中运行“测试生成连接”，检查模型服务后再重试。', {cause: error});
  }
  if (isStreamTransportFailure(error)) {
    return new Error('内置 Codex 在读取文字模型的流式回复时连接中断。模型服务返回的数据流没有完整结束；当前阶段尚未提交图片或即梦视频，也没有进入图片生成队列。请先在设置中运行“测试生成连接”，并检查文字模型地址、代理或服务商是否稳定支持 Responses 流式返回。', {cause: error});
  }
  return error;
}
