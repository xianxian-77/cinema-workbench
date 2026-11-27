import type {Store} from '../core/store';
import type {AutomationPolicy, ProductionProject, ProductionTask} from '../../shared/production-types';
import {defaultAutomationPolicy, policyHash} from './draft-core';
import {addTaskPause} from '../../shared/task-pause';

const migrationId='manual-submission-limit-500-v1';

/** Older manual projects used an implicit 20-call default, without an editable manual limit. */
export function migrateManualSubmissionLimits(store: Pick<Store,'get'|'entries'|'put'|'transaction'>, timestamp: string): void {
  if (store.get('migration', migrationId)) return;
  store.transaction(() => {
    const changed=new Map<string,{before:AutomationPolicy;after:AutomationPolicy}>();
    for (const {id,value:project} of store.entries<ProductionProject>('project')) {
      const policy=project.automationPolicy;
      if (policy && (policy.mode!=='manual' || policy.maxSubmissions!==20)) continue;
      const before=policy || {...defaultAutomationPolicy,maxSubmissions:20};
      const after={...before,maxSubmissions:500};
      project.automationPolicy=after;
      store.put('project',id,project);
      changed.set(id,{before,after});
    }
    // Keep migrated entries paused so a raised limit cannot start a paid request.
    for (const {id,value:task} of store.entries<ProductionTask>('task')) {
      const policy=changed.get(task.projectId);
      if (!policy || task.status!=='queued' || task.budgetReservation || task.remoteId ||
          ![undefined,'not-submitted','confirmed-not-submitted'].includes(task.submissionState)) continue;
      addTaskPause(task,'recovery');
      if (task.automation?.policyHash===policyHash(policy.before))
        task.automation={...task.automation,policy:policy.after,policyHash:policyHash(policy.after)};
      store.put('task',id,task);
    }
    // One-time marker preserves future deliberate manual limits, including an explicitly chosen 20.
    store.put('migration',migrationId,{completedAt:timestamp,projectCount:changed.size});
  });
}
