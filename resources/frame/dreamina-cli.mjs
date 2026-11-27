// Known-model profiles with their fine-grained limits.
// This table is NOT an allow-list: an unknown model still runs with the
// conservative legacy limits so the provider can report a real execution error.
export const VIDEO_MODELS = Object.freeze({
  'seedance2.0_vip': {maxImages:9,durationMin:4,durationMax:15},
  'seedance2.5': {maxImages:30,durationMin:4,durationMax:30},
});

/** Conservative fallback for any model without a known profile. */
export const CONSERVATIVE_VIDEO_MODEL_LIMITS = Object.freeze({maxImages:9,durationMin:4,durationMax:15});

/** Resolve limits without rejecting unknown model ids. */
export function videoModelLimits(model) {
  return VIDEO_MODELS[model] ?? CONSERVATIVE_VIDEO_MODEL_LIMITS;
}

/** Unknown models use the conservative 720p profile until the provider reports otherwise. */
export function videoModelResolutions(model) {
  return model === 'seedance2.5' ? ['480p','720p'] : ['720p'];
}
