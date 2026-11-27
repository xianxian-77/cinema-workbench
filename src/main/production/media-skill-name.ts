import type {ProductionProject} from '../../shared/production-types';

/** Freeze the applied name with the task; never relabel history from a later library version. */
export function mediaSkillName(project: Pick<ProductionProject, 'skillName'>, rules: string): string | undefined {
  if (project.skillName?.trim()) return project.skillName.trim();
  // Older project records have no display name. Their frozen entry is the only reliable fallback.
  return /^#\s+(项目规则\s+.+?)\s*#*\s*$/m.exec(rules)?.[1].trim()
    || /^#\s+(.+?)\s*#*\s*$/m.exec(rules)?.[1].trim();
}
