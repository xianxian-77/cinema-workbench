import type {ProductionProject} from './production-types';
import type {FrameContinuityFrame} from './frame-types';

export function videoFrameSourceKey(imageHash: string): string {
  return 'video-frame:' + imageHash;
}

export function pendingVideoReferenceFrames(project: Pick<ProductionProject, 'id'|'assets'|'frame'>) {
  const pending: {frame: FrameContinuityFrame; segmentTitle: string}[] = [];
  const programs = project.frame?.programs;
  if (!programs?.length) return pending;
  const known = new Set(project.assets.filter(asset => asset.sourceEpisodeId === project.id).map(asset => asset.sourceKey));
  const seen = new Set<string>();
  for (const program of programs) for (const segment of program.segments) {
    for (const frame of Object.values(segment.continuityFrames || {})) {
      if (!frame?.path || !/^[a-f0-9]{64}$/.test(frame.imageHash) || !Number.isFinite(frame.seconds) || frame.seconds < 0) continue;
      if (known.has(videoFrameSourceKey(frame.imageHash))) continue;
      const key = JSON.stringify([frame.imageHash, frame.path]);
      if (seen.has(key)) continue;
      seen.add(key);
      pending.push({frame, segmentTitle: segment.title});
    }
  }
  return pending;
}
