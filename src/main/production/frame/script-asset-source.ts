import type {ProductionProject} from '../../../shared/production-types';
import {frameScriptDependencySource} from './dependencies';
import {frameHash} from './hash';

export function frameScriptAssetSource(project: ProductionProject) {
  const script = project.script.trim();
  const scope = `script:${frameHash(script).slice(0,24)}`;
  // Older extracted requirements used the full script and creative settings signature.
  const legacyScope = `script:${frameHash(frameScriptDependencySource(project)).slice(0,24)}`;
  return {script, scope, matches: (storyId: string) => !!script && (storyId === scope || storyId === legacyScope)};
}
