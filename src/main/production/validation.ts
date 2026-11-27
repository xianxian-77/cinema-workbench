import { randomUUID } from "node:crypto";
import { ensure } from "../core/files";

export const timestamp = () => new Date().toISOString();
export const uid = () => randomUUID();

export function text(
  value: unknown,
  label: string,
  maximum = 100000,
): string {
  ensure(
    typeof value === "string" && value.trim() && value.length <= maximum,
    `${label}不能为空或过长`,
  );
  return value.trim();
}

export function number(
  value: unknown,
  label: string,
  minimum: number,
  maximum: number,
) {
  const parsed = Number(value);
  ensure(
    Number.isFinite(parsed) && parsed >= minimum && parsed <= maximum,
    `${label}超出范围`,
  );
  return parsed;
}

export function record(value: unknown): Record<string, unknown> {
  ensure(
    value && typeof value === "object" && !Array.isArray(value),
    "请求格式无效",
  );
  return value as Record<string, unknown>;
}

export function json(value: string): Record<string, unknown> {
  return record(
    JSON.parse(value.replace(/^```(?:json)?\s*/, "").replace(/\s*```$/, "")),
  );
}
