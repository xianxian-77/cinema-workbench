import { test } from "node:test";
import assert from "node:assert/strict";
import { modelRateLimit, plannerRetryDelay, rateLimitDelay } from "../src/main/production/model-backoff";

test("rate limit classification distinguishes transient throttling, quota and unrelated errors", () => {
  assert.equal(modelRateLimit(new Error("exceeded retry limit, last status: 429 Too Many Requests"))?.kind, "temporary");
  assert.equal(modelRateLimit(new Error("429 insufficient_quota"))?.kind, "quota");
  assert.equal(modelRateLimit(new Error("request failed: 401 Unauthorized")), undefined);
  assert.equal(modelRateLimit(new Error("fixture edit failed")), undefined);
  assert.equal(modelRateLimit({ status: 429, headers: { get: () => "3600" } })?.delayMs, 3_600_000);
  const delay = rateLimitDelay(2, 0);
  assert.ok(delay >= 60_000 && delay < 65_000);
  assert.equal(rateLimitDelay(1, 3_600_000), 3_600_000);
});

test("stream, socket and temporary server failures have distinct retry reasons", () => {
  for (const message of ["Reconnecting... 1/5 (stream disconnected before completion: Transport error: network error: error decoding response body)", "ECONNRESET", "socket hang up"]) {
    assert.equal(modelRateLimit(new Error(message))?.reason, "network", message);
  }
  assert.equal(modelRateLimit({ cause: { code: "ETIMEDOUT" } })?.reason, "network");
  for (const status of [500, 502, 503, 504]) assert.equal(modelRateLimit({ status })?.reason, "server");
  assert.equal(modelRateLimit(new Error("HTTP 503"))?.reason, "server");
  assert.equal(modelRateLimit(new Error("429 Too Many Requests"))?.reason, "rate-limit");
  assert.equal(modelRateLimit({status: 413})?.reason, "payload");
  assert.equal(modelRateLimit(new Error("413 Payload Too Large: request body length limit exceeded"))?.reason, "payload");
});

test("auth, quota, schema, malformed data and refusals never become network retries", () => {
  for (const message of ["401 Unauthorized: ECONNRESET", "403 Forbidden: network timeout", "invalid schema: stream disconnected before completion", "Unexpected token in JSON: ETIMEDOUT", "content_policy refusal: HTTP 503"]) {
    assert.equal(modelRateLimit(new Error(message)), undefined, message);
  }
  assert.equal(modelRateLimit({ status: 401, code: "ECONNRESET" }), undefined);
  assert.equal(modelRateLimit(new Error("insufficient_quota: HTTP 503"))?.kind, "quota");
});

test("planner network and server retries use a short fixed delay", () => {
  assert.equal(plannerRetryDelay(), 30_000);
  assert.equal(plannerRetryDelay(45_000), 45_000);
});

test("rateLimitDelay 随重试次数单调递增且有上限", () => {
  // 退避底数：30s * 2^(attempt-1)，封顶 15 分钟，再加最多 5s 抖动。
  const cap = 15 * 60_000;
  const baseOf = (attempt: number) => Math.min(cap, 30_000 * 2 ** Math.max(0, attempt - 1));
  let previous = 0;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    const delay = rateLimitDelay(attempt, 0);
    assert.ok(delay >= previous, `第 ${attempt} 次重试的等待时间未单调递增：${delay} < ${previous}`);
    const base = baseOf(attempt);
    assert.ok(delay >= base, `第 ${attempt} 次重试低于指数底数：${delay} < ${base}`);
    assert.ok(delay <= base + 5_000, `第 ${attempt} 次重试超出抖动上限：${delay} > ${base + 5_000}`);
    previous = delay;
  }
  // 达到封顶后等待时间稳定在 15 分钟附近，不再继续增长。
  for (const attempt of [7, 8, 20, 30]) {
    const delay = rateLimitDelay(attempt, 0);
    assert.ok(delay >= cap && delay <= cap + 5_000, `第 ${attempt} 次重试未落在封顶区间：${delay}`);
  }
  // 次数越界（0 或负数）不应产生异常值。
  assert.ok(rateLimitDelay(0, 0) >= 30_000);
  assert.ok(rateLimitDelay(-5, 0) >= 30_000);
});

test("rateLimitDelay 尊重服务返回的 60 秒 Retry-After", () => {
  const retryAfter = modelRateLimit({status: 429, headers: {get: () => "60"}});
  assert.equal(retryAfter?.kind, "temporary");
  assert.equal(retryAfter?.reason, "rate-limit");
  assert.equal(retryAfter?.delayMs, 60_000);
  // 服务要求等待 60 秒时，退避不得提前。
  assert.ok(rateLimitDelay(1, retryAfter!.delayMs) >= 60_000);
  assert.ok(rateLimitDelay(1, retryAfter!.delayMs) < 65_000);
  // 文本形式同样被识别。
  assert.equal(modelRateLimit(new Error("429 Too Many Requests, retry-after: 60"))?.delayMs, 60_000);
  // 服务要求等待 60 秒时，即便退避底数更小也必须等满 60 秒。
  assert.ok(rateLimitDelay(1, 60_000) >= 60_000);
});
