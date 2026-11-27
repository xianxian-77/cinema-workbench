import type {Store} from '../core/store';
import type {TrainingImageTask} from '../../shared/training-image-types';

const field = (name: string) => `json_extract(payload,'$.${name}')`;
const unresolved = `(COALESCE(${field('resolution')},'')='' AND (
  ${field('status')} IN ('submitting','pending','unknown') OR
  (${field('status')}='cancelled' AND ${field('budgetReservation')} IS NOT NULL)))`;
const open = `(${unresolved} OR ${field('status')} IN ('preparing','paused'))`;

export function createTrainingImageRepository(store: Pick<Store, 'query'>) {
  function query(conditions: string[], parameters: Array<string|number|null> = [], limit = ''): TrainingImageTask[] {
    return store.query<{payload: string}>(
      `SELECT payload FROM records WHERE kind='training-image-task'${conditions.length ? ` AND ${conditions.join(' AND ')}` : ''} ORDER BY rowid DESC${limit}`,
      parameters,
    ).map(row => JSON.parse(row.payload) as TrainingImageTask);
  }

  return {
    list(input: Record<string, unknown>): TrainingImageTask[] {
      const conditions: string[] = [];
      const parameters: string[] = [];
      for (const name of ['skillId','projectId','requestKey']) {
        if (!input[name]) continue;
        if (typeof input[name] !== 'string') return [];
        conditions.push(`${field(`source.${name}`)}=?`);
        parameters.push(input[name] as string);
      }
      return query(conditions, parameters);
    },
    interrupted: () => query([`${field('status')} IN ('preparing','submitting','pending')`]),
    scope: (scope: string) => query([`${field('scope')}=?`], [scope]),
    blocked(scope: string, excludingId?: string, unresolvedOnly = false): TrainingImageTask|undefined {
      const conditions = [`${field('scope')}=?`, unresolvedOnly ? unresolved : open];
      const parameters: string[] = [scope];
      if (excludingId !== undefined) {
        conditions.push('id<>?');
        parameters.push(excludingId);
      }
      return query(conditions, parameters, ' LIMIT 1')[0];
    },
    projectBusy(projectIds: string[]): boolean {
      if (!projectIds.length) return false;
      return store.query<{present: number}>(`SELECT 1 AS present FROM records
        WHERE kind='training-image-task' AND ${field('source.projectId')} IN (${projectIds.map(() => '?').join(',')})
        AND (${unresolved} OR ${field('status')}='preparing') LIMIT 1`, projectIds).length > 0;
    },
  };
}
