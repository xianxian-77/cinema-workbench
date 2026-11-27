import { createHash } from "node:crypto";
import { redact } from "../core/model";
import type { ToolCall } from "./assistant-types";
import {assistantLimits} from '../../shared/assistant-limits';
import {assistantParallelLimits, type ParallelToolCall} from '../../shared/assistant-parallel';

export interface Decision {
  kind: "reply" | "tool" | "wait" | "complete";
  message: string;
  action: string;
  input: string;
  attachments: "auto" | "none";
}

/**
 * 一批工具调用。
 *
 * `input` 与单决策一样是「JSON 对象编码成的字符串」，
 * 这样每一项都能复用同一套参数校验与失败处理。
 */
export interface BatchDecision {
  kind: "tools";
  calls: ParallelToolCall[];
}

export type AssistantDecision = Decision | BatchDecision;

/**
 * 把批量里的一项还原成单决策。
 *
 * 单决策与批量里的每一项因此共用同一套执行逻辑：
 * 参数校验、审批闸门、失败计数都只有一份实现。
 */
export function decisionCallOf(call: ParallelToolCall): Decision {
  return {kind: "tool", action: call.action, input: call.input, message: "", attachments: "none"};
}

/**
 * 面向模型的**文本**决策协议。
 *
 * 它一直只有一个决策：模型要么调用一个原生函数，要么返回这一个 JSON 对象。
 *
 * 批量调用不走这条路：它来自原生函数调用（模型在一轮里返回多个 function_call），
 * 由模型接口侧编码成一批交给宿主。因此模型**无法**用文字凭空造出一批调用——
 * 文本里的 `{"kind":"tools",...}` 不在协议枚举内，会被 `decisionOf` 直接拒绝。
 */
export const assistantDecisionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "message", "action", "input", "attachments"],
  properties: {
    kind: {type: "string", enum: ["reply", "tool", "wait", "complete"]},
    message: {type: "string"},
    action: {type: "string"},
    input: {type: "string"},
    attachments: {type: "string", enum: ["auto", "none"]},
  },
};

export function signature(call: ToolCall): string {
  return createHash("sha256").update(JSON.stringify({action: call.action, input: call.input})).digest("hex");
}

export function mutationScope(call: ToolCall): string {
  return JSON.stringify([call.action, call.input.projectId || "", call.input.assetId || call.input.shotId || call.input.taskId || call.input.id || ""]);
}

export function sessionId(senderId: string): string {
  return createHash("sha256").update(senderId).digest("hex");
}

export function failureMessage(error: unknown): string {
  return redact(error instanceof Error ? error.message : String(error)).slice(0, 1500);
}

export class AssistantDecisionFormatError extends Error {
  constructor(detail: string) {
    super(`模型返回的操作指令格式无效：${detail}`);
    this.name = "AssistantDecisionFormatError";
  }
}

export const assistantDecisionCorrection = "上次返回不符合决策协议，整段返回已拒绝，其中的操作和自述工具结果均未执行或采信。只返回一个完整 JSON 对象，包含 kind、message、action、input、attachments；input 必须是 JSON 对象编码成的字符串。不得附加说明、Markdown、XML、DSML、第二个 JSON 或模拟工具结果。只决定下一步，实际结果由工作台执行后提供。";

export function decisionInputOf(decision: Decision): Record<string, unknown> {
  let input: unknown;
  try { input = JSON.parse(decision.input); }
  catch { throw new AssistantDecisionFormatError("input 必须是有效的 JSON 对象字符串"); }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new AssistantDecisionFormatError("操作参数必须是对象");
  }
  return input as Record<string, unknown>;
}

export function resolvedRequestsOf(decision: Decision): string[] {
  const input = decisionInputOf(decision);
  const ids = input.resolvedRequestIds;
  if (ids === undefined) return [];
  if (!Array.isArray(ids) || ids.length > assistantLimits.pendingRequests || ids.some(id => typeof id !== 'string' || !id || id.length > 100)) throw new AssistantDecisionFormatError('resolvedRequestIds 必须是有效用户消息ID数组');
  return ids as string[];
}

export function decisionOf(text: string): Decision {
  if (text.length > 300000) throw new AssistantDecisionFormatError("返回内容过长");
  let result: Decision;
  try { result = JSON.parse(text) as Decision; }
  catch { throw new AssistantDecisionFormatError("只能返回单个 JSON 对象，不能追加其他内容"); }
  if (!(
    result && typeof result === "object" && !Array.isArray(result) &&
    Object.keys(result).length === 5 &&
    ["reply", "tool", "wait", "complete"].includes(result.kind) &&
    typeof result.message === "string" &&
    typeof result.action === "string" &&
    typeof result.input === "string" &&
    ["auto", "none"].includes(result.attachments)
  )) throw new AssistantDecisionFormatError("决策字段缺失或类型不正确");
  if (result.message.length > 12000 || result.input.length > 250000) throw new AssistantDecisionFormatError("决策字段过长");
  if (result.kind === "tool") decisionInputOf(result);
  return result;
}

/**
 * 校验一批工具调用。
 *
 * 这一批只能来自**原生函数调用**：模型在一轮里返回多个 function_call，
 * 模型接口侧把它们编码成这一批交给宿主。模型自己写的同形文字不会被当成批次
 * （`decisionOf` 的 kind 枚举里没有 `tools`），所以批次无法被凭空伪造。
 *
 * 校验与单决策一样严格：
 * - 顶层只能有 `kind` 与 `calls` 两个键；
 * - `calls` 必须是非空数组，且不超过协议上限；
 * - 每一项只能有 `action` 与 `input` 两个键，且都是字符串。
 *
 * `input` 是否是合法的 JSON 对象**不在这里**检查：
 * 参数错误属于「某一项调用失败」，由宿主在执行那一项时单独处理，
 * 不能因为一项参数写错就丢掉整批已经正确的调用。
 */
export function batchDecisionOf(value: unknown): BatchDecision {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new AssistantDecisionFormatError("批量操作必须是对象");
  const record = value as {kind?: unknown; calls?: unknown};
  if (record.kind !== "tools") throw new AssistantDecisionFormatError("批量操作的 kind 必须是 tools");
  if (Object.keys(record).length !== 2) throw new AssistantDecisionFormatError("批量操作只能包含 kind 与 calls 两个字段");
  if (!Array.isArray(record.calls) || !record.calls.length) throw new AssistantDecisionFormatError("批量操作必须包含至少一项调用");
  if (record.calls.length > assistantParallelLimits.hardBatch) throw new AssistantDecisionFormatError(`批量操作最多 ${assistantParallelLimits.hardBatch} 项`);
  const calls = record.calls.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new AssistantDecisionFormatError("批量操作的每一项都必须是对象");
    const call = item as {action?: unknown; input?: unknown};
    if (Object.keys(call).length !== 2) throw new AssistantDecisionFormatError("批量操作的每一项只能包含 action 与 input");
    if (typeof call.action !== "string" || !call.action.trim()) throw new AssistantDecisionFormatError("批量操作的 action 必须是非空字符串");
    if (typeof call.input !== "string") throw new AssistantDecisionFormatError("批量操作的 input 必须是 JSON 对象编码成的字符串");
    if (call.input.length > 250000) throw new AssistantDecisionFormatError("批量操作的 input 过长");
    return {action: call.action, input: call.input};
  });
  return {kind: "tools", calls};
}

export function replyFiles(files: string[] | undefined, requested: boolean): string[] | undefined {
  return files ? [...new Set(files)].filter((filename) => requested || !/\.txt$/i.test(filename)) : undefined;
}
