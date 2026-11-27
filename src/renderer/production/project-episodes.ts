import type { ProductionProject } from "../../shared/production-types";
import {episodeDisplayTitle} from '../../shared/episode-label';
type EpisodeIdentity = Pick<ProductionProject, 'id' | 'parentProjectId' | 'episodeNumber' | 'episodeTitle'>;

export const EPISODES_PER_PAGE = 12;
export type AssetShotUsage = { projectId: string; episodeNumber: number; episodeTitle?: string; shotId: string; order: number; title: string };

export function projectGroupId(project: Pick<EpisodeIdentity, 'id' | 'parentProjectId'>) {
  return project.parentProjectId || project.id;
}

export function groupedProjects<T extends EpisodeIdentity>(projects: T[]) {
  const ids = new Set(projects.map((project) => project.id));
  return projects.filter((project) => !project.parentProjectId || !ids.has(project.parentProjectId));
}

export function episodesForProject<T extends EpisodeIdentity>(projects: T[], project: EpisodeIdentity) {
  const groupId = projectGroupId(project);
  return projects.filter((item) => projectGroupId(item) === groupId).sort((first, second) => (first.episodeNumber || 1) - (second.episodeNumber || 1) || first.id.localeCompare(second.id));
}

export function episodeLabel(project: Pick<EpisodeIdentity, 'episodeNumber' | 'episodeTitle'>) {
  const number = project.episodeNumber || 1;
  const title = episodeDisplayTitle(project.episodeTitle, number);
  return `第 ${number} 集${title ? ` · ${title}` : ""}`;
}
