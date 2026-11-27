import type { TrainingJob } from "./types";

export function sourceFailure(detail: string): { reason: string; next: string } {
  if (/TLS|SSL|certificate|证书|握手|-9806/i.test(detail)) return { reason: "TLS 安全连接失败", next: "修复来源连接后继续原研究；也可修改来源或提供已授权的本地视频。" };
  if (/HTTP[^\n]{0,30}\b(?:401|403)\b|\b(?:401 Unauthorized|403 Forbidden)\b/i.test(detail)) return { reason: "来源拒绝访问", next: "核对来源访问权限；需要登录时在桌面完成，或换用已授权的本地文件，再继续原研究。" };
  if (/登录|sign.?in|log.?in|authentication required/i.test(detail)) return { reason: "来源需要登录", next: "在桌面完成登录，或提供已授权的本地文件，再继续原研究。" };
  if (/timed?\s*out|timeout|超时/i.test(detail)) return { reason: "来源读取超时", next: "恢复网络或来源服务后继续原研究，重新读取失败来源。" };
  const http = detail.match(/HTTP[^\n]{0,30}\b([45]\d\d)\b|\b([45]\d\d) (?:Not Found|Bad Gateway|Service Unavailable|Internal Server Error)\b/i);
  if (http) return { reason: `来源返回 HTTP ${http[1] || http[2]}`, next: "检查链接或来源服务；修复后继续原研究，也可修改为可读取来源。" };
  return { reason: "来源未能读取", next: "展开原始错误核对原因；修复连接或修改来源后，继续原研究。" };
}

export function trainingFailure(job: TrainingJob) {
  const failed = job.sources.filter(source => source.status === "failed");
  return failed.map(source => ({ name: source.name, detail: source.detail, ...sourceFailure(source.detail) }));
}

export function trainingRecovery(job: TrainingJob) {
  if (!job.retry) return undefined;
  const waiting = job.status === "queued";
  const reason = job.retry.reason === "payload" ? "请求内容过长" : job.retry.reason === "rate-limit" ? "模型服务暂时限流" : job.retry.reason === "server" ? "模型服务暂时不可用" : "模型连接中断或超时";
  const label = job.retry.reason === "payload" ? "压缩后重试" : job.retry.reason === "rate-limit" ? "限流等待" : job.retry.reason === "server" ? "服务恢复等待" : "网络重连";
  const parsed = Date.parse(job.retry.retryAt);
  const retryTime = Number.isFinite(parsed) ? new Date(parsed).toLocaleString("zh-CN", { hour12: false }) : "服务恢复";
  const next = waiting ? `${reason}；${retryTime} 后自动继续原研究（已等待 ${job.retry.attempts} 次），可暂停。`
    : job.status === "stopped" ? `${reason}；自动恢复已暂停，继续研究仍遵守原等待时间。`
      : job.status === "failed" ? `${reason}；已自动等待 ${job.retry.attempts} 次，仍未完成，检查服务后继续原研究。` : "";
  return { waiting, label, reason, next, retryTime, error: job.retry.lastError };
}
