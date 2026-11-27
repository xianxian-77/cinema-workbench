export type ModelRetryReason = "rate-limit" | "network" | "server" | "payload";

export function modelRateLimit(error: unknown): { kind: "temporary" | "quota"; delayMs: number; reason?: ModelRetryReason } | undefined {
  const message = error instanceof Error ? error.message : String(error);
  if (/insufficient_quota|quota.{0,30}(?:exceeded|exhausted)|exceeded.{0,30}quota|billing_hard_limit|credit.{0,20}(?:exhausted|insufficient)|余额不足|额度(?:不足|耗尽)/i.test(message)) return { kind: "quota", delayMs: 0 };
  const detail = error as { status?: number; statusCode?: number; code?: string; cause?: { status?: number; code?: string }; headers?: { get?: (name: string) => string | null } } | null;
  const status = detail?.status || detail?.statusCode || detail?.cause?.status;
  if (status === 413 || /\b413\b|payload too large|request body.{0,30}(?:too large|length limit exceeded)|length limit exceeded/i.test(message)) return { kind: "temporary", delayMs: 1000, reason: "payload" };
  if ([400, 401, 403, 404, 422].includes(status || 0) || /\b(?:400|401|403|404|422)\b|unauthorized|forbidden|invalid[_ ](?:api[_ ]?)?key|authentication|permission denied|invalid[_ ](?:json|schema)|schema.{0,30}(?:invalid|validation|error)|validation error|error parsing|unexpected token|refusal|content[_ ]policy|safety.{0,20}(?:reject|block)|明确拒绝|无权访问/i.test(message)) return undefined;
  const throttled = status === 429 || /\b429\b|too many requests|rate.?limit(?:ed| exceeded| reached)/i.test(message);
  if (!throttled) {
    if ([500, 502, 503, 504].includes(status || 0) || /(?:\bHTTP\b|\bstatus(?: code)?[:=]?|\bresponse)\s*[:=]?\s*(?:500|502|503|504)\b|\b(?:502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout|500 Internal Server Error)\b/i.test(message)) return { kind: "temporary", delayMs: 0, reason: "server" };
    const code = detail?.code || detail?.cause?.code || "";
    if (/^(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|EAI_AGAIN|UND_ERR_(?:CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|SOCKET))$/.test(code) || /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|EAI_AGAIN|UND_ERR_(?:CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|SOCKET))\b|stream (?:disconnected|closed) before completion|connection (?:reset|closed|timed out)|socket hang up|transport error:\s*network error|network (?:connection )?(?:timed out|timeout)/i.test(message)) return { kind: "temporary", delayMs: 0, reason: "network" };
    return undefined;
  }
  const retryAfter = detail?.headers?.get?.("retry-after") || /retry[- ]after["'\s:=]+(\d+(?:\.\d+)?)/i.exec(message)?.[1];
  const seconds = retryAfter ? Number(retryAfter) : NaN;
  const dateDelay = retryAfter ? Date.parse(retryAfter) - Date.now() : NaN;
  const delayMs = Number.isFinite(seconds) ? seconds * 1000 : Number.isFinite(dateDelay) ? dateDelay : 0;
  return { kind: "temporary", delayMs: Math.max(0, delayMs), reason: "rate-limit" };
}

export function rateLimitDelay(attempt: number, requestedDelay: number): number {
  return Math.max(requestedDelay, Math.min(15 * 60_000, 30_000 * 2 ** Math.max(0, attempt - 1)) + Math.floor(Math.random() * 5000));
}

export function plannerRetryDelay(requestedDelay = 0): number {
  return Math.max(requestedDelay, 30_000);
}
