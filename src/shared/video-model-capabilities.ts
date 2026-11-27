/**
 * Video model capabilities.
 *
 * The supported model list is not a gate: an unknown model is treated with the
 * conservative limits of the legacy profile so the workflow can still run and
 * report a real provider error instead of being blocked by a hard-coded list.
 */
export interface FrameVideoModelCapabilities {
  /** Maximum single-shot duration in seconds. */
  maxDurationSec: number;
  /** Maximum number of reference images for one generation. */
  maxImages: number;
  /** Whether the model accepts a leading-frame reference for continuity. */
  supportsLeadingFrame: boolean;
  /** True when the model is known to the video adapter. */
  known: boolean;
}

/** Conservative defaults applied to any model the adapter has not profiled. */
const conservative: FrameVideoModelCapabilities = {
  maxDurationSec: 15,
  maxImages: 9,
  supportsLeadingFrame: true,
  known: false,
};

const profiles: Record<string, FrameVideoModelCapabilities> = {
  'seedance2.0_vip': {maxDurationSec: 15, maxImages: 9, supportsLeadingFrame: true, known: true},
  'seedance2.5': {maxDurationSec: 30, maxImages: 30, supportsLeadingFrame: true, known: true},
};

/** Resolve capabilities for a model id without rejecting unknown models. */
export function frameVideoModelCapabilities(model: string | undefined): FrameVideoModelCapabilities {
  const key = typeof model === 'string' ? model.trim() : '';
  return profiles[key] ?? conservative;
}

/** Whether the video adapter has a profiled path for this model. */
export function frameVideoModelKnown(model: string | undefined): boolean {
  return frameVideoModelCapabilities(model).known;
}
