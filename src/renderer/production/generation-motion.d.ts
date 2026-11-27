export type MotionPhase = 'starting' | 'queued' | 'running' | 'finishing';

export function mountGenerationMotion(
  host: HTMLElement, title: string, options?: {startedAt?: number; phase?: MotionPhase; phaseStartedAt?: number; transparent?: boolean},
): {setPhase(phase: MotionPhase, startedAt?: number): void; dispose(): void};
