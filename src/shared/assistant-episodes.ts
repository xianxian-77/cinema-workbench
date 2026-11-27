import {episodeDisplayTitle} from './episode-label';

export interface AssistantEpisodeProject {
  id: string;
  title: string;
  parentProjectId?: string;
  episodeNumber?: number;
  episodeTitle?: string;
}

export function assistantProjectLabel(project: AssistantEpisodeProject): string {
  const episode = `第${project.episodeNumber || 1}集`;
  const title = episodeDisplayTitle(project.episodeTitle, project.episodeNumber || 1);
  return `${project.title} / ${episode}${title ? ` · ${title}` : ''}`;
}

/**
 * 按父项目聚合分集。父项目缺失时（父记录被删除或未随本次查询返回），
 * 子集自身成为该组的代表，并保留子集标题，避免整组被错误地并入同名项目。
 */
export function assistantProjectGroups(projects: AssistantEpisodeProject[]): Array<{id: string; title: string; episodes: AssistantEpisodeProject[]}> {
  const groups = new Map<string, {id: string; title: string; episodes: AssistantEpisodeProject[]}>();
  const byId = new Map(projects.map(project => [project.id, project]));
  for (const project of projects) {
    const id = project.parentProjectId || project.id;
    const root = byId.get(id);
    const group = groups.get(id) || {id, title: root?.title || project.title, episodes: []};
    group.episodes.push({...project, title: group.title});
    groups.set(id, group);
  }
  for (const group of groups.values()) group.episodes.sort((first, second) => (first.episodeNumber || 1) - (second.episodeNumber || 1));
  return [...groups.values()];
}
