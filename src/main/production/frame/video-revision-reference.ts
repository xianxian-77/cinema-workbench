import {ensure} from '../../core/files';
import type {VideoAcceptancePort} from '../media-execution-port';
import type {ProductionProject, ProductionTask} from '../../../shared/production-types';
import {videoRevisionReferences} from '../../../shared/frame-video-revision-reference';

/** Resolve an explicitly selected alternative from the same asset as the frozen input. */
export async function resolveRevisionReference(
  runtime: Pick<VideoAcceptancePort, 'resolveAsset'>,
  project: ProductionProject,
  source: ProductionTask,
  replacement: unknown,
): Promise<{index: number; revisionId: string; filename: string} | undefined> {
  if (replacement === undefined) return undefined;
  ensure(source.projectId === project.id, '请从本项目的视频中选择参考图');
  ensure(replacement && typeof replacement === 'object' && 'index' in replacement && 'revisionId' in replacement, '请选择要替换的参考图版本');
  const {index, revisionId} = replacement;
  const slot = videoRevisionReferences(project, source).find(entry => entry.index === index);
  const revision = slot?.alternatives.find(entry => entry.id === revisionId);
  ensure(slot && revision, '这张参考图已不可用，请重新选择');
  const {filename} = await runtime.resolveAsset(project.id, revision.imagePath);
  return {index: slot.index, revisionId: revision.id, filename};
}
