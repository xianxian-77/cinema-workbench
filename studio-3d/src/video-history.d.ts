export function matchingSegmentIndex(
  previous: Record<string, unknown> | undefined,
  segments: Array<Record<string, unknown>>,
  fallback?: number,
): number;

export function programVersionLabel(
  program: Record<string, unknown> | undefined,
  programs: Array<Record<string, unknown>>,
): string;
