import {assistantProjectGroups, assistantProjectLabel, type AssistantEpisodeProject} from '../../shared/assistant-episodes';
import type {Store} from '../core/store';

export function assistantEpisodeIndex(store: Pick<Store,'query'>): Array<AssistantEpisodeProject & {updatedAt: string; archivedAt?: string}> {
  return store.query<{id: string; title: string; parentProjectId: string | null; episodeNumber: number; episodeTitle: string; updatedAt: string; archivedAt: string | null}>(`SELECT project.id,
    COALESCE(json_extract(owner.payload,'$.title'),json_extract(project.payload,'$.title'),'未命名项目') AS title,
    json_extract(project.payload,'$.parentProjectId') AS parentProjectId,
    COALESCE(json_extract(project.payload,'$.episodeNumber'),1) AS episodeNumber,
    json_extract(project.payload,'$.episodeTitle') AS episodeTitle,
    json_extract(project.payload,'$.updatedAt') AS updatedAt,
    COALESCE(json_extract(owner.payload,'$.archivedAt'),json_extract(project.payload,'$.archivedAt')) AS archivedAt
    FROM records project LEFT JOIN records owner ON owner.kind='project' AND owner.id=json_extract(project.payload,'$.parentProjectId')
    WHERE project.kind='project' ORDER BY json_extract(project.payload,'$.updatedAt') DESC,project.id`).map(row => ({...row, parentProjectId: row.parentProjectId || undefined, episodeTitle: row.episodeTitle || `第${row.episodeNumber}集`, archivedAt: row.archivedAt || undefined}));
}

function episodeNumber(value: string): number {
  if (/^\d+$/.test(value)) return Number(value);
  const digits: Record<string, number> = {'零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9};
  const units: Record<string, number> = {'十': 10, '百': 100, '千': 1000};
  let result = 0;
  let digit = 0;
  for (const char of value) {
    if (char in units) {result += (digit || 1) * units[char]; digit = 0;}
    else digit = digits[char] || 0;
  }
  return result + digit;
}

export function routeAssistantEpisode(input: {
  projects: AssistantEpisodeProject[];
  text: string;
  fixedProjectId?: string;
  replyProjectId?: string;
  selectedProjectId?: string;
}): {projectId?: string; error?: string; commandText: string; selectionOnly?: boolean} {
  const groups = assistantProjectGroups(input.projects);
  const matchedNames = groups.filter(group => group.title && input.text.includes(group.title));
  const named = matchedNames.filter(group => {
    const longer = matchedNames.filter(other => other.title.length > group.title.length && other.title.includes(group.title));
    return !longer.length || longer.reduce((text, other) => text.replaceAll(other.title, ''), input.text).includes(group.title);
  });
  const scopeText = named.reduce((text, group) => text.replace(group.title, ''), input.text);
  const numberMatches = [...scopeText.matchAll(/第\s*([0-9零〇一二两三四五六七八九十百千]+)\s*集/g)];
  const numbers = [...new Set(numberMatches.map(match => episodeNumber(match[1])))];
  const fixedId = input.fixedProjectId || input.replyProjectId;
  const selected = groups.flatMap(group => group.episodes).find(project => project.id === (fixedId || input.selectedProjectId));
  const group = selected && fixedId ? groups.find(item => item.id === (selected.parentProjectId || selected.id))
    : named.length === 1 ? named[0] : selected ? groups.find(item => item.id === (selected.parentProjectId || selected.id)) : groups.length === 1 ? groups[0] : undefined;
  const list = (episodes: AssistantEpisodeProject[]) => episodes.slice(0, 16).map(project => `· ${assistantProjectLabel(project)}`).join('\n') + (episodes.length > 16 ? `\n另有 ${episodes.length - 16} 集，可指定集数选择。` : '');
  let projectId = fixedId;
  let error: string | undefined;
  if (numbers.length > 1) error = '一次只操作一集，请明确本次要处理的集数。';
  else if (fixedId && selected && numbers.length && numbers[0] !== (selected.episodeNumber || 1)) {
    error = `这条对话或引用固定关联「${assistantProjectLabel(selected)}」。请打开目标集的新对话，微信可不引用旧消息并发送“项目名 / 第2集：制作要求”。`;
  } else if (!fixedId && named.length > 1) error = `这条消息匹配多个项目，请一次指定一个完整项目名称和集数。\n${named.map(item => `· ${item.title}`).join('\n')}`;
  else if (!fixedId && numbers.length) {
    if (!group) error = `请同时指定项目名称，例如“项目名 / 第2集：快速查看进度”。\n${groups.slice(0, 16).map(item => `· ${item.title}`).join('\n')}`;
    else {
      projectId = group.episodes.find(project => (project.episodeNumber || 1) === numbers[0])?.id;
      if (!projectId) error = `「${group.title}」还没有第${numbers[0]}集。可先在工作台新增该集，或明确说“新增一集”。\n${list(group.episodes)}`;
    }
  } else if (!fixedId) {
    if (group && selected && (selected.parentProjectId || selected.id) === group.id) projectId = selected.id;
    else if (group?.episodes.length === 1) projectId = group.episodes[0].id;
    else if (group) error = `请选择要处理的集数，例如“${group.title} / 第2集：快速查看进度”。\n${list(group.episodes)}`;
  }
  let commandText = input.text.trim();
  if (group) commandText = commandText.replace(group.title, '').replace(/[《》「」“”]/g, '').trim();
  if (numbers.length === 1) commandText = commandText.replace(/第\s*[0-9零〇一二两三四五六七八九十百千]+\s*集/, '').trim();
  commandText = commandText.replace(/^(?:切换(?:到)?|选择|打开)?\s*[/:：，,\s]*/, '').replace(/^[/:：，,\s]+/, '').trim();
  const selectionOnly = Boolean(projectId && numbers.length && !commandText);
  return {projectId, error, commandText, selectionOnly};
}
