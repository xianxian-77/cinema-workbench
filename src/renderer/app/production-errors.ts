export function productionErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return /不支持的制作操作[:：]\s*(?:(?:conversations|taskHistory)\.[\w.]+|tasks\.list|projects\.options)/.test(message)
    ? "工作台已更新，请保存修改后完全退出并重新打开，让对话和历史功能生效。"
    : message;
}
