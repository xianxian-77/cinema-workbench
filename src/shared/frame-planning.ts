import type {FrameProgramPlanningSettings,FrameVideoProgram} from './frame-types';

/** Older versions only retained per-segment references; never invent an unrecorded pool. */
export function frameProgramPlanningSettings(program:FrameVideoProgram):FrameProgramPlanningSettings {
  return {
    notes:program.planningSettings?.notes ?? program.notes,
    referenceAssetIds:[...(program.planningSettings?.referenceAssetIds ?? program.planningReferenceAssetIds ?? new Set(program.segments.flatMap(segment=>segment.referenceAssetIds)))],
  };
}
